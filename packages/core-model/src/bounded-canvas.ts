import { canonicalCoordinate, type CanvasFlow, type CanvasPageSize } from "./canonical-format.js";
import {
  deleteElements,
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

// Allow half a canonical coordinate unit for fractional stroke and rotation bounds,
// plus floating-point noise when a rounded translation lands exactly at that tolerance.
const EDGE_TOLERANCE = 0.0005 + 1e-9;

export const PAGE_GAP = 48;

export interface CanvasPageLayout {
  readonly size: CanvasPageSize;
  readonly flow?: CanvasFlow | undefined;
  readonly pageCount?: number;
}

export function pageCountForSlots(slots?: readonly string[]): number {
  return Math.max(1, slots?.length ?? 0);
}

/** Returns one preset-sized page rectangle, or the minimum rectangle for scroll mode. */
export function pageRectangle(layout: CanvasPageLayout, index = 0): CanvasBounds {
  return {
    x: 0,
    y: layout.flow === "pages" ? index * (layout.size.height + PAGE_GAP) : 0,
    width: layout.size.width,
    height: layout.size.height,
  };
}

/** The height of the whole discrete page stack, or one page for other layouts. */
export function pageStackHeight(layout: CanvasPageLayout): number {
  if (layout.flow !== "pages") return layout.size.height;
  const count = layout.pageCount ?? 1;
  return count * layout.size.height + (count - 1) * PAGE_GAP;
}

/** Whether no element on any layer intersects a page. */
export function pageIsEmpty(
  elements: readonly CanvasElement[],
  layout: CanvasPageLayout,
  index: number,
): boolean {
  const page = pageRectangle(layout, index);
  return !elements.some((element) => touchesPage(element, page));
}

/** The elements on any layer that intersect a page. */
export function pageElements(
  elements: readonly CanvasElement[],
  layout: CanvasPageLayout,
  index: number,
): readonly CanvasElement[] {
  const page = pageRectangle(layout, index);
  return elements.filter((element) => touchesPage(element, page));
}

function touchesPage(element: CanvasElement, page: CanvasBounds): boolean {
  const bounds = placementBounds(element);
  return (
    bounds.y + bounds.height >= page.y &&
    bounds.y <= page.y + page.height &&
    bounds.x + bounds.width >= page.x &&
    bounds.x <= page.x + page.width
  );
}

export interface PageStackEdit<T extends CanvasElement> {
  readonly elements: readonly T[];
  readonly pageSlots: readonly string[];
}

/** The stored slots, or one generated slot for a discrete page without stored slots. */
function effectiveSlots(slots: readonly string[] | undefined, createId: () => string) {
  return slots !== undefined && slots.length > 0 ? slots : [createId()];
}

/** Moves each element with its page, given how many places that page moves. */
function shiftPages<T extends CanvasElement>(
  elements: readonly T[],
  layout: CanvasPageLayout,
  placesFor: (page: number) => number,
): readonly T[] {
  return elements.map((element) => {
    const bounds = placementBounds(element);
    const places = placesFor(nearestPageIndex(layout, bounds.y + bounds.height / 2));
    if (places === 0) return element;
    const y = element.position[1] + places * (layout.size.height + PAGE_GAP);
    return { ...element, position: [element.position[0], canonicalCoordinate(y)] as const };
  });
}

/** Inserts a page before `index` and moves the content of that page and later pages down. */
export function insertPage<T extends CanvasElement>(
  elements: readonly T[],
  layout: CanvasPageLayout,
  slots: readonly string[] | undefined,
  index: number,
  createId: () => string,
): PageStackEdit<T> {
  const current = effectiveSlots(slots, createId);
  const at = Math.max(0, Math.min(current.length, index));
  const counted = { ...layout, pageCount: current.length };
  return {
    elements: shiftPages(elements, counted, (page) => (page < at ? 0 : 1)),
    pageSlots: [...current.slice(0, at), createId(), ...current.slice(at)],
  };
}

/** Removes an empty page and moves later pages up, keeping at least one page. */
export function removePage<T extends CanvasElement>(
  elements: readonly T[],
  layout: CanvasPageLayout,
  slots: readonly string[] | undefined,
  index: number,
): PageStackEdit<T> | undefined {
  if (slots === undefined || slots.length <= 1 || index < 0 || index >= slots.length)
    return undefined;
  const counted = { ...layout, pageCount: slots.length };
  if (!pageIsEmpty(elements, counted, index)) return undefined;
  return {
    elements: shiftPages(elements, counted, (page) => (page > index ? -1 : 0)),
    pageSlots: slots.filter((_, i) => i !== index),
  };
}

/** Removes a page with everything on it, keeping at least one page. */
export function deletePage(
  elements: readonly CanvasElement[],
  layout: CanvasPageLayout,
  slots: readonly string[] | undefined,
  index: number,
): PageStackEdit<CanvasElement> | undefined {
  const removed = new Set(pageElements(elements, layout, index).map((element) => element.id));
  const kept = removed.size === 0 ? elements : deleteElements(elements, removed);
  return removePage(kept, layout, slots, index);
}

/** Moves a page and its content to another place in the stack, shifting the pages between. */
export function movePage<T extends CanvasElement>(
  elements: readonly T[],
  layout: CanvasPageLayout,
  slots: readonly string[] | undefined,
  from: number,
  to: number,
): PageStackEdit<T> | undefined {
  const slot = slots?.[from];
  if (slots === undefined || slot === undefined || slots[to] === undefined || from === to)
    return undefined;
  const pageSlots = slots.filter((_, index) => index !== from);
  pageSlots.splice(to, 0, slot);
  const places = slots.map((id, index) => pageSlots.indexOf(id) - index);
  const counted = { ...layout, pageCount: slots.length };
  return { elements: shiftPages(elements, counted, (page) => places[page] ?? 0), pageSlots };
}

/** The lowest placement edge of any element, or zero for an empty canvas. */
export function layoutContentBottom(elements: readonly CanvasElement[]): number {
  let bottom = 0;
  for (const element of elements) {
    const bounds = placementBounds(element);
    bottom = Math.max(bottom, bounds.y + bounds.height);
  }
  return bottom;
}

/**
 * The current length of a scroll-mode page: the preset height, or the content bottom plus the
 * trailing room the viewer gets for new content, whichever is larger.
 */
export function scrollPageHeight(
  size: CanvasPageSize,
  contentBottom: number,
  trailingRoom = 0,
): number {
  return Math.max(size.height, contentBottom > 0 ? contentBottom + trailingRoom : 0);
}

/** Finds the nearest page by vertical position, including points in gaps and outside the stack. */
export function nearestPageIndex(layout: CanvasPageLayout, y: number): number {
  if (layout.flow !== "pages") return 0;
  const stride = layout.size.height + PAGE_GAP;
  return Math.max(
    0,
    Math.min((layout.pageCount ?? 1) - 1, Math.floor((y + PAGE_GAP / 2) / stride)),
  );
}

/** The first and last (inclusive) discrete pages that touch a vertical span. */
export function pageIndexesInSpan(
  layout: CanvasPageLayout,
  top: number,
  bottom: number,
): readonly [first: number, last: number] {
  const stride = layout.size.height + PAGE_GAP;
  const clamp = (index: number) => Math.max(0, Math.min((layout.pageCount ?? 1) - 1, index));
  return [clamp(Math.floor((top + PAGE_GAP) / stride)), clamp(Math.floor(bottom / stride))];
}

/** Looks up the page containing a point, excluding the gaps and off-page background. */
export function pageIndexAtPoint(
  layout: CanvasPageLayout,
  point: { readonly x: number; readonly y: number },
): number | undefined {
  const index = nearestPageIndex(layout, point.y);
  const page = pageRectangle(layout, index);
  return point.x >= 0 &&
    point.x <= page.width &&
    point.y >= page.y &&
    (layout.flow === "scroll" || point.y <= page.y + page.height)
    ? index
    : undefined;
}

export function elementFitsPage(element: CanvasElement, size: CanvasPageSize): boolean {
  return elementFitsLayout(element, { size });
}

export function elementFitsLayout(element: CanvasElement, layout: CanvasPageLayout): boolean {
  const bounds = placementBounds(element);
  const page = pageRectangle(layout, nearestPageIndex(layout, bounds.y + bounds.height / 2));
  return boundsFitPage(bounds, page, layout.flow);
}

function boundsFitPage(bounds: CanvasBounds, page: CanvasBounds, flow?: CanvasFlow): boolean {
  return (
    bounds.x >= -EDGE_TOLERANCE &&
    bounds.y >= page.y - EDGE_TOLERANCE &&
    bounds.x + bounds.width <= page.width + EDGE_TOLERANCE &&
    (flow === "scroll" || bounds.y + bounds.height <= page.y + page.height + EDGE_TOLERANCE)
  );
}

/** Translates a batch by a common offset, keeping its arrangement and dimensions. */
export function fitElementsOnPage<T extends CanvasElement>(
  elements: readonly T[],
  size: CanvasPageSize,
): readonly T[] | undefined {
  return fitElementsInLayout(elements, { size });
}

/** Fits the entire batch into the preferred or nearest page, preserving its geometry. */
export function fitElementsInLayout<T extends CanvasElement>(
  elements: readonly T[],
  layout: CanvasPageLayout,
  preferredPage?: number,
): readonly T[] | undefined {
  if (elements.length === 0) return elements;
  if (layout.flow !== "pages" && elements.every((element) => elementFitsLayout(element, layout)))
    return elements;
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
  const index =
    layout.flow === "pages" && preferredPage !== undefined
      ? Math.max(0, Math.min((layout.pageCount ?? 1) - 1, preferredPage))
      : nearestPageIndex(layout, (top + bottom) / 2);
  const page = pageRectangle(layout, index);
  const lower = page.y + page.height;
  if (
    boundsFitPage({ x: left, y: top, width: right - left, height: bottom - top }, page, layout.flow)
  )
    return elements;
  const dx = canonicalCoordinate(Math.min(Math.max(0, -left), page.width - right));
  const dy = canonicalCoordinate(
    layout.flow === "scroll"
      ? Math.max(0, -top)
      : Math.min(Math.max(0, page.y - top), lower - bottom),
  );
  const fitted = elements.map((element) => ({
    ...element,
    position: [
      canonicalCoordinate(element.position[0] + dx),
      canonicalCoordinate(element.position[1] + dy),
    ] as const,
  }));
  return fitted.every((element) => boundsFitPage(placementBounds(element), page, layout.flow))
    ? fitted
    : undefined;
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
