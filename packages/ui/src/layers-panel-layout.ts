import { clampTablePanelPosition } from "./table-panel-layout";

/** The side edge that holds the minimap, touch release and layer picker: left unless left-handed. */
export type CanvasControlSide = "left" | "right";

/**
 * Where the layers panel sits: on the control side until moved ("default"), docked to a side edge,
 * or floating where dropped.
 */
export type LayersPanelDock = "default" | CanvasControlSide | "float";

/** Browser-local placement of the layers panel, shared by every page. */
export interface LayersPanelLayout {
  readonly dock: LayersPanelDock;
  /** Offset from the canvas viewport's top-left corner while floating. */
  readonly position?: { readonly left: number; readonly top: number };
  /** Offset from the canvas viewport's top while docked to an edge; the top margin when absent. */
  readonly top?: number;
  readonly collapsed: boolean;
}

export const LAYERS_PANEL_LAYOUT_KEY = "squillpad:layers-panel-layout:v2";
/** Layouts saved before the panel defaulted to the control side; "right" there was the default. */
export const LEGACY_LAYERS_PANEL_LAYOUT_KEY = "squillpad:layers-panel-layout:v1";

/** A drop this close to a side edge of the canvas docks the panel to that side. */
export const LAYERS_PANEL_DOCK_DISTANCE = 48;

export const DEFAULT_LAYERS_PANEL_LAYOUT: LayersPanelLayout = { dock: "default", collapsed: false };

/** The control side for a profile's left-handed mode. */
export function canvasControlSide(leftHanded: boolean | undefined): CanvasControlSide {
  return leftHanded === true ? "right" : "left";
}

/** The edge the panel is on, or "float". */
export function resolveLayersPanelDock(
  dock: LayersPanelDock,
  controlSide: CanvasControlSide,
): CanvasControlSide | "float" {
  return dock === "default" ? controlSide : dock;
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function parseLayout(raw: string | null, legacy: boolean): LayersPanelLayout | undefined {
  const value: unknown = JSON.parse(raw ?? "null");
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const collapsed = record.collapsed === true;
  const position = record.position as Record<string, unknown> | undefined;
  const left = position?.left;
  const top = position?.top;
  if (record.dock === "float" && finite(left) && finite(top))
    return { dock: "float", position: { left, top }, collapsed };
  if (record.dock === "left" || (!legacy && record.dock === "right")) {
    const edgeTop = record.top;
    return finite(edgeTop) && edgeTop >= 0
      ? { dock: record.dock, top: edgeTop, collapsed }
      : { dock: record.dock, collapsed };
  }
  return { dock: "default", collapsed };
}

/** Reads the saved layout, ignoring malformed or unavailable storage. */
export function readLayersPanelLayout(storage?: Pick<Storage, "getItem">): LayersPanelLayout {
  try {
    const current = storage?.getItem(LAYERS_PANEL_LAYOUT_KEY) ?? null;
    if (current !== null) return parseLayout(current, false) ?? DEFAULT_LAYERS_PANEL_LAYOUT;
    return (
      parseLayout(storage?.getItem(LEGACY_LAYERS_PANEL_LAYOUT_KEY) ?? null, true) ??
      DEFAULT_LAYERS_PANEL_LAYOUT
    );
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

/**
 * Decides where a panel dropped at a position ends up: docked to a near side edge at the dropped
 * height, else floating.
 */
export function dropLayersPanel(
  layout: LayersPanelLayout,
  position: { readonly left: number; readonly top: number },
  panel: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
): LayersPanelLayout {
  const clamped = clampTablePanelPosition(position, panel, viewport);
  if (clamped.left <= LAYERS_PANEL_DOCK_DISTANCE)
    return { dock: "left", top: clamped.top, collapsed: layout.collapsed };
  if (viewport.width - clamped.left - panel.width <= LAYERS_PANEL_DOCK_DISTANCE)
    return { dock: "right", top: clamped.top, collapsed: layout.collapsed };
  return { dock: "float", position: clamped, collapsed: layout.collapsed };
}
