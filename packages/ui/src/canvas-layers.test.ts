import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYER,
  validateCanvasContent,
  type CanvasElement,
  type CanvasLayer,
} from "@squillpad/core-model";

import {
  copyLayerName,
  insertLayerAbove,
  layerView,
  mergeLayerDown,
  moveLayer,
  withLayerOpacity,
} from "./canvas-layers";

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
