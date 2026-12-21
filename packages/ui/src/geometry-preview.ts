import {
  elementBounds,
  elementFitsLayout,
  fitElementsInLayout,
  isShapeGeometry,
  moveElements,
  moveTextBoxGroupBlock,
  preserveLockedElements,
  reconstructNativeDiagram,
  resizeElement,
  scaleNativeDiagram,
  type CanvasBounds,
  type CanvasElement,
  type CanvasPageLayout,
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
      /** Local only. The host admits the complete replacement group on commit. */
      readonly kind: "diagram-scale";
      readonly groupId: string;
      readonly revision: string;
      readonly anchor: Point;
      readonly scale: number;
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
  pageLayout?: CanvasPageLayout,
): readonly CanvasElement[] {
  if (previews.length === 0) return elements;
  if (pageLayout !== undefined) {
    return previews.reduce<readonly CanvasElement[]>(
      (current, preview) => applyBoundedPreview(current, preview, pageLayout),
      elements,
    );
  }
  // Locked objects stay put while moves, resizes and inserted space shift their neighbours.
  return preserveLockedElements(elements, previews.reduce(applyPreview, elements));
}

function applyPreview(
  current: readonly CanvasElement[],
  preview: GeometryPreview,
): readonly CanvasElement[] {
  if (preview.kind === "move") {
    return moveElements(current, new Set(preview.elementIds), preview.delta);
  }
  if (preview.kind === "resize") {
    return resizeElement(current, preview.elementId, preview.bounds);
  }
  if (preview.kind === "diagram-scale") return applyDiagramScale(current, preview);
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
}

function applyBoundedPreview(
  current: readonly CanvasElement[],
  preview: GeometryPreview,
  layout: CanvasPageLayout,
): readonly CanvasElement[] {
  if (preview.kind === "diagram-scale") return applyDiagramScale(current, preview, layout);
  const apply = (change: GeometryPreview) =>
    preserveLockedElements(current, applyPreview(current, change));
  const fits = (records: readonly CanvasElement[]) =>
    records.every((record) => elementFitsLayout(record, layout));
  const requested = apply(preview);
  if (fits(requested)) return requested;
  if (preview.kind === "move" || preview.kind === "shape") {
    const changed = requested.filter((record, index) => record !== current[index]);
    const fitted = fitElementsInLayout(changed, layout);
    if (fitted === undefined) return current;
    const byId = new Map(fitted.map((record) => [record.id, record]));
    return requested.map((record) => byId.get(record.id) ?? record);
  }

  // Keep the drag anchor and find the part of the requested resize or spacing change that fits.
  const target =
    preview.kind === "space"
      ? undefined
      : current.find((record) => record.id === preview.elementId);
  const start = target === undefined ? undefined : elementBounds(target);
  const scaled = (fraction: number): GeometryPreview => {
    if (preview.kind === "space") {
      return {
        ...preview,
        vector: { x: preview.vector.x * fraction, y: preview.vector.y * fraction },
      };
    }
    if (preview.kind === "text-group-move")
      return { ...preview, deltaY: preview.deltaY * fraction };
    const interpolate = (key: keyof CanvasBounds) =>
      start![key] + (preview.bounds[key] - start![key]) * fraction;
    return {
      ...preview,
      bounds: {
        x: interpolate("x"),
        y: interpolate("y"),
        width: interpolate("width"),
        height: interpolate("height"),
      },
    };
  };
  if (preview.kind === "resize" && start === undefined) return current;
  let lower = 0;
  let upper = 1;
  let result = current;
  for (let step = 0; step < 16; step += 1) {
    const fraction = (lower + upper) / 2;
    const candidate = apply(scaled(fraction));
    if (fits(candidate)) {
      lower = fraction;
      result = candidate;
    } else {
      upper = fraction;
    }
  }
  return result;
}

function applyDiagramScale(
  current: readonly CanvasElement[],
  preview: Extract<GeometryPreview, { kind: "diagram-scale" }>,
  layout?: CanvasPageLayout,
): readonly CanvasElement[] {
  if (preview.scale === 1 || !Number.isFinite(preview.scale) || preview.scale <= 0) return current;
  try {
    const diagram = reconstructNativeDiagram(
      current.filter((record) => record.groupId === preview.groupId),
    );
    if (diagram.locked || diagram.revision !== preview.revision) return current;
    const attempt = (scale: number) => {
      try {
        const members = scaleNativeDiagram(diagram, scale, [preview.anchor.x, preview.anchor.y]);
        return layout && fitElementsInLayout(members, layout) !== members ? undefined : members;
      } catch {
        return undefined;
      }
    };
    let members = attempt(preview.scale);
    if (!members) {
      // Find the largest part of the gesture allowed by the graph and page limits.
      let lower = 0;
      let upper = 1;
      for (let step = 0; step < 14; step += 1) {
        const fraction = (lower + upper) / 2;
        const candidate = attempt(1 + (preview.scale - 1) * fraction);
        if (candidate) {
          lower = fraction;
          members = candidate;
        } else {
          upper = fraction;
        }
      }
    }
    if (!members) return current;
    const byId = new Map(members.map((member) => [member.id, member]));
    return current.map((record) => byId.get(record.id) ?? record);
  } catch {
    return current;
  }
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
