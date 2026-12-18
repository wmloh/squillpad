import { constants as fsConstants } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  EMPTY_TRASH_MANIFEST,
  TEMPLATES_DIRECTORY,
  TRASH_DIRECTORY,
  TRASH_MANIFEST_PATH,
  elementFitsPage,
  parseTrashManifest,
  serializeCanonicalJson,
  serializeCanvasJsonLines,
  type CanvasRecordEncoding,
  validateCanvasLines,
  validateCanvasContent,
  validateNotebookManifest,
  validatePageManifest,
  validateSectionManifest,
  validateTemplateManifest,
  type CanonicalDocumentKind,
  type CanonicalMigrationRegistry,
  type CanvasRecord,
  type CanvasContent,
  type NotebookManifest,
  type PageManifest,
  type SectionManifest,
  type TemplateManifest,
  type TrashManifest,
  type ValidationResult,
} from "@squillpad/core-model";

import {
  CanonicalStorageError,
  decodeUtf8,
  errorMessage,
  identityMismatch,
  isMissingFileError,
  isWithin,
  migrateCanonicalDocument,
  parseJsonLines,
  readUtf8,
  validated,
} from "./canonical-documents.js";
import { canonicalObservationMatches, contentDigest } from "./canonical-file-observation.js";
import {
  UUID_PATTERN,
  canvasPath,
  isImageAssetPath,
  markdownPath,
  pageDirectory,
  pageManifestPath,
  sectionManifestPath,
  templateDirectory,
  templateManifestPath,
} from "./canonical-paths.js";
import {
  CANVAS_MIGRATION_MARKER,
  completeOperation,
  isOperationCommitted,
  prepareOperation,
  syncDirectory,
  writeDurable,
  type FileDigest,
  type JournaledOperationKind,
  type OperationStepHook,
  type PlannedDirectoryMove,
  type PlannedFileChange,
  type PreparedOperation,
} from "./operation-journal.js";
import {
  canonicalMarkdown,
  markdownRecordIds,
  serializeStoredContentFiles,
  validatePageContent,
  type StoredPage,
  type StoredPageContent,
  type StoredTemplate,
  type CanonicalPageSaveOptions,
  type SavedCanvasRevision,
} from "./page-content.js";

const MAX_IMAGE_ASSET_BYTES = 25 * 1024 * 1024;
const TEMPLATE_STAGING_DIRECTORY = ".squillpad-runtime/template-staging";

/** Optional hooks used by tests and host integrations around atomic canonical writes. */
export interface FileSystemProjectStorageOptions {
  readonly canvasRecordEncoding?: CanvasRecordEncoding;
  readonly beforeAtomicWrite?: (relativePath: string, contents: string) => void | Promise<void>;
  /** Called before each staging, commit, replacement and completion step of a journaled save. */
  readonly beforeOperationStep?: OperationStepHook;
}

export interface CanvasMigrationPlan {
  /** Each change keeps its prior bytes for the backup written before migration. */
  readonly changes: readonly (PlannedFileChange & { readonly before: Uint8Array })[];
  readonly marker: PlannedFileChange;
}

/** Typed persistence contract independent of browser UI code. */
export interface ProjectStorage {
  loadNotebook(): Promise<NotebookManifest>;
  loadSection(sectionId: string): Promise<SectionManifest>;
  loadPageManifest(sectionId: string, pageId: string): Promise<PageManifest>;
  loadPage(sectionId: string, pageId: string): Promise<StoredPage>;
  loadMarkdown(sectionId: string, pageId: string, objectId: string): Promise<string>;
  loadCanvas(sectionId: string, pageId: string): Promise<readonly CanvasRecord[]>;
  loadImageAsset(sectionId: string, pageId: string, asset: string): Promise<Uint8Array>;
  saveNotebook(notebook: NotebookManifest): Promise<void>;
  saveSection(section: SectionManifest): Promise<void>;
  savePageManifest(sectionId: string, page: PageManifest): Promise<void>;
  savePage(sectionId: string, page: StoredPage): Promise<void>;
  savePageContent(sectionId: string, pageId: string, content: StoredPageContent): Promise<void>;
  saveMarkdown(
    sectionId: string,
    pageId: string,
    objectId: string,
    markdown: string,
  ): Promise<void>;
  saveCanvas(sectionId: string, pageId: string, records: readonly CanvasRecord[]): Promise<void>;
  saveImageAsset(sectionId: string, pageId: string, bytes: Uint8Array): Promise<string>;
}

/** Node filesystem implementation of canonical project persistence. */
export class FileSystemProjectStorage implements ProjectStorage {
  readonly #projectRoot: string;
  readonly #migrations: CanonicalMigrationRegistry;
  readonly #options: FileSystemProjectStorageOptions;
  readonly #unresolvedOperations: PreparedOperation[] = [];
  #operationQueue: Promise<void> = Promise.resolve();
  #realProjectRoot: string | undefined;

  constructor(
    projectRoot: string,
    migrations: CanonicalMigrationRegistry = [],
    options: FileSystemProjectStorageOptions = {},
  ) {
    if (!isAbsolute(projectRoot)) {
      throw new CanonicalStorageError("Project root must be an absolute path", projectRoot);
    }
    this.#projectRoot = resolve(projectRoot);
    this.#migrations = migrations;
    this.#options = options;
  }

  async loadNotebook(): Promise<NotebookManifest> {
    const filePath = await this.#safeExistingPath("notebook.json");
    return this.#loadJson(filePath, "notebook", validateNotebookManifest);
  }

  /** Plans the one-time upgrade from the exact bytes inspected under the project lock. */
  async planCanvasMigration(notebook: NotebookManifest): Promise<CanvasMigrationPlan | undefined> {
    const markerPath = await this.#safeWritePath(CANVAS_MIGRATION_MARKER);
    await this.#assertNoSymlinks(markerPath);
    const previousMarker = await readFile(markerPath).catch((error: unknown) => {
      if (!isMissingFileError(error)) throw error;
      return undefined;
    });
    const marker = serializeCanonicalJson({ version: 1, projectId: notebook.projectId });
    if (previousMarker?.toString("utf8") === marker) return undefined;

    const paths: string[] = [];
    for (const sectionId of notebook.sectionIds) {
      for (const pageId of (await this.loadSection(sectionId)).pageIds) {
        paths.push(canvasPath(sectionId, pageId));
      }
    }
    for (const id of await this.listTemplateIds())
      paths.push(`${templateDirectory(id)}/canvas.jsonl`);
    for (const item of (await this.loadTrashManifest()).items) {
      if (item.kind === "page") paths.push(`${TRASH_DIRECTORY}/pages/${item.id}/canvas.jsonl`);
      else {
        for (const pageId of (await this.loadTrashedSection(item.id)).pageIds) {
          paths.push(`${TRASH_DIRECTORY}/sections/${item.id}/pages/${pageId}/canvas.jsonl`);
        }
      }
    }
    const changes: CanvasMigrationPlan["changes"][number][] = [];
    for (const path of paths) {
      const file = await this.#safeExistingPath(path);
      const before = await readFile(file);
      const lines = parseJsonLines(decodeUtf8(before), file);
      const { canvas, layers } = validated(file, validateCanvasLines(lines));
      const storedRecords = lines.slice(lines.length - canvas.length);
      const needsMigration = canvas.some((record, i) => {
        if (record.kind !== "markdown" && record.kind !== "ink") return false;
        if (Object.hasOwn(storedRecords[i] as object, "v")) return false;
        return (
          serializeCanvasJsonLines([record], undefined, "compact") !==
          serializeCanvasJsonLines([record])
        );
      });
      if (needsMigration) {
        changes.push({ path, before, after: serializeCanvasJsonLines(canvas, layers, "compact") });
      }
    }
    return {
      changes,
      marker: { path: CANVAS_MIGRATION_MARKER, before: previousMarker, after: marker },
    };
  }

  /** Backs up changed canvases and applies the staged migration before returning the session. */
  async applyCanvasMigration(plan: CanvasMigrationPlan): Promise<string | undefined> {
    const root = await this.#getRealProjectRoot();
    let backup: string | undefined;
    if (plan.changes.length > 0) {
      backup = await mkdtemp(`${root}.canvas-backup-`);
      const directories = new Set([backup, dirname(backup)]);
      for (const { path, before } of plan.changes) {
        const target = join(backup, path);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await writeDurable(target, before);
        for (let dir = dirname(target); dir !== backup; dir = dirname(dir)) directories.add(dir);
      }
      for (const directory of directories) await syncDirectory(directory);
    }
    const prepared = await prepareOperation(
      root,
      "canvas-migration",
      [...plan.changes, plan.marker],
      undefined,
      {
        beforeStep: this.#options.beforeOperationStep,
      },
    );
    await completeOperation(root, prepared, {
      mode: "live",
      beforeStep: this.#options.beforeOperationStep,
    });
    const marker = await readUtf8(await this.#safeExistingPath(CANVAS_MIGRATION_MARKER));
    if (marker !== plan.marker.after)
      throw new CanonicalStorageError("Notebook changed during migration", root);
    return backup;
  }

  async loadSection(sectionId: string): Promise<SectionManifest> {
    assertStableId(sectionId, "section ID");
    const filePath = await this.#safeExistingPath(sectionManifestPath(sectionId));
    const section = await this.#loadJson(filePath, "section", validateSectionManifest);
    if (section.id !== sectionId) throw identityMismatch(filePath, sectionId, section.id);
    return section;
  }

  async loadPage(sectionId: string, pageId: string): Promise<StoredPage> {
    const manifest = await this.loadPageManifest(sectionId, pageId);
    const content = await this.#loadCanvasContent(sectionId, pageId);
    const { canvas } = content;
    assertPageBounds(sectionId, pageId, canvas, manifest.canvasSize);
    const markdownEntries: readonly (readonly [string, string])[] = await Promise.all(
      markdownRecordIds(canvas).map(async (objectId) => {
        const source = await this.loadMarkdown(sectionId, pageId, objectId);
        return [objectId, source] as const;
      }),
    );
    const markdown: Record<string, string> = {};
    for (const [objectId, source] of markdownEntries) markdown[objectId] = source;
    return { manifest, ...content, markdown };
  }

  async loadPageManifest(sectionId: string, pageId: string): Promise<PageManifest> {
    validateHierarchyIds(sectionId, pageId);
    const filePath = await this.#safeExistingPath(pageManifestPath(sectionId, pageId));
    const page = await this.#loadJson(filePath, "page", validatePageManifest);
    if (page.id !== pageId) throw identityMismatch(filePath, pageId, page.id);
    return page;
  }

  async loadMarkdown(sectionId: string, pageId: string, objectId: string): Promise<string> {
    validateHierarchyIds(sectionId, pageId);
    assertStableId(objectId, "Markdown object ID");
    const filePath = await this.#safeExistingPath(markdownPath(sectionId, pageId, objectId));
    return readUtf8(filePath);
  }

  async loadCanvas(sectionId: string, pageId: string): Promise<readonly CanvasRecord[]> {
    return (await this.#loadCanvasContent(sectionId, pageId)).canvas;
  }
  async #loadCanvasContent(sectionId: string, pageId: string) {
    validateHierarchyIds(sectionId, pageId);
    const filePath = await this.#safeExistingPath(canvasPath(sectionId, pageId));
    const source = await readUtf8(filePath);
    const records = parseJsonLines(source, filePath);
    return validated(filePath, validateCanvasLines(records));
  }

  async loadImageAsset(sectionId: string, pageId: string, asset: string): Promise<Uint8Array> {
    validateHierarchyIds(sectionId, pageId);
    return this.#loadVerifiedAsset(pageAssetPath(sectionId, pageId, asset), asset);
  }

  /** Reads an image asset and checks its size, raster type and content hash against its name. */
  async #loadVerifiedAsset(relativePath: string, asset: string): Promise<Uint8Array> {
    const bytes = new Uint8Array(await readFile(await this.#safeExistingPath(relativePath)));
    assertImageAssetSize(bytes, asset);
    const extension = rasterExtension(bytes);
    const storedExtension = asset.slice(asset.lastIndexOf(".") + 1);
    if (storedExtension !== extension && !(storedExtension === "jpeg" && extension === "jpg")) {
      throw new CanonicalStorageError("Image asset extension does not match its bytes", asset);
    }
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (!asset.startsWith(`assets/${digest}.`)) {
      throw new CanonicalStorageError("Image asset bytes do not match their content hash", asset);
    }
    return bytes;
  }

  async saveNotebook(notebook: NotebookManifest): Promise<void> {
    const valid = validated("notebook.json", validateNotebookManifest(notebook));
    await this.#atomicWrite("notebook.json", serializeCanonicalJson(valid));
  }

  async saveSection(section: SectionManifest): Promise<void> {
    const valid = validated("section.json", validateSectionManifest(section));
    await this.#atomicWrite(sectionManifestPath(valid.id), serializeCanonicalJson(valid));
  }

  async savePageManifest(sectionId: string, page: PageManifest): Promise<void> {
    assertStableId(sectionId, "section ID");
    const valid = validated("page.json", validatePageManifest(page));
    await this.#atomicWrite(pageManifestPath(sectionId, valid.id), serializeCanonicalJson(valid));
  }

  async savePage(sectionId: string, page: StoredPage): Promise<void> {
    assertStableId(sectionId, "section ID");
    const manifest = validated("page.json", validatePageManifest(page.manifest));
    const content = validatedPageContent(sectionId, manifest.id, page);
    assertPageBounds(sectionId, manifest.id, content.canvas, manifest.canvasSize);
    await this.#savePageRevision(sectionId, manifest.id, manifest, content);
  }

  async savePageContent(
    sectionId: string,
    pageId: string,
    content: StoredPageContent,
  ): Promise<void> {
    validateHierarchyIds(sectionId, pageId);
    const valid = validatedPageContent(sectionId, pageId, content);
    assertPageBounds(sectionId, pageId, valid.canvas, await this.#loadPageSize(sectionId, pageId));
    await this.#savePageRevision(sectionId, pageId, undefined, valid);
  }

  /** Saves an immutable live revision using the manifest already read by the hierarchy. */
  async saveLivePageContent(
    sectionId: string,
    page: PageManifest,
    content: StoredPageContent,
    options: CanonicalPageSaveOptions,
  ): Promise<SavedCanvasRevision> {
    validateHierarchyIds(sectionId, page.id);
    const valid = validatedPageContent(sectionId, page.id, content);
    assertPageBounds(sectionId, page.id, valid.canvas, page.canvasSize);
    return this.#savePageRevision(sectionId, page.id, undefined, content, options);
  }

  /**
   * Moves a page directory and replaces both section manifests as one recoverable operation.
   * The supplied manifests are the post-move source and target sections.
   */
  async movePage(source: SectionManifest, target: SectionManifest, pageId: string): Promise<void> {
    const sourceSection = validated("section.json", validateSectionManifest(source));
    const targetSection = validated("section.json", validateSectionManifest(target));
    validateHierarchyIds(sourceSection.id, pageId);
    if (
      sourceSection.id === targetSection.id ||
      sourceSection.pageIds.includes(pageId) ||
      !targetSection.pageIds.includes(pageId)
    ) {
      throw new CanonicalStorageError(
        "A page move must remove the page from its source section and add it to a different target",
        pageDirectory(sourceSection.id, pageId),
      );
    }
    await this.#journaled(async () => {
      const from = pageDirectory(sourceSection.id, pageId);
      const to = pageDirectory(targetSection.id, pageId);
      await this.#assertRealDirectory(from);
      await this.#assertRealDirectory(`sections/${targetSection.id}`);
      const targetPath = await this.#safeWritePath(to);
      await this.#assertNoSymlinks(targetPath);
      try {
        await lstat(targetPath);
        throw new CanonicalStorageError(
          "The page already exists in the target section",
          targetPath,
        );
      } catch (error) {
        if (!isMissingFileError(error)) throw error;
      }
      await this.#replaceFiles(
        "page-move",
        [
          {
            path: sectionManifestPath(sourceSection.id),
            contents: serializeCanonicalJson(sourceSection),
          },
          {
            path: sectionManifestPath(targetSection.id),
            contents: serializeCanonicalJson(targetSection),
          },
        ],
        { from, to },
      );
    });
  }

  /** Reads the recycle bin manifest; a project without one has an empty bin. */
  async loadTrashManifest(): Promise<TrashManifest> {
    const filePath = await this.#safeWritePath(TRASH_MANIFEST_PATH);
    await this.#assertNoSymlinks(filePath);
    let source: string;
    try {
      source = decodeUtf8(await readFile(filePath));
    } catch (error) {
      if (isMissingFileError(error)) return EMPTY_TRASH_MANIFEST;
      throw new CanonicalStorageError(
        `Unable to read ${filePath}: ${errorMessage(error)}`,
        filePath,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch (error) {
      throw new CanonicalStorageError(
        `Malformed JSON in ${filePath}: ${errorMessage(error)}`,
        filePath,
      );
    }
    const manifest = parseTrashManifest(parsed);
    if (manifest === undefined) {
      throw new CanonicalStorageError("The recycle bin manifest is invalid", filePath);
    }
    return manifest;
  }

  /** Reads the manifest of a whole section kept in the recycle bin. */
  async loadTrashedSection(sectionId: string): Promise<SectionManifest> {
    assertStableId(sectionId, "section ID");
    const filePath = await this.#safeExistingPath(
      `${trashedSectionDirectory(sectionId)}/section.json`,
    );
    const section = await this.#loadJson(filePath, "section", validateSectionManifest);
    if (section.id !== sectionId) throw identityMismatch(filePath, sectionId, section.id);
    return section;
  }

  /**
   * Moves a page or section directory into or out of the recycle bin and replaces the affected
   * manifests as one recoverable operation. The journal accepts only matching bin locations.
   */
  async moveTrashDirectory(
    operation: "trash-move" | "trash-restore",
    move: PlannedDirectoryMove,
    changes: readonly { readonly path: string; readonly contents: string | undefined }[],
  ): Promise<void> {
    await this.#journaled(async () => {
      await this.#assertRealDirectory(move.from);
      const targetPath = await this.#safeWritePath(move.to);
      await this.#assertNoSymlinks(targetPath);
      try {
        await lstat(targetPath);
        throw new CanonicalStorageError("The destination directory already exists", targetPath);
      } catch (error) {
        if (!isMissingFileError(error)) throw error;
      }
      await this.#replaceFiles(operation, changes, move);
    });
  }

  /** Permanently removes one page or section directory from the recycle bin, if present. */
  async removeTrashDirectory(relativePath: string): Promise<void> {
    if (!/^trash\/(?:pages|sections)\/[^/]+$/.test(relativePath)) {
      throw new CanonicalStorageError("Only recycle bin items can be removed", relativePath);
    }
    assertStableId(relativePath.slice(relativePath.lastIndexOf("/") + 1), "recycle bin item ID");
    await this.#journaled(async () => {
      const directory = await this.#safeWritePath(relativePath);
      await this.#assertNoSymlinks(directory);
      try {
        if (!(await lstat(directory)).isDirectory()) {
          throw new CanonicalStorageError("Recycle bin item must be a real directory", directory);
        }
      } catch (error) {
        if (isMissingFileError(error)) return;
        throw error;
      }
      await rm(directory, { recursive: true });
    });
  }

  /** Replaces the recycle bin manifest atomically. */
  async saveTrashManifest(manifest: TrashManifest): Promise<void> {
    if (parseTrashManifest(manifest) === undefined) {
      throw new CanonicalStorageError("The recycle bin manifest is invalid", TRASH_MANIFEST_PATH);
    }
    await this.#journaled(() =>
      this.#atomicWrite(TRASH_MANIFEST_PATH, serializeCanonicalJson(manifest)),
    );
  }

  /** Completes any journaled operation left unfinished by an earlier failed replacement. */
  resolveInterruptedOperations(): Promise<void> {
    return this.#journaled(() => Promise.resolve());
  }

  async saveMarkdown(
    sectionId: string,
    pageId: string,
    objectId: string,
    markdown: string,
  ): Promise<void> {
    validateHierarchyIds(sectionId, pageId);
    assertStableId(objectId, "Markdown object ID");
    await this.#atomicWrite(markdownPath(sectionId, pageId, objectId), canonicalMarkdown(markdown));
  }

  async saveCanvas(
    sectionId: string,
    pageId: string,
    records: readonly CanvasRecord[],
  ): Promise<void> {
    validateHierarchyIds(sectionId, pageId);
    const previous = await this.#loadOptionalCanvas(sectionId, pageId);
    const valid = validated("canvas.jsonl", validateCanvasContent(records, previous?.layers));
    assertPageBounds(sectionId, pageId, valid.canvas, await this.#loadPageSize(sectionId, pageId));
    await this.#atomicWrite(
      canvasPath(sectionId, pageId),
      serializeCanvasJsonLines(valid.canvas, valid.layers, this.#options.canvasRecordEncoding),
    );
  }

  async #loadPageSize(sectionId: string, pageId: string): Promise<PageManifest["canvasSize"]> {
    try {
      return (await this.loadPageManifest(sectionId, pageId)).canvasSize;
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
      return undefined;
    }
  }

  async saveImageAsset(sectionId: string, pageId: string, bytes: Uint8Array): Promise<string> {
    validateHierarchyIds(sectionId, pageId);
    assertImageAssetSize(bytes, "assets");
    const extension = rasterExtension(bytes);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const asset = `assets/${digest}.${extension}`;
    await this.#writeFileAtomically(pageAssetPath(sectionId, pageId, asset), bytes);
    return asset;
  }

  /** Lists the IDs of template directories, ignoring anything else under `templates/`. */
  async listTemplateIds(): Promise<readonly string[]> {
    const directory = await this.#safeWritePath(TEMPLATES_DIRECTORY);
    await this.#assertNoSymlinks(directory);
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory() && UUID_PATTERN.test(entry.name))
        .map((entry) => entry.name)
        .sort();
    } catch (error) {
      if (isMissingFileError(error)) return [];
      throw error;
    }
  }

  async loadTemplate(templateId: string): Promise<StoredTemplate> {
    assertStableId(templateId, "template ID");
    const directory = templateDirectory(templateId);
    const manifestPath = await this.#safeExistingPath(templateManifestPath(templateId));
    // Templates have their own schema version, so canonical migrations do not apply.
    const manifest = validated(
      manifestPath,
      validateTemplateManifest(parseJsonDocument(await readUtf8(manifestPath), manifestPath)),
    );
    if (manifest.id !== templateId) throw identityMismatch(manifestPath, templateId, manifest.id);
    const canvasFile = await this.#safeExistingPath(`${directory}/canvas.jsonl`);
    const content = validated(
      canvasFile,
      validateCanvasLines(parseJsonLines(await readUtf8(canvasFile), canvasFile)),
    );
    const markdown: Record<string, string> = {};
    for (const objectId of markdownRecordIds(content.canvas)) {
      markdown[objectId] = await readUtf8(
        await this.#safeExistingPath(`${directory}/markdown/${objectId}.md`),
      );
    }
    return { manifest, ...content, markdown };
  }

  async loadTemplateAsset(templateId: string, asset: string): Promise<Uint8Array> {
    assertStableId(templateId, "template ID");
    if (!isImageAssetPath(asset)) {
      throw new CanonicalStorageError("Image asset path must be content-addressed", asset);
    }
    return this.#loadVerifiedAsset(`${templateDirectory(templateId)}/${asset}`, asset);
  }

  /**
   * Writes a whole template, creating or replacing it. Files are staged under the runtime
   * directory and the finished directory is renamed into place, so readers never see a template
   * that mixes old and new files.
   */
  async saveTemplate(
    template: StoredTemplate,
    assets: ReadonlyMap<string, Uint8Array>,
  ): Promise<void> {
    const manifest = validated("template.json", validateTemplateManifest(template.manifest));
    const content = validatePageContent(template);
    if (!content.success) {
      throw new CanonicalStorageError(content.message, "template", content.issues);
    }
    for (const record of content.data.canvas) {
      if (record.kind === "image" && !assets.has(record.asset)) {
        throw new CanonicalStorageError("Template image asset is missing", record.asset);
      }
    }
    const staging = `${TEMPLATE_STAGING_DIRECTORY}/${randomUUID()}`;
    const target = templateDirectory(manifest.id);
    try {
      for (const [path, contents] of serializeStoredContentFiles(
        content.data,
        this.#options.canvasRecordEncoding,
      )) {
        await this.#atomicWrite(`${staging}/${path}`, contents);
      }
      for (const [asset, bytes] of assets) {
        if (!isImageAssetPath(asset)) {
          throw new CanonicalStorageError("Image asset path must be content-addressed", asset);
        }
        assertImageAssetSize(bytes, asset);
        const digest = createHash("sha256").update(bytes).digest("hex");
        if (asset !== `assets/${digest}.${rasterExtension(bytes)}`) {
          throw new CanonicalStorageError("Image asset bytes do not match their name", asset);
        }
        await this.#writeFileAtomically(`${staging}/${asset}`, bytes);
      }
      await this.#atomicWrite(`${staging}/template.json`, serializeCanonicalJson(manifest));
      const stagingPath = await this.#safeWritePath(staging);
      const targetPath = await this.#safeWritePath(target);
      await this.#assertNoSymlinks(targetPath);
      await mkdir(dirname(targetPath), { recursive: true });
      const replaced = await this.#safeWritePath(`${TEMPLATE_STAGING_DIRECTORY}/${randomUUID()}`);
      let previous = false;
      try {
        await rename(targetPath, replaced);
        previous = true;
      } catch (error) {
        if (!isMissingFileError(error)) throw error;
      }
      try {
        await rename(stagingPath, targetPath);
      } catch (error) {
        if (previous) await rename(replaced, targetPath).catch(() => undefined);
        throw error;
      }
      if (previous) await rm(replaced, { recursive: true, force: true });
    } finally {
      await rm(await this.#safeWritePath(staging), { recursive: true, force: true });
    }
  }

  /** Rewrites only a template's manifest, for a rename. */
  async saveTemplateManifest(manifest: TemplateManifest): Promise<void> {
    const valid = validated("template.json", validateTemplateManifest(manifest));
    await this.#safeExistingPath(templateManifestPath(valid.id));
    await this.#atomicWrite(templateManifestPath(valid.id), serializeCanonicalJson(valid));
  }

  async removeTemplate(templateId: string): Promise<void> {
    assertStableId(templateId, "template ID");
    await this.#assertRealDirectory(templateDirectory(templateId));
    await rm(await this.#safeWritePath(templateDirectory(templateId)), { recursive: true });
  }

  async #savePageRevision(
    sectionId: string,
    pageId: string,
    manifest: PageManifest | undefined,
    content: StoredPageContent,
    options?: CanonicalPageSaveOptions,
  ): Promise<SavedCanvasRevision> {
    return this.#journaled(async () => {
      const path = canvasPath(sectionId, pageId);
      const canvasFile = await this.#safeWritePath(path);
      await this.#assertNoSymlinks(canvasFile);
      const previous = options?.previousCanvas;
      let before = await this.#readOptionalFile(canvasFile, path, options);
      let previousIds: readonly string[] = [];
      if (
        before !== undefined &&
        previous !== undefined &&
        fileDigest(before) === previous.digest
      ) {
        previousIds = previous.sourceIds;
      } else if (before !== undefined) {
        // A verified digest without a matching saved revision still needs the file's source IDs.
        if (!Buffer.isBuffer(before)) before = await this.#readOptionalBytes(canvasFile);
        if (before !== undefined) {
          const source = decodeUtf8(before);
          previousIds = markdownRecordIds(
            validated(canvasFile, validateCanvasLines(parseJsonLines(source, canvasFile))).canvas,
          );
        }
      }
      const sourceIds = Object.keys(content.markdown).sort();
      const retained = new Set(sourceIds);
      const encoding = this.#options.canvasRecordEncoding ?? "legacy";
      const reused =
        previous?.encoding === encoding &&
        previous.canvas === content.canvas &&
        previous.layers === content.layers;
      const contents = reused
        ? previous.contents
        : serializeCanvasJsonLines(
            content.canvas,
            content.layers,
            encoding,
            options?.serializeRecord,
          );
      const digest = reused ? previous.digest : contentDigest(contents);
      const changes: {
        readonly path: string;
        readonly contents: string | undefined;
        readonly digest?: string;
      }[] = [];
      if (manifest !== undefined) {
        changes.push({
          path: pageManifestPath(sectionId, pageId),
          contents: serializeCanonicalJson(manifest),
        });
      }
      for (const id of sourceIds) {
        changes.push({
          path: markdownPath(sectionId, pageId, id),
          contents: canonicalMarkdown(content.markdown[id]!),
        });
      }
      changes.push({ path, contents, digest });
      // Retires the files of removed Markdown blocks and of removed cards or card notes.
      for (const objectId of previousIds) {
        if (!retained.has(objectId)) {
          changes.push({ path: markdownPath(sectionId, pageId, objectId), contents: undefined });
        }
      }
      await this.#replaceFiles("page-save", changes, undefined, {
        canvas: { path, before },
        options,
      });
      return {
        encoding,
        contents,
        digest,
        sourceIds,
        canvas: content.canvas,
        layers: content.layers,
      };
    });
  }

  /** Reads a file's bytes, or only its digest when a still-valid observation provides one. */
  async #readOptionalFile(
    filePath: string,
    path: string,
    options?: CanonicalPageSaveOptions,
  ): Promise<Buffer | FileDigest | undefined> {
    const observed = options?.observedFile(path);
    if (observed === undefined) return this.#readOptionalBytes(filePath);
    try {
      if (await canonicalObservationMatches(filePath, observed)) return { sha256: observed.digest };
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
      return undefined;
    }
    return this.#readOptionalBytes(filePath);
  }

  async #readOptionalBytes(filePath: string) {
    try {
      return await readFile(filePath);
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
      return undefined;
    }
  }

  /**
   * Replaces related canonical files as one journaled revision, retiring removed files last.
   * A lone file write keeps the cheaper single-file atomic replacement.
   */
  async #replaceFiles(
    operation: JournaledOperationKind,
    changes: readonly {
      readonly path: string;
      readonly contents: string | undefined;
      readonly digest?: string;
    }[],
    move?: PlannedDirectoryMove,
    page?: {
      readonly canvas: { readonly path: string; readonly before: Buffer | FileDigest | undefined };
      readonly options: CanonicalPageSaveOptions | undefined;
    },
  ): Promise<void> {
    const planned: PlannedFileChange[] = [];
    for (const change of changes) {
      let before = page?.canvas.before;
      if (change.path !== page?.canvas.path) {
        const filePath = await this.#safeWritePath(change.path);
        await this.#assertNoSymlinks(filePath);
        before = await this.#readOptionalFile(filePath, change.path, page?.options);
      }
      const afterDigest =
        change.contents === undefined
          ? undefined
          : (change.digest ?? contentDigest(change.contents));
      const unchanged =
        before === undefined
          ? change.contents === undefined
          : afterDigest !== undefined && fileDigest(before) === afterDigest;
      if (!unchanged) {
        planned.push({
          path: change.path,
          before,
          after: change.contents,
          ...(afterDigest === undefined ? {} : { afterDigest }),
        });
      }
    }
    page?.options?.onPlan(planned);
    if (move === undefined && planned.length === 0) return;
    const only = planned[0];
    if (move === undefined && planned.length === 1 && only?.after !== undefined) {
      const { after } = only;
      await this.#writeFileAtomically(
        only.path,
        Buffer.from(after, "utf8"),
        () => this.#options.beforeAtomicWrite?.(only.path, after),
        async (filePath) => {
          const current = await this.#readOptionalBytes(filePath);
          if (
            current === undefined
              ? only.before !== undefined
              : only.before === undefined || !matchesFile(only.before, current)
          ) {
            throw new CanonicalStorageError("Canonical file changed during save", filePath);
          }
        },
      );
      return;
    }

    const root = await this.#getRealProjectRoot();
    const beforeStep = this.#options.beforeOperationStep;
    const prepared = await prepareOperation(root, operation, planned, move, {
      beforeStage: async (change) => {
        if (change.after !== undefined) {
          await this.#options.beforeAtomicWrite?.(change.path, change.after);
        }
      },
      beforeStep,
    });
    try {
      if (!(await completeOperation(root, prepared, { mode: "live", beforeStep }))) {
        throw new CanonicalStorageError("Canonical files changed during save", root);
      }
    } catch (error) {
      if (await isOperationCommitted(prepared).catch(() => true)) {
        this.#unresolvedOperations.push(prepared);
      }
      throw error;
    }
  }

  /** Serializes journaled operations and finishes earlier failed ones before starting another. */
  #journaled<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#operationQueue.then(async () => {
      const root = await this.#getRealProjectRoot();
      while (this.#unresolvedOperations.length > 0) {
        await completeOperation(root, this.#unresolvedOperations[0] as PreparedOperation, {
          mode: "live",
          beforeStep: this.#options.beforeOperationStep,
        });
        this.#unresolvedOperations.shift();
      }
      return operation();
    });
    this.#operationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #assertRealDirectory(relativePath: string): Promise<void> {
    const directory = await this.#safeWritePath(relativePath);
    await this.#assertNoSymlinks(directory);
    const status = await lstat(directory);
    if (!status.isDirectory()) {
      throw new CanonicalStorageError("Canonical path must be a real directory", directory);
    }
  }

  async #loadJson<T>(
    filePath: string,
    documentKind: CanonicalDocumentKind,
    validator: (value: unknown) => ValidationResult<T>,
  ): Promise<T> {
    const source = await readUtf8(filePath);
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch (error) {
      throw new CanonicalStorageError(
        `Malformed JSON in ${filePath}: ${errorMessage(error)}`,
        filePath,
      );
    }
    const migrated = migrateCanonicalDocument(documentKind, parsed, this.#migrations);
    return validated(filePath, validator(migrated));
  }

  /** Atomically replaces one canonical text file, notifying the write hook first. */
  #atomicWrite(relativePath: string, contents: string): Promise<void> {
    return this.#writeFileAtomically(relativePath, Buffer.from(contents, "utf8"), () =>
      this.#options.beforeAtomicWrite?.(relativePath, contents),
    );
  }

  /** Writes a synced temporary file and renames it over the target unless it is unchanged. */
  async #writeFileAtomically(
    relativePath: string,
    contents: Uint8Array,
    beforeWrite?: () => void | Promise<void>,
    beforeReplace?: (filePath: string) => Promise<void>,
  ): Promise<void> {
    const filePath = await this.#safeWritePath(relativePath);
    await this.#assertNoSymlinks(filePath);
    if (beforeReplace === undefined) {
      const existing = await this.#readOptionalBytes(filePath);
      if (existing?.equals(contents)) return;
    }
    await beforeWrite?.();
    await mkdir(dirname(filePath), { recursive: true });
    await this.#assertNoSymlinks(dirname(filePath));
    const temporaryPath = resolve(
      dirname(filePath),
      `.${basename(filePath)}.${process.pid}.${Date.now()}.${Math.random()
        .toString(16)
        .slice(2)}.tmp`,
    );
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(
        temporaryPath,
        fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
        0o600,
      );
      await handle.writeFile(contents);
      await handle.sync();
      await handle.close();
      handle = undefined;
      if (beforeReplace !== undefined) {
        await this.#assertNoSymlinks(filePath);
        await beforeReplace(filePath);
      }
      await rename(temporaryPath, filePath);
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }

  async #loadOptionalCanvas(sectionId: string, pageId: string): Promise<CanvasContent | undefined> {
    const filePath = await this.#safeWritePath(canvasPath(sectionId, pageId));
    await this.#assertNoSymlinks(filePath);
    let source: string;
    try {
      source = decodeUtf8(await readFile(filePath));
    } catch (error) {
      if (isMissingFileError(error)) return undefined;
      throw new CanonicalStorageError(
        `Unable to read ${filePath}: ${errorMessage(error)}`,
        filePath,
      );
    }
    return validated(filePath, validateCanvasLines(parseJsonLines(source, filePath)));
  }

  async #safeExistingPath(relativePath: string): Promise<string> {
    const candidate = await this.#safeWritePath(relativePath);
    await this.#assertNoSymlinks(candidate);
    const candidateRealPath = await realpath(candidate);
    const root = await this.#getRealProjectRoot();
    if (!isWithin(root, candidateRealPath)) {
      throw new CanonicalStorageError("Path resolves outside the project directory", candidate);
    }
    return candidate;
  }

  async #safeWritePath(relativePath: string): Promise<string> {
    if (isAbsolute(relativePath)) {
      throw new CanonicalStorageError("Canonical paths must be relative", relativePath);
    }
    const lexicalCandidate = resolve(this.#projectRoot, relativePath);
    if (!isWithin(this.#projectRoot, lexicalCandidate)) {
      throw new CanonicalStorageError("Path escapes the project directory", lexicalCandidate);
    }
    const root = await this.#getRealProjectRoot();
    return resolve(root, relativePath);
  }

  async #getRealProjectRoot(): Promise<string> {
    this.#realProjectRoot ??= await realpath(this.#projectRoot);
    return this.#realProjectRoot;
  }

  async #assertNoSymlinks(candidate: string): Promise<void> {
    const root = await this.#getRealProjectRoot();
    const relativePath = relative(root, candidate);
    if (relativePath === "" || relativePath.startsWith(`..${sep}`) || relativePath === "..") return;
    let current = root;
    for (const segment of relativePath.split(sep)) {
      current = resolve(current, segment);
      try {
        const status = await lstat(current);
        if (status.isSymbolicLink()) {
          throw new CanonicalStorageError(
            "Symbolic links are not allowed in canonical paths",
            current,
          );
        }
        if (!status.isDirectory() && (!status.isFile() || status.nlink !== 1)) {
          throw new CanonicalStorageError(
            "Canonical paths must be regular files without hard links",
            current,
          );
        }
      } catch (error) {
        if (isMissingFileError(error)) return;
        throw error;
      }
    }
  }
}

function parseJsonDocument(source: string, filePath: string): unknown {
  try {
    return JSON.parse(source) as unknown;
  } catch (error) {
    throw new CanonicalStorageError(
      `Malformed JSON in ${filePath}: ${errorMessage(error)}`,
      filePath,
    );
  }
}

function trashedSectionDirectory(sectionId: string): string {
  return `trash/sections/${sectionId}`;
}

function pageAssetPath(sectionId: string, pageId: string, asset: string): string {
  if (!isImageAssetPath(asset)) {
    throw new CanonicalStorageError(
      "Image asset path must be content-addressed and page-local",
      asset,
    );
  }
  return `${pageDirectory(sectionId, pageId)}/${asset}`;
}

function assertImageAssetSize(bytes: Uint8Array, filePath: string): void {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_ASSET_BYTES) {
    throw new CanonicalStorageError("Image assets must be between 1 byte and 25 MiB", filePath);
  }
}

function rasterExtension(bytes: Uint8Array): "png" | "jpg" | "gif" | "webp" {
  if (
    bytes.length >= 8 &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)
  )
    return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "jpg";
  const ascii = (start: number, length: number) =>
    String.fromCharCode(...bytes.slice(start, start + length));
  if (bytes.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "gif";
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "webp";
  throw new CanonicalStorageError(
    "Image asset bytes are not a supported PNG, JPEG, GIF, or WebP raster",
    "assets",
  );
}

function validateHierarchyIds(sectionId: string, pageId: string): void {
  assertStableId(sectionId, "section ID");
  assertStableId(pageId, "page ID");
}

function assertStableId(value: string, label: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new CanonicalStorageError(`${label} must be a lowercase RFC 4122 UUID`, value);
  }
}

/** Applies the shared page-content rules with storage's error type and file attribution. */
/** The SHA-256 digest of prior bytes, or of a file whose observation is still valid. */
function fileDigest(file: Buffer | Uint8Array | FileDigest): string {
  return file instanceof Uint8Array ? contentDigest(file) : file.sha256;
}

function matchesFile(expected: Uint8Array | FileDigest, current: Buffer): boolean {
  return expected instanceof Uint8Array
    ? current.equals(expected)
    : contentDigest(current) === expected.sha256;
}

function validatedPageContent(
  sectionId: string,
  pageId: string,
  content: StoredPageContent,
): StoredPageContent {
  const result = validatePageContent(content);
  if (result.success) return result.data;
  if (result.field === "canvas") {
    throw new CanonicalStorageError(
      "Canonical validation failed for canvas.jsonl",
      "canvas.jsonl",
      result.issues,
    );
  }
  throw new CanonicalStorageError(result.message, pageManifestPath(sectionId, pageId));
}

function assertPageBounds(
  sectionId: string,
  pageId: string,
  records: readonly CanvasRecord[],
  size: PageManifest["canvasSize"],
): void {
  if (size !== undefined && records.some((element) => !elementFitsPage(element, size))) {
    throw new CanonicalStorageError(
      "Canvas objects must fit inside the page",
      canvasPath(sectionId, pageId),
    );
  }
}
