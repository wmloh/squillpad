import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYER,
  instantiateDiagramPreset,
  diagramCatalogEntry,
  materializeNativeDiagram,
  reconstructNativeDiagram,
  addBoardCard,
  boardColumnCards,
  createBoardRecord,
  deleteBoardColumn,
  moveBoardCard,
  orderedBoardColumns,
  renameBoardCard,
  setBoardCardDetail,
  updateBoardCardComment,
  type BoardCanvasRecord,
} from "@squillpad/core-model";
import * as Y from "yjs";

import {
  createPageDocument,
  materializePageDocument,
  observePageProjection,
  reconcilePageContentById,
  pageRoomId,
  parsePageRoomId,
  replacePageContent,
  updateMarkdownSource,
  type SynchronizedPageContent,
} from "./index";

const PROJECT_ID = "018f1f2e-7c8a-7b1c-8d2e-3f4a5b6c7d8e";
const PAGE_ID = "223e4567-e89b-42d3-a456-426614174001";
const MARKDOWN_ID = "323e4567-e89b-42d3-a456-426614174002";
const SHAPE_ID = "523e4567-e89b-42d3-a456-426614174004";
const IMAGE_ID = "623e4567-e89b-42d3-a456-426614174005";

const initial: SynchronizedPageContent = {
  canvas: [
    {
      id: MARKDOWN_ID,
      kind: "markdown",
      position: [2, 3],
      z: 0,
      width: 320,
      height: 160,
      source: `markdown/${MARKDOWN_ID}.md`,
    },
    {
      id: SHAPE_ID,
      kind: "shape",
      position: [20, 30],
      z: 1,
      geometry: { kind: "rectangle", width: 80, height: 40 },
      style: { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1 },
    },
  ],
  markdown: { [MARKDOWN_ID]: "Hello" },
};

describe("page synchronization document", () => {
  it("preserves concurrent page-slot insertions and projects slot-only edits", () => {
    const page = { ...initial, pageSlots: [PAGE_ID] };
    const left = createPageDocument(page);
    const right = createPageDocument();
    Y.applyUpdate(right, Y.encodeStateAsUpdate(left));
    const projection = observePageProjection(left, () => undefined);
    projection.refresh();
    replacePageContent(left, { ...page, pageSlots: [PAGE_ID, SHAPE_ID] });
    replacePageContent(right, { ...page, pageSlots: [PAGE_ID, IMAGE_ID] });
    Y.applyUpdate(left, Y.encodeStateAsUpdate(right));
    Y.applyUpdate(right, Y.encodeStateAsUpdate(left));
    const merged = materializePageDocument(left);
    expect(merged.pageSlots).toHaveLength(3);
    expect(new Set(merged.pageSlots)).toEqual(new Set([PAGE_ID, SHAPE_ID, IMAGE_ID]));
    expect(materializePageDocument(right)).toEqual(merged);
    expect(projection.read()).toEqual(merged);
    reconcilePageContentById(left, page, { ...page, pageSlots: [MARKDOWN_ID, PAGE_ID] });
    expect(materializePageDocument(left).pageSlots).toEqual([MARKDOWN_ID, ...merged.pageSlots!]);
    reconcilePageContentById(left, materializePageDocument(left), page);
    expect(projection.read()).toEqual(page);
    projection.dispose();
    left.destroy();
    right.destroy();
  });

  it("keeps one slot when two people move the same page at once", () => {
    const page = { ...initial, pageSlots: [PAGE_ID, SHAPE_ID, IMAGE_ID] };
    const left = createPageDocument(page);
    const right = createPageDocument();
    const exchange = () => {
      Y.applyUpdate(left, Y.encodeStateAsUpdate(right));
      Y.applyUpdate(right, Y.encodeStateAsUpdate(left));
    };
    exchange();
    reconcilePageContentById(left, page, { ...page, pageSlots: [SHAPE_ID, PAGE_ID, IMAGE_ID] });
    reconcilePageContentById(right, page, { ...page, pageSlots: [SHAPE_ID, IMAGE_ID, PAGE_ID] });
    exchange();
    const merged = materializePageDocument(left);
    expect([...merged.pageSlots!].sort()).toEqual([...page.pageSlots].sort());
    expect(materializePageDocument(right)).toEqual(merged);
    for (const pageSlots of [
      [SHAPE_ID, IMAGE_ID, PAGE_ID],
      [PAGE_ID, IMAGE_ID, SHAPE_ID],
    ]) {
      const current = materializePageDocument(left);
      reconcilePageContentById(left, current, { ...current, pageSlots });
      expect(materializePageDocument(left).pageSlots).toEqual(pageSlots);
    }
    left.destroy();
    right.destroy();
  });

  it("merges simultaneous layer fields and reconciles deletion by ID", () => {
    const layer = { ...DEFAULT_LAYER, id: IMAGE_ID, name: "Notes", order: 1 };
    const page = {
      ...initial,
      layers: [DEFAULT_LAYER, layer],
      canvas: initial.canvas.map((record) => ({ ...record, layerId: layer.id })),
    };
    const a = createPageDocument(page),
      b = createPageDocument();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    replacePageContent(a, { ...page, layers: [DEFAULT_LAYER, { ...layer, locked: true }] });
    replacePageContent(b, { ...page, layers: [DEFAULT_LAYER, { ...layer, name: "Draft" }] });
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    const merged = materializePageDocument(a);
    expect(merged).toEqual({
      ...page,
      layers: [DEFAULT_LAYER, { ...layer, locked: true, name: "Draft" }],
    });
    reconcilePageContentById(a, merged, initial);
    expect(materializePageDocument(a)).toEqual(initial);
  });
  it("removes a layer's opacity when it returns to fully opaque", () => {
    const layer = { ...DEFAULT_LAYER, id: IMAGE_ID, name: "Sketch", order: 1 };
    const page = { ...initial, layers: [DEFAULT_LAYER, layer] };
    const faded = { ...page, layers: [DEFAULT_LAYER, { ...layer, opacity: 0.3 }] };
    const document = createPageDocument(page);
    replacePageContent(document, faded);
    expect(materializePageDocument(document).layers).toEqual(faded.layers);
    replacePageContent(document, page);
    expect(materializePageDocument(document).layers).toEqual(page.layers);
    reconcilePageContentById(document, page, faded);
    reconcilePageContentById(document, faded, page);
    expect(materializePageDocument(document).layers).toEqual(page.layers);
  });
  it("round-trips canonical page content without leaking Yjs metadata", () => {
    const document = createPageDocument(initial);

    expect(materializePageDocument(document)).toEqual(initial);
    expect(JSON.stringify(materializePageDocument(document))).not.toContain("clientID");
    expect(pageRoomId(PROJECT_ID, PROJECT_ID, PAGE_ID)).toBe(
      `${PROJECT_ID}:${PROJECT_ID}:${PAGE_ID}`,
    );
    expect(parsePageRoomId(`${PROJECT_ID}:${PROJECT_ID}:${PAGE_ID}`)).toEqual({
      generation: PROJECT_ID,
      projectId: PROJECT_ID,
      pageId: PAGE_ID,
    });
    expect(parsePageRoomId(`${PROJECT_ID}:${PAGE_ID}`)).toBeUndefined();
    document.destroy();
  });

  it("round-trips image asset references through the shared page document", () => {
    const image: SynchronizedPageContent = {
      canvas: [
        {
          id: IMAGE_ID,
          kind: "image",
          position: [12, 18],
          z: 0,
          width: 64,
          height: 48,
          asset: `assets/${"a".repeat(64)}.png`,
        },
      ],
      markdown: {},
    };
    const document = createPageDocument(image);

    expect(materializePageDocument(document)).toEqual(image);
    document.destroy();
  });

  it("merges independent edits to different canvas objects without data loss", () => {
    const [left, right] = forkPage(initial);
    const leftPage = materializePageDocument(left);
    replacePageContent(left, {
      ...leftPage,
      canvas: leftPage.canvas.map((record) =>
        record.id === MARKDOWN_ID ? { ...record, position: [12, 13] } : record,
      ),
    });
    const rightPage = materializePageDocument(right);
    replacePageContent(right, {
      ...rightPage,
      canvas: rightPage.canvas.map((record) =>
        record.id === SHAPE_ID ? { ...record, position: [40, 50] } : record,
      ),
    });

    exchange(left, right);

    expect(materializePageDocument(left)).toEqual(materializePageDocument(right));
    expect(materializePageDocument(left).canvas.map((record) => record.position)).toEqual([
      [12, 13],
      [40, 50],
    ]);
    left.destroy();
    right.destroy();
  });

  it("synchronizes locking alongside a concurrent edit and drops the flag on unlock", () => {
    const [left, right] = forkPage(initial);
    const leftPage = materializePageDocument(left);
    replacePageContent(left, {
      ...leftPage,
      canvas: leftPage.canvas.map((record) =>
        record.id === SHAPE_ID ? { ...record, locked: true } : record,
      ),
    });
    const rightPage = materializePageDocument(right);
    replacePageContent(right, {
      ...rightPage,
      canvas: rightPage.canvas.map((record) =>
        record.id === MARKDOWN_ID ? { ...record, position: [8, 9] } : record,
      ),
    });

    exchange(left, right);

    const merged = materializePageDocument(right);
    expect(merged.canvas.find((record) => record.id === SHAPE_ID)?.locked).toBe(true);
    expect(merged.canvas.find((record) => record.id === MARKDOWN_ID)?.position).toEqual([8, 9]);
    replacePageContent(right, { ...merged, canvas: initial.canvas });
    exchange(left, right);
    expect(materializePageDocument(left)).toEqual(initial);
    left.destroy();
    right.destroy();
  });

  it.each([
    ["hi 😀!", "hi 😁!"],
    ["😀", "👀"],
    ["😀", "😁😀"],
    ["😀😀", "😀"],
  ])("keeps emoji whole when Markdown changes from %s to %s", (before, after) => {
    const [left, right] = forkPage({ ...initial, markdown: { [MARKDOWN_ID]: before } });
    updateMarkdownSource(left, MARKDOWN_ID, after);
    exchange(left, right);
    expect(materializePageDocument(left).markdown[MARKDOWN_ID]).toBe(after);
    expect(materializePageDocument(right).markdown[MARKDOWN_ID]).toBe(after);
  });

  it("converges concurrent Markdown insertions made by independent clients", () => {
    const [left, right] = forkPage(initial);
    updateMarkdownSource(left, MARKDOWN_ID, "Hello left");
    updateMarkdownSource(right, MARKDOWN_ID, "right Hello");

    exchange(left, right);

    const leftText = materializePageDocument(left).markdown[MARKDOWN_ID];
    expect(leftText).toBe(materializePageDocument(right).markdown[MARKDOWN_ID]);
    expect(leftText).toContain("left");
    expect(leftText).toContain("right");
    left.destroy();
    right.destroy();
  });

  it("reconciles external canonical IDs without replacing unrelated local edits", () => {
    const document = createPageDocument(initial);
    const local = materializePageDocument(document);
    replacePageContent(document, {
      ...local,
      canvas: local.canvas.map((record) =>
        record.id === SHAPE_ID ? { ...record, position: [90, 91] } : record,
      ),
    });
    reconcilePageContentById(document, initial, {
      ...initial,
      markdown: { [MARKDOWN_ID]: "Edited outside" },
    });

    const reconciled = materializePageDocument(document);
    expect(reconciled.markdown[MARKDOWN_ID]).toBe("Edited outside");
    expect(reconciled.canvas.find((record) => record.id === SHAPE_ID)?.position).toEqual([90, 91]);
    document.destroy();
  });
});

describe("Kanban board synchronization", () => {
  const BOARD_ID = "723e4567-e89b-42d3-a456-426614174007";
  let counter = 0;
  const nextId = () => `00000000-0000-4000-8000-${(counter++).toString(16).padStart(12, "0")}`;
  const boardOf = (document: Y.Doc) =>
    materializePageDocument(document).canvas.find(
      (record): record is BoardCanvasRecord => record.kind === "board",
    )!;
  const edit = (document: Y.Doc, update: (board: BoardCanvasRecord) => BoardCanvasRecord) => {
    const content = materializePageDocument(document);
    replacePageContent(document, {
      ...content,
      canvas: content.canvas.map((record) => (record.kind === "board" ? update(record) : record)),
    });
  };
  const titles = (board: BoardCanvasRecord, columnId: string) =>
    boardColumnCards(board, columnId).map(([, card]) => card.title);

  it("keeps concurrent card adds, moves and renames from different collaborators", () => {
    let board = createBoardRecord(BOARD_ID, { x: 0, y: 0 }, nextId);
    const [todo, doing] = orderedBoardColumns(board).map(([id]) => id);
    const [first, second] = [nextId(), nextId()];
    board = addBoardCard(board, todo!, first, "First");
    board = addBoardCard(board, todo!, second, "Second");
    const [left, right] = forkPage({ canvas: [board], markdown: {} });

    const [leftAdd, rightAdd] = [nextId(), nextId()];
    edit(left, (current) => addBoardCard(current, todo!, leftAdd, "Left card"));
    edit(left, (current) => moveBoardCard(current, first, doing!, 0));
    edit(right, (current) => addBoardCard(current, doing!, rightAdd, "Right card"));
    edit(right, (current) => renameBoardCard(current, second, "Second, renamed"));
    exchange(left, right);

    for (const document of [left, right]) {
      const merged = boardOf(document);
      expect(titles(merged, todo!)).toEqual(["Second, renamed", "Left card"]);
      expect(titles(merged, doing!).sort()).toEqual(["First", "Right card"]);
    }
    expect(boardOf(left)).toEqual(boardOf(right));
  });

  it("merges concurrent card detail edits and synchronizes card notes", () => {
    let board = createBoardRecord(BOARD_ID, { x: 0, y: 0 }, nextId);
    const [todo] = orderedBoardColumns(board).map(([id]) => id);
    const card = nextId();
    board = addBoardCard(board, todo!, card, "Card");
    const [left, right] = forkPage({ canvas: [board], markdown: {} });

    edit(left, (current) => setBoardCardDetail(current, card, "due", "2026-12-20"));
    edit(right, (current) => setBoardCardDetail(current, card, "assignee", "Ada"));
    const content = materializePageDocument(left);
    replacePageContent(left, {
      ...content,
      canvas: content.canvas.map((record) =>
        record.kind === "board" ? setBoardCardDetail(record, card, "notes", true) : record,
      ),
      markdown: { ...content.markdown, [card]: "" },
    });
    updateMarkdownSource(left, card, "Notes with [[Page]]");
    exchange(left, right);

    for (const document of [left, right]) {
      const merged = materializePageDocument(document);
      const mergedCard = boardOf(document).cards[card]!;
      expect(mergedCard).toMatchObject({ due: "2026-12-20", assignee: "Ada", notes: true });
      expect(merged.markdown[card]).toBe("Notes with [[Page]]");
    }

    const latest = materializePageDocument(right);
    const { [card]: _removed, ...markdown } = latest.markdown;
    replacePageContent(right, {
      ...latest,
      canvas: latest.canvas.map((record) =>
        record.kind === "board" ? setBoardCardDetail(record, card, "notes", undefined) : record,
      ),
      markdown,
    });
    exchange(left, right);
    expect(materializePageDocument(left).markdown[card]).toBeUndefined();
  });

  it("merges simultaneous first comments and preserves a new post when another is deleted", () => {
    const board = createBoardRecord(BOARD_ID, { x: 0, y: 0 }, nextId);
    const [todo] = orderedBoardColumns(board).map(([id]) => id);
    const cardId = nextId();
    const [left, right] = forkPage({
      canvas: [addBoardCard(board, todo!, cardId, "Card")],
      markdown: {},
    });
    const [first, second, third] = [nextId(), nextId(), nextId()];
    const post = (document: Y.Doc, id: string, author: string) =>
      edit(document, (current) =>
        updateBoardCardComment(current, cardId, id, author, () => ({
          author,
          authorId: author,
          source: "**Status**",
          createdAt: "2026-12-17T10:15:00.000Z",
        })),
      );
    post(left, first, "ada");
    post(right, second, "sam");
    exchange(left, right);
    expect(Object.keys(boardOf(left).cards[cardId]!.comments!).sort()).toEqual(
      [first, second].sort(),
    );

    edit(left, (current) =>
      updateBoardCardComment(current, cardId, second, "ada", () => undefined),
    );
    expect(boardOf(left).cards[cardId]!.comments?.[second]?.author).toBe("sam");
    edit(left, (current) => updateBoardCardComment(current, cardId, first, "ada", () => undefined));
    post(right, third, "sam");
    exchange(left, right);
    expect(Object.keys(boardOf(left).cards[cardId]!.comments!).sort()).toEqual(
      [second, third].sort(),
    );
    expect(boardOf(left)).toEqual(boardOf(right));
  });

  it("keeps a card added to a column that another collaborator deleted", () => {
    const board = createBoardRecord(BOARD_ID, { x: 0, y: 0 }, nextId);
    const [todo, doing] = orderedBoardColumns(board).map(([id]) => id);
    const [left, right] = forkPage({ canvas: [board], markdown: {} });
    const card = nextId();
    edit(left, (current) => deleteBoardColumn(current, doing!));
    edit(right, (current) => addBoardCard(current, doing!, card, "Late card"));
    exchange(left, right);

    const merged = boardOf(left);
    expect(merged.columns[doing!]).toBeUndefined();
    expect(titles(merged, todo!)).toEqual(["Late card"]);
  });
});

function forkPage(content: SynchronizedPageContent): [Y.Doc, Y.Doc] {
  const left = createPageDocument(content);
  const right = new Y.Doc();
  Y.applyUpdate(right, Y.encodeStateAsUpdate(left));
  return [left, right];
}

function exchange(left: Y.Doc, right: Y.Doc): void {
  const leftVector = Y.encodeStateVector(left);
  const rightVector = Y.encodeStateVector(right);
  const leftUpdate = Y.encodeStateAsUpdate(left, rightVector);
  const rightUpdate = Y.encodeStateAsUpdate(right, leftVector);
  Y.applyUpdate(left, rightUpdate);
  Y.applyUpdate(right, leftUpdate);
}

it("keeps the complete source graph and stable native identities in an encoded replica", () => {
  let counter = 0;
  const id = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;
  const document = {
    version: 1 as const,
    items: instantiateDiagramPreset(diagramCatalogEntry("data-matrix")!).items,
  };
  const records = materializeNativeDiagram(document, [123.456, 234.567], {
    groupId: id(),
    revision: id(),
    z: 1,
    createId: id,
  });
  const host = createPageDocument({ canvas: records, markdown: {} });
  const replica = createPageDocument();
  try {
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(host));
    const restored = reconstructNativeDiagram(materializePageDocument(replica).canvas);
    expect(restored.document).toEqual(document);
    expect(restored.origin).toEqual([123.456, 234.567]);
    expect(restored.members.map((member) => member.id)).toEqual(records.map((member) => member.id));
  } finally {
    host.destroy();
    replica.destroy();
  }
});
