import { describe, expect, it } from "vitest";
import type { CanvasElement } from "@squillpad/core-model";

import { describeElementChanges } from "./canvas-element-changes";

const element = (id: string, z: number): CanvasElement => ({
  id,
  kind: "shape",
  position: [z, z],
  z,
  geometry: { kind: "rectangle", width: 10, height: 10 },
  style: { strokeColor: "#000000", strokeWidth: 1, fillColor: null, opacity: 1 },
});

describe("canvas element changes", () => {
  it("names inserted, replaced and removed records by reference without comparing fields", () => {
    const [a, b, c] = [element("a", 0), element("b", 1), element("c", 2)];
    const equalCopy = { ...b };
    const d = element("d", 3);

    expect(describeElementChanges([a, b, c], [c, equalCopy, d, a])).toEqual({
      inserted: [d],
      updated: [{ before: b, after: equalCopy }],
      removed: [],
    });
    expect(describeElementChanges([a, b, c], [b])).toEqual({
      inserted: [],
      updated: [],
      removed: [a, c],
    });
  });
});
