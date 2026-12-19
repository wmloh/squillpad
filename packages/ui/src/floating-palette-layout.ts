import { clampTablePanelPosition } from "./table-panel-layout";

export type FloatingPaletteOrientation = "vertical" | "horizontal";

/** Browser-local state of the fullscreen floating palette. */
export interface FloatingPaletteLayout {
  /** Whether fullscreen colors live in the floating panel instead of the toolbar. */
  readonly floating: boolean;
  readonly orientation: FloatingPaletteOrientation;
  /** Offset from the canvas viewport's top-left corner, or undefined for the default corner. */
  readonly position?: { readonly left: number; readonly top: number };
}

export const FLOATING_PALETTE_LAYOUT_KEY = "squillpad:floating-palette:v1";

/** Swatches in one column (vertical) or row (horizontal) before the panel wraps to another. */
export const FLOATING_PALETTE_LINE_LENGTH = 12;

export const DEFAULT_FLOATING_PALETTE_LAYOUT: FloatingPaletteLayout = {
  floating: false,
  orientation: "vertical",
};

/** Keeps the floating palette fully inside the canvas viewport, as for the table panel. */
export const clampFloatingPalettePosition = clampTablePanelPosition;

/** Reads the saved layout, ignoring malformed or unavailable storage. */
export function readFloatingPaletteLayout(
  storage?: Pick<Storage, "getItem">,
): FloatingPaletteLayout {
  try {
    const value: unknown = JSON.parse(storage?.getItem(FLOATING_PALETTE_LAYOUT_KEY) ?? "null");
    if (typeof value !== "object" || value === null) return DEFAULT_FLOATING_PALETTE_LAYOUT;
    const record = value as Record<string, unknown>;
    const layout: FloatingPaletteLayout = {
      floating: record.floating === true,
      orientation: record.orientation === "horizontal" ? "horizontal" : "vertical",
    };
    const position = record.position as Record<string, unknown> | undefined;
    const left = position?.left;
    const top = position?.top;
    return typeof left === "number" &&
      Number.isFinite(left) &&
      typeof top === "number" &&
      Number.isFinite(top)
      ? { ...layout, position: { left, top } }
      : layout;
  } catch {
    return DEFAULT_FLOATING_PALETTE_LAYOUT;
  }
}

/** Saves the layout; drawing continues when storage is disabled or full. */
export function writeFloatingPaletteLayout(
  layout: FloatingPaletteLayout,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    storage?.setItem(FLOATING_PALETTE_LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // The layout still applies for this visit without persistence.
  }
}
