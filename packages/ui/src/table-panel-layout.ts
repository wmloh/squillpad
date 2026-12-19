/** Browser-local placement of the floating table settings panel. */
export interface TablePanelLayout {
  /** Offset from the canvas viewport's top-left corner, or undefined for the default corner. */
  readonly position?: { readonly left: number; readonly top: number };
  readonly collapsed: boolean;
}

export const TABLE_PANEL_LAYOUT_KEY = "squillpad:table-settings-panel:v1";

/** Space kept between the panel and the canvas viewport's edges. */
export const TABLE_PANEL_EDGE_MARGIN = 8;

export const DEFAULT_TABLE_PANEL_LAYOUT: TablePanelLayout = { collapsed: false };

/** Reads the saved panel layout, ignoring malformed or unavailable storage. */
export function readTablePanelLayout(storage?: Pick<Storage, "getItem">): TablePanelLayout {
  try {
    const value: unknown = JSON.parse(storage?.getItem(TABLE_PANEL_LAYOUT_KEY) ?? "null");
    if (typeof value !== "object" || value === null) return DEFAULT_TABLE_PANEL_LAYOUT;
    const record = value as Record<string, unknown>;
    const collapsed = record.collapsed === true;
    const position = record.position as Record<string, unknown> | undefined;
    const left = position?.left;
    const top = position?.top;
    return typeof left === "number" &&
      Number.isFinite(left) &&
      typeof top === "number" &&
      Number.isFinite(top)
      ? { collapsed, position: { left, top } }
      : { collapsed };
  } catch {
    return DEFAULT_TABLE_PANEL_LAYOUT;
  }
}

/** Saves the panel layout; editing continues when storage is disabled or full. */
export function writeTablePanelLayout(
  layout: TablePanelLayout,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    storage?.setItem(TABLE_PANEL_LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // The panel still works for this visit without persistence.
  }
}

/** Keeps a panel of the given size fully inside a viewport, with a small margin. */
export function clampTablePanelPosition(
  position: { readonly left: number; readonly top: number },
  panel: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
): { readonly left: number; readonly top: number } {
  const maxLeft = Math.max(
    TABLE_PANEL_EDGE_MARGIN,
    viewport.width - panel.width - TABLE_PANEL_EDGE_MARGIN,
  );
  const maxTop = Math.max(
    TABLE_PANEL_EDGE_MARGIN,
    viewport.height - panel.height - TABLE_PANEL_EDGE_MARGIN,
  );
  return {
    left: Math.round(Math.min(maxLeft, Math.max(TABLE_PANEL_EDGE_MARGIN, position.left))),
    top: Math.round(Math.min(maxTop, Math.max(TABLE_PANEL_EDGE_MARGIN, position.top))),
  };
}
