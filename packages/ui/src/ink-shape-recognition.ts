import type { InkPoint } from "@squillpad/core-model";

import type { Point } from "./canvas-camera";

export type RecognizedInkShape =
  | { readonly kind: "line"; readonly start: Point; readonly end: Point }
  | {
      readonly kind: "rectangle" | "ellipse";
      readonly center: Point;
      readonly width: number;
      readonly height: number;
      /** Clockwise degrees in (-45, 45]. */
      readonly rotation: number;
    }
  | { readonly kind: "triangle"; readonly vertices: readonly [Point, Point, Point] };

const RESAMPLE_COUNT = 96;
const FULL_TURN = Math.PI * 2;
/** Loops may stop short of or run past their start by this share of a turn. */
const MIN_WINDING = FULL_TURN * 0.8;
const MAX_WINDING = FULL_TURN * 1.35;
/** The largest gap a loop may leave, as a share of its drawn length. */
const MAX_GAP_SHARE = 0.16;
const MAX_ROUGH_TRIANGLE_GAP_SHARE = 0.32;
const AXIS_SNAP_DEGREES = 5;
const EQUAL_SIDES_SNAP = 0.08;
const MIN_TRIANGLE_ANGLE_DEGREES = 15;
const MIN_ROUGH_TRIANGLE_ANGLE_DEGREES = 8;

interface Fit {
  readonly shape: RecognizedInkShape;
  readonly rms: number;
}

/** Fits one complete stroke conservatively, without changing its original samples. */
export function recognizeInkShape(
  samples: readonly InkPoint[],
  screenScale = 1,
): RecognizedInkShape | undefined {
  if (samples.length < 2 || !Number.isFinite(screenScale) || screenScale <= 0)
    return;
  const points: Point[] = [];
  for (const [x, y] of samples) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const previous = points[points.length - 1];
    if (previous?.x !== x || previous.y !== y) points.push({ x, y });
  }
  if (points.length < 2) return;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  let length = 0;
  points.forEach((point, index) => {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
    if (index > 0) length += distance(points[index - 1]!, point);
  });
  if (length * screenScale < 24) return;
  const sampled = resample(points, RESAMPLE_COUNT, false);
  const width = right - left;
  const height = bottom - top;
  // A wide gap is usually a line, but an overshooting loop also ends far from its start.
  if (
    distance(points[0]!, points[points.length - 1]!) >
    Math.hypot(width, height) * 0.3
  ) {
    const line = fitLine(sampled, length, screenScale);
    if (line !== undefined) return line;
  }
  if (width * screenScale < 12 || height * screenScale < 12) return;
  const loop = singleLoop(sampled);
  if (loop === undefined) return;
  const gap = distance(loop.points[0]!, loop.points[loop.points.length - 1]!);
  const gapShare = gap / perimeter(loop.points, false);
  if (gapShare > MAX_ROUGH_TRIANGLE_GAP_SHARE) return;
  const outline = resample(loop.points, RESAMPLE_COUNT, true);
  const hull = convexHull(outline);
  const hullArea = polygonArea(hull);
  if (hullArea <= 0) return;
  const perimeterRatio = perimeter(outline, true) / perimeter(hull, true);
  if (
    loop.winding >= MIN_WINDING &&
    loop.backtracking <= 1.2 &&
    loop.sectors >= 13 &&
    gapShare <= MAX_GAP_SHARE &&
    perimeterRatio <= 1.2
  ) {
    const shape = bestLoopShape(outline, hull, hullArea);
    if (shape !== undefined) return shape;
  }
  if (perimeterRatio > 1.35) return;
  // Extend the two sides across a missed corner, then score only the drawn trace.
  if (gapShare > MAX_GAP_SHARE) {
    const corner = cornerAcrossGap(loop.points, gap);
    if (corner !== undefined) {
      const extendedHull = convexHull([...hull, corner]);
      const triangle = fitTriangle(
        loop.points,
        extendedHull,
        polygonArea(extendedHull),
        true,
        corner,
      );
      if (triangle !== undefined) return triangle.shape;
    }
  }
  return fitTriangle(loop.points, hull, hullArea, true)?.shape;
}

function bestLoopShape(
  outline: readonly Point[],
  hull: readonly Point[],
  hullArea: number,
): RecognizedInkShape | undefined {
  const scale = Math.sqrt(hullArea);
  const fits = [
    fitBox("rectangle", outline, hull, scale),
    fitBox("ellipse", outline, hull, scale),
    fitTriangle(outline, hull, hullArea),
  ]
    .filter((fit): fit is Fit => fit !== undefined)
    .sort((a, b) => a.rms - b.rms);
  const best = fits[0];
  if (best === undefined) return;
  const runnerUp = fits[1];
  if (runnerUp !== undefined && best.rms > runnerUp.rms * 0.7) return;
  return best.shape;
}

function fitLine(
  points: readonly Point[],
  length: number,
  scale: number,
): RecognizedInkShape | undefined {
  const center = centroid(points);
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const point of points) {
    const x = point.x - center.x;
    const y = point.y - center.y;
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  const angle = Math.atan2(2 * xy, xx - yy) / 2;
  const axis = { x: Math.cos(angle), y: Math.sin(angle) };
  const projections = points.map(
    (point) => (point.x - center.x) * axis.x + (point.y - center.y) * axis.y,
  );
  const extent = Math.max(...projections) - Math.min(...projections);
  if (extent * scale < 24 || length > extent * 1.25) return;
  const errors = points.map((point) =>
    Math.abs((point.x - center.x) * axis.y - (point.y - center.y) * axis.x),
  );
  if (rms(errors) > extent * 0.05 || Math.max(...errors) > extent * 0.1)
    return;
  const startProjection = projections[0]!;
  const endProjection = projections[projections.length - 1]!;
  if (Math.abs(endProjection - startProjection) < extent * 0.85) return;
  const direction = Math.sign(endProjection - startProjection);
  let backtracking = 0;
  for (let index = 1; index < projections.length; index++) {
    backtracking += Math.max(
      0,
      direction * (projections[index - 1]! - projections[index]!),
    );
  }
  if (backtracking > extent * 0.12) return;
  return {
    kind: "line",
    start: {
      x: center.x + axis.x * startProjection,
      y: center.y + axis.y * startProjection,
    },
    end: {
      x: center.x + axis.x * endProjection,
      y: center.y + axis.y * endProjection,
    },
  };
}

/**
 * Returns the stroke as one loop around its centroid: an overshoot past a full turn is trimmed
 * and a gap is left for the fit to evaluate. Multiple laps and major reversals are rejected.
 */
function singleLoop(points: readonly Point[]) {
  const center = centroid(points);
  const sectors = new Set<number>();
  let winding = 0;
  let travel = 0;
  let end = points.length;
  for (let index = 0; index < points.length; index++) {
    const point = points[index]!;
    const angle = Math.atan2(point.y - center.y, point.x - center.x);
    sectors.add(Math.floor(((angle + Math.PI) / FULL_TURN) * 16) % 16);
    if (index === 0) continue;
    const previous = points[index - 1]!;
    const delta =
      angle - Math.atan2(previous.y - center.y, previous.x - center.x);
    const turn = Math.atan2(Math.sin(delta), Math.cos(delta));
    winding += turn;
    travel += Math.abs(turn);
    if (end === points.length && Math.abs(winding) >= FULL_TURN)
      end = index + 1;
  }
  const total = Math.abs(winding);
  const backtracking = travel - total;
  if (total < FULL_TURN * 0.6 || total > MAX_WINDING || backtracking > 1.8)
    return;
  return {
    points: points.slice(0, end),
    winding: total,
    backtracking,
    sectors: sectors.size,
  };
}

function cornerAcrossGap(points: readonly Point[], gap: number): Point | undefined {
  if (points.length < 13) return;
  const start = points[0]!;
  const end = points[points.length - 1]!;
  // Use a stretch of each endpoint's trace to anchor the direction despite local wobble.
  const startInner = points[6]!;
  const endInner = points[points.length - 7]!;
  const dx = start.x - startInner.x;
  const dy = start.y - startInner.y;
  const ex = end.x - endInner.x;
  const ey = end.y - endInner.y;
  const determinant = dx * ey - dy * ex;
  if (determinant === 0) return;
  const gapX = end.x - start.x;
  const gapY = end.y - start.y;
  const fromStart = (gapX * ey - gapY * ex) / determinant;
  const fromEnd = (gapX * dy - gapY * dx) / determinant;
  if (
    fromStart < 0 ||
    fromEnd < 0 ||
    fromStart * Math.hypot(dx, dy) > gap * 1.5 ||
    fromEnd * Math.hypot(ex, ey) > gap * 1.5
  )
    return;
  return { x: start.x + dx * fromStart, y: start.y + dy * fromStart };
}

function fitBox(
  kind: "rectangle" | "ellipse",
  outline: readonly Point[],
  hull: readonly Point[],
  scale: number,
): Fit | undefined {
  const box = minimumAreaBox(hull);
  if (box === undefined) return;
  const cos = Math.cos(box.angle);
  const sin = Math.sin(box.angle);
  const a = box.width / 2;
  const b = box.height / 2;
  const local = outline.map((point) => {
    const dx = point.x - box.center.x;
    const dy = point.y - box.center.y;
    return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
  });
  const errors = local.map((point) => {
    if (kind === "ellipse") {
      const radius = Math.hypot(point.x / a, point.y / b);
      return radius === 0 ? Math.min(a, b) : Math.abs(1 - 1 / radius) * Math.hypot(point.x, point.y);
    }
    const dx = Math.abs(point.x) - a;
    const dy = Math.abs(point.y) - b;
    return dx < 0 && dy < 0
      ? Math.min(-dx, -dy)
      : Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  });
  const error = rms(errors);
  if (kind === "rectangle") {
    // Rounded corners can miss the hull box's corners while still tracing all four sides.
    const cornersCovered = [-1, 1].every((x) =>
      [-1, 1].every((y) =>
        local.some(
          (point) => Math.hypot(point.x / a - x, point.y / b - y) < 0.47,
        ),
      ),
    );
    if (!cornersCovered || error > scale * 0.075 || Math.max(...errors) > scale * 0.19)
      return;
  } else if (error > scale * 0.06 || Math.max(...errors) > scale * 0.16) {
    return;
  }
  return { shape: snapBox(kind, box), rms: error };
}

/** Snaps near-axis boxes level and near-equal sides to squares or circles. */
function snapBox(
  kind: "rectangle" | "ellipse",
  box: { center: Point; width: number; height: number; angle: number },
): RecognizedInkShape {
  let rotation = (box.angle * 180) / Math.PI;
  let width = box.width;
  let height = box.height;
  // Both shapes repeat every half turn and swap sides every quarter turn.
  rotation = ((rotation % 180) + 180) % 180;
  if (rotation > 135) rotation -= 180;
  else if (rotation > 45) {
    rotation -= 90;
    [width, height] = [height, width];
  }
  if (Math.abs(rotation) <= AXIS_SNAP_DEGREES) rotation = 0;
  if (Math.abs(width - height) <= Math.max(width, height) * EQUAL_SIDES_SNAP) {
    width = height = (width + height) / 2;
    if (kind === "ellipse") rotation = 0;
  }
  if (rotation === -45) rotation = 45;
  return { kind, center: box.center, width, height, rotation };
}

function fitTriangle(
  outline: readonly Point[],
  hull: readonly Point[],
  hullArea: number,
  allowRough = false,
  gapCorner?: Point,
): Fit | undefined {
  const candidates =
    hull.length <= 48
      ? hull
      : Array.from({ length: 48 }, (_, index) => hull[Math.floor((index * hull.length) / 48)]!);
  let best: [Point, Point, Point] | undefined;
  let bestArea = 0;
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      for (let k = j + 1; k < candidates.length; k++) {
        const triangle: [Point, Point, Point] = [candidates[i]!, candidates[j]!, candidates[k]!];
        const area = polygonArea(triangle);
        if (area > bestArea) {
          bestArea = area;
          best = triangle;
        }
      }
    }
  }
  // Three corners should explain most of the outline even when the sides bow.
  if (best === undefined || bestArea < hullArea * (allowRough ? 0.6 : 0.7))
    return;
  const vertices = best;
  const minimumAngle = allowRough
    ? MIN_ROUGH_TRIANGLE_ANGLE_DEGREES
    : MIN_TRIANGLE_ANGLE_DEGREES;
  const scale = Math.sqrt(hullArea);
  for (let index = 0; index < 3; index++) {
    const vertex = vertices[index]!;
    const previous = vertices[(index + 2) % 3]!;
    const next = vertices[(index + 1) % 3]!;
    const angle = Math.abs(
      Math.atan2(
        (previous.x - vertex.x) * (next.y - vertex.y) - (previous.y - vertex.y) * (next.x - vertex.x),
        (previous.x - vertex.x) * (next.x - vertex.x) + (previous.y - vertex.y) * (next.y - vertex.y),
      ),
    );
    if ((angle * 180) / Math.PI < minimumAngle) return;
    if (
      allowRough &&
      !tracesTriangleSide(outline, vertex, next, bestArea, scale, gapCorner)
    )
      return;
  }
  const errors = outline.map((point) =>
    Math.min(
      ...vertices.map((vertex, index) =>
        pointSegmentDistance(point, vertex, vertices[(index + 1) % 3]!),
      ),
    ),
  );
  const error = rms(errors);
  const rmsLimit = allowRough ? 0.15 : 0.075;
  const peakLimit = allowRough ? 0.32 : 0.18;
  if (error > scale * rmsLimit || Math.max(...errors) > scale * peakLimit)
    return;
  return { shape: { kind: "triangle", vertices }, rms: error };
}

/** Check two interior points on each side, with less leeway where the triangle is narrow. */
function tracesTriangleSide(
  points: readonly Point[],
  start: Point,
  end: Point,
  triangleArea: number,
  scale: number,
  gapCorner: Point | undefined,
): boolean {
  const altitude = (2 * triangleArea) / distance(start, end);
  const tolerance = Math.min(scale * 0.24, altitude * 0.3);
  // Sample further from an inferred corner where the adjoining edges end early.
  const fractions =
    start === gapCorner ? [0.55, 0.75]
    : end === gapCorner ? [0.25, 0.45]
    : [1 / 3, 2 / 3];
  return fractions.every((fraction) => {
    const target = {
      x: start.x + (end.x - start.x) * fraction,
      y: start.y + (end.y - start.y) * fraction,
    };
    return points.some((point) => distance(point, target) <= tolerance);
  });
}

/** Rotating-calipers search over hull edge directions. */
function minimumAreaBox(
  hull: readonly Point[],
): { center: Point; width: number; height: number; angle: number } | undefined {
  let best: { center: Point; width: number; height: number; angle: number } | undefined;
  let bestArea = Infinity;
  for (let index = 0; index < hull.length; index++) {
    const start = hull[index]!;
    const end = hull[(index + 1) % hull.length]!;
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const point of hull) {
      const u = point.x * cos + point.y * sin;
      const v = -point.x * sin + point.y * cos;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea) {
      bestArea = area;
      const u = (minU + maxU) / 2;
      const v = (minV + maxV) / 2;
      best = {
        center: { x: u * cos - v * sin, y: u * sin + v * cos },
        width: maxU - minU,
        height: maxV - minV,
        angle,
      };
    }
  }
  return best !== undefined && best.width > 0 && best.height > 0 ? best : undefined;
}

/** Andrew's monotone chain, counter-clockwise without collinear points. */
function convexHull(points: readonly Point[]): readonly Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const build = (ordered: readonly Point[]) => {
    const chain: Point[] = [];
    for (const point of ordered) {
      while (
        chain.length >= 2 &&
        cross(chain[chain.length - 2]!, chain[chain.length - 1]!, point) <= 0
      )
        chain.pop();
      chain.push(point);
    }
    chain.pop();
    return chain;
  };
  return [...build(sorted), ...build([...sorted].reverse())];
}

function polygonArea(points: readonly Point[]): number {
  let area = 0;
  for (let index = 0; index < points.length; index++) {
    const a = points[index]!;
    const b = points[(index + 1) % points.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) / 2;
}

function perimeter(points: readonly Point[], closed: boolean): number {
  let total = 0;
  for (let index = 1; index < points.length; index++)
    total += distance(points[index - 1]!, points[index]!);
  if (closed && points.length > 1)
    total += distance(points[points.length - 1]!, points[0]!);
  return total;
}

/** Equal arc-length sampling prevents drawing speed and stationary jitter from biasing a fit. */
function resample(
  input: readonly Point[],
  count: number,
  closed: boolean,
): Point[] {
  const points = closed ? [...input, input[0]!] : input;
  const length = perimeter(points, false);
  const result: Point[] = [points[0]!];
  const last = closed ? count : count - 1;
  let index = 1;
  let traversed = 0;
  for (let sample = 1; sample < last; sample++) {
    const target = (length * sample) / (closed ? count : count - 1);
    while (
      index < points.length - 1 &&
      traversed + distance(points[index - 1]!, points[index]!) < target
    ) {
      traversed += distance(points[index - 1]!, points[index]!);
      index++;
    }
    const start = points[index - 1]!;
    const end = points[index]!;
    const segment = distance(start, end);
    const fraction = segment === 0 ? 0 : Math.min(1, (target - traversed) / segment);
    result.push({
      x: start.x + (end.x - start.x) * fraction,
      y: start.y + (end.y - start.y) * fraction,
    });
  }
  if (!closed) result.push(points[points.length - 1]!);
  return result;
}

function centroid(points: readonly Point[]): Point {
  return points.reduce(
    (sum, point) => ({
      x: sum.x + point.x / points.length,
      y: sum.y + point.y / points.length,
    }),
    { x: 0, y: 0 },
  );
}

function pointSegmentDistance(point: Point, start: Point, end: Point): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const denominator = dx * dx + dy * dy;
  const ratio =
    denominator === 0
      ? 0
      : Math.min(
          1,
          Math.max(0, ((point.x - start.x) * dx + (point.y - start.y) * dy) / denominator),
        );
  return distance(point, { x: start.x + dx * ratio, y: start.y + dy * ratio });
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function rms(errors: readonly number[]): number {
  return Math.sqrt(
    errors.reduce((sum, error) => sum + error * error, 0) / errors.length,
  );
}
