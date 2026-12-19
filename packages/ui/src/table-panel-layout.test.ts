import { describe, expect, it } from "vitest";

import {
  clampTablePanelPosition,
  readTablePanelLayout,
  TABLE_PANEL_LAYOUT_KEY,
  writeTablePanelLayout,
} from "./table-panel-layout";

describe("table panel layout", () => {
  it("round-trips position and collapsed state, ignoring malformed storage", () => {
    const stored = new Map<string, string>();
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    };
    expect(readTablePanelLayout(storage)).toEqual({ collapsed: false });
    writeTablePanelLayout({ collapsed: true, position: { left: 40, top: 60 } }, storage);
    expect(readTablePanelLayout(storage)).toEqual({
      collapsed: true,
      position: { left: 40, top: 60 },
    });
    stored.set(TABLE_PANEL_LAYOUT_KEY, '{"collapsed":true,"position":{"left":"x","top":1}}');
    expect(readTablePanelLayout(storage)).toEqual({ collapsed: true });
    stored.set(TABLE_PANEL_LAYOUT_KEY, "not json");
    expect(readTablePanelLayout(storage)).toEqual({ collapsed: false });
  });

  it("keeps the whole panel inside the canvas viewport", () => {
    const panel = { width: 260, height: 300 };
    const viewport = { width: 1000, height: 600 };
    expect(clampTablePanelPosition({ left: -50, top: 900 }, panel, viewport)).toEqual({
      left: 8,
      top: 292,
    });
    expect(clampTablePanelPosition({ left: 400.4, top: 100.6 }, panel, viewport)).toEqual({
      left: 400,
      top: 101,
    });
    // A viewport smaller than the panel pins it to the top-left margin.
    expect(
      clampTablePanelPosition({ left: 50, top: 50 }, panel, { width: 200, height: 200 }),
    ).toEqual({ left: 8, top: 8 });
  });
});
