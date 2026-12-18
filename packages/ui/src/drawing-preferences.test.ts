import { describe, expect, it } from "vitest";

import {
  DEFAULT_DRAWING_PREFERENCES,
  DEFAULT_PROFILE_DRAWING_PALETTES,
  DRAWING_PREFERENCES_KEY,
  HIGHLIGHTER_WIDTH_MAX,
  HIGHLIGHTER_WIDTH_MIN,
  HIGHLIGHTER_WIDTH_STEP,
  INK_PALETTE,
  addPaletteSlot,
  canAddPaletteSlot,
  canRemovePaletteSlot,
  removePaletteSlot,
  INK_WIDTH_MAX,
  INK_WIDTH_MIN,
  loadDrawingPreferences,
  loadProfileDrawingPreferences,
  normalizeProfileDrawingPalettes,
  SHAPE_WIDTH_MAX,
  saveDrawingPreferences,
  tablePreferences,
} from "./drawing-preferences";
import { clampInkWidth, clampShapeWidth } from "./drawing-limits";

describe("drawing preferences", () => {
  it("exposes the ordered six-color ink palette", () => {
    expect(INK_PALETTE).toEqual(["#9ca3af", "#60a5fa", "#fb923c", "#4ade80", "#f87171", "#c4b5fd"]);
  });

  it("starts pen and highlighter colors at the first palette color", () => {
    expect(DEFAULT_DRAWING_PREFERENCES.pen.color).toBe(INK_PALETTE[0]);
    expect(DEFAULT_DRAWING_PREFERENCES.highlighter.color).toBe(INK_PALETTE[0]);
  });

  it("keeps the minimap and left-handed mode off until they are switched on", () => {
    expect(DEFAULT_DRAWING_PREFERENCES.minimapEnabled).toBe(false);
    expect(DEFAULT_DRAWING_PREFERENCES.leftHandedMode).toBe(false);
    const load = (stored: object) =>
      loadDrawingPreferences({ getItem: () => JSON.stringify(stored) });
    const switchedOn = load({
      ...DEFAULT_DRAWING_PREFERENCES,
      minimapEnabled: true,
      leftHandedMode: true,
    });
    expect(switchedOn.minimapEnabled).toBe(true);
    expect(switchedOn.leftHandedMode).toBe(true);
    const older = load({ radialToolbarEnabled: false });
    expect(older.minimapEnabled).toBe(false);
    expect(older.leftHandedMode).toBe(false);
  });

  it("enables the fullscreen radial toolbar by default", () => {
    expect(DEFAULT_DRAWING_PREFERENCES.radialToolbarEnabled).toBe(true);
    expect(
      loadDrawingPreferences({
        getItem: () =>
          JSON.stringify({ ...DEFAULT_DRAWING_PREFERENCES, radialToolbarEnabled: false }),
      }).radialToolbarEnabled,
    ).toBe(false);
  });

  it("round-trips local tool style without project persistence", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    const preferences = {
      ...DEFAULT_DRAWING_PREFERENCES,
      lastTool: "pen" as const,
      pen: { ...DEFAULT_DRAWING_PREFERENCES.pen, color: "#123456", width: 7 },
    };
    saveDrawingPreferences(preferences, storage);
    expect(values.has(DRAWING_PREFERENCES_KEY)).toBe(true);
    expect(loadDrawingPreferences(storage)).toEqual(preferences);
  });

  it("falls back safely for malformed stored data", () => {
    expect(loadDrawingPreferences({ getItem: () => "not json" })).toBe(DEFAULT_DRAWING_PREFERENCES);
  });

  it("migrates the retired standalone lasso tool to Select", () => {
    const stored = JSON.stringify({ ...DEFAULT_DRAWING_PREFERENCES, lastTool: "lasso" });
    expect(loadDrawingPreferences({ getItem: () => stored }).lastTool).toBe("select");
  });

  it("clamps persisted ink widths to each tool's slider range", () => {
    const stored = JSON.stringify({
      ...DEFAULT_DRAWING_PREFERENCES,
      pen: { ...DEFAULT_DRAWING_PREFERENCES.pen, width: 90.4 },
      highlighter: { ...DEFAULT_DRAWING_PREFERENCES.highlighter, width: 90.4 },
      eraserWidth: 90.4,
      shape: { ...DEFAULT_DRAWING_PREFERENCES.shape, strokeWidth: 90.4 },
    });
    const preferences = loadDrawingPreferences({ getItem: () => stored });
    expect(preferences.pen.width).toBe(INK_WIDTH_MAX);
    expect(preferences.highlighter.width).toBe(HIGHLIGHTER_WIDTH_MAX);
    expect(preferences.eraserWidth).toBe(INK_WIDTH_MAX);
    expect(preferences.shape.strokeWidth).toBe(SHAPE_WIDTH_MAX);
    expect(INK_WIDTH_MIN).toBe(2);
    expect(HIGHLIGHTER_WIDTH_MIN).toBe(10);
    expect(HIGHLIGHTER_WIDTH_STEP).toBe(2);
  });

  it("starts highlighters at the minimum height", () => {
    expect(DEFAULT_DRAWING_PREFERENCES.highlighter.width).toBe(HIGHLIGHTER_WIDTH_MIN);
  });

  it.each([
    { name: "a thin shape stroke", clamp: () => clampShapeWidth(1), expected: INK_WIDTH_MIN },
    {
      name: "a shape stroke at the pen maximum",
      clamp: () => clampShapeWidth(30),
      expected: INK_WIDTH_MAX,
    },
    { name: "a thick shape stroke", clamp: () => clampShapeWidth(90), expected: INK_WIDTH_MAX },
    { name: "a highlighter below the minimum", clamp: () => clampInkWidth(9, true), expected: 10 },
    { name: "an odd highlighter height", clamp: () => clampInkWidth(11, true), expected: 12 },
    {
      name: "a highlighter just under the maximum",
      clamp: () => clampInkWidth(39, true),
      expected: 40,
    },
    { name: "a highlighter above the maximum", clamp: () => clampInkWidth(45, true), expected: 40 },
  ])("clamps $name to $expected", ({ clamp, expected }) => {
    expect(clamp()).toBe(expected);
  });

  it("normalizes thin saved shape strokes to the pen minimum", () => {
    const stored = JSON.stringify({
      ...DEFAULT_DRAWING_PREFERENCES,
      shape: { ...DEFAULT_DRAWING_PREFERENCES.shape, strokeWidth: 1 },
    });
    expect(loadDrawingPreferences({ getItem: () => stored }).shape.strokeWidth).toBe(2);
  });

  it("clamps saved table settings and defaults them for older profiles", () => {
    const { table: _table, ...older } = DEFAULT_DRAWING_PREFERENCES;
    expect(tablePreferences(older)).toEqual(DEFAULT_DRAWING_PREFERENCES.table);
    const stored = JSON.stringify({
      ...DEFAULT_DRAWING_PREFERENCES,
      table: { rows: 99, columns: 0, gap: 12.4, border: "rounded", cornerRadius: 1, extra: 1 },
    });
    expect(loadDrawingPreferences({ getItem: () => stored }).table).toEqual({
      ...DEFAULT_DRAWING_PREFERENCES.table,
      rows: 20,
      columns: 1,
      gap: 12,
      border: "rounded",
      cornerRadius: 2,
    });
  });

  it("seeds independent profile palettes with default styles", () => {
    expect(DEFAULT_PROFILE_DRAWING_PALETTES.pen.slots).toHaveLength(6);
    expect(DEFAULT_PROFILE_DRAWING_PALETTES.pen.slots[0]).toEqual({
      color: INK_PALETTE[0],
      width: DEFAULT_DRAWING_PREFERENCES.pen.width,
      opacity: 1,
    });
    expect(DEFAULT_PROFILE_DRAWING_PALETTES.highlighter.slots[0]?.opacity).toBe(0.35);
    expect(DEFAULT_PROFILE_DRAWING_PALETTES.shape.slots[0]?.opacity).toBe(1);
  });

  it("normalizes profile palette widths and drops the legacy custom switch", () => {
    type MutablePalette = { custom: boolean; selectedIndex: number; slots: { width: number }[] };
    const stored = JSON.parse(JSON.stringify(DEFAULT_PROFILE_DRAWING_PALETTES)) as {
      pen: MutablePalette;
      highlighter: MutablePalette;
    };
    stored.pen.custom = true;
    stored.pen.selectedIndex = 4;
    stored.pen.slots[4]!.width = 90;
    stored.highlighter.slots[2]!.width = 9;
    const normalized = normalizeProfileDrawingPalettes(stored);
    expect(normalized.pen).not.toHaveProperty("custom");
    expect(normalized.pen.selectedIndex).toBe(4);
    expect(normalized.pen.slots[4]?.width).toBe(INK_WIDTH_MAX);
    expect(normalized.highlighter.slots[2]?.width).toBe(HIGHLIGHTER_WIDTH_MIN);
  });

  it("shows the built-in colors for palettes saved in the legacy default mode", () => {
    const hidden = { color: "#123456", width: 7, opacity: 0.5 };
    const stored = {
      ...DEFAULT_PROFILE_DRAWING_PALETTES,
      pen: { custom: false, selectedIndex: 3, slots: [hidden, hidden, hidden, hidden] },
    };
    const normalized = normalizeProfileDrawingPalettes(stored);
    expect(normalized.pen.slots).toEqual(DEFAULT_PROFILE_DRAWING_PALETTES.pen.slots);
    expect(normalized.pen.selectedIndex).toBe(3);
  });

  it("adds, removes and bounds palette colors while keeping a sensible selection", () => {
    const red = { color: "#ff0000", width: 2, opacity: 1 };
    let palette = { selectedIndex: 2, slots: DEFAULT_PROFILE_DRAWING_PALETTES.pen.slots };
    palette = addPaletteSlot(palette, red);
    expect(palette.slots).toHaveLength(7);
    expect(palette.selectedIndex).toBe(6);
    expect(palette.slots[6]).toEqual(red);

    expect(removePaletteSlot(palette, 0).selectedIndex).toBe(5);
    expect(removePaletteSlot({ ...palette, selectedIndex: 1 }, 1).selectedIndex).toBe(1);
    expect(removePaletteSlot(palette, 6).selectedIndex).toBe(5);

    const single = { selectedIndex: 0, slots: [red] };
    expect(canRemovePaletteSlot(single)).toBe(false);
    expect(removePaletteSlot(single, 0)).toBe(single);

    const full = { selectedIndex: 0, slots: Array.from({ length: 24 }, () => red) };
    expect(canAddPaletteSlot(full)).toBe(false);
    expect(addPaletteSlot(full, red)).toBe(full);
    expect(
      normalizeProfileDrawingPalettes({ ...DEFAULT_PROFILE_DRAWING_PALETTES, pen: full }).pen,
    ).toEqual(full);
  });

  it("keeps account caches isolated while migrating the old cache once", () => {
    const values = new Map<string, string>([
      [
        DRAWING_PREFERENCES_KEY,
        JSON.stringify({ ...DEFAULT_DRAWING_PREFERENCES, lastTool: "pen" }),
      ],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };

    expect(loadProfileDrawingPreferences(storage, "alice").lastTool).toBe("pen");
    expect(loadProfileDrawingPreferences(storage, "bob")).toBe(DEFAULT_DRAWING_PREFERENCES);
  });
});
