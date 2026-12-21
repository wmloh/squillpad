import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_LAYER,
  diagramCatalogEntry,
  instantiateDiagramPreset,
  materializeNativeDiagram,
  reconstructNativeDiagram,
  validateCanvasLines,
  CANONICAL_SCHEMA_VERSION,
  addBoardCard,
  createBoardRecord,
  orderedBoardColumns,
  renameBoardCard,
  serializeCanvasJsonLines,
  setBoardCardDetail,
  type BoardCanvasRecord,
  type CanvasRecord,
} from "@squillpad/core-model";

import { mergeCanonicalFiles, mergeCanonicalFilesWithGitHubBase } from "./repository-merge.js";
import { applyMergePageOverride, loadSnapshotPage } from "./repository-snapshot-content.js";
import { GitRepository } from "./git-repository.js";

const LINE_ID = "323e4567-e89b-42d3-a456-426614174002";
const MARKDOWN_ID = "423e4567-e89b-42d3-a456-426614174003";
const CANVAS_PATH =
  "sections/123e4567-e89b-42d3-a456-426614174001/pages/223e4567-e89b-42d3-a456-426614174004/canvas.jsonl";
const MARKDOWN_PATH = `sections/123e4567-e89b-42d3-a456-426614174001/pages/223e4567-e89b-42d3-a456-426614174004/markdown/${MARKDOWN_ID}.md`;

describe("canonical repository merge", () => {
  it("keeps definitions whole when merging independent additions and conflicting edits", () => {
    const a = "diagram-modules/123e4567-e89b-42d3-a456-426614174001.json";
    const b = "diagram-modules/123e4567-e89b-42d3-a456-426614174002.json";
    const base = new Map([[a, Buffer.from('{"name":"Base","revision":1}')]]);
    const local = new Map([[a, Buffer.from('{"name":"Local","revision":2}')]]);
    const remote = new Map([...base, [b, Buffer.from('{"name":"Other"}')]]);
    const merged = mergeCanonicalFiles(base, local, remote);
    expect(merged.conflicts).toEqual([]);
    expect(merged.files.get(a)).toEqual(local.get(a));
    expect(merged.files.get(b)).toEqual(remote.get(b));
    const conflicting = new Map([[a, Buffer.from('{"name":"Remote","revision":3}')]]);
    expect(mergeCanonicalFiles(base, local, conflicting).conflicts).toMatchObject([
      { kind: "canonical-file", path: a, editable: false },
    ]);
  });

  it("round-trips whole attached diagrams and fences conflicting snapshot edits", async () => {
    let nextId = 0;
    const id = () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, "0")}`;
    const document = {
      version: 1 as const,
      items: instantiateDiagramPreset(diagramCatalogEntry("rectangle")!).items,
    };
    const records = materializeNativeDiagram(document, [100, 100], {
      groupId: id(),
      revision: id(),
      z: 0,
      createId: id,
    });
    const move = (x: number) =>
      records.map((record) => ({
        ...record,
        position: [record.position[0] + x, record.position[1]] as const,
      }));
    const files = (canvas: readonly CanvasRecord[]) =>
      new Map([[CANVAS_PATH, Buffer.from(serializeCanvasJsonLines(canvas))]]);
    const merged = mergeCanonicalFiles(files(records), files(move(40)), files(records));
    expect(merged.conflicts).toEqual([]);
    const parsed = validateCanvasLines(
      merged.files
        .get(CANVAS_PATH)!
        .toString("utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown),
    );
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error("Invalid merged diagram");
    expect(reconstructNativeDiagram(parsed.data.canvas)).toMatchObject({
      document,
      origin: [140, 100],
    });
    expect(
      mergeCanonicalFiles(files(records), files(move(40)), files(move(50))).conflicts,
    ).toMatchObject([{ kind: "canonical-file", path: CANVAS_PATH, editable: false }]);
    const sectionId = "123e4567-e89b-42d3-a456-426614174001";
    const pageId = "223e4567-e89b-42d3-a456-426614174004";
    const snapshotFiles = new Map(merged.files);
    applyMergePageOverride(snapshotFiles, {
      sectionId,
      pageId,
      page: {
        manifest: {
          id: pageId,
          schemaVersion: CANONICAL_SCHEMA_VERSION,
          title: "Diagram",
          metadata: {},
        },
        canvas: parsed.data.canvas,
        markdown: {},
      },
    });
    const repository = new GitRepository(".");
    vi.spyOn(repository, "showText").mockImplementation(async (_commit, path) => {
      const file = snapshotFiles.get(path);
      if (!file) throw new Error("Missing snapshot file");
      return file.toString("utf8");
    });
    const restored = await loadSnapshotPage(repository, "snapshot", sectionId, pageId);
    expect(reconstructNativeDiagram(restored.canvas)).toMatchObject({
      document,
      origin: [140, 100],
    });
  });

  it("keeps ordered page slots when merging independent canvas changes", () => {
    const baseSlots = [LINE_ID];
    const nextSlots = [LINE_ID, MARKDOWN_ID];
    const files = (slots: string[], layers?: readonly (typeof DEFAULT_LAYER)[]) =>
      new Map([[CANVAS_PATH, Buffer.from(serializeCanvasJsonLines([], layers, undefined, slots))]]);
    const result = mergeCanonicalFiles(
      files(baseSlots),
      files(nextSlots),
      files(baseSlots, [DEFAULT_LAYER]),
    );
    expect(result.conflicts).toEqual([]);
    expect(result.files).toEqual(files(nextSlots, [DEFAULT_LAYER]));
    expect(
      mergeCanonicalFiles(files(baseSlots), files(nextSlots), files([MARKDOWN_ID])).conflicts,
    ).toHaveLength(1);
  });

  it("validates snapshot page overrides against their vertical layout", () => {
    const sectionId = "123e4567-e89b-42d3-a456-426614174001";
    const pageId = "223e4567-e89b-42d3-a456-426614174004";
    const canvas: CanvasRecord[] = [
      {
        id: MARKDOWN_ID,
        kind: "markdown",
        position: [20, 470],
        z: 0,
        width: 200,
        height: 120,
        source: `markdown/${MARKDOWN_ID}.md`,
      },
    ];
    const manifest = {
      id: pageId,
      schemaVersion: CANONICAL_SCHEMA_VERSION,
      title: "Notes",
      metadata: {},
      canvasSize: { width: 600, height: 400 },
      canvasFlow: "pages",
    };
    const page = {
      manifest,
      canvas,
      markdown: { [MARKDOWN_ID]: "" },
      pageSlots: [LINE_ID, MARKDOWN_ID],
    };
    const files = new Map<string, Buffer>();
    applyMergePageOverride(files, { sectionId, pageId, page });
    expect(files.get(CANVAS_PATH)?.toString()).toBe(
      serializeCanvasJsonLines(canvas, undefined, undefined, page.pageSlots),
    );
    expect(() =>
      applyMergePageOverride(files, { sectionId, pageId, page: { ...page, pageSlots: [LINE_ID] } }),
    ).toThrow("fit inside the page");
  });

  it("merges independent layer properties and reports conflicting names", () => {
    const layer = { ...DEFAULT_LAYER, id: LINE_ID, order: 1 };
    const files = (patch: Partial<typeof layer>) =>
      new Map([
        [
          CANVAS_PATH,
          Buffer.from(serializeCanvasJsonLines([], [DEFAULT_LAYER, { ...layer, ...patch }])),
        ],
      ]);
    const result = mergeCanonicalFiles(
      files({}),
      files({ visible: false }),
      files({ name: "Notes" }),
    );
    expect(result.conflicts).toEqual([]);
    expect(result.files).toEqual(files({ visible: false, name: "Notes" }));
    expect(
      mergeCanonicalFiles(files({}), files({ name: "A" }), files({ name: "B" })).conflicts,
    ).toHaveLength(1);
  });
  it("keeps a layer move alongside a remote object edit", () => {
    const layer = { ...DEFAULT_LAYER, id: LINE_ID, order: 1 };
    const record: CanvasRecord = {
      kind: "markdown",
      id: MARKDOWN_ID,
      position: [0, 0],
      z: 0,
      width: 200,
      height: 120,
      source: `markdown/${MARKDOWN_ID}.md`,
    };
    const files = (item: CanvasRecord) =>
      new Map([
        [CANVAS_PATH, Buffer.from(serializeCanvasJsonLines([item], [DEFAULT_LAYER, layer]))],
      ]);
    const result = mergeCanonicalFiles(
      files(record),
      files({ ...record, layerId: layer.id }),
      files({ ...record, width: 300 }),
    );
    expect(result.conflicts).toEqual([]);
    expect(result.files).toEqual(files({ ...record, width: 300, layerId: layer.id }));
    const deleted = mergeCanonicalFiles(files(record), files(record), new Map());
    expect(deleted.conflicts).toEqual([]);
    expect(deleted.files.has(CANVAS_PATH)).toBe(false);
    const sameAddition = mergeCanonicalFiles(new Map(), files(record), files(record));
    expect(sameAddition.conflicts).toEqual([]);
    expect(sameAddition.files).toEqual(files(record));
  });
  it("combines independently added canvas records and Markdown files", () => {
    const line: CanvasRecord = {
      id: LINE_ID,
      kind: "shape",
      position: [20, 30],
      z: 0,
      geometry: { kind: "line", start: [0, 0], end: [100, 80] },
      style: { strokeColor: "#111111", strokeWidth: 2, fillColor: null, opacity: 1 },
    };
    const markdown: CanvasRecord = {
      id: MARKDOWN_ID,
      kind: "markdown",
      position: [180, 120],
      z: 1,
      width: 320,
      height: 160,
      source: `markdown/${MARKDOWN_ID}.md`,
    };
    const base = new Map<string, Buffer>([[CANVAS_PATH, Buffer.from("")]]);
    const local = new Map<string, Buffer>([
      [CANVAS_PATH, Buffer.from(serializeCanvasJsonLines([line]))],
    ]);
    const remote = new Map<string, Buffer>([
      [CANVAS_PATH, Buffer.from(serializeCanvasJsonLines([markdown]))],
      [MARKDOWN_PATH, Buffer.from("# Remote text\n")],
    ]);

    const result = mergeCanonicalFiles(base, local, remote);

    expect(result.conflicts).toEqual([]);
    expect(result.files.get(MARKDOWN_PATH)?.toString()).toBe("# Remote text\n");
    expect(result.files.get(CANVAS_PATH)?.toString()).toBe(
      serializeCanvasJsonLines([line, markdown]),
    );
  });

  it("merges independent rotated-shape and triangle edits and conflicts on shared ones", () => {
    const style = { strokeColor: "#111111", strokeWidth: 2, fillColor: null, opacity: 1 };
    const box: CanvasRecord = {
      id: LINE_ID,
      kind: "shape",
      position: [20, 30],
      z: 0,
      geometry: { kind: "rectangle", width: 100, height: 60, rotation: 15 },
      style,
    };
    const triangle: CanvasRecord = {
      id: MARKDOWN_ID,
      kind: "shape",
      position: [200, 30],
      z: 1,
      geometry: {
        kind: "triangle",
        vertices: [
          [0, 60],
          [40, 0],
          [80, 60],
        ],
      },
      style,
    };
    const rotated: CanvasRecord = {
      ...box,
      geometry: { kind: "rectangle", width: 100, height: 60, rotation: -30 },
    };
    const moved: CanvasRecord = {
      ...triangle,
      geometry: {
        kind: "triangle",
        vertices: [
          [0, 60],
          [50, 0],
          [80, 60],
        ],
      },
    };
    const files = (...records: CanvasRecord[]) =>
      new Map([[CANVAS_PATH, Buffer.from(serializeCanvasJsonLines(records))]]);

    const merged = mergeCanonicalFiles(
      files(box, triangle),
      files(rotated, triangle),
      files(box, moved),
    );
    expect(merged.conflicts).toEqual([]);
    expect(merged.files.get(CANVAS_PATH)?.toString()).toBe(
      serializeCanvasJsonLines([rotated, moved]),
    );

    const conflicting = mergeCanonicalFiles(
      files(box, triangle),
      files(rotated, triangle),
      files({ ...box, geometry: { kind: "rectangle", width: 100, height: 60 } }, triangle),
    );
    expect(conflicting.conflicts).toMatchObject([
      { kind: "canvas-record", path: `${CANVAS_PATH}#${LINE_ID}` },
    ]);
  });

  it("merges a lock on one side with an edit on the other", () => {
    const line: CanvasRecord = {
      id: LINE_ID,
      kind: "shape",
      position: [20, 30],
      z: 0,
      geometry: { kind: "line", start: [0, 0], end: [100, 80] },
      style: { strokeColor: "#111111", strokeWidth: 2, fillColor: null, opacity: 1 },
    };
    const moved: CanvasRecord = { ...line, position: [40, 50] };
    const files = (record: CanvasRecord) =>
      new Map([[CANVAS_PATH, Buffer.from(serializeCanvasJsonLines([record]))]]);

    const result = mergeCanonicalFiles(files(line), files({ ...line, locked: true }), files(moved));
    expect(result.conflicts).toEqual([]);
    expect(result.files.get(CANVAS_PATH)?.toString()).toBe(
      serializeCanvasJsonLines([{ ...moved, locked: true }]),
    );

    const unlocked = mergeCanonicalFiles(
      files({ ...line, locked: true }),
      files(line),
      files({ ...moved, locked: true }),
    );
    expect(unlocked.conflicts).toEqual([]);
    expect(unlocked.files.get(CANVAS_PATH)?.toString()).toBe(serializeCanvasJsonLines([moved]));

    const withoutBase = mergeCanonicalFilesWithGitHubBase(
      files({ ...line, locked: true }),
      files(line),
    );
    expect(withoutBase.conflicts).toEqual([]);
    expect(withoutBase.files.get(CANVAS_PATH)?.toString()).toContain('"locked":true');
  });

  it("merges independent board card edits and conflicts on the same card field", () => {
    let counter = 0;
    const nextId = () => `00000000-0000-4000-8000-${(counter++).toString(16).padStart(12, "0")}`;
    const card = "00000000-0000-4000-8000-0000000000aa";
    const base = addBoardCard(
      createBoardRecord(LINE_ID, { x: 0, y: 0 }, nextId),
      "00000000-0000-4000-8000-000000000000",
      card,
      "Base",
    );
    const [todo, doing] = orderedBoardColumns(base).map(([id]) => id);
    const files = (record: BoardCanvasRecord) =>
      new Map([[CANVAS_PATH, Buffer.from(serializeCanvasJsonLines([record]))]]);
    const local = addBoardCard(base, todo!, "00000000-0000-4000-8000-0000000000bb", "Local");
    const remote = addBoardCard(
      renameBoardCard(base, card, "Renamed"),
      doing!,
      "00000000-0000-4000-8000-0000000000cc",
      "Remote",
    );

    const result = mergeCanonicalFiles(files(base), files(local), files(remote));
    expect(result.conflicts).toEqual([]);
    const merged = result.files.get(CANVAS_PATH)!.toString();
    expect(merged).toContain('"Local"');
    expect(merged).toContain('"Remote"');
    expect(merged).toContain('"Renamed"');

    const clash = mergeCanonicalFiles(
      files(base),
      files(renameBoardCard(base, card, "Mine")),
      files(renameBoardCard(base, card, "Theirs")),
    );
    expect(clash.conflicts).toMatchObject([
      { kind: "canvas-record", path: `${CANVAS_PATH}#${LINE_ID}`, editable: true },
    ]);
  });

  it("merges different card detail fields and keeps card notes files", () => {
    let counter = 0;
    const nextId = () => `00000000-0000-4000-8000-${(counter++).toString(16).padStart(12, "0")}`;
    const card = "00000000-0000-4000-8000-0000000000aa";
    const board = createBoardRecord(LINE_ID, { x: 0, y: 0 }, nextId);
    const base = addBoardCard(board, orderedBoardColumns(board)[0]![0], card, "Card");
    const notePath = CANVAS_PATH.replace("canvas.jsonl", `markdown/${card}.md`);
    const canvas = (record: BoardCanvasRecord) => Buffer.from(serializeCanvasJsonLines([record]));
    const local = new Map([
      [CANVAS_PATH, canvas(setBoardCardDetail(base, card, "due", "2026-12-20"))],
    ]);
    const remote = new Map([
      [
        CANVAS_PATH,
        canvas(
          setBoardCardDetail(setBoardCardDetail(base, card, "priority", "5"), card, "notes", true),
        ),
      ],
      [notePath, Buffer.from("Remote notes\n")],
    ]);

    const result = mergeCanonicalFiles(new Map([[CANVAS_PATH, canvas(base)]]), local, remote);
    expect(result.conflicts).toEqual([]);
    const merged = result.files.get(CANVAS_PATH)!.toString();
    expect(merged).toContain('"due":"2026-12-20"');
    expect(merged).toContain('"priority":"5"');
    expect(merged).toContain('"notes":true');
    expect(result.files.get(notePath)?.toString()).toBe("Remote notes\n");
  });

  it("reports a same-field change instead of silently selecting a winner", () => {
    const base = Buffer.from(JSON.stringify({ schemaVersion: 1, title: "Base", metadata: {} }));
    const local = Buffer.from(JSON.stringify({ schemaVersion: 1, title: "Local", metadata: {} }));
    const remote = Buffer.from(JSON.stringify({ schemaVersion: 1, title: "Remote", metadata: {} }));

    const result = mergeCanonicalFiles(
      new Map([["page.json", base]]),
      new Map([["page.json", local]]),
      new Map([["page.json", remote]]),
    );

    expect(result.conflicts).toMatchObject([
      { kind: "canonical-field", path: "page.json.title", editable: false },
    ]);
    expect(result.files.get("page.json")?.toString()).toContain('"title": "Local"');
  });

  it("does not label delete-versus-edit canvas files as visually editable", () => {
    const base = Buffer.from(serializeCanvasJsonLines([]));
    const remote = Buffer.from(
      serializeCanvasJsonLines([
        {
          id: LINE_ID,
          kind: "shape",
          position: [20, 30],
          z: 0,
          geometry: { kind: "line", start: [0, 0], end: [100, 80] },
          style: { strokeColor: "#111111", strokeWidth: 2, fillColor: null, opacity: 1 },
        },
      ]),
    );

    const result = mergeCanonicalFiles(
      new Map([[CANVAS_PATH, base]]),
      new Map(),
      new Map([[CANVAS_PATH, remote]]),
    );

    expect(result.conflicts).toMatchObject([
      { kind: "canonical-file", path: CANVAS_PATH, editable: false },
    ]);
  });

  it("preserves local-only section metadata when combining with a GitHub base", () => {
    const sectionPath = "sections/123e4567-e89b-42d3-a456-426614174001/section.json";
    const local = Buffer.from(
      JSON.stringify({
        schemaVersion: 2,
        id: "123e4567-e89b-42d3-a456-426614174001",
        title: "Local section",
        pageIds: ["223e4567-e89b-42d3-a456-426614174004"],
        metadata: { "squillpad:section-color": "#ef4444" },
      }),
    );
    const remote = Buffer.from(
      JSON.stringify({
        schemaVersion: 2,
        id: "123e4567-e89b-42d3-a456-426614174001",
        title: "Remote section",
        pageIds: ["323e4567-e89b-42d3-a456-426614174002"],
        metadata: { "remote-setting": true },
      }),
    );

    const result = mergeCanonicalFilesWithGitHubBase(
      new Map([[sectionPath, local]]),
      new Map([[sectionPath, remote]]),
    );

    expect(result.conflicts).toEqual([]);
    expect(JSON.parse(result.files.get(sectionPath)!.toString("utf8"))).toMatchObject({
      title: "Remote section",
      pageIds: ["323e4567-e89b-42d3-a456-426614174002", "223e4567-e89b-42d3-a456-426614174004"],
      metadata: {
        "remote-setting": true,
        "squillpad:section-color": "#ef4444",
      },
    });
  });
});
