import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYER,
  moveElements,
  resizeElement,
  bringToFront,
  MARKDOWN_COLOR_KEYS,
  addBoardCard,
  boardColumnCards,
  createBoardRecord,
  moveBoardCard,
  orderedBoardColumns,
  type BoardCanvasRecord,
  type CanvasElement,
  type MarkdownColors,
} from "@squillpad/core-model";
import { deleteLayer, layerView, orderWithinLayers } from "./canvas-layers";
import { describeElementChanges, reconcileElementSources } from "./canvas-element-changes";
import { CanvasHistory, type CanvasHistorySnapshot, type PageSnapshot } from "./canvas-history";
import { createInkRecord, DEFAULT_INK_STYLE } from "./ink-engine";
import { createShapeRecord } from "./drawing-tools";
import { DEFAULT_PROFILE_DRAWING_PALETTES } from "./drawing-preferences";

const text: CanvasElement = {
  id: "text",
  kind: "markdown",
  position: [10, 20],
  width: 200,
  height: 72,
  z: 0,
  source: "markdown/text.md",
};
const ink = createInkRecord(
  "ink",
  1,
  [
    [20, 30],
    [100, 50],
  ],
  DEFAULT_INK_STYLE,
);
const shape = createShapeRecord(
  "shape",
  2,
  "rectangle",
  { x: 30, y: 40 },
  { x: 80, y: 90 },
  { strokeColor: "#111111", strokeWidth: 2, opacity: 1, fillColor: null },
  false,
);
const initial: PageSnapshot = { elements: [text, ink, shape], sources: { text: "# Hello" } };
const markdownColors: MarkdownColors = Object.fromEntries(
  MARKDOWN_COLOR_KEYS.map((key) => [key, { light: "#111111", dark: "#eeeeee" }]),
) as MarkdownColors;
const markdownStyle = { id: "style", name: "Lecture", colors: markdownColors };
const canvasInitial: CanvasHistorySnapshot = {
  ...initial,
  markdownColorStyles: { styles: [] },
  profileDrawingPalettes: DEFAULT_PROFILE_DRAWING_PALETTES,
};
const canvasSnapshot = (snapshot: PageSnapshot): CanvasHistorySnapshot => ({
  ...snapshot,
  markdownColorStyles: canvasInitial.markdownColorStyles,
  profileDrawingPalettes: canvasInitial.profileDrawingPalettes,
});

describe("canvas history", () => {
  it("undoes one board action at a time and keeps a collaborator's card", () => {
    let counter = 0;
    const nextId = () => `00000000-0000-4000-8000-${(counter++).toString(16).padStart(12, "0")}`;
    const board = createBoardRecord("board", { x: 0, y: 0 }, nextId);
    const [todo, doing] = orderedBoardColumns(board).map(([id]) => id);
    const history = new CanvasHistory();
    const snapshotOf = (record: BoardCanvasRecord) =>
      canvasSnapshot({ elements: [record], sources: {} });
    const titles = (snapshot: CanvasHistorySnapshot, columnId: string) =>
      boardColumnCards(snapshot.elements[0] as BoardCanvasRecord, columnId).map(
        ([, card]) => card.title,
      );

    const added = addBoardCard(board, todo!, "mine", "Mine");
    history.record("page", snapshotOf(board), snapshotOf(added));
    const moved = moveBoardCard(added, "mine", doing!, 0);
    history.record("page", snapshotOf(added), snapshotOf(moved));
    const remote = addBoardCard(moved, todo!, "theirs", "Theirs");

    const afterMoveUndo = history.undo("page", snapshotOf(remote));
    expect(titles(afterMoveUndo, todo!)).toEqual(["Mine", "Theirs"]);
    const afterAddUndo = history.undo("page", afterMoveUndo);
    expect(titles(afterAddUndo, todo!)).toEqual(["Theirs"]);
    expect(titles(history.redo("page", afterAddUndo), todo!)).toEqual(["Mine", "Theirs"]);
  });

  it("stacks layers before z, orders within a layer and keeps effective locks transient", () => {
    const layer = { ...DEFAULT_LAYER, id: "notes", order: 1 };
    const top = { ...text, layerId: layer.id };
    const elements = [top, ink, shape];
    const view = layerView(elements, [DEFAULT_LAYER, { ...layer, locked: true }]);
    expect(view.display(view.elements).map((e) => e.id)).toEqual(["ink", "shape", "text"]);
    expect(view.elements[0]?.locked).toBe(true);
    expect(view.canonical([...view.elements], "default")).toEqual(elements);
    const next = orderWithinLayers(elements, new Set(["ink"]), bringToFront);
    expect(next[0]).toBe(top);
    expect(view.display(next).map((e) => e.id)).toEqual(["shape", "ink", "text"]);
    const hidden = layerView(elements, [DEFAULT_LAYER, { ...layer, visible: false }]);
    expect(hidden.elements).toEqual([ink, shape]);
    expect(hidden.canonical([shape], "default")).toEqual([shape, top]);
  });
  it("undoes moving or deleting a layer with Markdown and protects the default", () => {
    const layer = { ...DEFAULT_LAYER, id: "notes", order: 1 };
    const layers = [DEFAULT_LAYER, layer],
      elements = [{ ...text, layerId: layer.id }];
    expect(deleteLayer(layers, elements, "default", false)).toEqual({ layers, elements });
    for (const move of [true, false]) {
      const history = new CanvasHistory();
      const before = { ...canvasInitial, layers, elements };
      const next = deleteLayer(layers, elements, layer.id, move);
      expect(next.elements).toEqual(move ? [text] : []);
      const after = { ...before, ...next, sources: move ? before.sources : {} };
      history.record("page", before, after);
      expect(history.undo("page", after)).toEqual(before);
    }
  });
  it("undoes and redoes a page insertion with its content shift as one step", () => {
    const history = new CanvasHistory();
    const slots = ["00000000-0000-4000-8000-000000000001"];
    const before = canvasSnapshot({ ...initial, pageSlots: slots });
    const moved = moveElements(initial.elements, new Set(["text", "ink"]), { x: 0, y: 500 });
    const after = canvasSnapshot({
      elements: moved,
      sources: initial.sources,
      pageSlots: ["00000000-0000-4000-8000-000000000002", ...slots],
    });
    history.record("page", before, after);
    const undone = history.undo("page", after);
    expect(undone.pageSlots).toEqual(slots);
    expect(undone.elements).toEqual(initial.elements);
    const redone = history.redo("page", undone);
    expect(redone.pageSlots).toEqual(after.pageSlots);
    expect(redone.elements).toEqual(moved);
  });

  it("previews an undo or redo without consuming history", () => {
    const history = new CanvasHistory();
    const without = canvasSnapshot({ elements: [text, ink], sources: initial.sources });
    history.record("page-a", canvasInitial, without);

    expect(history.preview("page-a", without, false)).toEqual(canvasInitial);
    expect(history.preview("page-a", without, true)).toEqual(without);
    expect(history.preview("page-b", without, false)).toEqual(without);
    expect(history.canUndo("page-a")).toBe(true);
    expect(history.undo("page-a", without)).toEqual(canvasInitial);
    expect(history.preview("page-a", canvasInitial, true)).toEqual(without);
  });

  it("reports image assets that undo or redo on any page can restore", () => {
    const image = (id: string, asset: string): CanvasElement => ({
      id,
      kind: "image",
      position: [0, 0],
      width: 10,
      height: 10,
      z: 3,
      asset,
    });
    const history = new CanvasHistory();
    const deleted = canvasSnapshot({ elements: [text, image("a", "assets/a.png")], sources: {} });
    history.record("page-a", deleted, canvasSnapshot({ elements: [text], sources: {} }));
    const replaced = canvasSnapshot({ elements: [image("b", "assets/b.png")], sources: {} });
    history.record(
      "page-b",
      replaced,
      canvasSnapshot({ elements: [image("b", "assets/c.png")], sources: {} }),
    );
    expect(history.imageAssets()).toEqual(
      new Set(["assets/a.png", "assets/b.png", "assets/c.png"]),
    );
    history.clear();
    expect(history.imageAssets()).toEqual(new Set());
  });

  it("undoes and redoes a complete mixed drag as one transaction", () => {
    const history = new CanvasHistory();
    const ids = new Set(["text", "ink", "shape"]);
    const moved = moveElements(moveElements(initial.elements, ids, { x: 5, y: 7 }), ids, {
      x: 12,
      y: -2,
    });
    const next = { ...initial, elements: moved };
    history.record("page-a", canvasSnapshot(initial), canvasSnapshot(next));
    expect(history.undo("page-a", canvasSnapshot(next))).toEqual(canvasSnapshot(initial));
    expect(history.canUndo("page-a")).toBe(false);
    expect(history.redo("page-a", canvasSnapshot(initial))).toEqual(canvasSnapshot(next));
  });

  it("covers creation, deletion, resizing, style and cross-kind layering", () => {
    const history = new CanvasHistory();
    const states: PageSnapshot[] = [
      { elements: [], sources: {} },
      initial,
      {
        ...initial,
        elements: resizeElement(initial.elements, "text", { x: 10, y: 20, width: 400, height: 72 }),
      },
    ];
    states.push({ ...initial, elements: bringToFront(states.at(-1)!.elements, new Set(["text"])) });
    states.push({
      ...initial,
      elements: states
        .at(-1)!
        .elements.map((element) =>
          element.kind === "ink"
            ? { ...element, style: { ...element.style, color: "#ff0000" } }
            : element,
        ),
    });
    states.push({ elements: [], sources: {} });
    for (let i = 1; i < states.length; i++) {
      history.record("page-a", canvasSnapshot(states[i - 1]!), canvasSnapshot(states[i]!));
    }
    let current = canvasSnapshot(states.at(-1)!);
    for (let i = states.length - 2; i >= 0; i--) {
      current = history.undo("page-a", current);
      expect(current.elements).toEqual(expect.arrayContaining([...states[i]!.elements]));
      expect(current.sources).toEqual(states[i]!.sources);
    }
    for (let i = 1; i < states.length; i++) current = history.redo("page-a", current);
    expect(current).toEqual(canvasSnapshot(states.at(-1)!));
  });

  it("groups nearby typing and splits pauses", () => {
    const history = new CanvasHistory();
    const ab = { ...initial, sources: { text: "ab" } };
    const abc = { ...initial, sources: { text: "abc" } };
    history.recordMarkdownSource("page-a", "text", initial.sources.text, "a", 0);
    history.recordMarkdownSource("page-a", "text", "a", "ab", 100);
    history.recordMarkdownSource("page-a", "text", "ab", "abc", 1000);
    expect(history.undo("page-a", canvasSnapshot(abc))).toEqual(canvasSnapshot(ab));
    expect(history.undo("page-a", canvasSnapshot(ab))).toEqual(canvasSnapshot(initial));
  });

  it("rebases grouped typing after a remote edit and preserves unrelated remote changes", () => {
    const history = new CanvasHistory();
    history.recordMarkdownSource("page-a", "text", initial.sources.text, "Local", 0);
    history.recordMarkdownSource("page-a", "text", "Remote", "Remote plus local", 100);
    const remoteElements = [{ ...text, height: 200 }, shape, ink];
    const latest = canvasSnapshot({
      elements: remoteElements,
      sources: { text: "Remote plus local", other: "Another remote edit" },
    });
    const undone = history.undo("page-a", latest);
    expect(undone.elements).toEqual(remoteElements);
    expect(undone.sources).toEqual({ ...latest.sources, text: "Remote" });
    expect(history.redo("page-a", undone)).toEqual(latest);

    const conflict = { ...latest, sources: { ...latest.sources, text: "A later remote edit" } };
    expect(history.undo("page-a", conflict)).toEqual(conflict);
    expect(history.canRedo("page-a")).toBe(false);
  });

  it("keeps consecutive typing on different pages in separate undo entries", () => {
    const history = new CanvasHistory();
    history.recordMarkdownSource("page-a", "text", undefined, "First page", 0);
    history.recordMarkdownSource("page-b", "text", undefined, "Second page", 100);
    const second = { ...canvasInitial, sources: { text: "Second page" } };
    expect(history.undo("page-b", second).sources).toEqual({});
    expect(history.canUndo("page-a")).toBe(true);
    expect(history.redo("page-b", { ...second, sources: {} })).toEqual(second);
  });

  it("preserves remote objects and unrelated fields and skips conflicting fields", () => {
    const history = new CanvasHistory();
    const moved = {
      ...initial,
      elements: moveElements(initial.elements, new Set(["text"]), { x: 10, y: 10 }),
    };
    history.recordMutation(
      "page-a",
      describeElementChanges(initial.elements, moved.elements),
      canvasSnapshot(initial),
      canvasSnapshot(moved),
    );
    const remote = {
      ...moved,
      elements: moved.elements.map((element) =>
        element.id === "text"
          ? { ...element, height: 123, position: [999, element.position[1]] as const }
          : element,
      ),
      sources: { text: "Remote typing" },
    };
    const undone = history.undo("page-a", canvasSnapshot(remote));
    expect(undone.elements[0]?.position).toEqual([999, 20]);
    expect(undone.elements[0]).toMatchObject({ height: 123 });
    expect(undone.elements[1]).toBe(ink);
    expect(undone.sources.text).toBe("Remote typing");
    expect(history.redo("page-a", undone).elements[0]?.position).toEqual([999, 30]);
  });
});

it("restores a removed board and its card notes from mutation history", () => {
  let counter = 0;
  const nextId = () => `00000000-0000-4000-8000-${(counter++).toString(16).padStart(12, "0")}`;
  const board = createBoardRecord("board", { x: 0, y: 0 }, nextId);
  const [column] = orderedBoardColumns(board);
  const withCard = addBoardCard(board, column![0], "card", "With notes");
  const withNotes: BoardCanvasRecord = {
    ...withCard,
    cards: { card: { ...withCard.cards.card!, notes: true } },
  };
  const before = canvasSnapshot({
    elements: [withNotes, text],
    sources: { card: "Notes", text: "Text" },
  });
  const change = describeElementChanges(before.elements, [text]);
  const after = {
    ...before,
    elements: [text],
    sources: reconcileElementSources(change, before.sources),
  };
  const history = new CanvasHistory();
  history.recordMutation("page", change, before, after);

  expect(after.sources).toEqual({ text: "Text" });
  const undone = history.undo("page", after);
  expect(undone.elements.find((element) => element.id === board.id)).toBe(withNotes);
  expect(undone.sources).toEqual(before.sources);
  expect(history.redo("page", undone)).toEqual(after);
});

it("records only local deltas when external changes arrive during a long gesture", () => {
  const history = new CanvasHistory();
  const first = {
    ...initial,
    elements: moveElements(initial.elements, new Set(["text"]), { x: 5, y: 0 }),
  };
  history.recordMutation(
    "page-a",
    describeElementChanges(initial.elements, first.elements),
    canvasSnapshot(initial),
    canvasSnapshot(first),
    "gesture",
    0,
  );
  const external = { ...first, sources: { text: "Remote edit during drag" } };
  const last = {
    ...external,
    elements: moveElements(external.elements, new Set(["text"]), { x: 5, y: 0 }),
  };
  history.recordMutation(
    "page-a",
    describeElementChanges(external.elements, last.elements),
    canvasSnapshot(external),
    canvasSnapshot(last),
    "gesture",
    0,
  );
  const undone = history.undo("page-a", canvasSnapshot(last));
  expect(undone.elements).toEqual(initial.elements);
  expect(undone.sources.text).toBe("Remote edit during drag");
  expect(history.canUndo("page-a")).toBe(false);
});

it("rebases a grouped field when another writer changed it between local movements", () => {
  const history = new CanvasHistory();
  const first = {
    ...initial,
    elements: moveElements(initial.elements, new Set(["text"]), { x: 5, y: 0 }),
  };
  history.record("page-a", canvasSnapshot(initial), canvasSnapshot(first), "gesture", 0);
  const external = {
    ...first,
    elements: moveElements(first.elements, new Set(["text"]), { x: 100, y: 0 }),
  };
  const last = {
    ...external,
    elements: moveElements(external.elements, new Set(["text"]), { x: 5, y: 0 }),
  };
  history.record("page-a", canvasSnapshot(external), canvasSnapshot(last), "gesture", 0);
  expect(history.undo("page-a", canvasSnapshot(last)).elements).toEqual(external.elements);
});

describe("session canvas history", () => {
  it("combines page changes with shared style and palette changes", () => {
    const history = new CanvasHistory();
    const customPen = {
      ...canvasInitial.profileDrawingPalettes.pen,
      slots: canvasInitial.profileDrawingPalettes.pen.slots.map((slot, index) =>
        index === 0 ? { ...slot, color: "#ff0000" } : slot,
      ),
    };
    const next: CanvasHistorySnapshot = {
      ...canvasInitial,
      markdownColorStyles: { styles: [markdownStyle] },
      profileDrawingPalettes: {
        ...canvasInitial.profileDrawingPalettes,
        pen: customPen,
      },
    };

    history.record("page-a", canvasInitial, next);
    expect(history.canUndo("page-b")).toBe(true);
    const undone = history.undo("page-b", next);
    expect(undone.markdownColorStyles).toEqual(canvasInitial.markdownColorStyles);
    expect(undone.profileDrawingPalettes).toEqual(canvasInitial.profileDrawingPalettes);
    expect(undone.elements).toEqual(next.elements);
    expect(history.canRedo("page-b")).toBe(true);
    expect(history.redo("page-b", undone)).toEqual(next);
  });

  it("keeps page edits scoped while shared settings remain available everywhere", () => {
    const history = new CanvasHistory();
    const moved: CanvasHistorySnapshot = {
      ...canvasInitial,
      elements: moveElements(canvasInitial.elements, new Set(["text"]), { x: 10, y: 0 }),
    };

    history.record("page-a", canvasInitial, moved);
    expect(history.canUndo("page-b")).toBe(false);
    expect(history.canUndo("page-a")).toBe(true);
    expect(history.undo("page-b", moved)).toEqual(moved);
    expect(history.undo("page-a", moved)).toEqual(canvasInitial);
  });

  it("restores deleted Markdown styles and their page references atomically", () => {
    const history = new CanvasHistory();
    const styled: CanvasHistorySnapshot = {
      ...canvasInitial,
      elements: canvasInitial.elements.map((element) =>
        element.kind === "markdown" ? { ...element, markdownStyleId: markdownStyle.id } : element,
      ),
      markdownColorStyles: { styles: [markdownStyle] },
    };
    const deleted: CanvasHistorySnapshot = {
      ...canvasInitial,
      elements: styled.elements.map((element) => {
        if (element.kind !== "markdown") return element;
        const { markdownStyleId: _removed, ...original } = element;
        return original;
      }),
    };

    history.record("page-a", styled, deleted);
    expect(history.undo("page-b", deleted)).toEqual(deleted);
    expect(history.undo("page-a", deleted)).toEqual(styled);
  });

  it("coalesces one palette gesture into one undo step", () => {
    const history = new CanvasHistory();
    const first: CanvasHistorySnapshot = {
      ...canvasInitial,
      profileDrawingPalettes: {
        ...canvasInitial.profileDrawingPalettes,
        pen: {
          ...canvasInitial.profileDrawingPalettes.pen,
          slots: canvasInitial.profileDrawingPalettes.pen.slots.map((slot, index) =>
            index === 0 ? { ...slot, color: "#ff0000" } : slot,
          ),
        },
      },
    };
    const second: CanvasHistorySnapshot = {
      ...first,
      profileDrawingPalettes: {
        ...first.profileDrawingPalettes,
        pen: {
          ...first.profileDrawingPalettes.pen,
          slots: first.profileDrawingPalettes.pen.slots.map((slot, index) =>
            index === 0 ? { ...slot, width: slot.width + 1 } : slot,
          ),
        },
      },
    };

    history.record("page-a", canvasInitial, first, "pen-palette-edit", 0);
    history.record("page-a", first, second, "pen-palette-edit", 100);
    expect(history.undo("page-a", second)).toEqual(canvasInitial);
  });
});
