import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  NOTEBOOK_HEALTH_ELEMENT_KINDS,
  boardNoteIds,
  createPageLinkIndex,
  findPageLinks,
  readArchived,
  validateCanvasLines,
  validatePageManifest,
  type CanvasRecord,
  type NotebookHealthElementBreakdown,
  type NotebookHealthElementKind,
  type NotebookHealthIssue,
  type NotebookHealthPage,
  type NotebookHealthPageLocation,
  type NotebookHealthReport,
  type NotebookHealthSummary,
  type NotebookManifest,
  type NotebookSection,
  type PageManifest,
  type SectionManifest,
  type TrashManifest,
} from "@squillpad/core-model";

import { decodeUtf8, parseJsonLines } from "./canonical-documents.js";
import { OBSERVATION_SETTLE_MS } from "./canonical-file-observation.js";
import { UUID_PATTERN } from "./canonical-paths.js";
import { ORPHAN_IMAGE_GRACE_MS, inspectProjectStorage, listAssetFiles } from "./diagnostics.js";
import { RECOVERY_DIRECTORY } from "./operation-journal.js";

/** A recovery journal younger than this probably belongs to an operation still running. */
const RECOVERY_JOURNAL_GRACE_MS = 60 * 1000;

const OPERATION_DIRECTORY_PATTERN =
  /^\d{13}-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OPERATION_LABELS: Readonly<Record<string, string>> = {
  "page-save": "page save",
  "page-move": "page move",
  "trash-move": "move to the recycle bin",
  "trash-restore": "restore from the recycle bin",
};

/** The canonical reads the report needs; an open `ProjectSession` provides them. */
export interface NotebookHealthSource {
  readonly projectRoot: string;
  loadNotebook(): Promise<NotebookManifest>;
  loadSection(sectionId: string): Promise<SectionManifest>;
  loadPageManifest(sectionId: string, pageId: string): Promise<PageManifest>;
  loadTrashManifest(): Promise<TrashManifest>;
  loadTrashedSection(sectionId: string): Promise<SectionManifest>;
}

export interface NotebookHealthOptions {
  /** Image assets referenced by loaded live rooms, by page ID; these are never orphans. */
  readonly liveImageAssets?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Pages whose last canonical save failed on the host. */
  readonly failedSavePageIds?: ReadonlySet<string>;
  readonly now?: number;
}

/** Inputs a cached report reads when it is assembled, because they are not canonical files. */
export interface NotebookHealthInputs {
  /** Live room image assets, asked for only for pages holding unreferenced asset files. */
  readonly liveImageAssets?: (
    pageIds: ReadonlySet<string>,
  ) => Promise<ReadonlyMap<string, ReadonlySet<string>>>;
  readonly failedSavePageIds?: () => ReadonlySet<string>;
  readonly now?: () => number;
}

/** What changed since the cached summaries were measured. */
export interface NotebookHealthChange {
  /** Forget everything; the next request inspects the whole notebook. */
  readonly all?: boolean;
  /** Notebook, section, page or recycle bin manifests changed, or pages moved. */
  readonly structure?: boolean;
  /** Pages whose canonical files changed. */
  readonly pageIds?: Iterable<string>;
  /** Pages whose image asset files changed. */
  readonly assetPageIds?: Iterable<string>;
  readonly allAssets?: boolean;
  /** Changes not localized to pages: compare every summary with its files on the next request. */
  readonly verify?: boolean;
}

/** A cached result and the next time elapsed time alone can change it. */
export interface NotebookHealthResult<T> {
  readonly value: T;
  readonly nextDeadline?: number;
}

/**
 * Builds a health report from canonical files: per-page element counts and stored bytes,
 * notebook totals that count shared images once, and problems worth fixing. It reads only; an
 * unreadable page is reported as an issue rather than failing the report.
 */
export async function inspectNotebookHealth(
  source: NotebookHealthSource,
  options: NotebookHealthOptions = {},
): Promise<NotebookHealthReport> {
  const now = options.now ?? Date.now();
  const cache = new NotebookHealthCache(source, {
    liveImageAssets: () => Promise.resolve(options.liveImageAssets ?? new Map()),
    failedSavePageIds: () => options.failedSavePageIds ?? new Set(),
    now: () => now,
  });
  return (await cache.report()).value;
}

interface PageIdentity {
  readonly sectionId: string;
  readonly sectionTitle: string;
  readonly pageId: string;
  readonly title: string;
  readonly location: NotebookHealthPageLocation;
}

interface StructureEntry {
  readonly identity: PageIdentity;
  readonly directory: string;
}

/** Manifest-level notebook layout: page order, locations and link targets. */
interface Structure {
  readonly sectionCount: number;
  readonly linkIndex: ReturnType<typeof createPageLinkIndex>;
  readonly livePageIds: ReadonlySet<string>;
  readonly entries: readonly StructureEntry[];
}

/** One page's measured contents without the parsed canvas or Markdown text. */
interface PageContentSummary {
  readonly directory: string;
  readonly unreadable: boolean;
  /** Element usage before image file sizes are added. */
  readonly elements: NotebookHealthElementBreakdown;
  /** Manifest, PDF, canvas and Markdown bytes. */
  readonly bytes: number;
  readonly images: readonly { readonly id: string; readonly asset: string }[];
  readonly cardLinks: readonly {
    readonly elementId: string;
    readonly cardId: string;
    readonly pageId: string;
  }[];
  readonly textLinks: readonly {
    readonly elementId: string;
    readonly cardId?: string;
    readonly target: string;
  }[];
  /** File identity stamps by page-relative path, compared when summaries are verified. */
  readonly stamps: ReadonlyMap<string, string>;
  /** False when a file changed too recently for its stamp to prove later changes. */
  readonly settled: boolean;
}

interface PageAssetSummary {
  readonly content: PageContentSummary;
  /** A referenced asset path is not a regular file. */
  readonly unreadable: boolean;
  /** Distinct referenced asset files present on the page, with their sizes. */
  readonly sizes: ReadonlyMap<string, number>;
  /** Image asset files in the page's asset directory, the orphan candidates. */
  readonly files: readonly {
    readonly asset: string;
    readonly size: number;
    readonly mtimeMs: number;
  }[];
}

interface MeasuredPage {
  readonly identity: PageIdentity;
  readonly content: PageContentSummary;
  readonly assets: PageAssetSummary;
}

interface Measurement {
  readonly structure: Structure;
  readonly pages: readonly MeasuredPage[];
  readonly journals: { readonly issues: NotebookHealthIssue[]; readonly nextDeadline?: number };
}

interface PendingRequest {
  storage: boolean;
  verify: boolean;
  readonly promise: Promise<NotebookHealthResult<NotebookHealthReport>>;
}

/**
 * Keeps compact per-page health summaries between requests and remeasures only what changed.
 * Callers report changes through `invalidate`; a scan that overlaps an invalidation still answers
 * its request but is not kept. Requests run one at a time, and those waiting share one run.
 */
export class NotebookHealthCache {
  readonly #source: NotebookHealthSource;
  readonly #inputs: NotebookHealthInputs;
  readonly #contents = new Map<string, PageContentSummary>();
  readonly #assets = new Map<string, PageAssetSummary>();
  readonly #pageChangedAt = new Map<string, number>();
  readonly #assetsChangedAt = new Map<string, number>();
  #structure: Structure | undefined;
  #clock = 0;
  #allChangedAt = 0;
  #structureChangedAt = 0;
  #allAssetsChangedAt = 0;
  #verifyPending = false;
  #pending: PendingRequest | undefined;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(source: NotebookHealthSource, inputs: NotebookHealthInputs = {}) {
    this.#source = source;
    this.#inputs = inputs;
  }

  invalidate(change: NotebookHealthChange): void {
    const at = ++this.#clock;
    if (change.all === true) {
      this.#allChangedAt = at;
      this.#structure = undefined;
      this.#contents.clear();
      this.#assets.clear();
      this.#pageChangedAt.clear();
      this.#assetsChangedAt.clear();
      return;
    }
    if (change.structure === true) {
      this.#structureChangedAt = at;
      this.#structure = undefined;
    }
    for (const pageId of change.pageIds ?? []) {
      this.#pageChangedAt.set(pageId, at);
      this.#contents.delete(pageId);
      this.#assets.delete(pageId);
    }
    for (const pageId of change.assetPageIds ?? []) {
      this.#assetsChangedAt.set(pageId, at);
      this.#assets.delete(pageId);
    }
    if (change.allAssets === true) {
      this.#allAssetsChangedAt = at;
      this.#assets.clear();
    }
    if (change.verify === true) this.#verifyPending = true;
  }

  /** The issue count from cached summaries, measuring only pages that changed. */
  async summary(): Promise<NotebookHealthResult<NotebookHealthSummary>> {
    const result = await this.#request(false);
    return {
      value: { measuredAt: result.value.measuredAt, issueCount: result.value.issues.length },
      ...(result.nextDeadline === undefined ? {} : { nextDeadline: result.nextDeadline }),
    };
  }

  /**
   * The detailed report. Every summary is first compared with its files, so changes no one
   * reported, such as external edits to asset or recycle bin files, are measured too.
   */
  report(): Promise<NotebookHealthResult<NotebookHealthReport>> {
    return this.#request(true);
  }

  #request(full: boolean): Promise<NotebookHealthResult<NotebookHealthReport>> {
    const pending = this.#pending;
    if (pending !== undefined) {
      pending.storage ||= full;
      pending.verify ||= full;
      return pending.promise;
    }
    let resolveStart!: () => void;
    const started = new Promise<void>((resolve) => (resolveStart = resolve));
    const request: PendingRequest = {
      storage: full,
      verify: full,
      promise: started.then(() => {
        if (this.#pending === request) this.#pending = undefined;
        return this.#run(request.verify, request.storage);
      }),
    };
    this.#pending = request;
    void this.#tail.then(resolveStart);
    this.#tail = request.promise.catch(() => undefined);
    return request.promise;
  }

  async #run(
    verify: boolean,
    storage: boolean,
  ): Promise<NotebookHealthResult<NotebookHealthReport>> {
    verify ||= this.#verifyPending;
    this.#verifyPending = false;
    const measurement = await this.#measure(verify);
    const now = this.#inputs.now?.() ?? Date.now();
    const candidates = new Set<string>();
    for (const page of measurement.pages) {
      if (page.identity.location === "trash") continue;
      const referenced = new Set(page.content.images.map((image) => image.asset));
      if (page.assets.files.some((file) => !referenced.has(file.asset))) {
        candidates.add(page.identity.pageId);
      }
    }
    const liveImageAssets =
      candidates.size === 0 || this.#inputs.liveImageAssets === undefined
        ? new Map<string, ReadonlySet<string>>()
        : await this.#inputs.liveImageAssets(candidates);
    const failedSavePageIds = this.#inputs.failedSavePageIds?.() ?? new Set<string>();
    const assembled = assembleReport(measurement, { liveImageAssets, failedSavePageIds, now });
    const storageTotals = storage
      ? await inspectProjectStorage(this.#source.projectRoot)
      : {
          canonicalBytes: 0,
          canonicalFileCount: 0,
          runtimeCacheBytes: 0,
          runtimeCacheFileCount: 0,
          trashBytes: 0,
          trashFileCount: 0,
        };
    return {
      value: {
        ...assembled.report,
        storage: {
          canonicalBytes: storageTotals.canonicalBytes,
          canonicalFileCount: storageTotals.canonicalFileCount,
          runtimeCacheBytes: storageTotals.runtimeCacheBytes,
          runtimeCacheFileCount: storageTotals.runtimeCacheFileCount,
          trashBytes: storageTotals.trashBytes,
          trashFileCount: storageTotals.trashFileCount,
        },
      },
      ...(assembled.nextDeadline === undefined ? {} : { nextDeadline: assembled.nextDeadline }),
    };
  }

  async #measure(verify: boolean): Promise<Measurement> {
    const startedAt = this.#clock;
    const keepable = (changedAt: number) =>
      changedAt <= startedAt && this.#allChangedAt <= startedAt;
    let structure = this.#structure;
    const structureLoaded = structure === undefined;
    if (structure === undefined) {
      structure = await loadStructure(this.#source);
      if (keepable(this.#structureChangedAt)) this.#structure = structure;
    }
    const pages: MeasuredPage[] = [];
    for (const { identity, directory } of structure.entries) {
      const pageId = identity.pageId;
      let content = this.#contents.get(pageId);
      if (
        content !== undefined &&
        (content.directory !== directory ||
          (verify && !content.settled) ||
          (verify && !(await stampsMatch(content))))
      ) {
        content = undefined;
      }
      if (content === undefined) {
        content = await scanPageContent(directory);
        if (keepable(this.#pageChangedAt.get(pageId) ?? 0)) this.#contents.set(pageId, content);
      }
      let assets = this.#assets.get(pageId);
      if (assets !== undefined && (assets.content !== content || verify)) assets = undefined;
      if (assets === undefined) {
        assets = await scanPageAssets(directory, content, identity.location !== "trash");
        if (
          this.#contents.get(pageId) === content &&
          keepable(Math.max(this.#assetsChangedAt.get(pageId) ?? 0, this.#allAssetsChangedAt))
        ) {
          this.#assets.set(pageId, assets);
        }
      }
      pages.push({ identity, content, assets });
    }
    if (structureLoaded && this.#structure === structure) {
      const pageIds = new Set(structure.entries.map((entry) => entry.identity.pageId));
      for (const map of [
        this.#contents,
        this.#assets,
        this.#pageChangedAt,
        this.#assetsChangedAt,
      ]) {
        for (const pageId of map.keys()) if (!pageIds.has(pageId)) map.delete(pageId);
      }
    }
    const now = this.#inputs.now?.() ?? Date.now();
    return { structure, pages, journals: await recoveryJournals(this.#source.projectRoot, now) };
  }
}

async function loadStructure(source: NotebookHealthSource): Promise<Structure> {
  const root = source.projectRoot;
  const notebook = await source.loadNotebook();
  const sections: NotebookSection[] = [];
  for (const sectionId of notebook.sectionIds) {
    const manifest = await source.loadSection(sectionId);
    const pages: PageManifest[] = [];
    for (const pageId of manifest.pageIds) {
      pages.push(await source.loadPageManifest(sectionId, pageId));
    }
    sections.push({ manifest, pages });
  }
  const trash = await source.loadTrashManifest();
  const linkIndex = createPageLinkIndex({ notebook, sections }, trash.items);
  const entries: StructureEntry[] = [];
  for (const section of sections) {
    const sectionArchived = readArchived(section.manifest.metadata);
    for (const manifest of section.pages) {
      entries.push({
        directory: join(root, "sections", section.manifest.id, "pages", manifest.id),
        identity: {
          sectionId: section.manifest.id,
          sectionTitle: section.manifest.title,
          pageId: manifest.id,
          title: manifest.title,
          location: sectionArchived || readArchived(manifest.metadata) ? "archived" : "live",
        },
      });
    }
  }
  for (const page of await trashedPages(source, trash)) {
    entries.push({ directory: page.directory, identity: { ...page.identity, location: "trash" } });
  }
  return {
    sectionCount: sections.length,
    linkIndex,
    livePageIds: new Set(linkIndex.pages.map((page) => page.pageId)),
    entries,
  };
}

/** Combines measured pages with the inputs that are read on each request. */
function assembleReport(
  measurement: Measurement,
  inputs: {
    readonly liveImageAssets: ReadonlyMap<string, ReadonlySet<string>>;
    readonly failedSavePageIds: ReadonlySet<string>;
    readonly now: number;
  },
): { readonly report: Omit<NotebookHealthReport, "storage">; readonly nextDeadline?: number } {
  const { structure } = measurement;
  const { now } = inputs;
  let nextDeadline = measurement.journals.nextDeadline;
  const issues: NotebookHealthIssue[] = [];
  const scanned: {
    readonly page: NotebookHealthPage;
    readonly assets: ReadonlyMap<string, number>;
  }[] = [];
  for (const { identity, content, assets } of measurement.pages) {
    const unreadable = content.unreadable || assets.unreadable;
    const page = healthPage(identity, content, assets, unreadable);
    scanned.push({ page, assets: unreadable ? new Map() : assets.sizes });
    if (identity.location === "trash") continue;
    const base = issueBase(page);
    if (unreadable) {
      issues.push({ kind: "unreadable-page", ...base });
      continue;
    }
    const referenced = new Set<string>();
    for (const image of content.images) {
      referenced.add(image.asset);
      if (!assets.sizes.has(image.asset)) {
        issues.push({ kind: "missing-image", ...base, elementId: image.id });
      }
    }
    const live = inputs.liveImageAssets.get(identity.pageId);
    let orphanCount = 0;
    let orphanBytes = 0;
    for (const file of assets.files) {
      if (referenced.has(file.asset) || live?.has(file.asset) === true) continue;
      if (file.mtimeMs < now - ORPHAN_IMAGE_GRACE_MS) {
        orphanCount += 1;
        orphanBytes += file.size;
      } else {
        nextDeadline = earliest(nextDeadline, Math.floor(file.mtimeMs) + ORPHAN_IMAGE_GRACE_MS + 1);
      }
    }
    if (orphanCount > 0) {
      issues.push({ kind: "orphan-images", ...base, count: orphanCount, bytes: orphanBytes });
    }
    for (const link of content.cardLinks) {
      if (structure.livePageIds.has(link.pageId)) continue;
      issues.push({
        kind: "broken-link",
        ...base,
        elementId: link.elementId,
        cardId: link.cardId,
        reason: "missing",
      });
    }
    for (const link of content.textLinks) {
      const resolution = structure.linkIndex.resolve(link.target);
      if (resolution.status === "resolved") continue;
      issues.push({
        kind: "broken-link",
        ...base,
        elementId: link.elementId,
        ...(link.cardId === undefined ? {} : { cardId: link.cardId }),
        target: link.target,
        reason: resolution.status,
      });
    }
    if (inputs.failedSavePageIds.has(identity.pageId)) {
      issues.push({ kind: "failed-save", ...base });
    }
  }
  issues.push(...measurement.journals.issues);

  const notebookPages = scanned.filter((entry) => entry.page.location !== "trash");
  const copies = countCopies(scanned);
  const notebookCopies = countCopies(notebookPages);
  const pages = scanned.map((entry) => ({
    ...entry.page,
    sharedImageCount: [...entry.assets.keys()].filter(
      (asset) => (copies.get(asset)?.count ?? 0) > 1,
    ).length,
  }));
  const sharedImageDuplicateBytes = [...notebookCopies.values()].reduce(
    (total, copy) => total + (copy.count - 1) * copy.size,
    0,
  );
  const elements = emptyBreakdown();
  for (const entry of notebookPages) addBreakdown(elements, entry.page.elements);
  elements.images.bytes -= sharedImageDuplicateBytes;

  return {
    report: {
      measuredAt: new Date(now).toISOString(),
      totals: {
        sections: structure.sectionCount,
        pages: notebookPages.length,
        archivedPages: notebookPages.filter((entry) => entry.page.location === "archived").length,
        bytes:
          notebookPages.reduce((total, entry) => total + entry.page.bytes, 0) -
          sharedImageDuplicateBytes,
        elements,
        sharedImages: [...copies.values()].filter((copy) => copy.count > 1).length,
        sharedImageDuplicateBytes,
      },
      pages,
      issues,
    },
    ...(nextDeadline === undefined ? {} : { nextDeadline }),
  };
}

function healthPage(
  identity: PageIdentity,
  content: PageContentSummary,
  assets: PageAssetSummary,
  unreadable: boolean,
): NotebookHealthPage {
  if (unreadable) {
    return { ...identity, bytes: 0, elements: emptyBreakdown(), sharedImageCount: 0, unreadable };
  }
  let imageBytes = 0;
  for (const size of assets.sizes.values()) imageBytes += size;
  const elements = emptyBreakdown();
  addBreakdown(elements, content.elements);
  elements.images.bytes += imageBytes;
  return { ...identity, bytes: content.bytes + imageBytes, elements, sharedImageCount: 0 };
}

function countCopies(
  pages: readonly { readonly assets: ReadonlyMap<string, number> }[],
): Map<string, { count: number; size: number }> {
  const copies = new Map<string, { count: number; size: number }>();
  for (const entry of pages) {
    for (const [asset, size] of entry.assets) {
      const current = copies.get(asset);
      copies.set(asset, { count: (current?.count ?? 0) + 1, size });
    }
  }
  return copies;
}

/** Reads one page directory, measures each element group and keeps only what issues need. */
async function scanPageContent(directory: string): Promise<PageContentSummary> {
  const stamps = new Map<string, string>();
  const settledBefore = BigInt(Date.now() - OBSERVATION_SETTLE_MS) * 1_000_000n;
  let settled = true;
  const stamp = async (name: string) => {
    const identity = await fileStamp(join(directory, name));
    stamps.set(name, identity.stamp);
    if (identity.ctimeNs >= settledBefore) settled = false;
  };
  const unreadable = (): PageContentSummary => ({
    directory,
    unreadable: true,
    elements: emptyBreakdown(),
    bytes: 0,
    images: [],
    cardLinks: [],
    textLinks: [],
    stamps,
    // Unreadable pages are rare and measured again whenever the report is verified.
    settled: false,
  });
  try {
    if (!(await isRealDirectory(directory))) return unreadable();
    await stamp("page.json");
    const manifestPath = join(directory, "page.json");
    const manifestBytes = await fileSize(manifestPath);
    const manifest = validatePageManifest(JSON.parse(await readFile(manifestPath, "utf8")));
    const pdf = manifest.success ? manifest.data.pdf : undefined;
    const pdfBytes =
      pdf === undefined ? 0 : ((await optionalFileSize(join(directory, pdf.asset))) ?? 0);
    const canvasPath = join(directory, "canvas.jsonl");
    await stamp("canvas.jsonl");
    await fileSize(canvasPath);
    const canvasBytes = await readFile(canvasPath);
    const jsonl = decodeUtf8(canvasBytes);
    const parsed = parseJsonLines(jsonl, canvasPath);
    const validation = validateCanvasLines(parsed);
    if (!validation.success) return unreadable();
    const canvas = validation.data.canvas;
    const lines = jsonl.split("\n");
    const headerCount = parsed.length - canvas.length;
    const elements = emptyBreakdown();
    const markdown = new Map<string, string>();
    const images: { id: string; asset: string }[] = [];
    const cardLinks: { elementId: string; cardId: string; pageId: string }[] = [];
    const noteOwners = new Map<string, string>();
    let bytes = manifestBytes + pdfBytes + canvasBytes.byteLength;
    for (const [index, record] of canvas.entries()) {
      const usage = elements[elementKind(record)];
      usage.count += 1;
      const line = index + headerCount;
      usage.bytes += Buffer.byteLength(lines[line]!, "utf8") + Number(line < lines.length - 1);
      const noteIds =
        record.kind === "markdown"
          ? [record.id]
          : record.kind === "board"
            ? boardNoteIds(record)
            : [];
      for (const noteId of noteIds) {
        const name = `markdown/${noteId}.md`;
        await stamp(name);
        const text = await readOptionalRegularFile(join(directory, name));
        if (text === undefined) continue;
        markdown.set(noteId, text);
        const size = Buffer.byteLength(text, "utf8");
        usage.bytes += size;
        bytes += size;
      }
      if (record.kind === "image") images.push({ id: record.id, asset: record.asset });
      if (record.kind === "board") {
        for (const noteId of boardNoteIds(record)) noteOwners.set(noteId, record.id);
        for (const [cardId, card] of Object.entries(record.cards)) {
          if (card.pageId !== undefined) {
            cardLinks.push({ elementId: record.id, cardId, pageId: card.pageId });
          }
        }
      }
    }
    const textLinks: { elementId: string; cardId?: string; target: string }[] = [];
    for (const [objectId, text] of markdown) {
      const boardId = noteOwners.get(objectId);
      for (const link of findPageLinks(text)) {
        textLinks.push({
          elementId: boardId ?? objectId,
          ...(boardId === undefined ? {} : { cardId: objectId }),
          target: link.target,
        });
      }
    }
    return {
      directory,
      unreadable: false,
      elements,
      bytes,
      images,
      cardLinks,
      textLinks,
      stamps,
      settled,
    };
  } catch {
    return unreadable();
  }
}

/** Sizes the page's referenced images and, outside the recycle bin, lists its asset files. */
async function scanPageAssets(
  directory: string,
  content: PageContentSummary,
  listFiles: boolean,
): Promise<PageAssetSummary> {
  const empty = { content, unreadable: false, sizes: new Map<string, number>(), files: [] };
  if (content.unreadable) return empty;
  const sizes = new Map<string, number>();
  try {
    for (const { asset } of content.images) {
      if (sizes.has(asset)) continue;
      const size = await optionalFileSize(join(directory, asset));
      if (size !== undefined) sizes.set(asset, size);
    }
  } catch {
    return { ...empty, unreadable: true };
  }
  const files =
    listFiles && (await isRealDirectory(join(directory, "assets")))
      ? (await listAssetFiles(directory)).map(({ asset, size, mtimeMs }) => ({
          asset,
          size,
          mtimeMs,
        }))
      : [];
  return { content, unreadable: false, sizes, files };
}

async function stampsMatch(content: PageContentSummary): Promise<boolean> {
  try {
    for (const [name, stamp] of content.stamps) {
      if ((await fileStamp(join(content.directory, name))).stamp !== stamp) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fileStamp(
  path: string,
): Promise<{ readonly stamp: string; readonly ctimeNs: bigint }> {
  try {
    const stats = await lstat(path, { bigint: true });
    return {
      stamp: `${stats.isFile() ? "f" : "o"}:${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`,
      ctimeNs: stats.ctimeNs,
    };
  } catch (error) {
    if (isMissing(error)) return { stamp: "missing", ctimeNs: 0n };
    throw error;
  }
}

function elementKind(record: CanvasRecord): NotebookHealthElementKind {
  switch (record.kind) {
    case "ink":
      return "strokes";
    case "shape":
      return "shapes";
    case "markdown":
      return "markdown";
    case "board":
      return "boards";
    case "image":
      return "images";
    case "source-tag":
    case "tag-reference":
      return "tags";
  }
}

/** Recycle bin pages: deleted pages, and the pages of deleted sections. */
async function trashedPages(
  source: NotebookHealthSource,
  trash: TrashManifest,
): Promise<{ readonly directory: string; readonly identity: Omit<PageIdentity, "location"> }[]> {
  const root = source.projectRoot;
  const pages: { directory: string; identity: Omit<PageIdentity, "location"> }[] = [];
  for (const item of trash.items) {
    if (item.kind === "page") {
      pages.push({
        directory: join(root, "trash", "pages", item.id),
        identity: {
          sectionId: item.sectionId,
          sectionTitle: item.sectionTitle,
          pageId: item.id,
          title: item.title,
        },
      });
      continue;
    }
    let section: SectionManifest;
    try {
      section = await source.loadTrashedSection(item.id);
    } catch {
      continue;
    }
    for (const pageId of section.pageIds) {
      if (!UUID_PATTERN.test(pageId)) continue;
      const directory = join(root, "trash", "sections", item.id, "pages", pageId);
      pages.push({
        directory,
        identity: {
          sectionId: item.id,
          sectionTitle: section.title,
          pageId,
          title: await trashedPageTitle(directory),
        },
      });
    }
  }
  return pages;
}

async function trashedPageTitle(directory: string): Promise<string> {
  try {
    const manifest = JSON.parse(await readRegularFile(join(directory, "page.json"))) as unknown;
    if (typeof manifest === "object" && manifest !== null && "title" in manifest) {
      const title = (manifest as { title: unknown }).title;
      if (typeof title === "string") return title;
    }
  } catch {
    // The page is listed with a placeholder title; its breakdown reports it as unreadable.
  }
  return "Untitled";
}

/** Committed operation journals left behind by an interrupted host, and when a young one ages. */
async function recoveryJournals(
  root: string,
  now: number,
): Promise<{ readonly issues: NotebookHealthIssue[]; readonly nextDeadline?: number }> {
  const directory = join(root, RECOVERY_DIRECTORY);
  if (!(await isRealDirectory(join(root, ".squillpad-runtime")))) return { issues: [] };
  if (!(await isRealDirectory(directory))) return { issues: [] };
  const issues: NotebookHealthIssue[] = [];
  let nextDeadline: number | undefined;
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && OPERATION_DIRECTORY_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    const started = Number(name.slice(0, 13));
    if (now - started < RECOVERY_JOURNAL_GRACE_MS) {
      nextDeadline = earliest(nextDeadline, started + RECOVERY_JOURNAL_GRACE_MS);
      continue;
    }
    const journal = await readOptionalRegularFile(join(directory, name, "journal.json"));
    if (journal === undefined) continue;
    let operation = "page operation";
    let createdAt: string | undefined;
    try {
      const parsed = JSON.parse(journal) as { operation?: unknown; createdAt?: unknown };
      if (typeof parsed.operation === "string") {
        operation = OPERATION_LABELS[parsed.operation] ?? operation;
      }
      if (typeof parsed.createdAt === "string" && !Number.isNaN(Date.parse(parsed.createdAt))) {
        createdAt = parsed.createdAt;
      }
    } catch {
      // An unreadable journal is still pending; recovery on the next open reports its details.
    }
    issues.push({
      kind: "recovery-journal",
      operation,
      ...(createdAt === undefined ? {} : { createdAt }),
    });
  }
  return nextDeadline === undefined ? { issues } : { issues, nextDeadline };
}

function earliest(current: number | undefined, candidate: number): number {
  return current === undefined ? candidate : Math.min(current, candidate);
}

function issueBase(page: NotebookHealthPage) {
  return {
    sectionId: page.sectionId,
    pageId: page.pageId,
    pageTitle: page.title,
    location: page.location,
  };
}

type MutableBreakdown = Record<NotebookHealthElementKind, { count: number; bytes: number }>;

function emptyBreakdown(): MutableBreakdown {
  return {
    strokes: { count: 0, bytes: 0 },
    shapes: { count: 0, bytes: 0 },
    markdown: { count: 0, bytes: 0 },
    boards: { count: 0, bytes: 0 },
    images: { count: 0, bytes: 0 },
    tags: { count: 0, bytes: 0 },
  };
}

function addBreakdown(total: MutableBreakdown, page: NotebookHealthElementBreakdown): void {
  for (const kind of NOTEBOOK_HEALTH_ELEMENT_KINDS) {
    total[kind].count += page[kind].count;
    total[kind].bytes += page[kind].bytes;
  }
}

async function isRealDirectory(path: string): Promise<boolean> {
  try {
    const stats = await lstat(path);
    return stats.isDirectory() && !stats.isSymbolicLink();
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

async function fileSize(path: string): Promise<number> {
  const stats = await lstat(path);
  if (!stats.isFile()) throw new Error("Expected a regular file");
  return stats.size;
}

async function optionalFileSize(path: string): Promise<number | undefined> {
  try {
    return await fileSize(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** Reads a UTF-8 file, refusing symbolic links. */
async function readRegularFile(path: string): Promise<string> {
  await fileSize(path);
  return readFile(path, "utf8");
}

async function readOptionalRegularFile(path: string): Promise<string | undefined> {
  try {
    return await readRegularFile(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
