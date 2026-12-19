import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYER,
  addBoardCard,
  createBoardRecord,
  orderedBoardColumns,
  setBoardCardDetail,
  type BoardCanvasRecord,
  type CanvasRecord,
} from "@squillpad/core-model";
import * as Y from "yjs";

import {
  PageMutationError,
  applyPageMutation,
  createPageDocument,
  materializePageDocument,
  recordOperations,
  updateMarkdownSource,
  type PageRecordOperation,
  type SynchronizedPageContent,
} from "./index";

const MARKDOWN_ID = "323e4567-e89b-42d3-a456-426614174002";
const SHAPE_ID = "523e4567-e89b-42d3-a456-426614174004";
const INK_ID = "623e4567-e89b-42d3-a456-426614174005";
const LAYER_ID = "723e4567-e89b-42d3-a456-426614174006";
const BOARD_ID = "823e4567-e89b-42d3-a456-426614174007";
const NEW_ID = "923e4567-e89b-42d3-a456-426614174008";

const shape: CanvasRecord = {
  id: SHAPE_ID,
  kind: "shape",
  position: [20, 30],
  z: 1,
  geometry: { kind: "rectangle", width: 80, height: 40 },
  style: { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1 },
};
const note: CanvasRecord = {
  id: MARKDOWN_ID,
  kind: "markdown",
  position: [2, 3],
  z: 0,
  width: 320,
  height: 160,
  source: `markdown/${MARKDOWN_ID}.md`,
};
const initial: SynchronizedPageContent = {
  layers: [
    DEFAULT_LAYER,
    { ...DEFAULT_LAYER, id: LAYER_ID, name: "Hidden", order: 1, visible: false },
  ],
  canvas: [note, shape],
  markdown: { [MARKDOWN_ID]: "Hello" },
};

function ink(id: string, z: number, layerId?: string): CanvasRecord {
  return {
    id,
    kind: "ink",
    position: [100, 100],
    z,
    ...(layerId ? { layerId } : {}),
    points: [
      [0, 0],
      [5, 5],
      [10, 4],
    ],
    style: { color: "#000000", width: 2, opacity: 1, highlighter: false },
  } as CanvasRecord;
}

function batch(document: Y.Doc, operations: readonly PageRecordOperation[]) {
  return applyPageMutation(document, { kind: "batch", operations });
}

function rejection(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof PageMutationError) return error.reason;
    throw error;
  }
  return undefined;
}

let generated = 0;
function nextId(): string {
  generated += 1;
  return `a23e4567-e89b-42d3-a456-${generated.toString(16).padStart(12, "0")}`;
}

describe("page record mutations", () => {
  it("inserts, patches and removes records by ID with the same result as a full page", () => {
    const document = createPageDocument(initial);
    const hidden = ink(INK_ID, 2, LAYER_ID);
    const updates: Uint8Array[] = [];
    document.on("update", (update: Uint8Array) => updates.push(update));

    const result = batch(document, [
      { type: "insert", record: hidden },
      { type: "patch", id: SHAPE_ID, set: { position: [40, 50] }, unset: [] },
      { type: "patch", id: MARKDOWN_ID, set: { locked: true } },
    ]);
    expect(updates).toHaveLength(1);
    expect(result).toEqual({
      kind: "batch",
      changedRecordIds: [INK_ID, SHAPE_ID, MARKDOWN_ID],
      removedRecordIds: [],
      changedSourceIds: [],
      removedSourceIds: [],
    });
    expect(materializePageDocument(document)).toEqual({
      ...initial,
      canvas: [{ ...note, locked: true }, { ...shape, position: [40, 50] }, hidden],
    });

    batch(document, [
      { type: "patch", id: MARKDOWN_ID, unset: ["locked"] },
      { type: "remove", id: MARKDOWN_ID },
      { type: "remove", id: MARKDOWN_ID },
    ]);
    const page = materializePageDocument(document);
    expect(page.canvas.map((record) => record.id)).toEqual([SHAPE_ID, INK_ID]);
    expect(page.markdown).toEqual({});
    expect(document.getMap("markdown").has(MARKDOWN_ID)).toBe(false);
  });

  it("rejects a whole batch without writing when any record or page invariant fails", () => {
    const document = createPageDocument(initial);
    const before = Y.encodeStateAsUpdate(document);
    const added = ink(NEW_ID, 3);
    const markdown = { ...note, id: NEW_ID, source: `markdown/${NEW_ID}.md` } as CanvasRecord;
    const cases: [string, PageRecordOperation[]][] = [
      [
        "invalid-record",
        [
          { type: "insert", record: added },
          { type: "patch", id: SHAPE_ID, set: { z: 0.5 } },
        ],
      ],
      ["duplicate-id", [{ type: "insert", record: { ...added, id: SHAPE_ID } }]],
      [
        "missing-record",
        [
          { type: "insert", record: added },
          { type: "patch", id: INK_ID, set: { z: 4 } },
        ],
      ],
      ["identity-change", [{ type: "patch", id: SHAPE_ID, set: { kind: "image" } }]],
      ["unknown-layer", [{ type: "insert", record: { ...added, layerId: INK_ID } }]],
      ["unknown-layer", [{ type: "patch", id: SHAPE_ID, set: { layerId: INK_ID } }]],
      ["missing-source", [{ type: "insert", record: markdown }]],
      ["unexpected-source", [{ type: "insert", record: added, sources: { [NEW_ID]: "x" } }]],
      [
        "duplicate-id",
        [
          { type: "insert", record: added },
          { type: "remove", id: NEW_ID },
        ],
      ],
    ];
    for (const [reason, operations] of cases) {
      expect(rejection(() => batch(document, operations))).toBe(reason);
    }
    expect(Y.encodeStateAsUpdate(document)).toEqual(before);
    expect(materializePageDocument(document)).toEqual(initial);
  });

  it("writes the sources of new Markdown blocks and card notes and retires removed ones", () => {
    let board = createBoardRecord(BOARD_ID, { x: 400, y: 0 }, nextId);
    const [todo] = orderedBoardColumns(board).map(([id]) => id);
    const card = nextId();
    board = addBoardCard(board, todo!, card, "Card");
    const document = createPageDocument({
      ...initial,
      canvas: [...initial.canvas, { ...board, z: 2 }],
    });
    const stored = materializePageDocument(document).canvas.find(
      (record) => record.id === BOARD_ID,
    ) as BoardCanvasRecord;
    const block = { ...note, id: NEW_ID, z: 3, source: `markdown/${NEW_ID}.md` } as CanvasRecord;
    const withNotes = setBoardCardDetail(stored, card, "notes", true);

    const operations = recordOperations(
      { inserted: [block], updated: [{ before: stored, after: withNotes }], removed: [] },
      (id) => (id === NEW_ID ? "New block" : ""),
    );
    expect(operations.find((operation) => operation.type === "patch")).toEqual({
      type: "patch",
      id: BOARD_ID,
      set: { cards: withNotes.cards },
      sources: { [card]: "" },
    });
    batch(document, operations);
    updateMarkdownSource(document, card, "Card notes");
    expect(materializePageDocument(document).markdown).toEqual({
      [MARKDOWN_ID]: "Hello",
      [NEW_ID]: "New block",
      [card]: "Card notes",
    });

    // A card note may not reuse an object ID, and a new object may not reuse a note ID.
    const clash = {
      ...withNotes,
      cards: { ...withNotes.cards, [SHAPE_ID]: { ...withNotes.cards[card]!, notes: true } },
    };
    expect(
      rejection(() =>
        batch(document, [
          { type: "patch", id: BOARD_ID, set: { cards: clash.cards }, sources: { [SHAPE_ID]: "" } },
        ]),
      ),
    ).toBe("duplicate-id");
    expect(rejection(() => batch(document, [{ type: "insert", record: ink(card, 9) }]))).toBe(
      "duplicate-id",
    );

    batch(document, [
      { type: "patch", id: BOARD_ID, set: { cards: stored.cards } },
      { type: "remove", id: NEW_ID },
    ]);
    expect(materializePageDocument(document).markdown).toEqual({ [MARKDOWN_ID]: "Hello" });
  });

  it("merges concurrent edits and keeps typed text and remote records", () => {
    const left = createPageDocument(initial);
    const right = new Y.Doc();
    Y.applyUpdate(right, Y.encodeStateAsUpdate(left));
    const remote = ink(INK_ID, 5);
    const local = ink(NEW_ID, 4);

    batch(left, [
      { type: "patch", id: SHAPE_ID, set: { position: [1, 1] } },
      { type: "insert", record: local },
    ]);
    updateMarkdownSource(left, MARKDOWN_ID, "Hello from left");
    batch(right, [
      { type: "patch", id: SHAPE_ID, set: { style: { ...shape.style, strokeWidth: 4 } } },
      { type: "patch", id: MARKDOWN_ID, set: { width: 400 } },
      { type: "insert", record: remote },
    ]);
    updateMarkdownSource(right, MARKDOWN_ID, "Hello\nright");
    exchange(left, right);

    const merged = materializePageDocument(left);
    expect(merged).toEqual(materializePageDocument(right));
    expect(merged.canvas.map((record) => record.id)).toEqual([
      MARKDOWN_ID,
      SHAPE_ID,
      NEW_ID,
      INK_ID,
    ]);
    expect(merged.canvas[0]).toMatchObject({ width: 400 });
    expect(merged.canvas[1]).toMatchObject({ position: [1, 1], style: { strokeWidth: 4 } });
    expect(merged.markdown[MARKDOWN_ID]).toContain("left");
    expect(merged.markdown[MARKDOWN_ID]).toContain("right");

    // A patch to a record a collaborator removed is rejected rather than resurrecting it.
    batch(right, [{ type: "remove", id: INK_ID }]);
    exchange(left, right);
    expect(rejection(() => batch(left, [{ type: "patch", id: INK_ID, set: { z: 9 } }]))).toBe(
      "missing-record",
    );
  });

  it("reads only the records a batch names", () => {
    const records = Array.from({ length: 50 }, (_, index) =>
      ink(`b23e4567-e89b-42d3-a456-${index.toString(16).padStart(12, "0")}`, index),
    );
    const document = createPageDocument({ canvas: records, markdown: {} });
    const work: Record<string, number> = {};
    globalThis.__squillpadCanvasMeasurement = { work };
    try {
      batch(document, [{ type: "patch", id: records[3]!.id, set: { position: [7, 7] } }]);
    } finally {
      globalThis.__squillpadCanvasMeasurement = undefined;
    }
    expect(work).toEqual({ "synchronization.recordsReconciled": 1 });
  });
});

function exchange(left: Y.Doc, right: Y.Doc): void {
  const leftUpdate = Y.encodeStateAsUpdate(left, Y.encodeStateVector(right));
  const rightUpdate = Y.encodeStateAsUpdate(right, Y.encodeStateVector(left));
  Y.applyUpdate(left, rightUpdate);
  Y.applyUpdate(right, leftUpdate);
}
