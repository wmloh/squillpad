import {
  isShapeGeometry,
  moveElements,
  moveTextBoxGroupBlock,
  preserveLockedElements,
  resizeElement,
  type CanvasBounds,
  type CanvasElement,
  type CanonicalPoint,
  type ShapeGeometry,
} from "@squillpad/core-model";

import type { Point } from "./canvas-camera";
import { insertSpace } from "./drawing-tools";

export type GeometryPreview =
  | {
      readonly kind: "move";
      readonly elementIds: readonly string[];
      readonly delta: Point;
    }
  | {
      readonly kind: "resize";
      readonly elementId: string;
      readonly bounds: CanvasBounds;
    }
  | {
      /** Replaces one shape's position and geometry, as rotation and vertex edits do. */
      readonly kind: "shape";
      readonly elementId: string;
      readonly position: CanonicalPoint;
      readonly geometry: ShapeGeometry;
    }
  | {
      readonly kind: "text-group-move";
      readonly elementId: string;
      readonly deltaY: number;
    }
  | {
      /** Inserts or removes space along a drag from `origin` by `vector`. */
      readonly kind: "space";
      readonly origin: Point;
      readonly vector: Point;
      readonly remove: boolean;
    };

/** Applies transient geometry previews without changing canonical page state. */
export function applyGeometryPreviews(
  elements: readonly CanvasElement[],
  previews: readonly GeometryPreview[],
): readonly CanvasElement[] {
  if (previews.length === 0) return elements;
  const previewed = previews.reduce<readonly CanvasElement[]>((current, preview) => {
    if (preview.kind === "move") {
      return moveElements(current, new Set(preview.elementIds), preview.delta);
    }
    if (preview.kind === "resize") {
      return resizeElement(current, preview.elementId, preview.bounds);
    }
    if (preview.kind === "shape") {
      return current.map((element) =>
        element.id === preview.elementId && element.kind === "shape"
          ? { ...element, position: preview.position, geometry: preview.geometry }
          : element,
      );
    }
    if (preview.kind === "text-group-move") {
      return moveTextBoxGroupBlock(current, preview.elementId, preview.deltaY);
    }
    return insertSpace(current, preview.origin, preview.vector, preview.remove);
  }, elements);
  // Locked objects stay put while moves, resizes and inserted space shift their neighbours.
  return preserveLockedElements(elements, previewed);
}

/** Parses an untrusted awareness value into a bounded geometry preview. */
export function parseGeometryPreview(value: unknown): GeometryPreview | undefined {
  if (!isRecord(value) || typeof value.kind !== "string") return undefined;
  if (value.kind === "move") {
    if (
      !Array.isArray(value.elementIds) ||
      value.elementIds.length > 1_000 ||
      !value.elementIds.every((id) => typeof id === "string") ||
      !isPoint(value.delta)
    ) {
      return undefined;
    }
    return { kind: "move", elementIds: value.elementIds, delta: value.delta };
  }
  if (value.kind === "resize") {
    if (typeof value.elementId !== "string" || !isBounds(value.bounds)) return undefined;
    return { kind: "resize", elementId: value.elementId, bounds: value.bounds };
  }
  if (value.kind === "shape") {
    const position = value.position;
    if (
      typeof value.elementId !== "string" ||
      !Array.isArray(position) ||
      position.length !== 2 ||
      !position.every(isFiniteNumber) ||
      !isShapeGeometry(value.geometry)
    ) {
      return undefined;
    }
    return {
      kind: "shape",
      elementId: value.elementId,
      position: [position[0] as number, position[1] as number],
      geometry: value.geometry,
    };
  }
  if (value.kind === "text-group-move") {
    if (typeof value.elementId !== "string" || !isFiniteNumber(value.deltaY)) return undefined;
    return { kind: "text-group-move", elementId: value.elementId, deltaY: value.deltaY };
  }
  if (value.kind === "space") {
    if (!isPoint(value.origin) || !isPoint(value.vector) || typeof value.remove !== "boolean") {
      return undefined;
    }
    return {
      kind: "space",
      origin: { x: value.origin.x, y: value.origin.y },
      vector: { x: value.vector.x, y: value.vector.y },
      remove: value.remove,
    };
  }
  return undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPoint(value: unknown): value is Point {
  return isRecord(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y);
}

function isBounds(value: unknown): value is CanvasBounds {
  return (
    isRecord(value) &&
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y) &&
    isFiniteNumber(value.width) &&
    isFiniteNumber(value.height) &&
    value.width >= 0 &&
    value.height >= 0
  );
}
