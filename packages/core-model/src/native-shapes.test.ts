import { describe, expect, it } from "vitest";
import {
  isShapeGeometry,
  serializeCanvasJsonLines,
  validateCanvasRecord,
  type LabelGeometry,
  type ShapeCanvasRecord,
} from "./canonical-format.js";
import { elementBounds, resizeElement } from "./canvas-elements.js";
import { labelLayoutBounds } from "./label-geometry.js";
import { pathMarkerOutlines, pointShapeSvgPath } from "./path-geometry.js";
import {
  moveShapeEditPoint,
  rotateShape,
  shapeEditPoints,
  shapeOutline,
} from "./shape-geometry.js";

const record = (geometry: ShapeCanvasRecord["geometry"]): ShapeCanvasRecord => ({
  id: "123e4567-e89b-42d3-a456-426614174000",
  kind: "shape",
  position: [20, 30],
  z: 0,
  style: { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1, dash: [6, 3] },
  geometry,
});
const label: LabelGeometry = {
  kind: "label",
  width: 120,
  height: 100,
  region: [
    [0.5, 0],
    [1, 1],
    [0, 1],
  ],
  text: {
    source: "Encoder\n$x^2$",
    color: "#123456",
    fontSize: 20,
    minimumFontSize: 12,
    alignment: "center",
    wrap: true,
    fit: true,
    rotateWithItem: false,
    padding: 3,
  },
};

describe("native diagram shapes", () => {
  it("round trips native geometry without altering legacy records", () => {
    const shapes = [
      record({ kind: "rectangle", width: 80, height: 50, radius: 10 }),
      record({
        kind: "polygon",
        points: [
          [0, 0],
          [80, 30],
          [0, 60],
        ],
      }),
      record({
        kind: "path",
        start: [0, 0],
        segments: [{ kind: "quadratic", control: [30, -20], to: [60, 0] }],
        closed: false,
        endMarker: "diamond",
      }),
      record(label),
    ];
    for (const shape of shapes) {
      expect(validateCanvasRecord(JSON.parse(serializeCanvasJsonLines([shape])))).toEqual({
        success: true,
        data: shape,
      });
    }
    expect(isShapeGeometry({ ...label, text: { ...label.text, minimumFontSize: 25 } })).toBe(false);
    expect(
      isShapeGeometry({
        ...label,
        region: [
          [0, 0],
          [2, 0],
          [0, 1],
        ],
      }),
    ).toBe(false);
    expect(
      isShapeGeometry({
        kind: "path",
        start: [0, 0],
        segments: [{ kind: "cubic", to: [2, 3], control1: [1, 1] }],
        closed: false,
      }),
    ).toBe(false);
    expect(
      isShapeGeometry({
        kind: "polygon",
        points: [
          [0, 0],
          [1, 2],
        ],
      }),
    ).toBe(false);
  });

  it("uses actual cubic extrema, renders exact commands, and includes connector markers", () => {
    const geometry = {
      kind: "path",
      start: [0, 0],
      segments: [{ kind: "cubic", control1: [0, 100], control2: [100, 100], to: [100, 0] }],
      closed: false,
      startMarker: "circle",
      endMarker: "bar",
    } as const;
    const shape = { ...record(geometry), geometry };
    expect(pointShapeSvgPath(shape, { x: 20, y: 30 })).toBe("M 0 0 C 0 100 100 100 100 0");
    expect(Math.max(...shapeOutline(shape).map((p) => p.y))).toBe(105);
    const bounds = elementBounds(shape);
    expect(pathMarkerOutlines(shape)).toHaveLength(2);
    for (const point of pathMarkerOutlines(shape).flat()) {
      expect(point.x).toBeGreaterThanOrEqual(bounds.x);
      expect(point.y).toBeGreaterThanOrEqual(bounds.y);
      expect(point.x).toBeLessThanOrEqual(bounds.x + bounds.width);
      expect(point.y).toBeLessThanOrEqual(bounds.y + bounds.height);
    }
    const edited = moveShapeEditPoint(shape, 1, { x: 45, y: 110 });
    expect(shapeEditPoints(edited)[1]).toEqual({ x: 45, y: 110 });
    const rotated = rotateShape(edited, 90);
    expect(validateCanvasRecord(rotated).success).toBe(true);
    expect(shapeEditPoints(rotated)).toHaveLength(4);
  });

  it("resizes and edits detached polygons and rounded corners", () => {
    const polygon = record({
      kind: "polygon",
      points: [
        [0, 0],
        [50, 20],
        [0, 40],
      ],
    });
    const resized = resizeElement([polygon], polygon.id, {
      x: 30,
      y: 40,
      width: 102,
      height: 82,
    })[0]!;
    expect(elementBounds(resized)).toEqual({ x: 30, y: 40, width: 102, height: 82 });
    const rounded = record({ kind: "rectangle", width: 100, height: 80, radius: 12 });
    expect(shapeOutline(rounded).length).toBeGreaterThan(4);
    expect(moveShapeEditPoint(rounded, 0, { x: 39, y: 31 }).geometry).toMatchObject({ radius: 18 });
    expect(rotateShape(rounded, 25).geometry).toMatchObject({ radius: 12, rotation: 25 });
  });

  it("fits text inside a sloped outline and scales typography only proportionally", () => {
    const region = labelLayoutBounds(label);
    expect(region.x).toBeGreaterThan(3);
    expect(region.y).toBeGreaterThan(3);
    expect(region.width).toBeGreaterThan(25);
    expect(region.height).toBeGreaterThan(25);
    const shape = record(label);
    const scale = resizeElement([shape], shape.id, { x: 20, y: 30, width: 240, height: 200 })[0];
    expect(scale).toMatchObject({ geometry: { text: { fontSize: 40, minimumFontSize: 24 } } });
    const stretch = resizeElement([shape], shape.id, { x: 20, y: 30, width: 240, height: 100 })[0];
    expect(stretch).toMatchObject({ geometry: { text: { fontSize: 20, minimumFontSize: 12 } } });
  });
});
