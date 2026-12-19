/** Browser-local size and position of the floating table editor, relative to its surface. */
export interface TableGridLayout {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const TABLE_GRID_LAYOUT_KEY = "squillpad:table-grid-editor:v1";

const EDGE_MARGIN = 8;
const MIN_WIDTH = 560;
const MIN_HEIGHT = 360;

/** About 60% of the surface, centered, never smaller than a usable minimum. */
export function defaultTableGridLayout(surface: {
  readonly width: number;
  readonly height: number;
}): TableGridLayout {
  const width = Math.max(MIN_WIDTH, Math.round(surface.width * 0.6));
  const height = Math.max(MIN_HEIGHT, Math.round(surface.height * 0.6));
  return {
    width,
    height,
    left: Math.round((surface.width - width) / 2),
    top: Math.round((surface.height - height) / 2),
  };
}

/** Keeps the editor inside the surface, shrinking it when the surface is smaller. */
export function clampTableGridLayout(
  layout: TableGridLayout,
  surface: { readonly width: number; readonly height: number },
): TableGridLayout {
  const room = {
    width: Math.max(0, surface.width - EDGE_MARGIN * 2),
    height: Math.max(0, surface.height - EDGE_MARGIN * 2),
  };
  const width = Math.round(
    Math.min(room.width, Math.max(Math.min(MIN_WIDTH, room.width), layout.width)),
  );
  const height = Math.round(
    Math.min(room.height, Math.max(Math.min(MIN_HEIGHT, room.height), layout.height)),
  );
  return {
    width,
    height,
    left: Math.round(
      Math.min(surface.width - width - EDGE_MARGIN, Math.max(EDGE_MARGIN, layout.left)),
    ),
    top: Math.round(
      Math.min(surface.height - height - EDGE_MARGIN, Math.max(EDGE_MARGIN, layout.top)),
    ),
  };
}

export function readTableGridLayout(
  storage?: Pick<Storage, "getItem">,
): TableGridLayout | undefined {
  try {
    const value: unknown = JSON.parse(storage?.getItem(TABLE_GRID_LAYOUT_KEY) ?? "null");
    if (typeof value !== "object" || value === null) return undefined;
    const record = value as Record<string, unknown>;
    const parts = [record.left, record.top, record.width, record.height];
    if (parts.some((part) => typeof part !== "number" || !Number.isFinite(part))) return undefined;
    return record as unknown as TableGridLayout;
  } catch {
    return undefined;
  }
}

export function writeTableGridLayout(
  layout: TableGridLayout,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    storage?.setItem(TABLE_GRID_LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // The editor still works for this visit without persistence.
  }
}
