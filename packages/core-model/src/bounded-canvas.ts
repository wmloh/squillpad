import { canonicalCoordinate, type CanvasPageSize } from "./canonical-format.js";
import {
  elementBounds,
  TEXT_BOX_GROUP_PADDING,
  type CanvasBounds,
  type CanvasElement,
} from "./canvas-elements.js";
import { arrowHeadAngle } from "./shape-geometry.js";

// Paper dimensions are rounded to whole canvas units at 96 units per inch.
export const CANVAS_PAGE_PRESETS = [
  { id: "a4-portrait", label: "A4 portrait", width: 794, height: 1123 },
  { id: "a4-landscape", label: "A4 landscape", width: 1123, height: 794 },
  { id: "letter-portrait", label: "Letter portrait", width: 816, height: 1056 },
  { id: "letter-landscape", label: "Letter landscape", width: 1056, height: 816 },
  { id: "widescreen", label: "Widescreen", width: 1920, height: 1080 },
] as const;

export type CanvasPagePreset = (typeof CANVAS_PAGE_PRESETS)[number]["id"];

// Allow half a canonical coordinate unit for fractional stroke and rotation bounds.
const EDGE_TOLERANCE = 0.0005;

export function elementFitsPage(element: CanvasElement, size: CanvasPageSize): boolean {
  const { x, y, width, height } = placementBounds(element);
  return (
    x >= -EDGE_TOLERANCE &&
    y >= -EDGE_TOLERANCE &&
    x + width <= size.width + EDGE_TOLERANCE &&
    y + height <= size.height + EDGE_TOLERANCE
  );
}

/** Translates a batch by a common offset, keeping its arrangement and dimensions. */
export function fitElementsOnPage<T extends CanvasElement>(
  elements: readonly T[],
  size: CanvasPageSize,
): readonly T[] | undefined {
  if (elements.every((element) => elementFitsPage(element, size))) return elements;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const element of elements) {
    const { x, y, width, height } = placementBounds(element);
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }
  const dx = canonicalCoordinate(Math.min(Math.max(0, -left), size.width - right));
  const dy = canonicalCoordinate(Math.min(Math.max(0, -top), size.height - bottom));
  const fitted = elements.map((element) => ({
    ...element,
    position: [
      canonicalCoordinate(element.position[0] + dx),
      canonicalCoordinate(element.position[1] + dy),
    ] as const,
  }));
  return fitted.every((element) => elementFitsPage(element, size)) ? fitted : undefined;
}

function placementBounds(element: CanvasElement): CanvasBounds {
  const bounds = elementBounds(element);
  if (element.kind === "markdown" && element.textGroupId !== undefined) {
    const padding = TEXT_BOX_GROUP_PADDING;
    return {
      x: bounds.x - padding,
      y: bounds.y - padding,
      width: bounds.width + padding * 2,
      height: bounds.height + padding * 2,
    };
  }
  if (element.kind !== "shape" || element.geometry.kind !== "arrow") return bounds;
  const { end } = element.geometry;
  const angle = arrowHeadAngle(element);
  const cos = Math.cos(angle) * element.style.strokeWidth;
  const sin = Math.sin(angle) * element.style.strokeWidth;
  const x = element.position[0] + end[0];
  const y = element.position[1] + end[1];
  // Match the SVG marker's tip and two base corners.
  const xs = [x + cos, x - 4 * cos - 2.5 * sin, x - 4 * cos + 2.5 * sin];
  const ys = [y + sin, y - 4 * sin + 2.5 * cos, y - 4 * sin - 2.5 * cos];
  const left = Math.min(bounds.x, ...xs);
  const top = Math.min(bounds.y, ...ys);
  return {
    x: left,
    y: top,
    width: Math.max(bounds.x + bounds.width, ...xs) - left,
    height: Math.max(bounds.y + bounds.height, ...ys) - top,
  };
}
