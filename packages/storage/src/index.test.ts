import { randomUUID } from "node:crypto";
import {
  access,
  chmod,
  cp,
  link,
  mkdir,
  readFile,
  readdir,
  rename,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { execFile as execFileCallback } from "node:child_process";
import { hostname } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";

import {
  CANONICAL_SCHEMA_VERSION,
  AUTOSAVE_INTERVAL_SECONDS_METADATA_KEY,
  DEFAULT_PROFILE_SETTINGS,
  LAN_HOSTING_ENABLED_METADATA_KEY,
  LAN_SHARING_DEFAULT_METADATA_KEY,
  LASER_POINTER_SETTINGS_METADATA_KEY,
  MARKDOWN_BOX_APPEARANCE_METADATA_KEY,
  MARKDOWN_COLOR_KEYS,
  MARKDOWN_COLOR_STYLES_METADATA_KEY,
  PASSWORDS_REQUIRED_METADATA_KEY,
  SECTION_COLOR_METADATA_KEY,
  ARCHIVED_METADATA_KEY,
  NOTEBOOK_ICON_METADATA_KEY,
  SYNCHRONIZED_INK_COLORS_METADATA_KEY,
  readPageKey,
  serializeCanonicalJson,
  DEFAULT_LAYER,
  serializeCanvasJsonLines,
  addBoardCard,
  createBoardRecord,
  deleteBoardCard,
  orderedBoardColumns,
  setBoardCardDetail,
  type CanvasRecord,
  type CanvasRecordEncoding,
  type NotebookHierarchy,
  type NotebookManifest,
  type SectionManifest,
} from "@squillpad/core-model";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  canonicalMarkdown,
  CanonicalStorageError,
  cleanupOrphanImageAssets,
  cleanupRuntimeCache,
  FileSystemProjectStorage,
  migrateCanonicalDocument,
  ProjectHierarchyService,
  ProjectLifecycleError,
  createProject,
  openProject,
  inspectProjectStorage,
  contentDigest,
  observeCanonicalFile,
  type CanonicalFileObservation,
  type OperationStep,
  type SavedCanvasRevision,
  type StoredPage,
} from "./index.js";
import { OBSERVATION_SETTLE_MS } from "./canonical-file-observation.js";
import { RECOVERY_DIRECTORY, recoverInterruptedOperations } from "./operation-journal.js";
import {
  removeTemporaryDirectories,
  temporaryDirectory,
  temporaryProjectRoot,
} from "./test-support.js";

const PROJECT_ID = "018f1f2e-7c8a-7b1c-8d2e-3f4a5b6c7d8e";
const SECTION_ID = "123e4567-e89b-42d3-a456-426614174000";
const PAGE_ID = "223e4567-e89b-42d3-a456-426614174001";
const MARKDOWN_ID = "323e4567-e89b-42d3-a456-426614174002";
const SHAPE_ID = "523e4567-e89b-42d3-a456-426614174004";
const IMAGE_ID = "623e4567-e89b-42d3-a456-426614174005";

const notebook: NotebookManifest = {
  schemaVersion: CANONICAL_SCHEMA_VERSION,
  projectId: PROJECT_ID,
  title: "Persistence test",
  sectionIds: [SECTION_ID],
  settings: { defaultZoom: 1, metadata: { future: { retained: true } } },
};

const section: SectionManifest = {
  schemaVersion: CANONICAL_SCHEMA_VERSION,
  id: SECTION_ID,
  title: "Section",
  pageIds: [PAGE_ID],
  metadata: {},
};

const markdownColors = Object.fromEntries(
  MARKDOWN_COLOR_KEYS.map((key) => [key, { light: "#123456", dark: "#654321" }]),
) as Record<(typeof MARKDOWN_COLOR_KEYS)[number], { light: string; dark: string }>;

const markdownRecord: CanvasRecord = {
  kind: "markdown",
  id: MARKDOWN_ID,
  position: [12.25, -4],
  z: 2,
  width: 400,
  height: 200,
  source: `markdown/${MARKDOWN_ID}.md`,
};

const shapeRecord: CanvasRecord = {
  kind: "shape",
  id: SHAPE_ID,
  position: [0, 0],
  z: 1,
  geometry: { kind: "rectangle", width: 40, height: 20 },
  style: { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1 },
};

const page: StoredPage = {
  manifest: {
    schemaVersion: CANONICAL_SCHEMA_VERSION,
    id: PAGE_ID,
    title: "Page",
    metadata: { future: ["preserved", 1] },
  },
  canvas: [markdownRecord, shapeRecord],
  markdown: { [MARKDOWN_ID]: "# Heading\r\n\r\nText\r\n" },
};

afterEach(removeTemporaryDirectories);

const settleObservations = () =>
  new Promise((resolve) => setTimeout(resolve, OBSERVATION_SETTLE_MS + 20));

describe("filesystem canonical persistence", () => {
  let projectRoot: string;
  let storage: FileSystemProjectStorage;

  beforeEach(async () => {
    projectRoot = await temporaryDirectory("squillpad-storage-");
    storage = new FileSystemProjectStorage(projectRoot);
  });

  it("round-trips notebook, section, page, canvas, and Markdown data", async () => {
    await storage.saveNotebook(notebook);
    await storage.saveSection(section);
    await storage.savePage(SECTION_ID, page);

    expect(await storage.loadNotebook()).toEqual(notebook);
    expect(await storage.loadSection(SECTION_ID)).toEqual(section);
    expect(await storage.loadPage(SECTION_ID, PAGE_ID)).toEqual({
      ...page,
      canvas: [shapeRecord, markdownRecord],
      markdown: { [MARKDOWN_ID]: "# Heading\n\nText\n" },
    });
  });

  it("keeps named layers through page and canvas-only saves", async () => {
    const layer = { ...DEFAULT_LAYER, id: SECTION_ID, name: "Notes", order: 1, visible: false };
    const layers = [DEFAULT_LAYER, layer];
    const canvas = [{ ...shapeRecord, layerId: layer.id }];
    await storage.savePage(SECTION_ID, { ...page, layers, canvas, markdown: {} });
    await storage.saveCanvas(SECTION_ID, PAGE_ID, canvas);
    expect(await storage.loadPage(SECTION_ID, PAGE_ID)).toMatchObject({ layers, canvas });
  });
  it("stores card notes as Markdown files and removes them with their card", async () => {
    const cardId = "00000000-0000-4000-8000-0000000000c1";
    let counter = 0;
    const nextId = () => `00000000-0000-4000-8000-${(counter++).toString(16).padStart(12, "0")}`;
    let board = createBoardRecord(SHAPE_ID, { x: 0, y: 0 }, nextId);
    board = addBoardCard(board, orderedBoardColumns(board)[0]![0], cardId, "Card");
    board = setBoardCardDetail(board, cardId, "notes", true);
    const notePath = join(
      projectRoot,
      `sections/${SECTION_ID}/pages/${PAGE_ID}/markdown/${cardId}.md`,
    );
    await storage.savePage(SECTION_ID, {
      ...page,
      canvas: [markdownRecord, board],
      markdown: { [MARKDOWN_ID]: "Block", [cardId]: "See [[Page]]\r\n" },
    });
    expect(await readFile(notePath, "utf8")).toBe("See [[Page]]\n");
    expect((await storage.loadPage(SECTION_ID, PAGE_ID)).markdown).toEqual({
      [MARKDOWN_ID]: "Block",
      [cardId]: "See [[Page]]\n",
    });
    await expect(
      storage.savePageContent(SECTION_ID, PAGE_ID, {
        canvas: [markdownRecord, board],
        markdown: { [MARKDOWN_ID]: "Block" },
      }),
    ).rejects.toThrow();

    await storage.savePageContent(SECTION_ID, PAGE_ID, {
      canvas: [markdownRecord, deleteBoardCard(board, cardId)],
      markdown: { [MARKDOWN_ID]: "Block" },
    });
    await expect(access(notePath)).rejects.toThrow();
  });

  it("writes byte-identical canonical files for identical logical documents", async () => {
    await storage.saveNotebook(notebook);
    await storage.saveCanvas(SECTION_ID, PAGE_ID, [markdownRecord, shapeRecord]);
    const notebookPath = join(projectRoot, "notebook.json");
    const canvasPath = join(projectRoot, "sections", SECTION_ID, "pages", PAGE_ID, "canvas.jsonl");
    const first = [await readFile(notebookPath), await readFile(canvasPath)];

    await storage.saveNotebook({
      settings: notebook.settings,
      sectionIds: notebook.sectionIds,
      title: notebook.title,
      projectId: notebook.projectId,
      schemaVersion: notebook.schemaVersion,
    });
    await storage.saveCanvas(SECTION_ID, PAGE_ID, [shapeRecord, markdownRecord]);

    expect(await readFile(notebookPath)).toEqual(first[0]);
    expect(await readFile(canvasPath)).toEqual(first[1]);
    expect((await readdir(dirname(canvasPath))).some((name) => name.endsWith(".tmp"))).toBe(false);
  });

  it("stores page-local raster assets by content and removes only verified orphans", async () => {
    await storage.savePage(SECTION_ID, { ...page, canvas: [], markdown: {} });
    const referencedBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    const orphanBytes = Uint8Array.from([0xff, 0xd8, 0xff, 2]);
    const referencedAsset = await storage.saveImageAsset(SECTION_ID, PAGE_ID, referencedBytes);
    const duplicateAsset = await storage.saveImageAsset(SECTION_ID, PAGE_ID, referencedBytes);
    const orphanAsset = await storage.saveImageAsset(SECTION_ID, PAGE_ID, orphanBytes);
    expect(duplicateAsset).toBe(referencedAsset);
    expect(await storage.loadImageAsset(SECTION_ID, PAGE_ID, referencedAsset)).toEqual(
      referencedBytes,
    );

    await storage.savePageContent(SECTION_ID, PAGE_ID, {
      canvas: [
        {
          kind: "image",
          id: IMAGE_ID,
          position: [0, 0],
          z: 0,
          width: 320,
          height: 180,
          asset: referencedAsset,
        },
      ],
      markdown: {},
    });

    expect(await cleanupOrphanImageAssets(projectRoot)).toEqual({
      removedBytes: orphanBytes.byteLength,
      removedFileCount: 1,
    });
    await expect(storage.loadImageAsset(SECTION_ID, PAGE_ID, orphanAsset)).rejects.toThrow();
    expect(await storage.loadImageAsset(SECTION_ID, PAGE_ID, referencedAsset)).toEqual(
      referencedBytes,
    );

    // An undo after cleanup re-uploads retained bytes, recreating the same content-addressed name.
    expect(await storage.saveImageAsset(SECTION_ID, PAGE_ID, orphanBytes)).toBe(orphanAsset);
    await storage.savePageContent(SECTION_ID, PAGE_ID, {
      canvas: [
        {
          kind: "image",
          id: IMAGE_ID,
          position: [0, 0],
          z: 0,
          width: 320,
          height: 180,
          asset: orphanAsset,
        },
      ],
      markdown: {},
    });
    expect(await cleanupOrphanImageAssets(projectRoot)).toEqual({
      removedBytes: referencedBytes.byteLength,
      removedFileCount: 1,
    });
    const reopened = new FileSystemProjectStorage(projectRoot);
    expect(await reopened.loadImageAsset(SECTION_ID, PAGE_ID, orphanAsset)).toEqual(orphanBytes);
    await expect(reopened.loadImageAsset(SECTION_ID, PAGE_ID, referencedAsset)).rejects.toThrow();
  });

  it("rejects unsupported image bytes", async () => {
    await expect(
      storage.saveImageAsset(SECTION_ID, PAGE_ID, Uint8Array.from([1, 2, 3, 4])),
    ).rejects.toThrow("supported PNG, JPEG, GIF, or WebP");
  });

  it("rejects a page asset whose bytes no longer match its content hash", async () => {
    const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    const asset = await storage.saveImageAsset(SECTION_ID, PAGE_ID, bytes);
    await writeFile(
      join(projectRoot, "sections", SECTION_ID, "pages", PAGE_ID, asset),
      Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 2]),
    );

    await expect(storage.loadImageAsset(SECTION_ID, PAGE_ID, asset)).rejects.toThrow(
      "do not match their content hash",
    );
  });

  it("reports canonical and runtime bytes separately and cleans only sync history", async () => {
    const session = await createProject(join(projectRoot, "project"));
    const projectPath = session.projectRoot;
    const syncPath = join(projectPath, ".squillpad-runtime", "sync");
    await mkdir(syncPath, { recursive: true });
    await writeFile(join(syncPath, "history.updates"), "runtime history", "utf8");

    const trashPath = join(projectPath, "trash", "pages", PAGE_ID);
    await mkdir(trashPath, { recursive: true });
    await writeFile(join(trashPath, "page.json"), "deleted page", "utf8");

    const before = await inspectProjectStorage(projectPath);
    expect(before.canonicalBytes).toBeGreaterThan(0);
    expect(before).toMatchObject({ trashBytes: "deleted page".length, trashFileCount: 1 });
    expect(before.runtimeCacheBytes).toBeGreaterThan(before.runtimeCacheFileCount);
    expect(before.runtimeCacheFileCount).toBeGreaterThan(0);

    const cleanup = await cleanupRuntimeCache(projectPath);
    const after = await inspectProjectStorage(projectPath);
    expect(cleanup.removedFileCount).toBe(1);
    expect(cleanup.removedBytes).toBeGreaterThan(0);
    expect(after.canonicalBytes).toBe(before.canonicalBytes);
    expect(after.runtimeCacheBytes).toBeLessThan(before.runtimeCacheBytes);
    await access(join(projectPath, "notebook.json"));
    await access(join(projectPath, ".squillpad-runtime", "project.lock"));
    await session.close();
  });

  it("materializes page content incrementally without rewriting unrelated Markdown", async () => {
    const writes: string[] = [];
    storage = new FileSystemProjectStorage(projectRoot, [], {
      beforeAtomicWrite: (relativePath) => {
        writes.push(relativePath);
      },
    });
    await storage.savePage(SECTION_ID, page);
    writes.length = 0;

    await storage.savePageContent(SECTION_ID, PAGE_ID, {
      canvas: [markdownRecord, { ...shapeRecord, position: [8, 12] }],
      markdown: { [MARKDOWN_ID]: "# Heading\n\nText\n" },
    });

    expect(writes).toEqual([`sections/${SECTION_ID}/pages/${PAGE_ID}/canvas.jsonl`]);

    writes.length = 0;
    await storage.savePageContent(SECTION_ID, PAGE_ID, {
      canvas: [markdownRecord, { ...shapeRecord, position: [8, 12] }],
      markdown: { [MARKDOWN_ID]: "# Heading\n\nChanged\n" },
    });
    expect(writes).toEqual([`sections/${SECTION_ID}/pages/${PAGE_ID}/markdown/${MARKDOWN_ID}.md`]);
  });

  it("preserves a file edited externally after an atomic save planned its replacement", async () => {
    await storage.savePage(SECTION_ID, page);
    const path = `sections/${SECTION_ID}/pages/${PAGE_ID}/markdown/${MARKDOWN_ID}.md`;
    const racingStorage = new FileSystemProjectStorage(projectRoot, [], {
      beforeAtomicWrite: async (relativePath) => {
        if (relativePath === path) await writeFile(join(projectRoot, path), "external");
      },
    });
    const save = racingStorage.savePageContent(SECTION_ID, PAGE_ID, {
      canvas: page.canvas,
      markdown: { [MARKDOWN_ID]: "local" },
    });
    await expect(save).rejects.toThrow("Canonical file changed during save");
    expect(await readFile(join(projectRoot, path), "utf8")).toBe("external");
  });

  it("refreshes a Markdown observation after a same-size rewrite with its original mtime", async () => {
    await storage.savePage(SECTION_ID, page);
    const path = join(
      projectRoot,
      "sections",
      SECTION_ID,
      "pages",
      PAGE_ID,
      "markdown",
      `${MARKDOWN_ID}.md`,
    );
    const fixedTime = 1_700_000_000;
    await writeFile(path, "before");
    await utimes(path, fixedTime, fixedTime);
    // A rewrite within the same coarse clock tick keeps the ctime, so a fresh file is not trusted.
    const racy = await observeCanonicalFile(path);
    await writeFile(path, "edited");
    await utimes(path, fixedTime, fixedTime);
    expect((await observeCanonicalFile(path, racy.observation)).digest).toBe(
      contentDigest("edited"),
    );
    await settleObservations();
    const before = await observeCanonicalFile(path);
    expect(before.observation?.digest).toBe(contentDigest("edited"));
    expect(Object.keys(before.observation ?? {}).sort()).toEqual(["digest", "stamp"]);
    await writeFile(path, "before");
    await utimes(path, fixedTime, fixedTime);
    expect((await observeCanonicalFile(path, before.observation)).digest).toBe(
      contentDigest("before"),
    );
  });

  it("plans live saves from digest observations and distrusts stale ones", async () => {
    await storage.saveNotebook(notebook);
    await storage.saveSection(section);
    await storage.savePage(SECTION_ID, page);
    const pageDirectory = join(projectRoot, "sections", SECTION_ID, "pages", PAGE_ID);
    const canvasFile = join(pageDirectory, "canvas.jsonl");
    const markdownFile = join(pageDirectory, "markdown", `${MARKDOWN_ID}.md`);
    const observations = new Map<string, CanonicalFileObservation>();
    const observe = async () => {
      await settleObservations();
      for (const file of [canvasFile, markdownFile]) {
        const { observation } = await observeCanonicalFile(file);
        if (observation === undefined) return false;
        observations.set(relative(projectRoot, file).split(sep).join("/"), observation);
      }
      return true;
    };
    // Coarse filesystem timestamps give no stable identity, so storage always reads the files.
    if (!(await observe())) return;
    const markdown = { [MARKDOWN_ID]: page.markdown[MARKDOWN_ID]! };
    let planned: string[] = [];
    const save = (shift: number, previousCanvas?: SavedCanvasRevision) =>
      storage.saveLivePageContent(
        SECTION_ID,
        page.manifest,
        { canvas: [markdownRecord, { ...shapeRecord, position: [shift, 0] }], markdown },
        {
          previousCanvas,
          observedFile: (path) => observations.get(path),
          onPlan: (changes) => {
            planned = changes.map((change) => change.path);
            expect(changes.every((change) => change.afterDigest !== undefined)).toBe(true);
          },
        },
      );
    const first = await save(1);
    expect(planned).toEqual([`sections/${SECTION_ID}/pages/${PAGE_ID}/canvas.jsonl`]);
    expect(first.digest).toBe(contentDigest(await readFile(canvasFile)));
    await observe();
    const second = await save(2, first);
    expect(planned).toHaveLength(1);
    expect(await storage.loadPage(SECTION_ID, PAGE_ID)).toMatchObject({
      canvas: [{ ...shapeRecord, position: [2, 0] }, markdownRecord],
    });

    await observe();
    await writeFile(markdownFile, "external");
    await save(3, second);
    expect(planned).toContain(`sections/${SECTION_ID}/pages/${PAGE_ID}/markdown/${MARKDOWN_ID}.md`);
    expect(await readFile(markdownFile, "utf8")).toBe(canonicalMarkdown(markdown[MARKDOWN_ID]));

    await observe();
    const racing = new FileSystemProjectStorage(projectRoot, [], {
      beforeAtomicWrite: async (path) => {
        if (path.endsWith("canvas.jsonl")) await writeFile(canvasFile, "external\n");
      },
    });
    await expect(
      racing.saveLivePageContent(
        SECTION_ID,
        page.manifest,
        { canvas: [markdownRecord, { ...shapeRecord, position: [4, 0] }], markdown },
        { observedFile: (path) => observations.get(path), onPlan: () => undefined },
      ),
    ).rejects.toThrow("Canonical file changed during save");
    expect(await readFile(canvasFile, "utf8")).toBe("external\n");
  });

  it("rejects an older manifest without rewriting its source file", async () => {
    const oldSource = JSON.stringify({
      schemaVersion: 0,
      projectId: PROJECT_ID,
      title: "Old notebook",
      sectionIds: [SECTION_ID],
      settings: { defaultZoom: 1, metadata: { retained: "yes" } },
    });
    await writeFile(join(projectRoot, "notebook.json"), oldSource, "utf8");
    await expect(new FileSystemProjectStorage(projectRoot).loadNotebook()).rejects.toThrow(
      "No unambiguous notebook migration",
    );
    expect(await readFile(join(projectRoot, "notebook.json"), "utf8")).toBe(oldSource);
  });

  it("rejects ambiguous, skipped, and future schema migrations", () => {
    expect(() =>
      migrateCanonicalDocument("notebook", { schemaVersion: 0 }, [
        { documentKind: "notebook", fromVersion: 0, toVersion: 2, migrate: (value) => value },
      ]),
    ).toThrow("No unambiguous notebook migration");
    expect(() =>
      migrateCanonicalDocument("notebook", { schemaVersion: CANONICAL_SCHEMA_VERSION + 1 }, []),
    ).toThrow("Unsupported notebook schema version");
  });

  it("rejects malformed records without rewriting their source", async () => {
    const notebookPath = join(projectRoot, "notebook.json");
    const malformed = '{"schemaVersion":1,"title":"missing required data"}\n';
    await writeFile(notebookPath, malformed, "utf8");

    await expect(storage.loadNotebook()).rejects.toBeInstanceOf(CanonicalStorageError);
    expect(await readFile(notebookPath, "utf8")).toBe(malformed);
  });

  it("rejects traversal-like identifiers before filesystem access", async () => {
    await expect(storage.loadSection("../outside")).rejects.toThrow("lowercase RFC 4122 UUID");
    await expect(storage.loadMarkdown(SECTION_ID, PAGE_ID, "/etc/passwd")).rejects.toThrow(
      "lowercase RFC 4122 UUID",
    );
  });

  it("rejects symlinks in canonical paths", async () => {
    const outside = await temporaryDirectory("squillpad-outside-");
    const markdownDirectory = join(
      projectRoot,
      "sections",
      SECTION_ID,
      "pages",
      PAGE_ID,
      "markdown",
    );
    await mkdir(dirname(markdownDirectory), { recursive: true });
    await writeFile(join(outside, `${MARKDOWN_ID}.md`), "escaped", "utf8");
    await symlink(outside, markdownDirectory, "dir");

    await expect(storage.loadMarkdown(SECTION_ID, PAGE_ID, MARKDOWN_ID)).rejects.toThrow(
      "Symbolic links are not allowed",
    );
  });

  it("validates all page content before replacing an existing manifest", async () => {
    await storage.savePage(SECTION_ID, page);
    const pagePath = join(projectRoot, "sections", SECTION_ID, "pages", PAGE_ID, "page.json");
    const original = await readFile(pagePath, "utf8");
    const invalidPage = { ...page, markdown: {} };

    await expect(storage.savePage(SECTION_ID, invalidPage)).rejects.toThrow(
      "Markdown sources must exactly match",
    );
    expect(await readFile(pagePath, "utf8")).toBe(original);
  });

  it("keeps the previous canvas readable when writing a new Markdown source fails", async () => {
    const storage = new FileSystemProjectStorage(projectRoot);
    await storage.savePage(SECTION_ID, { ...page, canvas: [], markdown: {} });
    const failing = new FileSystemProjectStorage(projectRoot, [], {
      beforeAtomicWrite: (path) => {
        if (path.endsWith(".md")) throw new Error("injected Markdown failure");
      },
    });
    await expect(failing.savePageContent(SECTION_ID, PAGE_ID, page)).rejects.toThrow(
      "injected Markdown failure",
    );
    expect((await storage.loadPage(SECTION_ID, PAGE_ID)).canvas).toEqual([]);
  });

  it("rejects hard-linked canonical files before reading or overwriting outside content", async () => {
    const outside = join(projectRoot, "outside.json");
    await writeFile(outside, JSON.stringify(notebook));
    await link(outside, join(projectRoot, "notebook.json"));
    const storage = new FileSystemProjectStorage(projectRoot);
    await expect(storage.loadNotebook()).rejects.toThrow("without hard links");
    await expect(storage.saveNotebook(notebook)).rejects.toThrow("without hard links");
    expect(await readFile(outside, "utf8")).toBe(JSON.stringify(notebook));
  });
});

describe("project lifecycle", () => {
  let parentDirectory: string;
  let projectRoot: string;

  beforeEach(async () => {
    parentDirectory = await temporaryDirectory("squillpad-lifecycle-");
    projectRoot = join(parentDirectory, "project");
  });

  it("asks before migration and backs up every changed canvas in the working notebook", async () => {
    const session = await createProject(projectRoot);
    const hierarchy = new ProjectHierarchyService(session);
    const { sections } = await hierarchy.load();
    const sectionId = sections[0]!.manifest.id;
    const pageId = sections[0]!.pages[0]!.id;
    const markdown = { [markdownRecord.id]: "Preserve source text\n" };
    const save = (section: string, page: string) =>
      session.savePageContent(section, page, { canvas: [markdownRecord, shapeRecord], markdown });
    await save(sectionId, pageId);
    await hierarchy.updatePageArchived(sectionId, pageId, true);
    const { createdId: trashPageId } = await hierarchy.createPage(sectionId, "Trashed page");
    await save(sectionId, trashPageId);
    await hierarchy.deletePage(sectionId, trashPageId, true);
    const { createdId: trashSectionId } = await hierarchy.createSection("Trashed section");
    const { createdId: sectionPageId } = await hierarchy.createPage(
      trashSectionId,
      "Trashed with section",
    );
    await save(trashSectionId, sectionPageId);
    await hierarchy.deleteSection(trashSectionId, true);
    const template = await hierarchy.templates.save({
      name: "Legacy",
      scope: "selection",
      canvas: [markdownRecord, shapeRecord],
      markdown,
    });
    await session.close();

    const paths = [
      `sections/${sectionId}/pages/${pageId}/canvas.jsonl`,
      `templates/${template.id}/canvas.jsonl`,
      `trash/pages/${trashPageId}/canvas.jsonl`,
      `trash/sections/${trashSectionId}/pages/${sectionPageId}/canvas.jsonl`,
    ];
    const oldBytes = await Promise.all(paths.map((path) => readFile(join(projectRoot, path))));
    await expect(
      openProject(projectRoot, { canvasRecordEncoding: "compact" }),
    ).rejects.toMatchObject({
      code: "canvas-migration-required",
      affectedFiles: 4,
    });
    const preview = await openProject(projectRoot, {
      canvasRecordEncoding: "compact",
      decideCanvasMigration: (count) => {
        expect(count).toBe(4);
        return "read-only";
      },
    });
    expect(preview.readOnly).toBe(true);
    expect((await preview.loadPage(sectionId, pageId)).markdown).toEqual(markdown);
    expect(() => preview.saveMarkdown(sectionId, pageId, markdownRecord.id, "edited")).toThrow(
      /read-only/,
    );
    await preview.close();
    expect(await Promise.all(paths.map((path) => readFile(join(projectRoot, path))))).toEqual(
      oldBytes,
    );
    expect(await readdir(parentDirectory)).toEqual(["project"]);

    const migrated = await openProject(projectRoot, {
      canvasRecordEncoding: "compact",
      decideCanvasMigration: () => "migrate",
    });
    expect(migrated.readOnly).toBe(false);
    expect(
      await Promise.all(paths.map((path) => readFile(join(migrated.canvasBackupDirectory!, path)))),
    ).toEqual(oldBytes);
    for (const path of paths) {
      expect(await readFile(join(projectRoot, path), "utf8")).toContain('"v":1');
    }
    expect((await migrated.loadPage(sectionId, pageId)).markdown).toEqual(markdown);
    expect((await migrated.loadTemplate(template.id)).markdown).toEqual(markdown);
    await migrated.close();

    // A deliberate restore keeps its exact JSONL bytes until the next save.
    await writeFile(join(projectRoot, paths[0]!), oldBytes[0]!);
    const restored = await openProject(projectRoot, { canvasRecordEncoding: "compact" });
    expect(await readFile(join(projectRoot, paths[0]!))).toEqual(oldBytes[0]);
    await restored.saveCanvas(sectionId, pageId, [markdownRecord, shapeRecord]);
    expect(await readFile(join(projectRoot, paths[0]!), "utf8")).toContain('"v":1');
    await restored.close();
  });

  it("recovers an approved notebook migration interrupted before the final marker", async () => {
    const session = await createProject(projectRoot);
    const notebook = await session.loadNotebook();
    const sectionId = notebook.sectionIds[0]!;
    const pageId = (await session.loadSection(sectionId)).pageIds[0]!;
    await session.savePageContent(sectionId, pageId, {
      canvas: [markdownRecord],
      markdown: { [markdownRecord.id]: "Keep me" },
    });
    await session.close();
    const storage = new FileSystemProjectStorage(projectRoot, [], {
      beforeOperationStep: ({ phase, path }) => {
        if (phase === "apply" && path?.endsWith("/canvas-format.json")) {
          throw new Error("Interrupted migration");
        }
      },
    });
    const plan = (await storage.planCanvasMigration(notebook))!;
    expect(plan.changes).toHaveLength(1);
    await expect(storage.applyCanvasMigration(plan)).rejects.toThrow("Interrupted migration");
    const recovered = await openProject(projectRoot, { canvasRecordEncoding: "compact" });
    expect((await recovered.loadPage(sectionId, pageId)).canvas).toEqual([markdownRecord]);
    expect(await readdir(join(projectRoot, RECOVERY_DIRECTORY))).toEqual([]);
    expect(
      (await readdir(parentDirectory)).some((entry) => entry.startsWith("project.canvas-backup-")),
    ).toBe(true);
    await recovered.close();
  });

  it("creates a valid starter hierarchy in a missing or empty directory", async () => {
    const session = await createProject(projectRoot, {
      title: "My notebook",
      starterSectionTitle: "Ideas",
      starterPageTitle: "First page",
    });

    const notebook = await session.loadNotebook();
    const section = await session.loadSection(notebook.sectionIds[0] as string);
    const storedPage = await session.loadPage(section.id, section.pageIds[0] as string);

    expect(notebook.title).toBe("My notebook");
    expect(notebook.settings.metadata).toMatchObject({
      [PASSWORDS_REQUIRED_METADATA_KEY]: false,
      [LAN_HOSTING_ENABLED_METADATA_KEY]: true,
    });
    expect(section.title).toBe("Ideas");
    expect(storedPage).toMatchObject({
      manifest: { title: "First page" },
      canvas: [],
      markdown: {},
    });
    expect(await readFile(join(projectRoot, ".squillpad-runtime", ".gitignore"), "utf8")).toBe(
      "*\n",
    );
    expect(await readFile(join(projectRoot, ".gitignore"), "utf8")).toContain(
      ".squillpad-runtime/",
    );
    await session.close();

    await mkdir(join(parentDirectory, "empty"));
    const emptyDirectorySession = await createProject(join(parentDirectory, "empty"));
    await emptyDirectorySession.close();
  });

  it("persists explicit access settings when the project is reopened", async () => {
    const session = await createProject(projectRoot, {
      passwordsRequired: true,
      lanHostingEnabled: false,
    });
    await session.close();

    const reopened = await openProject(projectRoot);
    try {
      const { settings } = await reopened.loadNotebook();
      expect(settings.metadata).toMatchObject({
        [PASSWORDS_REQUIRED_METADATA_KEY]: true,
        [LAN_HOSTING_ENABLED_METADATA_KEY]: false,
      });
    } finally {
      await reopened.close();
    }
  });

  it("rejects a non-empty creation target without changing it", async () => {
    await mkdir(projectRoot);
    const existingPath = join(projectRoot, "keep.txt");
    await writeFile(existingPath, "keep", "utf8");

    await expect(createProject(projectRoot)).rejects.toMatchObject({
      code: "target-not-empty",
    });
    expect(await readFile(existingPath, "utf8")).toBe("keep");
  });

  it("validates an existing project without rewriting canonical files", async () => {
    const created = await createProject(projectRoot);
    await created.close();
    const before = await canonicalSnapshot(projectRoot);

    const opened = await openProject(projectRoot);
    expect(await opened.loadNotebook()).toMatchObject({ title: "Untitled Project" });
    await opened.close();

    expect(await canonicalSnapshot(projectRoot)).toEqual(before);
  });

  it("prevents concurrent sessions and releases the lock on close", async () => {
    const first = await createProject(projectRoot);

    await expect(openProject(projectRoot)).rejects.toMatchObject({
      code: "project-locked",
    });
    await first.close();
    await expect(access(join(projectRoot, ".squillpad-runtime", "project.lock"))).rejects.toThrow();

    const second = await openProject(projectRoot);
    await second.close();
  });

  it("recovers malformed and same-host dead-process locks", async () => {
    const created = await createProject(projectRoot);
    await created.close();
    const lockPath = join(projectRoot, ".squillpad-runtime", "project.lock");

    await writeFile(lockPath, "not json", "utf8");
    const afterMalformedLock = await openProject(projectRoot);
    await afterMalformedLock.close();

    await writeFile(
      lockPath,
      JSON.stringify({
        createdAt: new Date(0).toISOString(),
        hostname: hostname(),
        pid: 2_147_483_647,
        sessionId: "123e4567-e89b-42d3-a456-426614174000",
      }),
      "utf8",
    );
    const afterDeadProcessLock = await openProject(projectRoot);
    await afterDeadProcessLock.close();
  });

  it("does not reclaim a valid lock from another host", async () => {
    const created = await createProject(projectRoot);
    await created.close();
    const lockPath = join(projectRoot, ".squillpad-runtime", "project.lock");
    await writeFile(
      lockPath,
      JSON.stringify({
        createdAt: new Date().toISOString(),
        hostname: "another-host.example",
        pid: 1234,
        sessionId: "123e4567-e89b-42d3-a456-426614174000",
      }),
      "utf8",
    );

    await expect(openProject(projectRoot)).rejects.toMatchObject({
      code: "project-locked",
    });
    const persistedLock: unknown = JSON.parse(await readFile(lockPath, "utf8"));
    expect(persistedLock).toMatchObject({
      hostname: "another-host.example",
    });
  });

  it("flushes pending canonical writes before releasing the lock", async () => {
    const session = await createProject(projectRoot);
    const notebook = await session.loadNotebook();
    void session.saveNotebook({ ...notebook, title: "Saved during close" });

    await session.close();
    const reopened = await openProject(projectRoot);
    expect((await reopened.loadNotebook()).title).toBe("Saved during close");
    await reopened.close();
  });

  it("recovers one valid temporary file when its canonical target is missing", async () => {
    const created = await createProject(projectRoot);
    const notebook = await created.loadNotebook();
    const section = await created.loadSection(notebook.sectionIds[0] as string);
    const pageId = section.pageIds[0] as string;
    await created.close();
    const pagePath = join(projectRoot, "sections", section.id, "pages", pageId, "page.json");
    const temporaryPath = join(dirname(pagePath), ".page.json.123.456.abcdef.tmp");
    await rename(pagePath, temporaryPath);

    const recovered = await openProject(projectRoot);
    expect((await recovered.loadPage(section.id, pageId)).manifest.id).toBe(pageId);
    await recovered.close();
    await expect(access(temporaryPath)).rejects.toThrow();
  });

  it("does not recover profile settings into a mismatched profile filename", async () => {
    const created = await createProject(projectRoot);
    await created.close();
    const profilesPath = join(projectRoot, "profiles");
    await mkdir(profilesPath);
    const temporaryPath = join(profilesPath, ".alice.json.123.456.abcdef.tmp");
    await writeFile(
      temporaryPath,
      JSON.stringify({
        schemaVersion: 1,
        username: "bob",
        settings: DEFAULT_PROFILE_SETTINGS,
      }),
      "utf8",
    );

    await expect(openProject(projectRoot)).rejects.toMatchObject({ code: "malformed-project" });
    await expect(access(temporaryPath)).resolves.toBeUndefined();
    await expect(access(join(profilesPath, "alice.json"))).rejects.toThrow();
  });

  it("returns actionable errors for unsupported and malformed projects", async () => {
    const created = await createProject(projectRoot);
    await created.close();
    const notebookPath = join(projectRoot, "notebook.json");
    const unsupported = JSON.stringify({
      ...(JSON.parse(await readFile(notebookPath, "utf8")) as object),
      schemaVersion: CANONICAL_SCHEMA_VERSION + 1,
    });
    await writeFile(notebookPath, unsupported, "utf8");

    const unsupportedError = await openProject(projectRoot).catch((error: unknown) => error);
    expect(unsupportedError).toBeInstanceOf(ProjectLifecycleError);
    expect(unsupportedError).toMatchObject({ code: "unsupported-schema" });
    expect((unsupportedError as Error).message).toContain("Upgrade SquillPad");
    expect(await readFile(notebookPath, "utf8")).toBe(unsupported);

    await writeFile(notebookPath, "{bad json", "utf8");
    const malformedError = await openProject(projectRoot).catch((error: unknown) => error);
    expect(malformedError).toMatchObject({ code: "malformed-project" });
    expect((malformedError as Error).message).toContain("Repair the referenced canonical file");
  });

  it("reports a corrupted page as recoverable without replacing its canonical file", async () => {
    const created = await createProject(projectRoot);
    const notebook = await created.loadNotebook();
    const section = await created.loadSection(notebook.sectionIds[0] as string);
    await created.close();
    const canvasPath = join(
      projectRoot,
      "sections",
      section.id,
      "pages",
      section.pageIds[0] as string,
      "canvas.jsonl",
    );
    const malformed = "{not a canvas record}\n";
    await writeFile(canvasPath, malformed, "utf8");

    const error = await openProject(projectRoot).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: "malformed-project" });
    expect((error as Error).message).toContain("Repair the referenced canonical file");
    expect(await readFile(canvasPath, "utf8")).toBe(malformed);
  });

  it("fails read-only project opens with an actionable permissions error", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const created = await createProject(projectRoot);
    await created.close();
    const runtimePath = join(projectRoot, ".squillpad-runtime");
    await chmod(projectRoot, 0o555);
    await chmod(runtimePath, 0o555);
    try {
      await expect(openProject(projectRoot)).rejects.toMatchObject({ code: "permissions" });
    } finally {
      await chmod(runtimePath, 0o755);
      await chmod(projectRoot, 0o755);
    }
  });

  it("supports the Git commit, readable diff, external edit, and reload workflow", async () => {
    const git = promisify(execFileCallback);
    try {
      await git("git", ["--version"]);
    } catch {
      return;
    }

    const session = await createProject(projectRoot, { initializeGit: true });
    const hierarchy = await new ProjectHierarchyService(session).load();
    const sectionId = hierarchy.sections[0]?.manifest.id as string;
    const pageId = hierarchy.sections[0]?.pages[0]?.id as string;
    const record: CanvasRecord = {
      kind: "markdown",
      id: MARKDOWN_ID,
      position: [0, 0],
      z: 0,
      width: 320,
      height: 160,
      source: `markdown/${MARKDOWN_ID}.md`,
    };
    await session.savePageContent(sectionId, pageId, {
      canvas: [record],
      markdown: { [MARKDOWN_ID]: "# Initial\n" },
    });
    await session.close();

    const runGit = async (...args: string[]) =>
      git("git", args, { cwd: projectRoot, encoding: "utf8" });
    await expect(access(join(projectRoot, ".git", "HEAD"))).resolves.toBeUndefined();
    await runGit("add", ".");
    await runGit(
      "-c",
      "user.name=SquillPad Tests",
      "-c",
      "user.email=squillpad@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "initial",
    );

    const canvasFile = join(projectRoot, "sections", sectionId, "pages", pageId, "canvas.jsonl");
    const stroke: CanvasRecord = {
      kind: "ink",
      id: SHAPE_ID,
      position: [10, 20],
      z: 1,
      points: [
        [0, 0],
        [12, 8],
      ],
      style: { color: "#000000", width: 3, opacity: 1, highlighter: false },
    };
    await writeFile(canvasFile, serializeCanvasJsonLines([record, stroke]), "utf8");
    const canvasDiff = await runGit(
      "diff",
      "--",
      "sections",
      sectionId,
      "pages",
      pageId,
      "canvas.jsonl",
    );
    expect(canvasDiff.stdout).toContain('"kind":"ink"');
    const changedFiles = await runGit("diff", "--name-only");
    expect(changedFiles.stdout.trim().split("\n")).toEqual([
      `sections/${sectionId}/pages/${pageId}/canvas.jsonl`,
    ]);
    await runGit("add", ".");
    await runGit(
      "-c",
      "user.name=SquillPad Tests",
      "-c",
      "user.email=squillpad@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "stroke",
    );

    const markdownFile = join(
      projectRoot,
      "sections",
      sectionId,
      "pages",
      pageId,
      "markdown",
      `${MARKDOWN_ID}.md`,
    );
    await writeFile(markdownFile, "# Changed\n", "utf8");
    const diff = await runGit("diff", "--", "sections");
    expect(diff.stdout).toContain("-# Initial");
    expect(diff.stdout).toContain("+# Changed");
    await runGit("add", ".");
    await runGit(
      "-c",
      "user.name=SquillPad Tests",
      "-c",
      "user.email=squillpad@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "edited",
    );

    await writeFile(markdownFile, "# External edit\n", "utf8");
    const reopened = await openProject(projectRoot);
    expect((await reopened.loadPage(sectionId, pageId)).markdown[MARKDOWN_ID]).toBe(
      "# External edit\n",
    );
    await reopened.close();
  });
});

describe("project hierarchy", () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await temporaryProjectRoot("squillpad-hierarchy-");
  });

  it("creates, renames, orders, and moves stable section and page identities", async () => {
    const session = await createProject(projectRoot, {
      starterSectionTitle: "First section",
      starterPageTitle: "First page",
    });
    const hierarchy = new ProjectHierarchyService(session);
    const initial = await hierarchy.loadCached();
    expect(await hierarchy.loadCached()).toBe(initial);
    const firstSectionId = initial.sections[0]?.manifest.id as string;
    const firstPageId = initial.sections[0]?.pages[0]?.id as string;

    const withSecond = await hierarchy.createSection("Second section");
    const secondSectionId = withSecond.sections[1]?.manifest.id as string;
    const withSecondPage = await hierarchy.createPage(secondSectionId, "Second page");
    const secondPageId = withSecondPage.sections[1]?.pages[0]?.id as string;

    await hierarchy.renameProject("Renamed project");
    await hierarchy.renameSection(firstSectionId, "Renamed section");
    await hierarchy.renamePage(firstSectionId, firstPageId, "Renamed page");
    await hierarchy.reorderSections([secondSectionId, firstSectionId]);
    await hierarchy.movePage(secondSectionId, firstSectionId, secondPageId, 0);
    const result = await hierarchy.reorderPages(firstSectionId, [firstPageId, secondPageId]);

    expect(await hierarchy.loadCached()).toBe(result);
    hierarchy.invalidateCachedHierarchy();
    expect(await hierarchy.loadCached()).toEqual(result);
    expect(await hierarchy.loadCached()).not.toBe(result);
    expect(result.notebook).toMatchObject({
      projectId: initial.notebook.projectId,
      title: "Renamed project",
      sectionIds: [secondSectionId, firstSectionId],
    });
    expect(result.sections[1]?.manifest).toMatchObject({
      id: firstSectionId,
      title: "Renamed section",
    });
    expect(
      result.sections[1]?.pages.map((pageManifest) => [pageManifest.id, pageManifest.title]),
    ).toEqual([
      [firstPageId, "Renamed page"],
      [secondPageId, "Second page"],
    ]);
    expect(
      await readFile(
        join(projectRoot, "sections", firstSectionId, "pages", secondPageId, "page.json"),
        "utf8",
      ),
    ).toContain(secondPageId);
    await expect(
      access(join(projectRoot, "sections", secondSectionId, "pages", secondPageId)),
    ).rejects.toThrow();
    await session.close();
  });

  it("keeps page IDs unique, guards clearing with source tags and drops them from copies", async () => {
    const session = await createProject(projectRoot, { starterSectionTitle: "Notes" });
    const hierarchy = new ProjectHierarchyService(session);
    const initial = await hierarchy.load();
    const sectionId = initial.sections[0]?.manifest.id as string;
    const first = initial.sections[0]?.pages[0]?.id as string;
    const second = (await hierarchy.createPage(sectionId, "Second")).createdId;
    const keyOf = async (pageId: string) => {
      const page = (await hierarchy.load()).sections[0]?.pages.find(({ id }) => id === pageId);
      return page === undefined ? undefined : readPageKey(page.metadata);
    };

    await expect(hierarchy.updatePageKey(sectionId, first, "Not Valid")).rejects.toThrow(
      /Page ID must/u,
    );
    await hierarchy.updatePageKey(sectionId, first, "intro");
    await expect(hierarchy.updatePageKey(sectionId, second, "intro")).rejects.toMatchObject({
      code: "conflict",
    });
    expect(await keyOf(first)).toBe("intro");

    await hierarchy.savePageContent(
      sectionId,
      first,
      [{ id: randomUUID(), kind: "source-tag", tagId: "start", position: [0, 0], z: 0 }],
      {},
    );
    await expect(hierarchy.updatePageKey(sectionId, first, undefined)).rejects.toMatchObject({
      code: "conflict",
    });
    await hierarchy.updatePageKey(sectionId, second, "other");
    await expect(
      hierarchy.updatePageKey(sectionId, second, undefined, { hasSourceTags: async () => true }),
    ).rejects.toMatchObject({ code: "conflict" });
    await hierarchy.updatePageKey(sectionId, second, undefined);
    expect(await keyOf(second)).toBeUndefined();

    const copy = (await hierarchy.duplicatePage(sectionId, first, sectionId)).createdId;
    expect(await keyOf(copy)).toBeUndefined();

    // A page restored after its page ID was taken comes back without it.
    await hierarchy.deletePage(sectionId, first, true);
    await hierarchy.updatePageKey(sectionId, second, "intro");
    await hierarchy.restoreTrashItem(first);
    expect(await keyOf(first)).toBeUndefined();
    expect(await keyOf(second)).toBe("intro");
    await session.close();
  });

  it("moves deleted items to the recycle bin and restores them in place", async () => {
    const session = await createProject(projectRoot, { starterSectionTitle: "Notes" });
    const hierarchy = new ProjectHierarchyService(session);
    const initial = await hierarchy.load();
    const sectionId = initial.sections[0]?.manifest.id as string;
    const first = initial.sections[0]?.pages[0]?.id as string;
    const second = (await hierarchy.createPage(sectionId, "Second")).createdId;
    const third = (await hierarchy.createPage(sectionId, "Third")).createdId;
    const pageIds = async (id = sectionId) =>
      (await hierarchy.load()).sections.find((section) => section.manifest.id === id)?.manifest
        .pageIds;

    await expect(hierarchy.deletePage(sectionId, second, false)).rejects.toMatchObject({
      code: "confirmation-required",
    });
    await hierarchy.updatePageIcon(sectionId, second, "star");
    await hierarchy.deletePage(sectionId, second, true, "alice");
    expect(await pageIds()).toEqual([first, third]);
    await access(join(projectRoot, "trash", "pages", second, "page.json"));
    expect(await hierarchy.loadTrash()).toEqual([
      expect.objectContaining({
        kind: "page",
        id: second,
        title: "Second",
        icon: "star",
        sectionId,
        sectionTitle: "Notes",
        index: 1,
        deletedBy: "alice",
      }),
    ]);
    await hierarchy.restoreTrashItem(second);
    expect(await pageIds()).toEqual([first, second, third]);
    expect(await hierarchy.loadTrash()).toEqual([]);

    // A position that no longer exists falls back to the end of the section.
    await hierarchy.deletePage(sectionId, third, true);
    await hierarchy.deletePage(sectionId, first, true);
    await hierarchy.restoreTrashItem(third);
    expect(await pageIds()).toEqual([second, third]);

    // A page whose section is in the bin brings the whole section back first.
    const other = (await hierarchy.createSection("Other")).createdId;
    await hierarchy.deleteSection(sectionId, true, "bob");
    expect((await hierarchy.load()).notebook.sectionIds).toEqual([other]);
    await access(join(projectRoot, "trash", "sections", sectionId, "section.json"));
    expect((await hierarchy.loadTrash()).at(-1)).toMatchObject({
      kind: "section",
      id: sectionId,
      pageCount: 2,
      index: 0,
      deletedBy: "bob",
    });
    await hierarchy.restoreTrashItem(first);
    expect((await hierarchy.load()).notebook.sectionIds).toEqual([sectionId, other]);
    expect(await pageIds()).toEqual([first, second, third]);
    expect(await hierarchy.loadTrash()).toEqual([]);

    // A page whose section was deleted forever is restored into a recreated section.
    const kept = (await hierarchy.createPage(other, "Kept")).createdId;
    await hierarchy.deletePage(other, kept, true);
    await hierarchy.deleteSection(other, true);
    await hierarchy.purgeTrashItem(other);
    await expect(access(join(projectRoot, "trash", "sections", other))).rejects.toThrow();
    const recreated = await hierarchy.restoreTrashItem(kept);
    expect(recreated.sections.at(-1)?.manifest).toMatchObject({
      id: other,
      title: "Other",
      pageIds: [kept],
    });
    await session.close();
  });

  it("refuses conflicting recycle bin moves and empties the bin with leftovers", async () => {
    const session = await createProject(projectRoot);
    const hierarchy = new ProjectHierarchyService(session);
    const initial = await hierarchy.load();
    const sectionId = initial.sections[0]?.manifest.id as string;
    const pageId = initial.sections[0]?.pages[0]?.id as string;
    const pageDirectory = join(projectRoot, "sections", sectionId, "pages", pageId);
    await hierarchy.deletePage(sectionId, pageId, true);

    // A snapshot restore can bring back a page that is also in the bin.
    await cp(join(projectRoot, "trash", "pages", pageId), pageDirectory, { recursive: true });
    await session.saveSection({ ...(await session.loadSection(sectionId)), pageIds: [pageId] });
    await expect(hierarchy.restoreTrashItem(pageId)).rejects.toMatchObject({ code: "conflict" });
    await expect(hierarchy.deletePage(sectionId, pageId, true)).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(
      hierarchy.purgeTrashItem("923e4567-e89b-42d3-a456-426614174099"),
    ).rejects.toMatchObject({ code: "not-found" });

    const leftover = join(projectRoot, "trash", "pages", "923e4567-e89b-42d3-a456-426614174099");
    await mkdir(leftover, { recursive: true });
    await writeFile(join(leftover, "page.json"), "{}", "utf8");
    await hierarchy.emptyTrash();
    expect(await hierarchy.loadTrash()).toEqual([]);
    expect(await readdir(join(projectRoot, "trash", "pages"))).toEqual([]);
    await hierarchy.deletePage(sectionId, pageId, true);
    expect(await hierarchy.loadTrash()).toHaveLength(1);
    await session.close();
  });

  it("inserts and duplicates complete pages and sections with their assets", async () => {
    const session = await createProject(projectRoot, {
      starterSectionTitle: "Source section",
      starterPageTitle: "Source page",
    });
    const hierarchy = new ProjectHierarchyService(session);
    const initial = await hierarchy.load();
    const sourceSectionId = initial.sections[0]?.manifest.id as string;
    const sourcePageId = initial.sections[0]?.pages[0]?.id as string;
    const imageBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 3]);
    const asset = await session.saveImageAsset(sourceSectionId, sourcePageId, imageBytes);
    await session.savePageContent(sourceSectionId, sourcePageId, {
      canvas: [
        {
          kind: "image",
          id: IMAGE_ID,
          position: [10, 20],
          z: 1,
          width: 320,
          height: 180,
          asset,
        },
      ],
      markdown: {},
    });

    const withInsertedPage = await hierarchy.createPage(sourceSectionId, "Inserted page", 0);
    const insertedPageId = withInsertedPage.sections[0]?.pages[0]?.id as string;
    expect(withInsertedPage.sections[0]?.pages.map((page) => page.id)).toEqual([
      insertedPageId,
      sourcePageId,
    ]);

    const withPageCopy = await hierarchy.duplicatePage(
      sourceSectionId,
      sourcePageId,
      sourceSectionId,
      2,
    );
    const copiedPage = withPageCopy.sections[0]?.pages[2];
    expect(copiedPage?.title).toBe("Copy of Source page");
    expect(copiedPage?.id).not.toBe(sourcePageId);
    expect(await session.loadPage(sourceSectionId, copiedPage?.id as string)).toMatchObject({
      canvas: [expect.objectContaining({ kind: "image", asset })],
    });
    expect(await session.loadImageAsset(sourceSectionId, copiedPage?.id as string, asset)).toEqual(
      imageBytes,
    );

    const withSectionCopy = await hierarchy.duplicateSection(sourceSectionId, 1);
    const copiedSection = withSectionCopy.sections[1];
    const copiedSectionPage = copiedSection?.pages.find(
      (page) => page.title === "Copy of Source page",
    );
    expect(copiedSection?.manifest.title).toBe("Copy of Source section");
    expect(copiedSectionPage?.title).toBe("Copy of Source page");
    expect(copiedSectionPage?.id).not.toBe(sourcePageId);
    expect(
      await session.loadImageAsset(
        copiedSection?.manifest.id as string,
        copiedSectionPage?.id as string,
        asset,
      ),
    ).toEqual(imageBytes);
    await session.close();
  });

  it("reports each created item's own ID when interleaved commands insert at the front", async () => {
    const session = await createProject(projectRoot, { starterPageTitle: "Source page" });
    const hierarchy = new ProjectHierarchyService(session);
    const initial = await hierarchy.load();
    const sectionId = initial.sections[0]?.manifest.id as string;
    const sourcePageId = initial.sections[0]?.pages[0]?.id as string;

    // Two clients' commands are in flight together; each lands before the other's chosen entry.
    const [mine, peer, myCopy, peerSection] = await Promise.all([
      hierarchy.createPage(sectionId, "Mine", 0),
      hierarchy.createPage(sectionId, "Peer", 0),
      hierarchy.duplicatePage(sectionId, sourcePageId, sectionId, 0),
      hierarchy.duplicateSection(sectionId, 0),
    ]);
    const final = await hierarchy.load();
    const titleOf = (pageId: string) =>
      final.sections.flatMap((section) => section.pages).find((page) => page.id === pageId)?.title;
    expect(titleOf(mine.createdId)).toBe("Mine");
    expect(titleOf(peer.createdId)).toBe("Peer");
    expect(titleOf(myCopy.createdId)).toBe("Copy of Source page");
    expect(new Set([mine, peer, myCopy].map((result) => result.createdId)).size).toBe(3);
    expect(peerSection.sections[0]?.manifest.id).toBe(peerSection.createdId);
    expect(final.sections[1]?.pages.map((page) => page.id)).toEqual([
      myCopy.createdId,
      peer.createdId,
      mine.createdId,
      sourcePageId,
    ]);
    await session.close();
  });

  it("duplicates supplied live content and leaves nothing behind when an asset copy fails", async () => {
    const session = await createProject(projectRoot, {
      starterPageTitle: "Live page",
    });
    const hierarchy = new ProjectHierarchyService(session);
    const initial = await hierarchy.load();
    const sectionId = initial.sections[0]?.manifest.id as string;
    const pageId = initial.sections[0]?.pages[0]?.id as string;
    const sourceDirectory = join(projectRoot, "sections", sectionId, "pages", pageId);
    const canonicalCanvas = await readFile(join(sourceDirectory, "canvas.jsonl"), "utf8");
    // Uploaded for an unsaved live edit: present on disk but not yet in the canonical canvas.
    const asset = await session.saveImageAsset(
      sectionId,
      pageId,
      Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 7]),
    );
    const image: CanvasRecord = {
      kind: "image",
      id: IMAGE_ID,
      position: [0, 0],
      z: 3,
      width: 10,
      height: 10,
      asset,
    };
    const content = new Map([
      [
        pageId,
        {
          canvas: [markdownRecord, image],
          markdown: { [MARKDOWN_ID]: "live text" },
        },
      ],
    ]);

    const withPage = await hierarchy.duplicatePage(sectionId, pageId, sectionId, undefined, {
      content,
    });
    const pageCopy = withPage.sections[0]?.pages[1];
    expect(pageCopy?.title).toBe("Copy of Live page");
    expect(await session.loadPage(sectionId, pageCopy?.id as string)).toMatchObject({
      canvas: [markdownRecord, image],
      markdown: { [MARKDOWN_ID]: "live text" },
    });
    const withSection = await hierarchy.duplicateSection(sectionId, undefined, {
      content,
    });
    const sectionCopy = withSection.sections[1];
    const copiedFromLive = sectionCopy?.pages.find((value) => value.title === "Copy of Live page");
    expect(
      await session.loadPage(sectionCopy?.manifest.id as string, copiedFromLive?.id as string),
    ).toMatchObject({ markdown: { [MARKDOWN_ID]: "live text" } });
    expect(await readFile(join(sourceDirectory, "canvas.jsonl"), "utf8")).toBe(canonicalCanvas);

    // The failing page follows a complete one, so the section copy fails after writing files.
    const withLast = await hierarchy.createPage(sectionId, "Last page");
    const lastPageId = withLast.sections[0]?.pages.at(-1)?.id as string;
    const missing = new Map([
      [
        lastPageId,
        {
          canvas: [{ ...image, asset: `assets/${"0".repeat(64)}.png` }],
          markdown: {},
        },
      ],
    ]);
    const before = await hierarchy.load();
    const sectionDirectories = await readdir(join(projectRoot, "sections"));
    const pageDirectories = await readdir(join(projectRoot, "sections", sectionId, "pages"));
    await expect(
      hierarchy.duplicatePage(sectionId, lastPageId, sectionId, undefined, {
        content: missing,
      }),
    ).rejects.toThrow();
    await expect(
      hierarchy.duplicateSection(sectionId, undefined, { content: missing }),
    ).rejects.toThrow();
    expect(await hierarchy.load()).toEqual(before);
    expect(await readdir(join(projectRoot, "sections"))).toEqual(sectionDirectories);
    expect(await readdir(join(projectRoot, "sections", sectionId, "pages"))).toEqual(
      pageDirectories,
    );
    await session.close();
  });

  it.each<{
    readonly name: string;
    readonly update: (hierarchy: ProjectHierarchyService) => Promise<NotebookHierarchy>;
    readonly metadata: Record<string, unknown>;
  }>([
    {
      name: "synchronized ink colors",
      update: (hierarchy) =>
        hierarchy.updateSynchronizedInkColors({ pen: "#fb923c", highlighter: "#4ade80" }),
      metadata: {
        [SYNCHRONIZED_INK_COLORS_METADATA_KEY]: { pen: "#fb923c", highlighter: "#4ade80" },
      },
    },
    {
      name: "Markdown appearance",
      update: (hierarchy) => hierarchy.updateMarkdownBoxAppearance({ opacity: 0, fontSize: 22 }),
      metadata: { [MARKDOWN_BOX_APPEARANCE_METADATA_KEY]: { opacity: 0, fontSize: 22 } },
    },
    {
      name: "Markdown color styles",
      update: (hierarchy) =>
        hierarchy.updateMarkdownColorStyles({
          defaultStyleId: MARKDOWN_ID,
          styles: [{ id: MARKDOWN_ID, name: "Lecture", colors: markdownColors }],
        }),
      metadata: {
        [MARKDOWN_COLOR_STYLES_METADATA_KEY]: {
          defaultStyleId: MARKDOWN_ID,
          styles: [{ id: MARKDOWN_ID, name: "Lecture", colors: markdownColors }],
        },
      },
    },
    {
      name: "laser pointer decay",
      update: (hierarchy) => hierarchy.updateLaserPointerSettings({ decaySeconds: 2.7 }),
      metadata: { [LASER_POINTER_SETTINGS_METADATA_KEY]: { decaySeconds: 2.7 } },
    },
    {
      name: "sharing default and autosave frequency",
      update: async (hierarchy) => {
        await hierarchy.updateLanSharingDefault(false);
        return hierarchy.updateAutosaveIntervalSeconds(300);
      },
      metadata: {
        [LAN_SHARING_DEFAULT_METADATA_KEY]: false,
        [AUTOSAVE_INTERVAL_SECONDS_METADATA_KEY]: 300,
      },
    },
  ])("stores $name in the notebook settings metadata", async ({ update, metadata }) => {
    const session = await createProject(projectRoot);
    const result = await update(new ProjectHierarchyService(session));

    expect(result.notebook.settings.metadata).toMatchObject(metadata);
    expect(JSON.parse(await readFile(join(projectRoot, "notebook.json"), "utf8"))).toMatchObject({
      settings: { metadata },
    });
    await session.close();
  });

  it("stores and clears a section color in the canonical section metadata", async () => {
    const session = await createProject(projectRoot);
    const hierarchy = new ProjectHierarchyService(session);
    const sectionId = (await hierarchy.load()).sections[0]?.manifest.id;
    if (sectionId === undefined) throw new Error("Missing starter section");

    const colored = await hierarchy.updateSectionColor(sectionId, "#ef4444");
    expect(colored.sections[0]?.manifest.metadata[SECTION_COLOR_METADATA_KEY]).toBe("#ef4444");
    expect(
      JSON.parse(await readFile(join(projectRoot, "sections", sectionId, "section.json"), "utf8")),
    ).toMatchObject({ metadata: { [SECTION_COLOR_METADATA_KEY]: "#ef4444" } });

    const cleared = await hierarchy.updateSectionColor(sectionId, undefined);
    expect(cleared.sections[0]?.manifest.metadata[SECTION_COLOR_METADATA_KEY]).toBeUndefined();
    await session.close();
  });

  it("stores, clears and validates section and page icons and archived flags", async () => {
    const session = await createProject(projectRoot);
    const hierarchy = new ProjectHierarchyService(session);
    const initial = await hierarchy.load();
    const sectionId = initial.sections[0]?.manifest.id as string;
    const pageId = initial.sections[0]?.pages[0]?.id as string;
    const sectionPath = join(projectRoot, "sections", sectionId, "section.json");
    const pagePath = join(projectRoot, "sections", sectionId, "pages", pageId, "page.json");

    await hierarchy.updateSectionIcon(sectionId, "flask");
    await hierarchy.updateSectionArchived(sectionId, true);
    await hierarchy.updatePageIcon(sectionId, pageId, "🧪");
    const updated = await hierarchy.updatePageArchived(sectionId, pageId, true);
    expect(updated.sections[0]?.manifest.metadata).toMatchObject({
      [NOTEBOOK_ICON_METADATA_KEY]: "flask",
      [ARCHIVED_METADATA_KEY]: true,
    });
    expect(JSON.parse(await readFile(pagePath, "utf8"))).toMatchObject({
      metadata: { [NOTEBOOK_ICON_METADATA_KEY]: "🧪", [ARCHIVED_METADATA_KEY]: true },
    });

    // Unarchiving the section keeps the page's own flag.
    await hierarchy.updateSectionArchived(sectionId, false);
    await hierarchy.updateSectionIcon(sectionId, undefined);
    expect((JSON.parse(await readFile(sectionPath, "utf8")) as SectionManifest).metadata).toEqual(
      {},
    );
    expect((await hierarchy.load()).sections[0]?.pages[0]?.metadata).toMatchObject({
      [ARCHIVED_METADATA_KEY]: true,
    });

    await expect(hierarchy.updatePageIcon(sectionId, pageId, "not an icon")).rejects.toThrow(
      /single emoji/u,
    );
    await expect(hierarchy.updatePageArchived(sectionId, "missing", true)).rejects.toMatchObject({
      code: "not-found",
    });
    await session.close();
  });

  it("rejects incomplete reorder commands without changing canonical order", async () => {
    const session = await createProject(projectRoot);
    const hierarchy = new ProjectHierarchyService(session);
    const initial = await hierarchy.createSection("Second");

    await expect(
      hierarchy.reorderSections([initial.notebook.sectionIds[0] as string]),
    ).rejects.toMatchObject({ code: "invalid-order" });
    expect((await hierarchy.load()).notebook.sectionIds).toEqual(initial.notebook.sectionIds);
    await session.close();
  });

  it("refuses to move pages through a symbolic-link destination", async () => {
    const session = await createProject(projectRoot);
    const hierarchy = new ProjectHierarchyService(session);
    const initial = await hierarchy.load();
    const sourceSectionId = initial.sections[0]?.manifest.id as string;
    const pageId = initial.sections[0]?.pages[0]?.id as string;
    const withTarget = await hierarchy.createSection("Target");
    const targetSectionId = withTarget.sections[1]?.manifest.id as string;
    const outside = await temporaryDirectory("squillpad-move-outside-");
    await symlink(outside, join(projectRoot, "sections", targetSectionId, "pages"), "dir");

    await expect(
      hierarchy.movePage(sourceSectionId, targetSectionId, pageId),
    ).rejects.toMatchObject({
      code: "conflict",
    });
    expect((await hierarchy.load()).sections[0]?.pages[0]?.id).toBe(pageId);
    await session.close();
  });
});

describe("interrupted operation recovery", () => {
  const OLD_MARKDOWN_ID = "723e4567-e89b-42d3-a456-426614174006";
  const NEW_MARKDOWN_ID = "823e4567-e89b-42d3-a456-426614174007";

  const markdownAt = (id: string): CanvasRecord => ({
    ...markdownRecord,
    id,
    source: `markdown/${id}.md`,
  });
  const pageRevision = (pageId: string, revision: "old" | "new"): StoredPage =>
    revision === "old"
      ? {
          manifest: {
            schemaVersion: CANONICAL_SCHEMA_VERSION,
            id: pageId,
            title: "Before",
            metadata: {},
          },
          canvas: [shapeRecord, markdownAt(OLD_MARKDOWN_ID)],
          markdown: { [OLD_MARKDOWN_ID]: "old\n" },
        }
      : {
          manifest: {
            schemaVersion: CANONICAL_SCHEMA_VERSION,
            id: pageId,
            title: "After",
            metadata: {},
          },
          canvas: [{ ...shapeRecord, position: [5, 5] }, markdownAt(NEW_MARKDOWN_ID)],
          markdown: { [NEW_MARKDOWN_ID]: "new\n" },
        };

  class Interruption extends Error {}
  const interruptAt = (target: number) => {
    let count = 0;
    return () => {
      if (count++ === target) throw new Interruption(`interrupted at step ${target}`);
    };
  };
  const recordSteps = (steps: OperationStep[]) => (step: OperationStep) => {
    steps.push(step);
  };

  async function newProjectRoot(): Promise<string> {
    return await temporaryProjectRoot("squillpad-journal-");
  }

  async function savedPageProject(encoding: CanvasRecordEncoding = "legacy") {
    const root = await newProjectRoot();
    const session = await createProject(root);
    const sectionId = (await session.loadNotebook()).sectionIds[0] as string;
    const pageId = (await session.loadSection(sectionId)).pageIds[0] as string;
    await session.close();
    await new FileSystemProjectStorage(root, [], { canvasRecordEncoding: encoding }).savePage(
      sectionId,
      pageRevision(pageId, "old"),
    );
    return { root, sectionId, pageId };
  }

  async function reopenedPage(root: string, sectionId: string, pageId: string) {
    const session = await openProject(root);
    try {
      const page = await session.loadPage(sectionId, pageId);
      const markdownFiles = (
        await readdir(join(root, "sections", sectionId, "pages", pageId, "markdown"))
      ).sort();
      return { page, markdownFiles };
    } finally {
      await session.close();
    }
  }

  async function expectCompleteRevision(
    root: string,
    sectionId: string,
    pageId: string,
    revision: "old" | "new",
  ): Promise<void> {
    for (let reopen = 0; reopen < 2; reopen += 1) {
      const { page, markdownFiles } = await reopenedPage(root, sectionId, pageId);
      const expected = pageRevision(pageId, revision);
      expect(page).toEqual(expected);
      expect(markdownFiles).toEqual(Object.keys(expected.markdown).map((id) => `${id}.md`));
      expect(await readdir(join(root, RECOVERY_DIRECTORY))).toEqual([]);
    }
  }

  async function interruptedSave(target: number, encoding: CanvasRecordEncoding = "legacy") {
    const fixture = await savedPageProject(encoding);
    const storage = new FileSystemProjectStorage(fixture.root, [], {
      canvasRecordEncoding: encoding,
      beforeOperationStep: interruptAt(target),
    });
    await expect(
      storage.savePage(fixture.sectionId, pageRevision(fixture.pageId, "new")),
    ).rejects.toBeInstanceOf(Interruption);
    return fixture;
  }

  async function countedSaveSteps(
    encoding: CanvasRecordEncoding = "legacy",
  ): Promise<OperationStep[]> {
    const { root, sectionId, pageId } = await savedPageProject(encoding);
    const steps: OperationStep[] = [];
    await new FileSystemProjectStorage(root, [], {
      canvasRecordEncoding: encoding,
      beforeOperationStep: recordSteps(steps),
    }).savePage(sectionId, pageRevision(pageId, "new"));
    return steps;
  }

  it.each(["legacy", "compact"] as const)(
    "recovers a complete %s page after interruption at every save step",
    async (encoding) => {
      const steps = await countedSaveSteps(encoding);
      expect(steps.map((step) => step.phase)).toEqual([
        ...Array<string>(4).fill("stage"),
        "commit",
        ...Array<string>(4).fill("apply"),
        "complete",
      ]);

      for (const [index, step] of steps.entries()) {
        const { root, sectionId, pageId } = await interruptedSave(index, encoding);
        const committed = step.phase === "apply" || step.phase === "complete";
        const revision = committed ? "new" : "old";
        await expectCompleteRevision(root, sectionId, pageId, revision);
        expect(
          await readFile(
            join(root, "sections", sectionId, "pages", pageId, "canvas.jsonl"),
            "utf8",
          ),
        ).toBe(
          serializeCanvasJsonLines(pageRevision(pageId, revision).canvas, undefined, encoding),
        );
      }
    },
  );

  it("fails a live journaled save when an external edit wins before commit", async () => {
    const { root, sectionId, pageId } = await savedPageProject();
    const canvasFile = join(root, "sections", sectionId, "pages", pageId, "canvas.jsonl");
    const external = serializeCanvasJsonLines([shapeRecord]);
    const storage = new FileSystemProjectStorage(root, [], {
      beforeOperationStep: async ({ phase }) => {
        if (phase === "commit") await writeFile(canvasFile, external);
      },
    });
    await expect(storage.savePage(sectionId, pageRevision(pageId, "new"))).rejects.toThrow(
      "Canonical files changed during save",
    );
    expect(await readFile(canvasFile, "utf8")).toBe(external);
    expect(await readdir(join(root, RECOVERY_DIRECTORY))).toEqual([]);
  });

  it("recovers a mixed canvas upgrade atomically with its Markdown sources", async () => {
    const steps = await countedSaveSteps();
    for (const phase of ["commit", "apply"] as const) {
      const { root, sectionId, pageId } = await savedPageProject();
      const path = join(root, "sections", sectionId, "pages", pageId, "canvas.jsonl");
      const before = await readFile(path, "utf8");
      const storage = new FileSystemProjectStorage(root, [], {
        canvasRecordEncoding: "compact",
        beforeOperationStep: interruptAt(steps.findIndex((step) => step.phase === phase)),
      });
      await expect(storage.savePage(sectionId, pageRevision(pageId, "new"))).rejects.toBeInstanceOf(
        Interruption,
      );
      await expectCompleteRevision(root, sectionId, pageId, phase === "commit" ? "old" : "new");
      const after = await readFile(path, "utf8");
      if (phase === "commit") {
        expect(after).toBe(before);
      } else {
        const lines = after
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line) as unknown);
        expect(lines).toContainEqual(expect.objectContaining({ kind: "markdown", v: 1 }));
        expect(lines.find((line) => (line as CanvasRecord).kind === "shape")).not.toHaveProperty(
          "v",
        );
        const session = await openProject(root, { canvasRecordEncoding: "legacy" });
        const page = await session.loadPage(sectionId, pageId);
        expect(await readFile(path, "utf8")).toBe(after);
        await session.saveCanvas(sectionId, pageId, page.canvas);
        expect(await readFile(path, "utf8")).toBe(serializeCanvasJsonLines(page.canvas));
        await session.close();
      }
    }
  });

  it("finishes a save when recovery itself is interrupted at each step", async () => {
    const steps = await countedSaveSteps();
    const committedSteps = steps.flatMap((step, index) =>
      step.phase === "apply" || step.phase === "complete" ? [index] : [],
    );
    for (const index of committedSteps) {
      for (let recoveryStep = 0; ; recoveryStep += 1) {
        const { root, sectionId, pageId } = await interruptedSave(index);
        let finished = true;
        try {
          await recoverInterruptedOperations(root, { beforeStep: interruptAt(recoveryStep) });
        } catch (error) {
          if (!(error instanceof Interruption)) throw error;
          finished = false;
        }
        await expectCompleteRevision(root, sectionId, pageId, "new");
        if (finished) break;
      }
    }
  });

  it("moves a page into exactly one section after interruption at every move step", async () => {
    const createFixture = async () => {
      const root = await newProjectRoot();
      const session = await createProject(root);
      const hierarchy = new ProjectHierarchyService(session);
      const initial = await hierarchy.load();
      const sourceId = initial.sections[0]?.manifest.id as string;
      const pageId = initial.sections[0]?.pages[0]?.id as string;
      await session.savePage(sourceId, pageRevision(pageId, "old"));
      const withTarget = await hierarchy.createSection("Target");
      const targetId = withTarget.sections[1]?.manifest.id as string;
      const withExisting = await hierarchy.createPage(targetId, "Existing");
      const existingId = withExisting.sections[1]?.pages[0]?.id as string;
      const source = await session.loadSection(sourceId);
      const target = await session.loadSection(targetId);
      await session.close();
      const moved = {
        source: { ...source, pageIds: [] },
        target: { ...target, pageIds: [pageId, existingId] },
      };
      return { root, sourceId, targetId, pageId, existingId, source, moved };
    };

    const steps: OperationStep[] = [];
    const counted = await createFixture();
    await new FileSystemProjectStorage(counted.root, [], {
      beforeOperationStep: recordSteps(steps),
    }).movePage(counted.moved.source, counted.moved.target, counted.pageId);
    expect(steps.map((step) => step.phase)).toEqual([
      "stage",
      "stage",
      "commit",
      "apply",
      "apply",
      "apply",
      "complete",
    ]);

    for (const [index, step] of steps.entries()) {
      const committed = step.phase === "apply" || step.phase === "complete";
      for (const interruptRecoveryAt of committed ? [undefined, 0, 1, 2] : [undefined]) {
        const fixture = await createFixture();
        const storage = new FileSystemProjectStorage(fixture.root, [], {
          beforeOperationStep: interruptAt(index),
        });
        await expect(
          storage.movePage(fixture.moved.source, fixture.moved.target, fixture.pageId),
        ).rejects.toBeInstanceOf(Interruption);
        if (interruptRecoveryAt !== undefined) {
          await recoverInterruptedOperations(fixture.root, {
            beforeStep: interruptAt(interruptRecoveryAt),
          }).catch((error: unknown) => {
            if (!(error instanceof Interruption)) throw error;
          });
        }
        const ownerId = committed ? fixture.targetId : fixture.sourceId;
        const otherId = committed ? fixture.sourceId : fixture.targetId;
        for (let reopen = 0; reopen < 2; reopen += 1) {
          const session = await openProject(fixture.root);
          const sections = await Promise.all(
            [fixture.sourceId, fixture.targetId].map((id) => session.loadSection(id)),
          );
          expect(sections.filter((section) => section.pageIds.includes(fixture.pageId))).toEqual([
            committed ? fixture.moved.target : fixture.source,
          ]);
          expect(await session.loadPage(ownerId, fixture.pageId)).toEqual(
            pageRevision(fixture.pageId, "old"),
          );
          await session.close();
          await expect(
            access(join(fixture.root, "sections", otherId, "pages", fixture.pageId)),
          ).rejects.toThrow();
          expect(await readdir(join(fixture.root, RECOVERY_DIRECTORY))).toEqual([]);
        }
      }
    }
  });

  it("keeps a page in exactly one place after interruption at every recycle bin step", async () => {
    for (const operation of ["trash-move", "trash-restore"] as const) {
      const createFixture = async () => {
        const root = await newProjectRoot();
        const session = await createProject(root);
        const sectionId = (await session.loadNotebook()).sectionIds[0] as string;
        const section = await session.loadSection(sectionId);
        const pageId = section.pageIds[0] as string;
        await session.savePage(sectionId, pageRevision(pageId, "old"));
        if (operation === "trash-restore") {
          await new ProjectHierarchyService(session).deletePage(sectionId, pageId, true);
        }
        await session.close();
        const live = `sections/${sectionId}/pages/${pageId}`;
        const trashed = `trash/pages/${pageId}`;
        const deleting = operation === "trash-move";
        const item = {
          kind: "page",
          id: pageId,
          title: "Before",
          sectionId,
          sectionTitle: section.title,
          index: 0,
          deletedAt: "2026-12-14T00:00:00.000Z",
          deletedBy: null,
        };
        const run = (storage: FileSystemProjectStorage) =>
          storage.moveTrashDirectory(
            operation,
            deleting ? { from: live, to: trashed } : { from: trashed, to: live },
            [
              {
                path: `sections/${sectionId}/section.json`,
                contents: serializeCanonicalJson({ ...section, pageIds: deleting ? [] : [pageId] }),
              },
              {
                path: "trash/manifest.json",
                contents: serializeCanonicalJson({
                  schemaVersion: 1,
                  items: deleting ? [item] : [],
                }),
              },
            ],
          );
        return { root, sectionId, pageId, run, deleting };
      };

      const steps: OperationStep[] = [];
      const counted = await createFixture();
      await counted.run(
        new FileSystemProjectStorage(counted.root, [], { beforeOperationStep: recordSteps(steps) }),
      );
      expect(steps).toHaveLength(7);

      for (const [index, step] of steps.entries()) {
        const committed = step.phase === "apply" || step.phase === "complete";
        for (const interruptRecoveryAt of committed ? [undefined, 0, 2] : [undefined]) {
          const fixture = await createFixture();
          await expect(
            fixture.run(
              new FileSystemProjectStorage(fixture.root, [], {
                beforeOperationStep: interruptAt(index),
              }),
            ),
          ).rejects.toBeInstanceOf(Interruption);
          if (interruptRecoveryAt !== undefined) {
            await recoverInterruptedOperations(fixture.root, {
              beforeStep: interruptAt(interruptRecoveryAt),
            }).catch((error: unknown) => {
              if (!(error instanceof Interruption)) throw error;
            });
          }
          // Before the commit the page stays where it was; after it, recovery finishes the move.
          const inTrash = committed === fixture.deleting;
          const session = await openProject(fixture.root);
          expect((await session.loadSection(fixture.sectionId)).pageIds).toEqual(
            inTrash ? [] : [fixture.pageId],
          );
          expect((await session.loadTrashManifest()).items.map((item) => item.id)).toEqual(
            inTrash ? [fixture.pageId] : [],
          );
          if (!inTrash) {
            expect(await session.loadPage(fixture.sectionId, fixture.pageId)).toEqual(
              pageRevision(fixture.pageId, "old"),
            );
          }
          await session.close();
          const [present, absent] = inTrash
            ? [
                ["trash", "pages"],
                ["sections", fixture.sectionId, "pages"],
              ]
            : [
                ["sections", fixture.sectionId, "pages"],
                ["trash", "pages"],
              ];
          await access(join(fixture.root, ...present, fixture.pageId, "canvas.jsonl"));
          await expect(access(join(fixture.root, ...absent, fixture.pageId))).rejects.toThrow();
          expect(await readdir(join(fixture.root, RECOVERY_DIRECTORY))).toEqual([]);
        }
      }
    }
  });

  it("preserves an external change instead of guessing during recovery", async () => {
    const steps = await countedSaveSteps();
    const firstApply = steps.findIndex((step) => step.phase === "apply");
    const { root, sectionId, pageId } = await interruptedSave(firstApply);
    const canvasFile = join(root, "sections", sectionId, "pages", pageId, "canvas.jsonl");
    const external = serializeCanvasJsonLines([shapeRecord]);
    await writeFile(canvasFile, external, "utf8");

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const failure = openProject(root);
      await expect(failure).rejects.toMatchObject({ code: "malformed-project" });
      await expect(failure).rejects.toThrow("changed after the operation began");
    }
    expect(await readFile(canvasFile, "utf8")).toBe(external);
    expect(await readdir(join(root, RECOVERY_DIRECTORY))).toHaveLength(1);
  });

  it("completes a failed live save before the next operation and keeps it from cleanup", async () => {
    const steps = await countedSaveSteps();
    const secondApply = steps.findIndex((step) => step.phase === "apply") + 1;
    const { root, sectionId, pageId } = await savedPageProject();
    const storage = new FileSystemProjectStorage(root, [], {
      beforeOperationStep: interruptAt(secondApply),
    });
    await expect(storage.savePage(sectionId, pageRevision(pageId, "new"))).rejects.toBeInstanceOf(
      Interruption,
    );

    await cleanupRuntimeCache(root);
    expect(await readdir(join(root, RECOVERY_DIRECTORY))).toHaveLength(1);

    await storage.resolveInterruptedOperations();
    await expectCompleteRevision(root, sectionId, pageId, "new");
  });

  it("discards uncommitted staging on reopen without changing canonical files", async () => {
    const { root, sectionId, pageId } = await savedPageProject();
    const before = await canonicalSnapshot(root);
    const staging = join(root, RECOVERY_DIRECTORY, `${Date.now()}-${PROJECT_ID}`);
    await mkdir(staging, { recursive: true });
    await writeFile(join(staging, "staged-0"), "partial", "utf8");

    await expectCompleteRevision(root, sectionId, pageId, "old");
    expect(await canonicalSnapshot(root)).toEqual(before);
  });
});

async function canonicalSnapshot(projectRoot: string): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};

  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".squillpad-runtime") continue;
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(entryPath);
      } else {
        snapshot[entryPath.slice(projectRoot.length + 1)] = await readFile(entryPath, "utf8");
      }
    }
  }

  await visit(projectRoot);
  return snapshot;
}
