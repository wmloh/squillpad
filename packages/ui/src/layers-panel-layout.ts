import { clampTablePanelPosition } from "./table-panel-layout";

/** Where the layers panel sits: docked to a top corner of the canvas, or floating where dropped. */
export type LayersPanelDock = "right" | "left" | "float";

/** Browser-local placement of the layers panel, shared by every page. */
export interface LayersPanelLayout {
  readonly dock: LayersPanelDock;
  /** Offset from the canvas viewport's top-left corner while floating. */
  readonly position?: { readonly left: number; readonly top: number };
  readonly collapsed: boolean;
}

export const LAYERS_PANEL_LAYOUT_KEY = "squillpad:layers-panel-layout:v1";

/** A drop this close to a side edge of the canvas docks the panel to that side. */
export const LAYERS_PANEL_DOCK_DISTANCE = 48;

export const DEFAULT_LAYERS_PANEL_LAYOUT: LayersPanelLayout = { dock: "right", collapsed: false };

/** Reads the saved layout, ignoring malformed or unavailable storage. */
export function readLayersPanelLayout(storage?: Pick<Storage, "getItem">): LayersPanelLayout {
  try {
    const value: unknown = JSON.parse(storage?.getItem(LAYERS_PANEL_LAYOUT_KEY) ?? "null");
    if (typeof value !== "object" || value === null) return DEFAULT_LAYERS_PANEL_LAYOUT;
    const record = value as Record<string, unknown>;
    const collapsed = record.collapsed === true;
    const position = record.position as Record<string, unknown> | undefined;
    const left = position?.left;
    const top = position?.top;
    if (
      record.dock === "float" &&
      typeof left === "number" &&
      Number.isFinite(left) &&
      typeof top === "number" &&
      Number.isFinite(top)
    )
      return { dock: "float", position: { left, top }, collapsed };
    return { dock: record.dock === "left" ? "left" : "right", collapsed };
  } catch {
    return DEFAULT_LAYERS_PANEL_LAYOUT;
  }
}

/** Saves the layout; the panel keeps working for this visit when storage is unavailable. */
export function writeLayersPanelLayout(
  layout: LayersPanelLayout,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    storage?.setItem(LAYERS_PANEL_LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // Placement is a convenience; losing it only resets the panel to its default corner.
  }
}

/** Decides where a panel dropped at a position ends up: docked near a side edge, else floating. */
export function dropLayersPanel(
  layout: LayersPanelLayout,
  position: { readonly left: number; readonly top: number },
  panel: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
): LayersPanelLayout {
  const clamped = clampTablePanelPosition(position, panel, viewport);
  if (clamped.left <= LAYERS_PANEL_DOCK_DISTANCE)
    return { dock: "left", collapsed: layout.collapsed };
  if (viewport.width - clamped.left - panel.width <= LAYERS_PANEL_DOCK_DISTANCE)
    return { dock: "right", collapsed: layout.collapsed };
  return { dock: "float", position: clamped, collapsed: layout.collapsed };
}
