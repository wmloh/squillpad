import {
  canonicalCoordinate,
  type CanonicalPoint,
  type PathGeometry,
  type PolygonGeometry,
  type ShapeCanvasRecord,
} from "./canonical-format.js";
import type { DiagramPathSegment } from "./diagram-model.js";
import type { ShapeBounds, ShapePoint } from "./shape-geometry.js";

export type PointShapeRecord = ShapeCanvasRecord & {
  readonly geometry: PathGeometry | PolygonGeometry;
};

export function isPointShape(element: ShapeCanvasRecord): element is PointShapeRecord {
  return element.geometry.kind === "path" || element.geometry.kind === "polygon";
}

function segmentPoints(segment: DiagramPathSegment): readonly CanonicalPoint[] {
  switch (segment.kind) {
    case "line":
      return [segment.to];
    case "quadratic":
      return [segment.control, segment.to];
    case "cubic":
      return [segment.control1, segment.control2, segment.to];
  }
}

function absolutePoint(element: ShapeCanvasRecord, point: CanonicalPoint): ShapePoint {
  return { x: element.position[0] + point[0], y: element.position[1] + point[1] };
}

/** Knots and handles in path order. Polygon points are listed in outline order. */
export function pointShapeHandles(element: PointShapeRecord): readonly ShapePoint[] {
  const { geometry } = element;
  const points =
    geometry.kind === "polygon"
      ? geometry.points
      : [geometry.start, ...geometry.segments.flatMap(segmentPoints)];
  return points.map((point) => absolutePoint(element, point));
}

/** Rebuilds the same topology from transformed/editable world-space handles. */
export function rebuildPointShape(
  element: PointShapeRecord,
  points: readonly ShapePoint[],
): PointShapeRecord {
  const left = canonicalCoordinate(Math.min(...points.map((p) => p.x)));
  const top = canonicalCoordinate(Math.min(...points.map((p) => p.y)));
  const relative = points.map(
    (p): CanonicalPoint => [canonicalCoordinate(p.x - left), canonicalCoordinate(p.y - top)],
  );
  const geometry = element.geometry;
  if (geometry.kind === "polygon")
    return { ...element, position: [left, top], geometry: { ...geometry, points: relative } };
  let index = 1;
  const segments = geometry.segments.map((segment): DiagramPathSegment => {
    switch (segment.kind) {
      case "line":
        return { kind: "line", to: relative[index++]! };
      case "quadratic":
        return { kind: "quadratic", control: relative[index++]!, to: relative[index++]! };
      case "cubic":
        return {
          kind: "cubic",
          control1: relative[index++]!,
          control2: relative[index++]!,
          to: relative[index++]!,
        };
    }
  });
  return {
    ...element,
    position: [left, top],
    geometry: { ...geometry, start: relative[0]!, segments },
  };
}

function bezierPoint(points: readonly ShapePoint[], t: number): ShapePoint {
  let level = points;
  while (level.length > 1) {
    level = level.slice(1).map((p, i) => ({
      x: (1 - t) * level[i]!.x + t * p.x,
      y: (1 - t) * level[i]!.y + t * p.y,
    }));
  }
  return level[0]!;
}

/** Includes the exact axis extrema in the samples used for bounds. */
function curveParameters(points: readonly ShapePoint[], sample: boolean): readonly number[] {
  if (points.length === 2) return [1];
  const parameters = sample ? Array.from({ length: 32 }, (_, i) => (i + 1) / 32) : [1];
  const add = (t: number) => {
    if (t > 0 && t < 1) parameters.push(t);
  };
  for (const axis of ["x", "y"] as const) {
    const [p0, p1, p2, p3] = points.map((p) => p[axis]);
    const c = p1! - p0!;
    const b = p2! - 2 * p1! + p0!;
    if (p3 === undefined) {
      add(-c / b);
    } else {
      const a = p3 - 3 * p2! + 3 * p1! - p0!;
      if (Math.abs(a) < 1e-12) add(-c / (2 * b));
      else {
        const discriminant = b * b - a * c;
        if (discriminant >= 0) {
          add((-b - Math.sqrt(discriminant)) / a);
          add((-b + Math.sqrt(discriminant)) / a);
        }
      }
    }
  }
  return parameters.sort((a, b) => a - b);
}

export function pointShapeOutline(element: PointShapeRecord, sample = true): readonly ShapePoint[] {
  if (element.geometry.kind === "polygon") return pointShapeHandles(element);
  let start = absolutePoint(element, element.geometry.start);
  const outline = [start];
  for (const segment of element.geometry.segments) {
    const points = [start, ...segmentPoints(segment).map((p) => absolutePoint(element, p))];
    for (const t of curveParameters(points, sample)) outline.push(bezierPoint(points, t));
    start = points.at(-1)!;
  }
  return outline;
}

/** Marker outlines have world-space size proportional to the connector stroke. */
export function pathMarkerOutlines(element: PointShapeRecord): readonly (readonly ShapePoint[])[] {
  const { geometry, style } = element;
  if (geometry.kind !== "path") return [];
  const handles = pointShapeHandles(element);
  const marker = (
    kind: PathGeometry["startMarker"],
    points: readonly ShapePoint[],
  ): readonly ShapePoint[] => {
    if (kind === undefined || kind === "none") return [];
    const tip = points[0]!;
    const back = points.find((p) => p.x !== tip.x || p.y !== tip.y);
    if (back === undefined) return [];
    const angle = Math.atan2(tip.y - back.y, tip.x - back.x);
    const local: readonly (readonly [number, number])[] =
      kind === "circle"
        ? Array.from(
            { length: 32 },
            (_, i) =>
              [2 * Math.cos((i * Math.PI) / 16) - 2, 2 * Math.sin((i * Math.PI) / 16)] as const,
          )
        : kind === "diamond"
          ? [
              [0, 0],
              [-3, -2],
              [-6, 0],
              [-3, 2],
            ]
          : kind === "bar"
            ? [
                [0.5, -2.5],
                [-0.5, -2.5],
                [-0.5, 2.5],
                [0.5, 2.5],
              ]
            : kind === "arrow"
              ? [
                  [0, 0],
                  [-5, -2.5],
                  [-3.5, 0],
                  [-5, 2.5],
                ]
              : [
                  [0, 0],
                  [-5, -2.5],
                  [-5, 2.5],
                ];
    return local.map(([x, y]) => ({
      x: tip.x + style.strokeWidth * (x * Math.cos(angle) - y * Math.sin(angle)),
      y: tip.y + style.strokeWidth * (x * Math.sin(angle) + y * Math.cos(angle)),
    }));
  };
  return [
    marker(geometry.startMarker, handles),
    marker(geometry.endMarker, [...handles].reverse()),
  ].filter((p) => p.length > 0);
}

export function pointShapeBounds(element: PointShapeRecord): ShapeBounds {
  const points = [...pointShapeOutline(element, false), ...pathMarkerOutlines(element).flat()];
  const padding = element.style.strokeWidth / 2;
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const p of points) {
    left = Math.min(left, p.x);
    top = Math.min(top, p.y);
    right = Math.max(right, p.x);
    bottom = Math.max(bottom, p.y);
  }
  return {
    x: left - padding,
    y: top - padding,
    width: Math.max(0.001, right - left + 2 * padding),
    height: Math.max(0.001, bottom - top + 2 * padding),
  };
}

/** Exact SVG path commands shared by native rendering and export. */
export function pointShapeSvgPath(element: PointShapeRecord, origin: ShapePoint): string {
  const { geometry } = element;
  const point = (p: CanonicalPoint) =>
    `${element.position[0] + p[0] - origin.x} ${element.position[1] + p[1] - origin.y}`;
  if (geometry.kind === "polygon") return `M ${geometry.points.map(point).join(" L ")} Z`;
  const commands = geometry.segments.map(
    (segment) =>
      `${segment.kind === "line" ? "L" : segment.kind === "quadratic" ? "Q" : "C"} ${segmentPoints(segment).map(point).join(" ")}`,
  );
  return [`M ${point(geometry.start)}`, ...commands, ...(geometry.closed ? ["Z"] : [])].join(" ");
}
