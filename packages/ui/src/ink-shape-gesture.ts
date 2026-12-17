import {
  canonicalCoordinate,
  normalizeShapeRotation,
  rotatePoint,
  triangleFromVertices,
  type InkPoint,
  type InkStyle,
  type ShapeCanvasRecord,
  type ShapeStyle,
} from "@squillpad/core-model";

import type { Point } from "./canvas-camera";
import { clampShapeWidth } from "./drawing-limits";
import { createShapeRecord } from "./drawing-tools";
import { recognizeInkShape, type RecognizedInkShape } from "./ink-shape-recognition";

export const INK_SHAPE_HOLD_MS = 650;
export const INK_SHAPE_HOLD_JITTER_PX = 8;

export interface InkShapeStroke {
  readonly id: string;
  readonly pointerId: number;
  readonly samples: readonly InkPoint[];
  readonly style: InkStyle;
}

export type InkShapePreview = RecognizedInkShape & {
  readonly id: string;
  readonly style: ShapeStyle;
};

/** Builds the canonical shape record for a recognized or adjusted stroke. */
export function inkShapeRecord(shape: InkShapePreview, z: number): ShapeCanvasRecord {
  if (shape.kind === "line") {
    return createShapeRecord(shape.id, z, "line", shape.start, shape.end, shape.style);
  }
  const base = { id: shape.id, kind: "shape" as const, z, style: shape.style };
  if (shape.kind === "triangle") return { ...base, ...triangleFromVertices(shape.vertices) };
  const width = canonicalCoordinate(Math.max(1, shape.width));
  const height = canonicalCoordinate(Math.max(1, shape.height));
  const rotation = normalizeShapeRotation(shape.rotation);
  return {
    ...base,
    position: [
      canonicalCoordinate(shape.center.x - width / 2),
      canonicalCoordinate(shape.center.y - height / 2),
    ],
    geometry: {
      kind: shape.kind,
      width,
      height,
      ...(rotation === undefined ? {} : { rotation }),
    },
  };
}

interface PendingStroke {
  stroke: InkShapeStroke;
  screenAnchor: Point;
  anchorSampleCount: number;
  sampleCount: number;
  world: Point;
  screenScale: number;
}

interface ShapeAdjustment {
  readonly shape: InkShapePreview;
  readonly holdPoint: Point;
}

/** Owns only transient hold/resize state; a caller commits the result on pointer release. */
export class InkShapeGesture {
  private pending: PendingStroke | undefined;
  private adjustment: ShapeAdjustment | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly onPreview: (shape: InkShapePreview | undefined) => void) {}

  get recognized(): boolean {
    return this.adjustment !== undefined;
  }

  begin(stroke: InkShapeStroke, screen: Point, world: Point, screenScale: number): void {
    this.cancel();
    this.pending = {
      stroke,
      screenAnchor: screen,
      anchorSampleCount: stroke.samples.length,
      sampleCount: stroke.samples.length,
      world,
      screenScale,
    };
    this.schedule();
  }

  move(stroke: InkShapeStroke, screen: Point, world: Point, screenScale: number): void {
    const pending = this.pending;
    if (pending?.stroke.pointerId !== stroke.pointerId) return;
    if (this.adjustment !== undefined) {
      this.onPreview(this.adjustedShape(world));
      return;
    }
    const hasNewSamples = stroke.samples.length > pending.sampleCount;
    pending.stroke = stroke;
    pending.sampleCount = stroke.samples.length;
    pending.world = world;
    pending.screenScale = screenScale;
    if (
      Math.hypot(screen.x - pending.screenAnchor.x, screen.y - pending.screenAnchor.y) >
      INK_SHAPE_HOLD_JITTER_PX
    ) {
      pending.screenAnchor = screen;
      pending.anchorSampleCount = stroke.samples.length;
      this.schedule();
    } else if (this.timer === undefined && hasNewSamples) {
      this.schedule();
    }
  }

  finish(pointerId: number, world: Point): InkShapePreview | undefined {
    if (this.pending?.stroke.pointerId !== pointerId) return;
    const shape = this.adjustedShape(world);
    this.cancel(pointerId);
    return shape;
  }

  cancel(pointerId?: number): void {
    if (pointerId !== undefined && this.pending?.stroke.pointerId !== pointerId) return;
    this.clearTimer();
    this.pending = undefined;
    const hadPreview = this.adjustment !== undefined;
    this.adjustment = undefined;
    if (hadPreview) this.onPreview(undefined);
  }

  /** Cleanup avoids publishing React state while the owning canvas unmounts. */
  dispose(): void {
    this.clearTimer();
    this.pending = undefined;
    this.adjustment = undefined;
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const pending = this.pending;
      if (pending === undefined) return;
      const { stroke, world, screenScale, anchorSampleCount } = pending;
      const { samples } = stroke;
      let recognized = recognizeInkShape(samples, screenScale);
      if (recognized === undefined && anchorSampleCount < samples.length) {
        // A held pointer can add a short back-and-forth tail to a finished outline.
        recognized = recognizeInkShape(samples.slice(0, anchorSampleCount), screenScale);
      }
      if (recognized === undefined) return;
      const shape: InkShapePreview = {
        ...recognized,
        id: stroke.id,
        style: {
          strokeColor: stroke.style.color,
          strokeWidth: clampShapeWidth(stroke.style.width),
          opacity: stroke.style.opacity,
          fillColor: null,
        },
      };
      this.adjustment = { shape, holdPoint: world };
      this.onPreview(shape);
    }, INK_SHAPE_HOLD_MS);
  }

  /** Moves the line end, the box corner or the triangle vertex nearest the hold point. */
  private adjustedShape(world: Point): InkShapePreview | undefined {
    if (this.adjustment === undefined) return;
    const { shape, holdPoint } = this.adjustment;
    const delta = { x: world.x - holdPoint.x, y: world.y - holdPoint.y };
    if (shape.kind === "line") {
      return { ...shape, end: { x: shape.end.x + delta.x, y: shape.end.y + delta.y } };
    }
    if (shape.kind === "triangle") {
      const distances = shape.vertices.map((vertex) =>
        Math.hypot(vertex.x - holdPoint.x, vertex.y - holdPoint.y),
      );
      const nearest = distances.indexOf(Math.min(...distances));
      const vertices = shape.vertices.map((vertex, index) =>
        index === nearest ? { x: vertex.x + delta.x, y: vertex.y + delta.y } : vertex,
      ) as unknown as typeof shape.vertices;
      return { ...shape, vertices };
    }
    const origin = { x: 0, y: 0 };
    const hold = rotatePoint(
      { x: holdPoint.x - shape.center.x, y: holdPoint.y - shape.center.y },
      origin,
      -shape.rotation,
    );
    const local = rotatePoint(delta, origin, -shape.rotation);
    const signX = hold.x < 0 ? -1 : 1;
    const signY = hold.y < 0 ? -1 : 1;
    const corner = {
      x: (signX * shape.width) / 2 + local.x,
      y: (signY * shape.height) / 2 + local.y,
    };
    const opposite = { x: (-signX * shape.width) / 2, y: (-signY * shape.height) / 2 };
    const offset = rotatePoint(
      { x: (corner.x + opposite.x) / 2, y: (corner.y + opposite.y) / 2 },
      origin,
      shape.rotation,
    );
    return {
      ...shape,
      center: { x: shape.center.x + offset.x, y: shape.center.y + offset.y },
      width: Math.abs(corner.x - opposite.x),
      height: Math.abs(corner.y - opposite.y),
    };
  }
}
