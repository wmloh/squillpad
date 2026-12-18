import {
  canvasGeometrySource,
  canonicalCoordinate,
  countCanvasWork,
  type CanvasBounds,
  type InkCanvasRecord,
  type InkPoint,
  type InkStyle,
} from "@squillpad/core-model";

import { clientToWorld, type Camera, type Point } from "./canvas-camera";
import { clampInkWidth } from "./drawing-limits";

export const DEFAULT_INK_STYLE: InkStyle = {
  color: "#38245f",
  width: 4,
  opacity: 1,
  highlighter: false,
  smoothing: 0.65,
};

const ROUND_CAP_SEGMENTS = 8;

/** Minimal browser pointer data needed by the device-independent ink engine. */
export interface InkPointerSample {
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerType: string;
}

/** Maps browser pointer data to a canonical world-space ink point at any visual viewport scale. */
export function pointerSampleToWorld(
  sample: InkPointerSample,
  viewportOrigin: Point,
  camera: Camera,
  viewportScale: Point = { x: 1, y: 1 },
): InkPoint {
  const point = clientToWorld(
    { x: sample.clientX, y: sample.clientY },
    viewportOrigin,
    camera,
    viewportScale,
  );
  return [canonicalCoordinate(point.x), canonicalCoordinate(point.y)];
}

/** Converts absolute samples into one reconstructable canonical canvas record. */
export function createInkRecord(
  id: string,
  z: number,
  samples: readonly InkPoint[],
  style: InkStyle = DEFAULT_INK_STYLE,
): InkCanvasRecord {
  if (samples.length === 0) throw new Error("An ink stroke requires at least one sample");
  const origin = samples[0] as InkPoint;
  return {
    kind: "ink",
    id,
    position: [canonicalCoordinate(origin[0]), canonicalCoordinate(origin[1])],
    z,
    points: samples.map((sample) => [
      canonicalCoordinate(sample[0] - origin[0]),
      canonicalCoordinate(sample[1] - origin[1]),
    ]),
    style: { ...style, width: clampInkWidth(style.width, style.highlighter) },
  };
}

/** Decimates render samples while retaining geometric landmarks. */
export function decimateInkPoints(
  points: readonly InkPoint[],
  tolerance: number,
): readonly InkPoint[] {
  if (points.length <= 2 || tolerance <= 0) return points;
  const retained = new Set<number>([0, points.length - 1]);

  const simplify = (startIndex: number, endIndex: number): void => {
    const start = points[startIndex] as InkPoint;
    const end = points[endIndex] as InkPoint;
    let splitIndex = -1;
    let priority = 1;
    for (let index = startIndex + 1; index < endIndex; index += 1) {
      const point = points[index] as InkPoint;
      const nextPriority =
        pointSegmentDistance(asPoint(point), asPoint(start), asPoint(end)) /
        Math.max(0.0001, tolerance);
      if (nextPriority > priority) {
        priority = nextPriority;
        splitIndex = index;
      }
    }
    if (splitIndex < 0) return;
    retained.add(splitIndex);
    simplify(startIndex, splitIndex);
    simplify(splitIndex, endIndex);
  };

  simplify(0, points.length - 1);
  return points.filter((_point, index) => retained.has(index));
}

/** Produces a deterministic fixed-width outline around a sampled centerline. */
export function strokeOutline(
  points: readonly InkPoint[],
  width: number,
  smoothing = 0.65,
  decimationTolerance = 0,
  highlighter = false,
): readonly Point[] {
  const renderPoints = decimateInkPoints(points, decimationTolerance);
  return outlineFromRenderPoints(renderPoints, width, smoothing, highlighter);
}

interface OutlineCache {
  centerline: readonly InkPoint[];
  left: Point[];
  right: Point[];
}

function outlineFromRenderPoints(
  renderPoints: readonly InkPoint[],
  width: number,
  smoothing: number,
  highlighter: boolean,
  cache?: OutlineCache,
): readonly Point[] {
  if (renderPoints.length === 0) return [];
  if (renderPoints.length === 1) {
    const point = renderPoints[0] as InkPoint;
    return highlighter ? highlighterPointOutline(point, width) : circularOutline(point, width / 2);
  }

  const smoothed = highlighter
    ? smoothHighlighterPoints(renderPoints, smoothing, width / 2)
    : smoothPoints(renderPoints, smoothing, width / 2);
  const left = cache?.left ?? [];
  const right = cache?.right ?? [];
  let start = 0;
  if (cache !== undefined) {
    while (
      start < cache.centerline.length &&
      start < smoothed.length &&
      sameInkPoint(cache.centerline[start]!, smoothed[start]!)
    )
      start += 1;
    if (start !== cache.centerline.length || start !== smoothed.length) {
      // The last shared point and any preceding duplicates may see a new forward tangent.
      start = Math.max(0, start - 1);
      while (start > 0 && sameInkPoint(smoothed[start]!, smoothed[start - 1]!)) start -= 1;
    }
    cache.centerline = smoothed;
    left.length = start;
    right.length = start;
  }
  for (let index = start; index < smoothed.length; index += 1) {
    const point = smoothed[index]!;
    const tangent = pointTangent(smoothed, index);
    const length = Math.hypot(tangent.x, tangent.y) || 1;
    const normal = { x: -tangent.y / length, y: tangent.x / length };
    const radius = width / 2;
    left.push({ x: point[0] + normal.x * radius, y: point[1] + normal.y * radius });
    right.push({ x: point[0] - normal.x * radius, y: point[1] - normal.y * radius });
  }
  if (highlighter) return [...left, ...[...right].reverse()];
  return roundCappedOutline(smoothed, left, right, width / 2);
}

function sameInkPoint(a: InkPoint, b: InkPoint): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

/** Buffers one gesture and reuses outline vertices whose smoothed tangents are stable. */
export class ActiveInkStroke {
  private readonly bufferedSamples: InkPoint[] = [];
  private readonly worldPoints: InkPoint[] = [];
  private readonly localPoints: InkPoint[] = [];
  private readonly outline: OutlineCache = { centerline: [], left: [], right: [] };
  private minX = Infinity;
  private minY = Infinity;
  private maxX = -Infinity;
  private maxY = -Infinity;
  private localX = Infinity;
  private localY = Infinity;
  readonly style: InkStyle;

  constructor(
    readonly id: string,
    readonly pointerId: number,
    style: InkStyle,
  ) {
    this.style = { ...style, width: clampInkWidth(style.width, style.highlighter) };
  }

  get samples(): readonly InkPoint[] {
    return this.bufferedSamples;
  }

  append(additions: readonly InkPoint[]): boolean {
    const previousLength = this.samples.length;
    const padding = this.style.width / 2;
    for (const sample of additions) {
      const previous = this.samples.at(-1);
      if (previous !== undefined && sameInkPoint(previous, sample)) continue;
      const origin = this.samples[0] ?? sample;
      // Match the world coordinates reconstructed from the committed canonical record.
      const x = canonicalCoordinate(sample[0] - origin[0]) + canonicalCoordinate(origin[0]);
      const y = canonicalCoordinate(sample[1] - origin[1]) + canonicalCoordinate(origin[1]);
      this.bufferedSamples.push(sample);
      this.worldPoints.push([x, y]);
      this.minX = Math.min(this.minX, x - padding);
      this.minY = Math.min(this.minY, y - padding);
      this.maxX = Math.max(this.maxX, x + padding);
      this.maxY = Math.max(this.maxY, y + padding);
    }
    return this.samples.length !== previousLength;
  }

  preview(tolerance: number): { bounds: CanvasBounds; path: string } {
    const { minX, minY, maxX, maxY, style } = this;
    if (this.localX !== minX || this.localY !== minY) {
      this.localPoints.length = 0;
      this.localX = minX;
      this.localY = minY;
    }
    for (let index = this.localPoints.length; index < this.worldPoints.length; index += 1) {
      const point = this.worldPoints[index]!;
      this.localPoints.push([point[0] - minX, point[1] - minY]);
    }
    const outline = outlineFromRenderPoints(
      decimateInkPoints(this.localPoints, tolerance),
      style.width,
      style.smoothing ?? 0.65,
      style.highlighter,
      this.outline,
    );
    return {
      bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
      path: outlineToSvgPath(outline),
    };
  }
}

const renderedInkPathCache = new WeakMap<object, { key: string; path: string }>();

/** Builds and caches a render-only SVG path without changing canonical samples. */
export function renderInkPath(
  element: InkCanvasRecord,
  bounds: CanvasBounds,
  decimationTolerance = 0,
): string {
  const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}|${decimationTolerance}`;
  const source = canvasGeometrySource(element);
  const cached = renderedInkPathCache.get(source);
  const work = globalThis.__squillpadCanvasMeasurement?.work;
  if (work !== undefined) countCanvasWork(work, "rendering.inkPathRequests", 1);
  if (cached?.key === key) return cached.path;
  if (work !== undefined) {
    countCanvasWork(work, "rendering.inkPathCacheMisses", 1);
    countCanvasWork(work, "rendering.pointsMappedToPaths", element.points.length);
  }

  const localPoints = element.points.map(
    (point) =>
      [
        element.position[0] + point[0] - bounds.x,
        element.position[1] + point[1] - bounds.y,
      ] as const,
  );
  const path = outlineToSvgPath(
    strokeOutline(
      localPoints,
      element.style.width,
      element.style.smoothing ?? 0.65,
      decimationTolerance,
      element.style.highlighter,
    ),
  );
  renderedInkPathCache.set(source, { key, path });
  return path;
}

/** Creates a smooth closed SVG path suitable for anti-aliased vector fill rendering. */
export function outlineToSvgPath(outline: readonly Point[]): string {
  if (outline.length === 0) return "";
  const first = outline[0] as Point;
  if (outline.length === 1) return `M ${format(first.x)} ${format(first.y)} Z`;
  const second = outline[1] as Point;
  const start = midpoint(first, second);
  let path = `M ${format(start.x)} ${format(start.y)}`;
  for (let index = 1; index <= outline.length; index += 1) {
    const point = outline[index % outline.length] as Point;
    const next = outline[(index + 1) % outline.length] as Point;
    const end = midpoint(point, next);
    path += ` Q ${format(point.x)} ${format(point.y)} ${format(end.x)} ${format(end.y)}`;
  }
  return `${path} Z`;
}

function smoothPoints(
  points: readonly InkPoint[],
  smoothing: number,
  radius: number,
): readonly InkPoint[] {
  const amount = Math.min(1, Math.max(0, smoothing));
  return points.map((point, index) => {
    if (index === 0 || index === points.length - 1) return point;
    const previous = points[index - 1] as InkPoint;
    const next = points[index + 1] as InkPoint;
    const averageX = (previous[0] + point[0] + next[0]) / 3;
    const averageY = (previous[1] + point[1] + next[1]) / 3;
    const weight = amount * cornerSmoothingWeight(previous, point, next, radius);
    return [
      point[0] * (1 - weight) + averageX * weight,
      point[1] * (1 - weight) + averageY * weight,
    ];
  });
}

/**
 * Fades smoothing out at sharp turns such as a retraced letter stem. Averaging a reversal with
 * distant neighbours (sparse fast samples or decimated straight runs) would pull its tip inward.
 */
function cornerSmoothingWeight(
  previous: InkPoint,
  point: InkPoint,
  next: InkPoint,
  radius: number,
): number {
  const inX = point[0] - previous[0];
  const inY = point[1] - previous[1];
  const outX = next[0] - point[0];
  const outY = next[1] - point[1];
  const inLength = Math.hypot(inX, inY);
  const outLength = Math.hypot(outX, outY);
  if (inLength === 0 || outLength === 0) return 1;
  // Turns that full smoothing would move by under half the radius are pen noise; smooth them.
  const displacement = Math.hypot(outX - inX, outY - inY) / 3;
  const noiseLength = Math.max(0.0001, radius / 2);
  const significance = clamp01((displacement - noiseLength) / noiseLength);
  if (significance === 0) return 1;
  const cosine = (inX * outX + inY * outY) / (inLength * outLength);
  // Full smoothing below about 66 degrees of turn, none beyond about 102 degrees.
  const turnWeight = clamp01((cosine + 0.2) / 0.6);
  return 1 - significance * (1 - turnWeight);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function smoothHighlighterPoints(
  points: readonly InkPoint[],
  smoothing: number,
  radius: number,
): readonly InkPoint[] {
  const amount = Math.min(0.9, Math.max(0.35, smoothing));
  const passes = amount >= 0.7 ? 3 : 2;
  let smoothed = points;
  for (let pass = 0; pass < passes; pass += 1) {
    smoothed = smoothPoints(smoothed, amount, radius);
  }
  return smoothed;
}

function pointTangent(points: readonly InkPoint[], index: number): Point {
  const current = points[index] as InkPoint;
  let previous = current;
  let next = current;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const candidate = points[cursor] as InkPoint;
    if (candidate[0] !== current[0] || candidate[1] !== current[1]) {
      previous = candidate;
      break;
    }
  }
  for (let cursor = index + 1; cursor < points.length; cursor += 1) {
    const candidate = points[cursor] as InkPoint;
    if (candidate[0] !== current[0] || candidate[1] !== current[1]) {
      next = candidate;
      break;
    }
  }
  return { x: next[0] - previous[0], y: next[1] - previous[1] };
}

function circularOutline(point: InkPoint, radius: number): readonly Point[] {
  return Array.from({ length: 12 }, (_, index) => {
    const angle = (index / 12) * Math.PI * 2;
    return { x: point[0] + Math.cos(angle) * radius, y: point[1] + Math.sin(angle) * radius };
  });
}

function highlighterPointOutline(point: InkPoint, height: number): readonly Point[] {
  const halfHeight = Math.max(0.5, height / 2);
  const halfWidth = 0.5;
  return [
    { x: point[0] - halfWidth, y: point[1] - halfHeight },
    { x: point[0] + halfWidth, y: point[1] - halfHeight },
    { x: point[0] + halfWidth, y: point[1] + halfHeight },
    { x: point[0] - halfWidth, y: point[1] + halfHeight },
  ];
}

function roundCappedOutline(
  centerline: readonly InkPoint[],
  left: readonly Point[],
  right: readonly Point[],
  radius: number,
): readonly Point[] {
  const start = centerline[0] as InkPoint;
  const end = centerline[centerline.length - 1] as InkPoint;
  const startDirection = unitTangent(centerline, 0);
  const endDirection = unitTangent(centerline, centerline.length - 1);
  const startNormal = { x: -startDirection.y, y: startDirection.x };
  const endNormal = { x: -endDirection.y, y: endDirection.x };
  const outline = [...left];

  for (let index = 1; index <= ROUND_CAP_SEGMENTS; index += 1) {
    const angle = (index / ROUND_CAP_SEGMENTS) * Math.PI;
    outline.push({
      x: end[0] + (endNormal.x * Math.cos(angle) + endDirection.x * Math.sin(angle)) * radius,
      y: end[1] + (endNormal.y * Math.cos(angle) + endDirection.y * Math.sin(angle)) * radius,
    });
  }

  outline.push(...[...right].reverse().slice(1));
  for (let index = 1; index < ROUND_CAP_SEGMENTS; index += 1) {
    const angle = (index / ROUND_CAP_SEGMENTS) * Math.PI;
    outline.push({
      x:
        start[0] + (-startNormal.x * Math.cos(angle) - startDirection.x * Math.sin(angle)) * radius,
      y:
        start[1] + (-startNormal.y * Math.cos(angle) - startDirection.y * Math.sin(angle)) * radius,
    });
  }
  return outline;
}

function unitTangent(points: readonly InkPoint[], index: number): Point {
  const tangent = pointTangent(points, index);
  const length = Math.hypot(tangent.x, tangent.y) || 1;
  return { x: tangent.x / length, y: tangent.y / length };
}

function projectionRatio(point: Point, start: Point, end: Point): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const denominator = dx * dx + dy * dy;
  if (denominator === 0) return 0;
  return Math.min(
    1,
    Math.max(0, ((point.x - start.x) * dx + (point.y - start.y) * dy) / denominator),
  );
}

function pointSegmentDistance(point: Point, start: Point, end: Point): number {
  const ratio = projectionRatio(point, start, end);
  return Math.hypot(
    point.x - (start.x + (end.x - start.x) * ratio),
    point.y - (start.y + (end.y - start.y) * ratio),
  );
}

function midpoint(left: Point, right: Point): Point {
  return { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
}

function format(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function asPoint(point: InkPoint): Point {
  return { x: point[0], y: point[1] };
}
