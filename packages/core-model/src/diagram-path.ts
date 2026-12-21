import type { CanonicalPoint } from "./canonical-format.js";
import type { DiagramPathSegment, DiagramTransform } from "./diagram-model.js";
import { transformDiagramPoint } from "./diagram-model.js";

export interface DiagramPath {
  readonly start: CanonicalPoint;
  readonly segments: readonly DiagramPathSegment[];
}

export interface DiagramPathPosition {
  readonly segment: number;
  readonly t: number;
}

export interface DiagramBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export function interpolateDiagramPoint(
  a: CanonicalPoint,
  b: CanonicalPoint,
  t: number,
): CanonicalPoint {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export function diagramDistance(a: CanonicalPoint, b: CanonicalPoint): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function diagramSegmentPoints(
  start: CanonicalPoint,
  segment: DiagramPathSegment,
): readonly CanonicalPoint[] {
  switch (segment.kind) {
    case "line":
      return [start, segment.to];
    case "quadratic":
      return [start, segment.control, segment.to];
    case "cubic":
      return [start, segment.control1, segment.control2, segment.to];
  }
}

export function diagramBezierPoint(points: readonly CanonicalPoint[], t: number): CanonicalPoint {
  while (points.length > 1) {
    points = points
      .slice(1)
      .map((point, index) => interpolateDiagramPoint(points[index]!, point, t));
  }
  return points[0]!;
}

export function diagramPathPoint(path: DiagramPath, position: DiagramPathPosition): CanonicalPoint {
  const segment = path.segments[position.segment];
  if (!segment || !Number.isFinite(position.t) || position.t < 0 || position.t > 1)
    throw new Error("Invalid diagram path position");
  return diagramBezierPoint(
    diagramSegmentPoints(path.segments[position.segment - 1]?.to ?? path.start, segment),
    position.t,
  );
}

export function transformDiagramPath(path: DiagramPath, transform: DiagramTransform): DiagramPath {
  const point = (p: CanonicalPoint) => transformDiagramPoint(transform, p);
  return {
    start: point(path.start),
    segments: path.segments.map((segment) => {
      switch (segment.kind) {
        case "line":
          return { kind: "line", to: point(segment.to) };
        case "quadratic":
          return { kind: "quadratic", control: point(segment.control), to: point(segment.to) };
        case "cubic":
          return {
            kind: "cubic",
            control1: point(segment.control1),
            control2: point(segment.control2),
            to: point(segment.to),
          };
      }
    }),
  };
}

export function diagramPointBounds(points: readonly CanonicalPoint[]): DiagramBounds {
  if (points.length === 0) return { left: 0, top: 0, right: 0, bottom: 0 };
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const [x, y] of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return { left, top, right, bottom };
}

/** Closest parameter on a smooth segment; linear segments use exact projection. */
export function closestDiagramParameter(
  evaluate: (t: number) => CanonicalPoint,
  target: CanonicalPoint,
  linear = false,
): number {
  if (linear) {
    const a = evaluate(0),
      b = evaluate(1);
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const lengthSquared = dx * dx + dy * dy;
    return lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(1, ((target[0] - a[0]) * dx + (target[1] - a[1]) * dy) / lengthSquared),
        );
  }
  // Refine every sampled local minimum, including endpoints, for looping curves.
  const distance = (t: number) => diagramDistance(evaluate(t), target);
  const count = 48;
  const samples = Array.from({ length: count + 1 }, (_, i) => distance(i / count));
  const bestSample = samples.indexOf(Math.min(...samples));
  let best = bestSample / count;
  let bestDistance = samples[bestSample]!;
  for (let i = 0; i <= count; i++) {
    if (samples[i]! > (samples[i - 1] ?? Infinity) || samples[i]! > (samples[i + 1] ?? Infinity))
      continue;
    let left = Math.max(0, (i - 1) / count),
      right = Math.min(1, (i + 1) / count);
    for (let step = 0; step < 48; step++) {
      const a = (2 * left + right) / 3,
        b = (left + 2 * right) / 3;
      if (distance(a) <= distance(b)) right = b;
      else left = a;
    }
    const t = (left + right) / 2,
      value = distance(t);
    if (value < bestDistance) {
      best = t;
      bestDistance = value;
    }
  }
  return best;
}

export function closestDiagramPathPosition(
  path: DiagramPath,
  target: CanonicalPoint,
): DiagramPathPosition & { readonly distance: number } {
  let best = { segment: 0, t: 0, distance: Infinity };
  for (const [index, segment] of path.segments.entries()) {
    const points = diagramSegmentPoints(path.segments[index - 1]?.to ?? path.start, segment);
    const evaluate = (t: number) => diagramBezierPoint(points, t);
    const t = closestDiagramParameter(evaluate, target, segment.kind === "line");
    const distance = diagramDistance(evaluate(t), target);
    if (distance < best.distance) best = { segment: index, t, distance };
  }
  return best;
}

function pathSamples(path: DiagramPath): { position: DiagramPathPosition; distance: number }[] {
  const samples = [{ position: { segment: 0, t: 0 }, distance: 0 }];
  let previous = path.start;
  let distance = 0;
  for (const [index, segment] of path.segments.entries()) {
    const points = diagramSegmentPoints(previous, segment);
    const count = segment.kind === "line" ? 1 : 64;
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      const point = diagramBezierPoint(points, t);
      distance += diagramDistance(previous, point);
      samples.push({ position: { segment: index, t }, distance });
      previous = point;
    }
  }
  return samples;
}

export function diagramPathLength(path: DiagramPath): number {
  return pathSamples(path).at(-1)!.distance;
}

/** Arc-length fractions are measured in the supplied path's coordinates. */
export function diagramPathFraction(path: DiagramPath, position: DiagramPathPosition): number {
  diagramPathPoint(path, position);
  const samples = pathSamples(path);
  const total = samples.at(-1)!.distance;
  if (total === 0) return 0;
  const index = samples.findIndex(
    (sample) => sample.position.segment === position.segment && sample.position.t >= position.t,
  );
  if (index === 0) return 0;
  const upper = samples[index]!,
    lower = samples[index - 1]!;
  const lowerT = lower.position.segment === position.segment ? lower.position.t : 0;
  const ratio =
    upper.position.t === lowerT ? 0 : (position.t - lowerT) / (upper.position.t - lowerT);
  return (lower.distance + (upper.distance - lower.distance) * ratio) / total;
}

export function diagramPathPositionAtFraction(
  path: DiagramPath,
  fraction: number,
): DiagramPathPosition {
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)
    throw new Error("Invalid path fraction");
  const samples = pathSamples(path);
  const distance = samples.at(-1)!.distance * fraction;
  const index = samples.findIndex((sample) => sample.distance >= distance);
  if (index <= 0) return { segment: 0, t: 0 };
  const upper = samples[index]!,
    lower = samples[index - 1]!;
  const lowerT = lower.position.segment === upper.position.segment ? lower.position.t : 0;
  const ratio =
    upper.distance === lower.distance
      ? 0
      : (distance - lower.distance) / (upper.distance - lower.distance);
  return { segment: upper.position.segment, t: lowerT + (upper.position.t - lowerT) * ratio };
}

function segmentFromPoints(points: readonly CanonicalPoint[]): DiagramPathSegment {
  if (points.length === 2) return { kind: "line", to: points[1]! };
  if (points.length === 3) return { kind: "quadratic", control: points[1]!, to: points[2]! };
  return { kind: "cubic", control1: points[1]!, control2: points[2]!, to: points[3]! };
}

/** Exact de Casteljau split, preserving the original curve on both sides. */
export function splitDiagramPath(
  path: DiagramPath,
  position: DiagramPathPosition,
): readonly [DiagramPath, DiagramPath] {
  const point = diagramPathPoint(path, position);
  const { segment, t } = position;
  let level = diagramSegmentPoints(
    path.segments[segment - 1]?.to ?? path.start,
    path.segments[segment]!,
  );
  const left = [level[0]!],
    right = [level.at(-1)!];
  while (level.length > 1) {
    level = level.slice(1).map((p, i) => interpolateDiagramPoint(level[i]!, p, t));
    left.push(level[0]!);
    right.unshift(level.at(-1)!);
  }
  return [
    {
      start: path.start,
      segments: [...path.segments.slice(0, segment), ...(t > 0 ? [segmentFromPoints(left)] : [])],
    },
    {
      start: point,
      segments: [...(t < 1 ? [segmentFromPoints(right)] : []), ...path.segments.slice(segment + 1)],
    },
  ];
}
