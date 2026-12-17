import { describe, expect, it } from "vitest";
import {
  CanvasSpatialIndex,
  DEFAULT_LAYER,
  bringToFront,
  deleteElements,
  elementBounds,
  insertElement,
  layerIdOf,
  orderedLayers,
  validateCanvasContent,
  type CanvasElement,
  type CanvasLayer,
  type InkCanvasRecord,
} from "@squillpad/core-model";

import {
  copyLayerName,
  insertLayerAbove,
  layerView,
  mergeLayerDown,
  moveLayer,
  orderWithinLayers,
  withLayerOpacity,
} from "./canvas-layers";
import { selectCanvasElement, selectCanvasLasso } from "./canvas-selection-gesture";
import { elementContainsSelectionPoint } from "./drawing-tools";
import { applyGeometryPreviews, type GeometryPreview } from "./geometry-preview";
import { renderInkPath } from "./ink-engine";
import { exportPageToSvg } from "./visual-export";

const layer = (id: string, order: number, name = id): CanvasLayer => ({
  id,
  name,
  order,
  visible: true,
  locked: false,
});
const LAYERS = [DEFAULT_LAYER, layer("sketch", 1), layer("ink", 2)];
const shape = (id: string, z: number, layerId?: string): CanvasElement => ({
  id,
  kind: "shape",
  position: [0, 0],
  z,
  geometry: { kind: "rectangle", width: 10, height: 10, rotation: 0 },
  style: { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1 },
  ...(layerId === undefined ? {} : { layerId }),
});

describe("layer opacity", () => {
  it("rounds into range and stores full opacity as absent", () => {
    expect(withLayerOpacity(LAYERS[1]!, 0.333).opacity).toBe(0.33);
    expect(withLayerOpacity(LAYERS[1]!, 0).opacity).toBe(0.05);
    expect("opacity" in withLayerOpacity({ ...LAYERS[1]!, opacity: 0.4 }, 1)).toBe(false);
  });

  it("validates only opacities below 1 and above the minimum", () => {
    const valid = (opacity: unknown) =>
      validateCanvasContent(
        [],
        [DEFAULT_LAYER, { ...layer("6f1c2b9e-1a2b-4c3d-8e4f-5a6b7c8d9e0f", 1), opacity }],
      ).success;
    expect(valid(0.4)).toBe(true);
    expect(valid(1)).toBe(false);
    expect(valid(0)).toBe(false);
    expect(valid("0.4")).toBe(false);
  });
});

describe("layer order", () => {
  it("moves a layer but never below the default layer", () => {
    expect(moveLayer(LAYERS, "ink", 1).map((item) => item.id)).toEqual([
      "default",
      "ink",
      "sketch",
    ]);
    expect(moveLayer(LAYERS, "ink", 0).map((item) => item.id)).toEqual([
      "default",
      "ink",
      "sketch",
    ]);
    expect(moveLayer(LAYERS, "default", 2).map((item) => item.id)).toEqual([
      "default",
      "sketch",
      "ink",
    ]);
  });

  it("inserts directly above a layer and renumbers the rest", () => {
    const next = insertLayerAbove(LAYERS, "sketch", {
      id: "copy",
      name: "copy",
      visible: true,
      locked: false,
    });
    expect(next.map((item) => [item.id, item.order])).toEqual([
      ["default", 0],
      ["sketch", 1],
      ["copy", 2],
      ["ink", 3],
    ]);
  });

  it("names copies without repeating a name", () => {
    const layers = [...LAYERS, layer("c", 3, "ink copy")];
    expect(copyLayerName(LAYERS, "ink")).toBe("ink copy");
    expect(copyLayerName(layers, "ink")).toBe("ink copy 2");
  });
});

describe("merge down", () => {
  it("keeps the merged objects in front of the lower layer's objects", () => {
    const elements = [shape("a", 0, "sketch"), shape("b", 5, "sketch"), shape("c", 1, "ink")];
    const merged = mergeLayerDown(LAYERS, elements, "ink");
    expect(merged.layers.map((item) => item.id)).toEqual(["default", "sketch"]);
    expect(merged.elements.every((element) => element.layerId === "sketch")).toBe(true);
    const order = layerView(merged.elements, merged.layers)
      .display(merged.elements)
      .map((element) => element.id);
    expect(order).toEqual(["a", "b", "c"]);
  });

  it("moves objects merged into the default layer off any layer ID", () => {
    const merged = mergeLayerDown(LAYERS, [shape("a", 0, "sketch")], "sketch");
    expect(merged.elements[0]!.layerId).toBeUndefined();
  });

  it("leaves the default layer alone", () => {
    const elements = [shape("a", 0)];
    expect(mergeLayerDown(LAYERS, elements, "default").elements).toBe(elements);
  });
});

it("matches rebuilt viewport, hit, selection and export order through layered edits", () => {
  const stroke: InkCanvasRecord = {
    id: "stroke",
    kind: "ink",
    z: -1,
    layerId: "sketch",
    position: [5, 5],
    points: [
      [0, 0],
      [5, 0],
    ],
    style: { color: "#123456", width: 2, opacity: 1, highlighter: false },
  };
  let layers: readonly CanvasLayer[] = [DEFAULT_LAYER, { ...LAYERS[1]!, locked: true }, LAYERS[2]!];
  let records = [shape("b", 8), shape("a", 8), stroke, shape("hidden", 40, "ink")];
  const initial = layerView(records, layers);
  const index = new CanvasSpatialIndex(initial.display(initial.elements), { cellSize: 8 });
  const initialStroke = initial.display(initial.elements).find(({ id }) => id === stroke.id)!;
  const bounds = elementBounds(initialStroke);
  const path = renderInkPath(stroke, bounds);
  layers = layers.map((layer) => (layer.id === "ink" ? { ...layer, visible: false } : layer));
  const work: Record<string, number> = {};
  const previousMeasurement = globalThis.__squillpadCanvasMeasurement;
  globalThis.__squillpadCanvasMeasurement = { work };
  try {
    records = [...insertElement(records, shape("new", 0))];
    expect(records.map(({ id, z }) => [id, z])).toEqual([
      ["stroke", -1],
      ["a", 8],
      ["b", 8],
      ["hidden", 40],
      ["new", 41],
    ]);
    const view = layerView(records, layers);
    const displayed = view.display(view.elements);
    index.update(displayed);
    const projected = displayed.find(({ id }) => id === stroke.id)! as InkCanvasRecord;
    expect(projected.z).toBe(initialStroke.z + 1);
    expect(projected.points).toBe(stroke.points);
    expect(elementBounds(projected)).toBe(bounds);
    expect(renderInkPath(projected, bounds)).toBe(path);
    expect(work).toMatchObject({ "indexing.recordsIndexed": 1, "rendering.inkPathRequests": 1 });
    expect(work["indexing.rebuilds"] ?? 0).toBe(0);
    expect(work["rendering.inkPathCacheMisses"] ?? 0).toBe(0);
  } finally {
    globalThis.__squillpadCanvasMeasurement = previousMeasurement;
  }

  const point = { x: 5, y: 5 };
  const viewport = { x: -5, y: -5, width: 20, height: 20 };
  const check = (preview = false) => {
    const previews: GeometryPreview[] = preview
      ? [{ kind: "move", elementIds: ["new"], delta: { x: 50, y: 0 } }]
      : [];
    const view = layerView(records, layers);
    const elements = applyGeometryPreviews(view.elements, previews);
    const display = view.display(elements);
    const ordered = orderedLayers(layers)
      .filter((layer) => layer.visible)
      .flatMap((layer) =>
        records
          .filter((element) => layerIdOf(element) === layer.id)
          .sort((left, right) => left.z - right.z || (left.id < right.id ? -1 : 1))
          .map((element) => (layer.locked ? { ...element, locked: true } : element)),
      );
    const rebuild = applyGeometryPreviews(ordered, previews).map((element, z) => ({
      ...element,
      z,
    }));
    const oracle = new CanvasSpatialIndex(rebuild, { cellSize: 8 });
    index.update(display);
    expect(index.query(viewport)).toEqual(oracle.query(viewport));
    expect(index.hitCandidates(point)).toEqual(oracle.hitCandidates(point));
    const select = (grid: CanvasSpatialIndex, scene: readonly CanvasElement[]) => {
      const hit = grid
        .hitCandidates(point)
        .find((element) => elementContainsSelectionPoint(element, point, 0));
      return hit === undefined
        ? new Set()
        : selectCanvasElement(scene, new Set(), hit, false, false);
    };
    expect(select(index, display)).toEqual(select(oracle, rebuild));
    const lasso = [
      { x: -2, y: -2 },
      { x: 12, y: -2 },
      { x: 12, y: 12 },
      { x: -2, y: 12 },
    ];
    expect(selectCanvasLasso(elements, lasso, new Set(), false)).toEqual(
      selectCanvasLasso(rebuild, lasso, new Set(), false),
    );
    expect(exportPageToSvg({ elements: display, theme: "light" })).toEqual(
      exportPageToSvg({ elements: rebuild, theme: "light" }),
    );
  };
  check();
  check(true);
  records = [
    ...orderWithinLayers(deleteElements(records, new Set(["b"])), new Set(["a"]), bringToFront),
  ];
  layers = moveLayer(
    layers.map((layer) => ({ ...layer, visible: true })),
    "ink",
    1,
  );
  check();
});
