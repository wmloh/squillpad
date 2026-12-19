import {
  addBoardCard,
  createBoardRecord,
  DEFAULT_LAYER,
  setBoardCardDetail,
  type BoardCanvasRecord,
  type InkCanvasRecord,
  type MarkdownCanvasRecord,
} from "@squillpad/core-model";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  applyPageMutation,
  createPageDocument,
  materializePageDocument,
  observePageChanges,
  observePageProjection,
  replacePageContent,
  updateMarkdownSource,
  type SynchronizedPageContent,
} from "./index";
import { layerMap, markdown, objects, toShared } from "./shared-page";

const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const block: MarkdownCanvasRecord = {
  id: id(1),
  kind: "markdown",
  position: [0, 0],
  z: 0,
  width: 200,
  height: 100,
  source: `markdown/${id(1)}.md`,
};
const ink: InkCanvasRecord = {
  id: id(2),
  kind: "ink",
  position: [10, 20],
  z: 0,
  points: [
    [0, 0],
    [5, 9],
  ],
  style: { color: "#000000", width: 2, opacity: 1, highlighter: false },
};
const layer = { ...DEFAULT_LAYER, id: id(3), name: "Sketch", order: 1 };
const cardId = id(4);
let nextColumn = 11;
const board = setBoardCardDetail(
  addBoardCard(
    createBoardRecord(id(5), { x: 0, y: 0 }, () => id(nextColumn++)),
    id(11),
    cardId,
    "Card",
  ),
  cardId,
  "notes",
  true,
);
const initial: SynchronizedPageContent = {
  canvas: [block, { ...ink, layerId: layer.id }, board],
  layers: [DEFAULT_LAYER, layer],
  markdown: { [block.id]: "Block", [cardId]: "Note" },
};

function track(document: Y.Doc) {
  let current: SynchronizedPageContent | undefined;
  const publish = vi.fn((content: SynchronizedPageContent) => {
    current = content;
  });
  const observer = observePageProjection(document, publish);
  observer.refresh();
  return { ...observer, publish, read: () => current };
}

function transfer(source: Y.Doc, target: Y.Doc) {
  Y.applyUpdate(target, Y.encodeStateAsUpdate(source, Y.encodeStateVector(target)));
}

it("orders only the appended record and falls back for inserts below the current front", () => {
  const document = createPageDocument(initial);
  const view = track(document);
  const previous = view.read()!.canvas;
  const work: Record<string, number> = {};
  const measurement = globalThis.__squillpadCanvasMeasurement;
  globalThis.__squillpadCanvasMeasurement = { work };
  try {
    const append = (record: InkCanvasRecord) =>
      applyPageMutation(document, {
        kind: "batch",
        operations: [{ type: "insert", record }],
      });
    append({ ...ink, id: id(31), z: 20 });
    expect(work["projection.recordsOrdered"]).toBe(1);
    expect(view.read()).toEqual(materializePageDocument(document));
    previous.forEach((record, index) => expect(view.read()!.canvas[index]).toBe(record));

    append({ ...ink, id: id(30), z: 20 });
    expect(
      view
        .read()!
        .canvas.slice(-2)
        .map(({ id }) => id),
    ).toEqual([id(30), id(31)]);
    expect(view.read()).toEqual(materializePageDocument(document));
  } finally {
    globalThis.__squillpadCanvasMeasurement = measurement;
    view.dispose();
    document.destroy();
  }
});

it("coalesces root and nested changes locally and remotely and skips unrelated records and text", () => {
  const local = createPageDocument(initial);
  const remote = createPageDocument();
  transfer(local, remote);
  const views = [track(local), track(remote)];
  const notify = vi.fn();
  const stop = observePageChanges(local, notify);
  const work: Record<string, number> = {};
  const oldWork = globalThis.__squillpadCanvasMeasurement;
  globalThis.__squillpadCanvasMeasurement = { work };
  try {
    const before = views.map((view) => view.read()!);
    local.transact(() => {
      layerMap(local).get(layer.id)!.set("visible", false);
      objects(local).get(block.id)!.set("width", 250);
      objects(local).set(
        id(6),
        toShared({ ...block, id: id(6), source: `markdown/${id(6)}.md` }) as Y.Map<unknown>,
      );
      updateMarkdownSource(local, id(6), "Added");
      const text = markdown(local).get(block.id)!;
      text.insert(0, "Edited ");
      text.insert(text.length, "!");
    });
    transfer(local, remote);
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      recordIds: new Set([block.id, id(6)]),
      layerIds: new Set([layer.id]),
      sourceIds: new Set([block.id, id(6)]),
    });
    expect(work).toMatchObject({
      "projection.materializations": 2,
      "projection.recordsDecoded": 4,
      "projection.layersDecoded": 2,
      "projection.sourcesDecoded": 4,
    });
    expect(work["projection.pointsDecoded"] ?? 0).toBe(0);
    for (const [index, view] of views.entries()) {
      const after = view.read()!;
      expect(view.publish).toHaveBeenCalledTimes(2);
      expect(after.canvas.find(({ id }) => id === ink.id)).toBe(before[index]!.canvas[1]);
      expect(after.canvas.find(({ id }) => id === board.id)).toBe(before[index]!.canvas[2]);
      expect(after.layers![0]).toBe(before[index]!.layers![0]);
    }

    const beforeText = views.map((view) => view.read()!);
    updateMarkdownSource(local, cardId, "Edited note");
    transfer(local, remote);
    expect(work["projection.recordsDecoded"]).toBe(4);
    for (const [index, view] of views.entries()) {
      expect(view.read()!.canvas).toBe(beforeText[index]!.canvas);
      expect(view.read()!.layers).toBe(beforeText[index]!.layers);
      expect(view.read()!.markdown[cardId]).toBe("Edited note");
    }

    const beforeMove = views.map((view) => view.read()!);
    applyPageMutation(local, {
      kind: "batch",
      operations: [{ type: "patch", id: ink.id, set: { z: 4 } }],
    });
    transfer(local, remote);
    for (const [index, view] of views.entries()) {
      expect(view.read()!.markdown).toBe(beforeMove[index]!.markdown);
      expect(view.read()!.canvas.at(-1)?.id).toBe(ink.id);
    }
    expect(views[0]!.read()).toEqual(materializePageDocument(local));
    expect(views[1]!.read()).toEqual(materializePageDocument(remote));
  } finally {
    globalThis.__squillpadCanvasMeasurement = oldWork;
    stop();
    for (const view of views) view.dispose();
    local.destroy();
    remote.destroy();
  }
});

it("holds the last valid publication through partial state and repairs it on updates or resync", () => {
  const document = createPageDocument(initial);
  const view = track(document);
  const before = view.read()!;
  markdown(document).delete(block.id);
  layerMap(document).delete(DEFAULT_LAYER.id);
  view.refresh();
  expect(view.publish).toHaveBeenCalledTimes(1);
  expect(view.read()).toBe(before);

  updateMarkdownSource(document, block.id, "Restored");
  expect(view.read()).toBe(before);
  layerMap(document).set(DEFAULT_LAYER.id, toShared(DEFAULT_LAYER) as Y.Map<unknown>);
  expect(view.publish).toHaveBeenCalledTimes(2);
  expect(view.read()).toEqual(materializePageDocument(document));
  expect(view.read()!.canvas).toBe(before.canvas);
  expect(view.read()!.markdown[block.id]).toBe("Restored");

  layerMap(document).delete(layer.id);
  const fallenBack = view.read()!.canvas[1];
  expect(fallenBack).toEqual(ink);
  layerMap(document).get(DEFAULT_LAYER.id)!.set("name", "Base");
  expect(view.read()!.canvas[1]).toBe(fallenBack);
  layerMap(document).set(layer.id, toShared(layer) as Y.Map<unknown>);
  expect(view.read()!.canvas[1]).toBe(before.canvas[1]);

  // The lossless fallback also holds the last valid projection through malformed points.
  const fallbackPoints = [
    [0, 0],
    [2 ** 41, 9],
  ] as const;
  applyPageMutation(document, {
    kind: "batch",
    operations: [{ type: "patch", id: ink.id, set: { points: fallbackPoints } }],
  });
  const fallback = view.read()!.canvas[1];
  expect(fallback).toMatchObject({ points: fallbackPoints });
  const points = objects(document).get(ink.id)!.get("points") as Y.Array<Y.Array<number>>;
  const point = points.get(1);
  point.delete(0, 2);
  expect(view.read()!.canvas[1]).toBe(fallback);
  point.insert(0, [2 ** 42, 30]);
  expect(view.read()!.canvas[1]).toMatchObject({
    points: [
      [0, 0],
      [2 ** 42, 30],
    ],
  });
  expect(view.read()).toEqual(materializePageDocument(document));

  const repaired = view.read()!;
  objects(document).set(id(99), toShared(ink) as Y.Map<unknown>);
  expect(view.read()).toBe(repaired);
  objects(document).delete(id(99));
  expect(view.read()).toBe(repaired);

  markdown(document).delete(cardId);
  expect(view.read()!.canvas).toBe(repaired.canvas);
  expect(view.read()!.markdown[cardId]).toBe("");
  expect(view.read()).toEqual(materializePageDocument(document));

  view.dispose();
  updateMarkdownSource(document, block.id, "After release");
  view.refresh();
  expect(view.read()!.markdown[block.id]).toBe("Restored");
  const reopened = track(document);
  expect(reopened.read()).toEqual(materializePageDocument(document));
  reopened.dispose();
  document.destroy();
});

it("matches full materialization under seeded edits, offline merges, and document replacement", () => {
  let random = 74129;
  const pick = (count: number) => {
    random = (Math.imul(1664525, random) + 1013904223) >>> 0;
    return Math.floor((random / 2 ** 32) * count);
  };
  const left = createPageDocument(initial);
  let right = createPageDocument();
  transfer(left, right);
  const leftView = track(left);
  let rightView = track(right);
  const compare = () => {
    expect(leftView.read()).toEqual(materializePageDocument(left));
    expect(rightView.read()).toEqual(materializePageDocument(right));
  };

  for (let step = 0; step < 160; step += 1) {
    const document = pick(2) === 0 ? left : right;
    const page = materializePageDocument(document);
    const target = page.canvas[pick(page.canvas.length)]!;
    const currentBoard = page.canvas.find(({ kind }) => kind === "board") as BoardCanvasRecord;
    switch (pick(7)) {
      case 0:
        updateMarkdownSource(document, block.id, `Revision ${step}`);
        break;
      case 1:
        applyPageMutation(document, {
          kind: "batch",
          operations: [{ type: "patch", id: target.id, set: { z: pick(4) } }],
        });
        break;
      case 2:
        applyPageMutation(document, {
          kind: "batch",
          operations: [{ type: "insert", record: { ...ink, id: id(100 + step), z: pick(4) } }],
        });
        break;
      case 3:
        if (target.kind === "ink" && target.id !== ink.id) {
          applyPageMutation(document, {
            kind: "batch",
            operations: [{ type: "remove", id: target.id }],
          });
        }
        break;
      case 4: {
        const notes = currentBoard.cards[cardId]!.notes ? undefined : true;
        const sources = { ...page.markdown };
        if (notes) sources[cardId] = `Note ${step}`;
        else delete sources[cardId];
        replacePageContent(document, {
          ...page,
          canvas: page.canvas.map((record) =>
            record === currentBoard
              ? setBoardCardDetail(currentBoard, cardId, "notes", notes)
              : record,
          ),
          markdown: sources,
        });
        break;
      }
      case 5:
        layerMap(document)
          .get(layer.id)
          ?.set("locked", pick(2) === 0);
        break;
      case 6:
        applyPageMutation(document, {
          kind: "batch",
          operations: [
            {
              type: "patch",
              id: ink.id,
              set: {
                points: [
                  [0, 0],
                  [step, pick(40)],
                ],
              },
            },
          ],
        });
        break;
    }
    compare();
    if (step % 9 === 8) {
      transfer(left, right);
      transfer(right, left);
      leftView.refresh();
      rightView.refresh();
      compare();
      expect(leftView.read()).toEqual(rightView.read());
    }
    if (step % 25 === 24) {
      const saved = Y.encodeStateAsUpdate(right);
      rightView.dispose();
      right.destroy();
      right = createPageDocument();
      rightView = track(right);
      Y.applyUpdate(right, saved);
      transfer(left, right);
      transfer(right, left);
      rightView.refresh();
      compare();
      expect(leftView.read()).toEqual(rightView.read());
    }
  }
  leftView.dispose();
  rightView.dispose();
  left.destroy();
  right.destroy();
});
