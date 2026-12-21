import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYER,
  materializeNativeDiagram,
  reconstructNativeDiagram,
  instantiateDiagramPreset,
  diagramCatalogEntry,
  addBoardCard,
  createBoardRecord,
  orderedBoardColumns,
  setBoardCardDetail,
  type BoardCanvasRecord,
  type CanvasElement,
} from "@squillpad/core-model";

import {
  captureTemplateSelection,
  prepareTemplateBatch,
  type CanvasTemplateInsertion,
} from "./canvas-templates";

const NOTE = "323e4567-e89b-42d3-a456-426614174002";
const FRAME = "423e4567-e89b-42d3-a456-426614174003";
const IMAGE = "523e4567-e89b-42d3-a456-426614174004";
const GROUP = "623e4567-e89b-42d3-a456-426614174005";
const LAYER = "723e4567-e89b-42d3-a456-426614174006";
const ASSET = `assets/${"b".repeat(64)}.png`;

function counterIds() {
  let next = 0;
  return () => `00000000-0000-4000-8000-${String((next += 1)).padStart(12, "0")}`;
}

function template(): CanvasTemplateInsertion {
  let board = createBoardRecord(
    "823e4567-e89b-42d3-a456-426614174007",
    { x: 0, y: 200 },
    counterIds(),
  );
  const [columnId] = orderedBoardColumns(board)[0]!;
  board = addBoardCard(board, columnId, "a23e4567-e89b-42d3-a456-426614174009", "Card");
  board = setBoardCardDetail(board, "a23e4567-e89b-42d3-a456-426614174009", "notes", true);
  const elements: CanvasElement[] = [
    {
      id: NOTE,
      kind: "markdown",
      position: [100, 100],
      width: 200,
      height: 60,
      z: 0,
      source: `markdown/${NOTE}.md`,
      groupId: GROUP,
    },
    {
      id: FRAME,
      kind: "shape",
      position: [100, 100],
      geometry: { kind: "rectangle", width: 300, height: 100, rotation: 0 },
      z: 1,
      groupId: GROUP,
      locked: true,
      layerId: LAYER,
      style: { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1 },
    },
    { id: IMAGE, kind: "image", position: [400, 100], width: 50, height: 50, z: 2, asset: ASSET },
    board,
  ];
  return {
    layers: [DEFAULT_LAYER, { id: LAYER, name: "Frames", visible: true, locked: false, order: 1 }],
    elements,
    sources: { [NOTE]: "# Title", "a23e4567-e89b-42d3-a456-426614174009": "Card notes" },
    loadAsset: async (asset) => new Blob([asset], { type: "image/png" }),
  };
}

describe("canvas templates", () => {
  it("copies records with fresh IDs, shared new groups, card notes, uploaded images and locks", async () => {
    const uploads: string[] = [];
    const batch = await prepareTemplateBatch(
      template(),
      { point: { x: 1000, y: 2000 }, align: "top-left" },
      {
        createId: counterIds(),
        saveImageAsset: async (blob) => {
          uploads.push(await blob.text());
          return `assets/${"c".repeat(64)}.png`;
        },
        isCurrent: () => true,
      },
    );
    expect(batch).toBeDefined();
    const byKind = (kind: CanvasElement["kind"]) =>
      batch!.elements.find((element) => element.kind === kind)!;
    const note = byKind("markdown");
    const frame = byKind("shape");
    const image = byKind("image");
    const board = byKind("board") as BoardCanvasRecord;
    const originalIds = new Set([NOTE, FRAME, IMAGE, "823e4567-e89b-42d3-a456-426614174007"]);
    expect(batch!.elements.some((element) => originalIds.has(element.id))).toBe(false);
    // Content keeps its shape with its top-left corner (the board's left edge) at the anchor.
    expect(board.position).toEqual([1000, 2100]);
    expect(note.position).toEqual([1100, 2000]);
    expect(image.position).toEqual([1400, 2000]);
    expect(note.groupId).toBeDefined();
    expect(note.groupId).not.toBe(GROUP);
    expect(frame.groupId).toBe(note.groupId);
    expect(frame.locked).toBe(true);
    expect(frame.layerId).toBe(LAYER);
    expect(uploads).toEqual([ASSET]);
    expect(image.kind === "image" && image.asset).toBe(`assets/${"c".repeat(64)}.png`);
    const [cardId] = Object.keys(board.cards);
    expect(cardId).not.toBe("a23e4567-e89b-42d3-a456-426614174009");
    expect(batch!.sources).toEqual({ [note.id]: "# Title", [cardId!]: "Card notes" });
  });

  it("centers content on a point and stops when the target is no longer current", async () => {
    const centered = await prepareTemplateBatch(
      { ...template(), elements: template().elements.slice(0, 1), sources: { [NOTE]: "x" } },
      { point: { x: 0, y: 0 }, align: "center" },
      { createId: counterIds(), saveImageAsset: undefined, isCurrent: () => true },
    );
    expect(centered!.elements[0]!.position).toEqual([-100, -30]);
    let current = true;
    const stale = await prepareTemplateBatch(
      template(),
      { point: { x: 0, y: 0 }, align: "top-left" },
      {
        createId: counterIds(),
        saveImageAsset: async () => {
          current = false;
          return ASSET;
        },
        isCurrent: () => current,
      },
    );
    expect(stale).toBeUndefined();
  });

  it("captures selected groups with only the layers they use", () => {
    const { elements, sources } = template();
    const layers = [
      DEFAULT_LAYER,
      materializeNativeDiagram,
      reconstructNativeDiagram,
      instantiateDiagramPreset,
      diagramCatalogEntry,
      { id: LAYER, name: "Frames", visible: true, locked: false, order: 1 },
      {
        id: "b23e4567-e89b-42d3-a456-42661417400a",
        name: "Empty",
        visible: true,
        locked: false,
        order: 2,
      },
    ];
    const content = captureTemplateSelection(elements, new Set([NOTE]), sources, layers);
    expect(content.elements.map((element) => element.id)).toEqual([NOTE, FRAME]);
    expect(content.layers?.map((layer) => layer.name)).toEqual(["Default", "Frames"]);
    expect(content.sources).toEqual({ [NOTE]: "# Title" });
  });
});

it("copies a diagram template as an independent graph-backed group", async () => {
  const createId = counterIds();
  const document = {
    version: 1 as const,
    items: instantiateDiagramPreset(diagramCatalogEntry("rectangle")!).items,
  };
  const group = materializeNativeDiagram(document, [125, 100], {
    groupId: GROUP,
    revision: LAYER,
    z: 0,
    createId,
  });
  const selection = captureTemplateSelection(group, new Set([group[0]!.id]), {}, [DEFAULT_LAYER]);
  const batch = await prepareTemplateBatch(
    { ...selection, loadAsset: async () => new Blob() },
    { point: { x: 600, y: 400 }, align: "center" },
    { createId, saveImageAsset: undefined, isCurrent: () => true },
  );
  const copied = reconstructNativeDiagram(batch!.elements);
  expect(copied.document).toEqual(document);
  expect(copied.members[0]!.groupId).not.toBe(GROUP);
  expect(copied.members[0]!.id).not.toBe(group[0]!.id);
});
