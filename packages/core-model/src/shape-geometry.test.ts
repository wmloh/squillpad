import { describe, expect, it } from "vitest";

import type { ShapeCanvasRecord } from "./canonical-format.js";
import { elementBounds, resizeElement } from "./canvas-elements.js";
import {
  moveTriangleVertex,
  normalizeShapeRotation,
  resizeBoxShapeInFrame,
  rotateShape,
  shapeOutline,
  type BoxShapeRecord,
} from "./shape-geometry.js";

const style = { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1 };
const box = (kind: "rectangle" | "ellipse", rotation?: number): BoxShapeRecord =>
  ({
    id: "123e4567-e89b-42d3-a456-426614174000",
    kind: "shape",
    position: [100, 100],
    z: 0,
    geometry: { kind, width: 200, height: 100, ...(rotation === undefined ? {} : { rotation }) },
    style,
  }) as BoxShapeRecord;
const triangle: ShapeCanvasRecord = {
  id: "223e4567-e89b-42d3-a456-426614174001",
  kind: "shape",
  position: [10, 20],
  z: 0,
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

describe("shape geometry", () => {
  it.each([
    [0, undefined],
    [360, undefined],
    [-180, 180],
    [190, -170],
    [-725.0004, -5],
  ])("normalizes rotation %s to %s", (input, expected) => {
    expect(normalizeShapeRotation(input)).toBe(expected);
  });

  it("bounds rotated rectangles and ellipses around their unchanged center", () => {
    const quarterTurn = elementBounds(box("rectangle", 90));
    expect([quarterTurn.x, quarterTurn.y]).toEqual([150, 50]);
    expect(quarterTurn.width).toBeCloseTo(100, 6);
    expect(quarterTurn.height).toBeCloseTo(200, 6);
    const ellipse = elementBounds(box("ellipse", 45));
    expect(ellipse.x + ellipse.width / 2).toBeCloseTo(200);
    expect(ellipse.width).toBeCloseTo(2 * Math.hypot(100 * Math.SQRT1_2, 50 * Math.SQRT1_2));
    expect(elementBounds(triangle)).toEqual({ x: 9, y: 19, width: 82, height: 62 });
  });

  it("rotates boxes in place, and triangles by moving their vertices", () => {
    const rotated = rotateShape(box("rectangle", 170), 20);
    expect(rotated.position).toEqual([100, 100]);
    expect(rotated.geometry).toEqual({
      kind: "rectangle",
      width: 200,
      height: 100,
      rotation: -170,
    });
    expect(rotateShape(rotateShape(box("ellipse"), 30), -30).geometry).toEqual(
      box("ellipse").geometry,
    );
    const turned = rotateShape(triangle, 90);
    expect(turned.geometry.kind).toBe("triangle");
    const [a, b, c] = shapeOutline(turned);
    expect(Math.hypot(a!.x - c!.x, a!.y - c!.y)).toBeCloseTo(80, 2);
    expect(Math.min(a!.x, b!.x, c!.x)).toBeCloseTo(turned.position[0]);
  });

  it("keeps the opposite corner still while resizing a rotated box in its own frame", () => {
    const element = box("rectangle", 30);
    const anchor = shapeOutline(element)[0]!;
    const resized = resizeBoxShapeInFrame(element, { x: 0, y: 0, width: 260, height: 140 });
    expect(resized.geometry).toMatchObject({ width: 260, height: 140, rotation: 30 });
    const moved = shapeOutline(resized)[0]!;
    expect(moved.x).toBeCloseTo(anchor.x, 2);
    expect(moved.y).toBeCloseTo(anchor.y, 2);
  });

  it("moves single triangle vertices and scales triangles inside new bounds", () => {
    const moved = moveTriangleVertex(triangle, 1, { x: 50, y: -10 });
    expect(moved.position).toEqual([10, -10]);
    expect(shapeOutline(moved)[1]).toEqual({ x: 50, y: -10 });
    const scaled = resizeElement([triangle], triangle.id, { x: 9, y: 19, width: 162, height: 62 });
    expect(elementBounds(scaled[0]!)).toEqual({ x: 9, y: 19, width: 162, height: 62 });
  });
});
