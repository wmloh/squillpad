import { isHexColor, isPositiveFiniteNumber, isUnitInterval } from "./value-normalization.js";

/** The number of colors a new or reset drawing palette starts with. */
export const DRAWING_PALETTE_DEFAULT_SLOT_COUNT = 6;
/** Bounds on how many colors a drawing palette may hold. */
export const DRAWING_PALETTE_MIN_SLOTS = 1;
export const DRAWING_PALETTE_MAX_SLOTS = 24;

export interface DrawingPaletteSlot {
  readonly color: string;
  readonly width: number;
  readonly opacity: number;
}

export interface DrawingPalettePreferences {
  /**
   * Legacy Default/Custom switch from profiles saved before palettes became editable lists.
   * Accepted on input and dropped when the browser normalizes the palette.
   */
  readonly custom?: boolean;
  readonly selectedIndex: number;
  readonly slots: readonly DrawingPaletteSlot[];
}

/** Profile-scoped drawing palettes shared by a signed-in user across devices. */
export interface ProfileDrawingPalettes {
  readonly pen: DrawingPalettePreferences;
  readonly highlighter: DrawingPalettePreferences;
  readonly shape: DrawingPalettePreferences;
}

/** Checks the persisted profile palette shape without coercing user input. */
export function isProfileDrawingPalettes(value: unknown): value is ProfileDrawingPalettes {
  return (
    isRecord(value) &&
    isDrawingPalettePreferences(value.pen) &&
    isDrawingPalettePreferences(value.highlighter) &&
    isDrawingPalettePreferences(value.shape)
  );
}

function isDrawingPalettePreferences(value: unknown): value is DrawingPalettePreferences {
  if (!isRecord(value)) return false;
  if (value.custom !== undefined && typeof value.custom !== "boolean") return false;
  if (
    !Array.isArray(value.slots) ||
    value.slots.length < DRAWING_PALETTE_MIN_SLOTS ||
    value.slots.length > DRAWING_PALETTE_MAX_SLOTS ||
    !value.slots.every(isDrawingPaletteSlot)
  ) {
    return false;
  }
  return (
    typeof value.selectedIndex === "number" &&
    Number.isSafeInteger(value.selectedIndex) &&
    value.selectedIndex >= 0 &&
    value.selectedIndex < value.slots.length
  );
}

function isDrawingPaletteSlot(value: unknown): value is DrawingPaletteSlot {
  return (
    isRecord(value) &&
    isHexColor(value.color) &&
    isPositiveFiniteNumber(value.width) &&
    isUnitInterval(value.opacity)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
