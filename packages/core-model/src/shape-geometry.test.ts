import { describe, expect, it } from "vitest";

import { validateCanvasRecord, type ShapeCanvasRecord } from "./canonical-format.js";
import { elementBounds, resizeElement } from "./canvas-elements.js";
import {
  arrowCurve,
  arrowPoints,
  moveShapeEditPoint,
  moveTriangleVertex,
  quadraticCurvePoint,
  normalizeShapeRotation,
  resizeBoxShapeInFrame,
  resizeTableShape,
  rotateShape,
  shapeOutline,
  tableLayout,
  tableStrokePaths,
  type BoxShapeRecord,
  type TableShapeRecord,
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

const table = (gap: number, cornerRadius?: number): TableShapeRecord => ({
  id: "323e4567-e89b-42d3-a456-426614174002",
  kind: "shape",
  position: [0, 0],
  z: 0,
  geometry: {
    kind: "table",
    width: 302,
    height: 202,
    rows: 2,
    columns: 3,
    gap,
    ...(cornerRadius === undefined ? {} : { cornerRadius }),
  },
  style,
});

describe("table geometry", () => {
  it("validates grid counts, gaps and corner radii", () => {
    expect(validateCanvasRecord(table(0)).success).toBe(true);
    expect(validateCanvasRecord(table(10, 6)).success).toBe(true);
    const invalid = (geometry: Record<string, unknown>) =>
      validateCanvasRecord({ ...table(0), geometry: { ...table(0).geometry, ...geometry } })
        .success;
    expect(invalid({ rows: 0 })).toBe(false);
    expect(invalid({ columns: 21 })).toBe(false);
    expect(invalid({ rows: 1.5 })).toBe(false);
    expect(invalid({ gap: -1 })).toBe(false);
    // Rounded corners need separate cells.
    expect(invalid({ cornerRadius: 4 })).toBe(false);
  });

  it("lays out a shared-border grid when the gap is zero", () => {
    const layout = tableLayout(table(0));
    expect(layout.frame).toEqual({ x: 1, y: 1, width: 300, height: 200 });
    expect(layout.cells).toEqual([]);
    // Two column dividers, then one row divider, all on the frame's centerline.
    expect(layout.dividers).toEqual([
      [
        { x: 101, y: 1 },
        { x: 101, y: 201 },
      ],
      [
        { x: 201, y: 1 },
        { x: 201, y: 201 },
      ],
      [
        { x: 1, y: 101 },
        { x: 301, y: 101 },
      ],
    ]);
  });

  it("lays out separate cells with fitted rounded corners when the gap is positive", () => {
    const layout = tableLayout(table(10, 200));
    expect(layout.frame).toBeUndefined();
    expect(layout.dividers).toEqual([]);
    expect(layout.cells).toHaveLength(6);
    // Cells are (302 - 20) / 3 = 94 wide and (202 - 10) / 2 = 96 tall, inset by half a stroke.
    expect(layout.cells[0]).toEqual({ x: 1, y: 1, width: 92, height: 94 });
    expect(layout.cells[5]).toEqual({ x: 209, y: 107, width: 92, height: 94 });
    expect(layout.cornerRadius).toBe(46);
    const loops = tableStrokePaths(table(10, 8));
    expect(loops).toHaveLength(6);
    expect(loops[0]![0]).toEqual(loops[0]![loops[0]!.length - 1]);
  });

  it("keeps the gap fixed and enforces a minimum cell size when resized", () => {
    const resized = resizeElement([table(10)], table(10).id, {
      x: 5,
      y: 6,
      width: 602,
      height: 400,
    })[0] as TableShapeRecord;
    expect(resized.position).toEqual([5, 6]);
    expect(resized.geometry).toMatchObject({ width: 602, height: 400, gap: 10 });
    expect(resized.style.strokeWidth).toBe(2);
    // Two rows of at least stroke + 4 = 6 px plus one 10 px gap.
    const squashed = resizeTableShape(table(10), { x: 0, y: 0, width: 302, height: 1 });
    expect(squashed.geometry.height).toBe(22);
  });

  it("stays page-aligned when asked to rotate", () => {
    const grid = table(0);
    expect(rotateShape(grid, 30)).toBe(grid);
  });
});

describe("curved arrows", () => {
  const curved: ShapeCanvasRecord = {
    id: "323e4567-e89b-42d3-a456-426614174002",
    kind: "shape",
    position: [100, 100],
    z: 0,
    geometry: { kind: "arrow", start: [0, 100], end: [200, 100], via: [50, 0] },
    style,
  };

  it("validates a via point on arrows only", () => {
    expect(validateCanvasRecord(curved).success).toBe(true);
    const line = { ...curved, geometry: { ...curved.geometry, kind: "line" } };
    expect(validateCanvasRecord(line).success).toBe(false);
  });

  it("passes through all three points and bounds the whole curve", () => {
    const curve = arrowCurve(curved as Parameters<typeof arrowCurve>[0]);
    const via = { x: 150, y: 100 };
    const closest = Math.min(
      ...Array.from({ length: 1001 }, (_, index) => {
        const point = quadraticCurvePoint(curve, index / 1000);
        return Math.hypot(point.x - via.x, point.y - via.y);
      }),
    );
    expect(closest).toBeLessThan(0.5);
    expect(quadraticCurvePoint(curve, 0)).toEqual({ x: 100, y: 200 });
    expect(quadraticCurvePoint(curve, 1)).toEqual({ x: 300, y: 200 });
    // The curve bulges above the through point, and the bounds follow it.
    const bounds = elementBounds(curved);
    expect(bounds.y).toBeLessThan(100 - style.strokeWidth / 2);
    const top = Math.min(
      ...Array.from({ length: 1001 }, (_, index) => quadraticCurvePoint(curve, index / 1000).y),
    );
    expect(bounds.y).toBeCloseTo(top - style.strokeWidth / 2, 6);
  });

  it("keeps its bend through rotation, resizing and point edits", () => {
    const turned = rotateShape(curved, 180);
    expect(turned.geometry.kind === "arrow" && turned.geometry.via).toBeTruthy();
    expect(rotateShape(turned, 180).geometry).toEqual(curved.geometry);

    const bounds = elementBounds(curved);
    const [resized] = resizeElement([curved], curved.id, {
      ...bounds,
      width: bounds.width * 2,
    });
    expect(resized?.kind === "shape" && resized.geometry.kind === "arrow").toBe(true);
    if (resized?.kind === "shape" && resized.geometry.kind === "arrow") {
      expect(resized.geometry.via).toBeDefined();
    }

    const moved = moveShapeEditPoint(curved, 1, { x: 200, y: 300 });
    expect(arrowPoints(moved)).toEqual([
      { x: 100, y: 200 },
      { x: 200, y: 300 },
      { x: 300, y: 200 },
    ]);
    expect(moveShapeEditPoint(curved, 3, { x: 0, y: 0 })).toBe(curved);
  });
});
