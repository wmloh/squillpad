import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  NOTEBOOK_HEALTH_ELEMENT_KINDS,
  boardNoteIds,
  createPageLinkIndex,
  findPageLinks,
  measureCanonicalCanvasRecordBytes,
  readArchived,
  validateCanvasLines,
  type CanvasRecord,
  type NotebookHealthElementBreakdown,
  type NotebookHealthElementKind,
  type NotebookHealthIssue,
  type NotebookHealthPage,
  type NotebookHealthPageLocation,
  type NotebookHealthReport,
  type NotebookManifest,
  type NotebookSection,
  type PageManifest,
  type SectionManifest,
  type TrashManifest,
} from "@squillpad/core-model";

import { UUID_PATTERN } from "./canonical-paths.js";
import { ORPHAN_IMAGE_GRACE_MS, inspectProjectStorage, orphanAssets } from "./diagnostics.js";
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

interface ScannedPage {
  readonly page: NotebookHealthPage;
  /** Distinct asset files on this page with their sizes, for shared image counting. */
  readonly assets: ReadonlyMap<string, number>;
  readonly canvas: readonly CanvasRecord[];
  readonly markdown: ReadonlyMap<string, string>;
}

/**
 * Builds a health report from canonical files: per-page element counts and estimated bytes,
 * notebook totals that count shared images once, and problems worth fixing. It reads only; an
 * unreadable page is reported as an issue rather than failing the report.
 */
export async function inspectNotebookHealth(
  source: NotebookHealthSource,
  options: NotebookHealthOptions = {},
): Promise<NotebookHealthReport> {
  const root = source.projectRoot;
  const now = options.now ?? Date.now();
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
  const livePageIds = new Set(linkIndex.pages.map((page) => page.pageId));

  const issues: NotebookHealthIssue[] = [];
  const scanned: ScannedPage[] = [];
  for (const section of sections) {
    const sectionArchived = readArchived(section.manifest.metadata);
    for (const manifest of section.pages) {
      const location: NotebookHealthPageLocation =
        sectionArchived || readArchived(manifest.metadata) ? "archived" : "live";
      const directory = join(root, "sections", section.manifest.id, "pages", manifest.id);
      const result = await scanPage(directory, {
        sectionId: section.manifest.id,
        sectionTitle: section.manifest.title,
        pageId: manifest.id,
        title: manifest.title,
        location,
      });
      scanned.push(result);
      if (result.page.unreadable === true) {
        issues.push({ kind: "unreadable-page", ...issueBase(result.page) });
        continue;
      }
      issues.push(
        ...(await imageIssues(result, directory, options.liveImageAssets?.get(manifest.id), now)),
      );
      issues.push(...linkIssues(result, linkIndex, livePageIds));
      if (options.failedSavePageIds?.has(manifest.id) === true) {
        issues.push({ kind: "failed-save", ...issueBase(result.page) });
      }
    }
  }
  for (const page of await trashedPages(source, trash)) {
    const result = await scanPage(page.directory, { ...page.identity, location: "trash" });
    scanned.push(result);
  }
  issues.push(...(await recoveryJournalIssues(root, now)));

  const notebookPages = scanned.filter((entry) => entry.page.location !== "trash");
  const copies = new Map<string, { count: number; size: number }>();
  for (const entry of scanned) {
    for (const [asset, size] of entry.assets) {
      const current = copies.get(asset);
      copies.set(asset, { count: (current?.count ?? 0) + 1, size });
    }
  }
  const notebookCopies = new Map<string, { count: number; size: number }>();
  for (const entry of notebookPages) {
    for (const [asset, size] of entry.assets) {
      const current = notebookCopies.get(asset);
      notebookCopies.set(asset, { count: (current?.count ?? 0) + 1, size });
    }
  }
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
  const storage = await inspectProjectStorage(root);

  return {
    measuredAt: new Date(now).toISOString(),
    totals: {
      sections: sections.length,
      pages: notebookPages.length,
      archivedPages: notebookPages.filter((entry) => entry.page.location === "archived").length,
      bytes:
        notebookPages.reduce((total, entry) => total + entry.page.bytes, 0) -
        sharedImageDuplicateBytes,
      elements,
      sharedImages: [...copies.values()].filter((copy) => copy.count > 1).length,
      sharedImageDuplicateBytes,
    },
    storage: {
      canonicalBytes: storage.canonicalBytes,
      canonicalFileCount: storage.canonicalFileCount,
      runtimeCacheBytes: storage.runtimeCacheBytes,
      runtimeCacheFileCount: storage.runtimeCacheFileCount,
      trashBytes: storage.trashBytes,
      trashFileCount: storage.trashFileCount,
    },
    pages,
    issues,
  };
}

interface PageIdentity {
  readonly sectionId: string;
  readonly sectionTitle: string;
  readonly pageId: string;
  readonly title: string;
  readonly location: NotebookHealthPageLocation;
}

/** Reads one page directory and measures each element group. */
async function scanPage(directory: string, identity: PageIdentity): Promise<ScannedPage> {
  const unreadable = (): ScannedPage => ({
    page: {
      ...identity,
      bytes: 0,
      elements: emptyBreakdown(),
      sharedImageCount: 0,
      unreadable: true,
    },
    assets: new Map(),
    canvas: [],
    markdown: new Map(),
  });
  try {
    if (!(await isRealDirectory(directory))) return unreadable();
    const manifestBytes = await fileSize(join(directory, "page.json"));
    const canvasSource = await readRegularFile(join(directory, "canvas.jsonl"));
    const validation = validateCanvasLines(
      canvasSource
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as unknown),
    );
    if (!validation.success) return unreadable();
    const canvas = validation.data.canvas;
    const recordBytes = measureCanonicalCanvasRecordBytes(canvas);
    const elements = emptyBreakdown();
    const markdown = new Map<string, string>();
    const assets = new Map<string, number>();
    for (const record of canvas) {
      const group = elementKind(record);
      const usage = elements[group];
      usage.count += 1;
      usage.bytes += recordBytes[record.id] ?? 0;
      const noteIds =
        record.kind === "markdown"
          ? [record.id]
          : record.kind === "board"
            ? boardNoteIds(record)
            : [];
      for (const noteId of noteIds) {
        const text = await readOptionalRegularFile(join(directory, "markdown", `${noteId}.md`));
        if (text === undefined) continue;
        markdown.set(noteId, text);
        usage.bytes += Buffer.byteLength(text, "utf8");
      }
      if (record.kind === "image" && !assets.has(record.asset)) {
        const size = await optionalFileSize(join(directory, record.asset));
        if (size !== undefined) {
          assets.set(record.asset, size);
          usage.bytes += size;
        }
      }
    }
    const recordTotal = Object.values(recordBytes).reduce((total, bytes) => total + bytes, 0);
    const layoutBytes = Math.max(0, Buffer.byteLength(canvasSource, "utf8") - recordTotal);
    const elementBytes = NOTEBOOK_HEALTH_ELEMENT_KINDS.reduce(
      (total, kind) => total + elements[kind].bytes,
      0,
    );
    return {
      page: {
        ...identity,
        bytes: elementBytes + manifestBytes + layoutBytes,
        elements,
        sharedImageCount: 0,
      },
      assets,
      canvas,
      markdown,
    };
  } catch {
    return unreadable();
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
  }
}

/** Missing image files, and asset files no image on the page uses. */
async function imageIssues(
  scanned: ScannedPage,
  directory: string,
  liveAssets: ReadonlySet<string> | undefined,
  now: number,
): Promise<NotebookHealthIssue[]> {
  const issues: NotebookHealthIssue[] = [];
  const referenced = new Set<string>();
  for (const record of scanned.canvas) {
    if (record.kind !== "image") continue;
    referenced.add(record.asset);
    if (!scanned.assets.has(record.asset)) {
      issues.push({ kind: "missing-image", ...issueBase(scanned.page), elementId: record.id });
    }
  }
  const orphans = (await isRealDirectory(join(directory, "assets")))
    ? await orphanAssets(directory, referenced, liveAssets, now - ORPHAN_IMAGE_GRACE_MS)
    : [];
  if (orphans.length > 0) {
    issues.push({
      kind: "orphan-images",
      ...issueBase(scanned.page),
      count: orphans.length,
      bytes: orphans.reduce((total, orphan) => total + orphan.size, 0),
    });
  }
  return issues;
}

/** Page links in Markdown and card notes that resolve to no single live page. */
function linkIssues(
  scanned: ScannedPage,
  index: ReturnType<typeof createPageLinkIndex>,
  livePageIds: ReadonlySet<string>,
): NotebookHealthIssue[] {
  const issues: NotebookHealthIssue[] = [];
  const base = issueBase(scanned.page);
  const noteOwners = new Map<string, string>();
  for (const record of scanned.canvas) {
    if (record.kind !== "board") continue;
    for (const noteId of boardNoteIds(record)) noteOwners.set(noteId, record.id);
    for (const [cardId, card] of Object.entries(record.cards)) {
      if (card.pageId === undefined || livePageIds.has(card.pageId)) continue;
      issues.push({
        kind: "broken-link",
        ...base,
        elementId: record.id,
        cardId,
        reason: "missing",
      });
    }
  }
  for (const [objectId, text] of scanned.markdown) {
    const boardId = noteOwners.get(objectId);
    for (const link of findPageLinks(text)) {
      const resolution = index.resolve(link.target);
      if (resolution.status === "resolved") continue;
      issues.push({
        kind: "broken-link",
        ...base,
        elementId: boardId ?? objectId,
        ...(boardId === undefined ? {} : { cardId: objectId }),
        target: link.target,
        reason: resolution.status,
      });
    }
  }
  return issues;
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

/** Committed operation journals left behind by an interrupted host. */
async function recoveryJournalIssues(root: string, now: number): Promise<NotebookHealthIssue[]> {
  const directory = join(root, RECOVERY_DIRECTORY);
  if (!(await isRealDirectory(join(root, ".squillpad-runtime")))) return [];
  if (!(await isRealDirectory(directory))) return [];
  const issues: NotebookHealthIssue[] = [];
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && OPERATION_DIRECTORY_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    const started = Number(name.slice(0, 13));
    if (now - started < RECOVERY_JOURNAL_GRACE_MS) continue;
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
  return issues;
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
