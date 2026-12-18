import {
  DRAWING_PALETTE_MAX_SLOTS,
  DRAWING_PALETTE_MIN_SLOTS,
  isProfileDrawingPalettes,
  type DrawingPalettePreferences,
  type DrawingPaletteSlot,
  type InkStyle,
  type ProfileDrawingPreferences,
  type ProfileDrawingTool,
  type ProfileDrawingPalettes,
  type ProfileTablePreferences,
  type ShapeStyle,
  TABLE_CORNER_RADIUS_MAX,
  TABLE_CORNER_RADIUS_MIN,
  TABLE_DIMENSION_MAX,
  TABLE_DIMENSION_MIN,
  TABLE_GAP_MAX,
  TABLE_GAP_MIN,
  clampInteger,
  isUnitInterval,
  normalizeHexColor,
} from "@squillpad/core-model";

import {
  clampInkWidth,
  clampShapeWidth,
  HIGHLIGHTER_WIDTH_MIN,
  PEN_WIDTH_MIN,
  PEN_WIDTH_MAX,
} from "./drawing-limits";
import { DEFAULT_INK_STYLE } from "./ink-engine";

export const DRAWING_PREFERENCES_KEY = "squillpad:drawing-preferences:v1";
const DRAWING_PREFERENCES_OWNER_KEY = "squillpad:drawing-preferences-owner:v1";

export const INK_WIDTH_MIN = PEN_WIDTH_MIN;
export const INK_WIDTH_MAX = PEN_WIDTH_MAX;
export {
  HIGHLIGHTER_WIDTH_MAX,
  HIGHLIGHTER_WIDTH_MIN,
  HIGHLIGHTER_WIDTH_STEP,
  PEN_WIDTH_MIN,
  PEN_WIDTH_MAX,
  SHAPE_WIDTH_MAX,
} from "./drawing-limits";

export const INK_PALETTE = [
  "#9ca3af",
  "#60a5fa",
  "#fb923c",
  "#4ade80",
  "#f87171",
  "#c4b5fd",
] as const;

export type DrawingPaletteKind = "pen" | "highlighter" | "shape";

export type DrawingTool = ProfileDrawingTool;
export type DrawingPreferences = ProfileDrawingPreferences;

export const DEFAULT_DRAWING_PREFERENCES: DrawingPreferences = {
  lastTool: "select",
  pen: { ...DEFAULT_INK_STYLE, color: INK_PALETTE[0] },
  highlighter: {
    ...DEFAULT_INK_STYLE,
    color: INK_PALETTE[0],
    width: HIGHLIGHTER_WIDTH_MIN,
    opacity: 0.35,
    highlighter: true,
  },
  penDrawsTouchNavigates: true,
  radialToolbarEnabled: true,
  minimapEnabled: false,
  leftHandedMode: false,
  eraserMode: "stroke",
  eraserWidth: 14,
  shape: { strokeColor: "#38245f", strokeWidth: 3, fillColor: null, opacity: 1 },
  table: {
    strokeColor: INK_PALETTE[0],
    strokeWidth: 2,
    fillColor: null,
    opacity: 1,
    rows: 3,
    columns: 3,
    gap: 0,
    border: "sharp",
    cornerRadius: 8,
  },
};

const DEFAULT_TABLE_PREFERENCES = DEFAULT_DRAWING_PREFERENCES.table as ProfileTablePreferences;

/** Resolves table-tool settings, filling in defaults for profiles saved before tables existed. */
export function tablePreferences(preferences: DrawingPreferences): ProfileTablePreferences {
  return normalizeTablePreferences(preferences.table);
}

/** Returns range-clamped table-tool settings, falling back field by field to the defaults. */
export function normalizeTablePreferences(value: unknown): ProfileTablePreferences {
  if (!isRecord(value)) return DEFAULT_TABLE_PREFERENCES;
  const fallback = DEFAULT_TABLE_PREFERENCES;
  return {
    strokeColor: normalizeHexColor(value.strokeColor, fallback.strokeColor),
    strokeWidth: shapeWidth(value.strokeWidth, fallback.strokeWidth),
    fillColor: optionalHexColor(value.fillColor, fallback.fillColor),
    opacity: unit(value.opacity, fallback.opacity),
    rows: clampInteger(value.rows, TABLE_DIMENSION_MIN, TABLE_DIMENSION_MAX, fallback.rows),
    columns: clampInteger(
      value.columns,
      TABLE_DIMENSION_MIN,
      TABLE_DIMENSION_MAX,
      fallback.columns,
    ),
    gap: clampInteger(value.gap, TABLE_GAP_MIN, TABLE_GAP_MAX, fallback.gap),
    border: value.border === "rounded" ? "rounded" : "sharp",
    cornerRadius: clampInteger(
      value.cornerRadius,
      TABLE_CORNER_RADIUS_MIN,
      TABLE_CORNER_RADIUS_MAX,
      fallback.cornerRadius,
    ),
  };
}

/** Default six-color styles used to seed and reset profile palettes. */
export const DEFAULT_PROFILE_DRAWING_PALETTES: ProfileDrawingPalettes = {
  pen: createDefaultPalette(DEFAULT_INK_STYLE.width, DEFAULT_INK_STYLE.opacity),
  highlighter: createDefaultPalette(
    HIGHLIGHTER_WIDTH_MIN,
    DEFAULT_DRAWING_PREFERENCES.highlighter.opacity,
  ),
  shape: createDefaultPalette(3, 1),
};

/**
 * Returns a validated, range-clamped copy of profile palettes from the auth API. A palette saved
 * with the legacy Default switch shows the built-in colors, which is what that user was seeing.
 */
export function normalizeProfileDrawingPalettes(value: unknown): ProfileDrawingPalettes {
  if (!isProfileDrawingPalettes(value)) return cloneProfileDrawingPalettes();
  return {
    pen: normalizePalette(
      migrateLegacyDefaultPalette(value.pen, "pen"),
      DEFAULT_PROFILE_DRAWING_PALETTES.pen,
      false,
    ),
    highlighter: normalizePalette(
      migrateLegacyDefaultPalette(value.highlighter, "highlighter"),
      DEFAULT_PROFILE_DRAWING_PALETTES.highlighter,
      true,
    ),
    shape: normalizeShapePalette(migrateLegacyDefaultPalette(value.shape, "shape")),
  };
}

/** Reports whether one more color fits in the palette. */
export function canAddPaletteSlot(palette: DrawingPalettePreferences): boolean {
  return palette.slots.length < DRAWING_PALETTE_MAX_SLOTS;
}

/** Reports whether a color can be removed without emptying the palette. */
export function canRemovePaletteSlot(palette: DrawingPalettePreferences): boolean {
  return palette.slots.length > DRAWING_PALETTE_MIN_SLOTS;
}

/** Appends a color and selects it; a full palette is returned unchanged. */
export function addPaletteSlot(
  palette: DrawingPalettePreferences,
  slot: DrawingPaletteSlot,
): DrawingPalettePreferences {
  if (!canAddPaletteSlot(palette)) return palette;
  return { selectedIndex: palette.slots.length, slots: [...palette.slots, { ...slot }] };
}

/**
 * Removes one color, keeping the same color selected when another one is removed. Removing the
 * selected color selects its successor, or the new last color. The last color is never removed.
 */
export function removePaletteSlot(
  palette: DrawingPalettePreferences,
  index: number,
): DrawingPalettePreferences {
  if (!canRemovePaletteSlot(palette) || index < 0 || index >= palette.slots.length) {
    return palette;
  }
  const slots = palette.slots.filter((_, slotIndex) => slotIndex !== index);
  const selectedIndex =
    palette.selectedIndex > index
      ? palette.selectedIndex - 1
      : Math.min(palette.selectedIndex, slots.length - 1);
  return { selectedIndex, slots };
}

/** Clones the built-in profile defaults so callers can safely update nested values. */
export function cloneProfileDrawingPalettes(): ProfileDrawingPalettes {
  return {
    pen: clonePalette(DEFAULT_PROFILE_DRAWING_PALETTES.pen),
    highlighter: clonePalette(DEFAULT_PROFILE_DRAWING_PALETTES.highlighter),
    shape: clonePalette(DEFAULT_PROFILE_DRAWING_PALETTES.shape),
  };
}

/** Returns the built-in slot at an index, or undefined past the built-in colors. */
export function defaultProfilePaletteSlot(
  kind: DrawingPaletteKind,
  index: number,
): DrawingPaletteSlot | undefined {
  const slot = DEFAULT_PROFILE_DRAWING_PALETTES[kind].slots[index];
  return slot === undefined ? undefined : { ...slot };
}

/** Reads validated local drawing preferences without touching project files. */
export function loadDrawingPreferences(
  storage?: Pick<Storage, "getItem">,
  profileUsername?: string,
): DrawingPreferences {
  return loadStoredDrawingPreferences(storage, drawingPreferencesKey(profileUsername));
}

/** Loads one account's cache, migrating the legacy unscoped cache only once. */
export function loadProfileDrawingPreferences(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  profileUsername: string,
): DrawingPreferences {
  if (storage === undefined) return DEFAULT_DRAWING_PREFERENCES;
  const profileKey = drawingPreferencesKey(profileUsername);
  try {
    if (storage.getItem(profileKey) !== null) {
      if (storage.getItem(DRAWING_PREFERENCES_OWNER_KEY) === null) {
        storage.setItem(DRAWING_PREFERENCES_OWNER_KEY, profileUsername);
      }
      return loadStoredDrawingPreferences(storage, profileKey);
    }
    const owner = storage.getItem(DRAWING_PREFERENCES_OWNER_KEY);
    if (owner !== null && owner !== profileUsername) return DEFAULT_DRAWING_PREFERENCES;
    const legacy = loadStoredDrawingPreferences(storage, DRAWING_PREFERENCES_KEY);
    storage.setItem(DRAWING_PREFERENCES_OWNER_KEY, profileUsername);
    storage.setItem(profileKey, JSON.stringify(legacy));
    return legacy;
  } catch {
    return DEFAULT_DRAWING_PREFERENCES;
  }
}

/** Stores drawing preferences in the optional account-specific browser cache. */
export function saveDrawingPreferences(
  preferences: DrawingPreferences,
  storage?: Pick<Storage, "setItem">,
  profileUsername?: string,
): void {
  try {
    storage?.setItem(drawingPreferencesKey(profileUsername), JSON.stringify(preferences));
  } catch {
    // Private browsing and restricted storage must not prevent notebook editing.
  }
}

export function drawingPreferencesKey(profileUsername?: string): string {
  return profileUsername === undefined
    ? DRAWING_PREFERENCES_KEY
    : `${DRAWING_PREFERENCES_KEY}:profile:${encodeURIComponent(profileUsername)}`;
}

function loadStoredDrawingPreferences(
  storage: Pick<Storage, "getItem"> | undefined,
  key: string,
): DrawingPreferences {
  if (storage === undefined) return DEFAULT_DRAWING_PREFERENCES;
  try {
    const value: unknown = JSON.parse(storage.getItem(key) ?? "null");
    if (!isRecord(value)) return DEFAULT_DRAWING_PREFERENCES;
    return {
      lastTool: drawingTool(value.lastTool),
      pen: inkStyle(value.pen, DEFAULT_DRAWING_PREFERENCES.pen),
      highlighter: inkStyle(value.highlighter, DEFAULT_DRAWING_PREFERENCES.highlighter),
      penDrawsTouchNavigates:
        typeof value.penDrawsTouchNavigates === "boolean"
          ? value.penDrawsTouchNavigates
          : DEFAULT_DRAWING_PREFERENCES.penDrawsTouchNavigates,
      radialToolbarEnabled:
        typeof value.radialToolbarEnabled === "boolean"
          ? value.radialToolbarEnabled
          : DEFAULT_DRAWING_PREFERENCES.radialToolbarEnabled,
      minimapEnabled: value.minimapEnabled === true,
      leftHandedMode: value.leftHandedMode === true,
      eraserMode: value.eraserMode === "segment" ? "segment" : "stroke",
      eraserWidth: inkWidth(value.eraserWidth, DEFAULT_DRAWING_PREFERENCES.eraserWidth, false),
      shape: shapeStyle(value.shape, DEFAULT_DRAWING_PREFERENCES.shape),
      table: normalizeTablePreferences(value.table),
    };
  } catch {
    return DEFAULT_DRAWING_PREFERENCES;
  }
}

function drawingTool(value: unknown): DrawingTool {
  if (value === "lasso") return "select";
  return isDrawingTool(value) ? value : DEFAULT_DRAWING_PREFERENCES.lastTool;
}

function isDrawingTool(value: unknown): value is DrawingTool {
  return (
    value === "select" ||
    value === "pan" ||
    value === "insert-space" ||
    value === "laser" ||
    value === "text" ||
    value === "pen" ||
    value === "highlighter" ||
    value === "eraser" ||
    value === "line" ||
    value === "arrow" ||
    value === "curved-arrow" ||
    value === "rectangle" ||
    value === "ellipse" ||
    value === "table"
  );
}

function inkStyle(value: unknown, fallback: InkStyle): InkStyle {
  if (!isRecord(value)) return fallback;
  return {
    ...fallback,
    color: normalizeHexColor(value.color, fallback.color),
    width: inkWidth(value.width, fallback.width, fallback.highlighter),
    opacity: unit(value.opacity, fallback.opacity),
  };
}

function createDefaultPalette(width: number, opacity: number): DrawingPalettePreferences {
  return {
    selectedIndex: 0,
    slots: INK_PALETTE.map((color) => ({ color, width, opacity })),
  };
}

function migrateLegacyDefaultPalette(
  value: DrawingPalettePreferences,
  kind: DrawingPaletteKind,
): DrawingPalettePreferences {
  if (value.custom !== false) return value;
  const fallback = DEFAULT_PROFILE_DRAWING_PALETTES[kind];
  return { selectedIndex: value.selectedIndex, slots: fallback.slots };
}

function normalizePalette(
  value: DrawingPalettePreferences,
  fallback: DrawingPalettePreferences,
  highlighter: boolean,
): DrawingPalettePreferences {
  return {
    selectedIndex: selectedPaletteIndex(value.selectedIndex, value.slots.length),
    slots: value.slots.map((slot, index) => {
      const defaultSlot = fallback.slots[index] ?? fallback.slots[0]!;
      return {
        color: normalizeHexColor(slot.color, defaultSlot.color),
        width: clampInkWidth(slot.width, highlighter),
        opacity: unit(slot.opacity, defaultSlot.opacity),
      };
    }),
  };
}

function normalizeShapePalette(value: DrawingPalettePreferences): DrawingPalettePreferences {
  const fallback = DEFAULT_PROFILE_DRAWING_PALETTES.shape;
  return {
    selectedIndex: selectedPaletteIndex(value.selectedIndex, value.slots.length),
    slots: value.slots.map((slot, index) => {
      const defaultSlot = fallback.slots[index] ?? fallback.slots[0]!;
      return {
        color: normalizeHexColor(slot.color, defaultSlot.color),
        width: shapeWidth(slot.width, defaultSlot.width),
        opacity: unit(slot.opacity, defaultSlot.opacity),
      };
    }),
  };
}

function clonePalette(value: DrawingPalettePreferences): DrawingPalettePreferences {
  return { selectedIndex: value.selectedIndex, slots: value.slots.map((slot) => ({ ...slot })) };
}

function selectedPaletteIndex(value: number, slotCount: number): number {
  return Number.isInteger(value) && value >= 0 && value < slotCount ? value : 0;
}

function shapeStyle(value: unknown, fallback: ShapeStyle): ShapeStyle {
  if (!isRecord(value)) return fallback;
  return {
    strokeColor: normalizeHexColor(value.strokeColor, fallback.strokeColor),
    strokeWidth: shapeWidth(value.strokeWidth, fallback.strokeWidth),
    fillColor: optionalHexColor(value.fillColor, fallback.fillColor),
    opacity: unit(value.opacity, fallback.opacity),
  };
}

function inkWidth(value: unknown, fallback: number, highlighter: boolean): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return clampInkWidth(value, highlighter);
}

function shapeWidth(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return clampShapeWidth(value);
}

function optionalHexColor(value: unknown, fallback: string | null): string | null {
  return value === null
    ? null
    : typeof value === "string"
      ? normalizeHexColor(value, fallback ?? "#38245f")
      : fallback;
}

function unit(value: unknown, fallback: number): number {
  return isUnitInterval(value) ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
