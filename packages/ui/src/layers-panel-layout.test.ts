import { describe, expect, it } from "vitest";

import {
  dropLayersPanel,
  LAYERS_PANEL_LAYOUT_KEY,
  readLayersPanelLayout,
  writeLayersPanelLayout,
} from "./layers-panel-layout";

describe("layers panel layout", () => {
  it("round-trips dock, position and collapsed state, ignoring malformed storage", () => {
    const stored = new Map<string, string>();
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    };
    expect(readLayersPanelLayout(storage)).toEqual({ dock: "right", collapsed: false });
    writeLayersPanelLayout(
      { dock: "float", position: { left: 40, top: 60 }, collapsed: true },
      storage,
    );
    expect(readLayersPanelLayout(storage)).toEqual({
      dock: "float",
      position: { left: 40, top: 60 },
      collapsed: true,
    });
    writeLayersPanelLayout({ dock: "left", collapsed: false }, storage);
    expect(readLayersPanelLayout(storage)).toEqual({ dock: "left", collapsed: false });
    stored.set(LAYERS_PANEL_LAYOUT_KEY, '{"dock":"float","position":{"left":"x","top":1}}');
    expect(readLayersPanelLayout(storage)).toEqual({ dock: "right", collapsed: false });
    stored.set(LAYERS_PANEL_LAYOUT_KEY, "not json");
    expect(readLayersPanelLayout(storage)).toEqual({ dock: "right", collapsed: false });
  });

  it("docks near a side edge and floats elsewhere", () => {
    const panel = { width: 280, height: 300 };
    const viewport = { width: 1200, height: 800 };
    const layout = { dock: "right", collapsed: true } as const;
    expect(dropLayersPanel(layout, { left: 20, top: 200 }, panel, viewport)).toEqual({
      dock: "left",
      collapsed: true,
    });
    expect(dropLayersPanel(layout, { left: 890, top: 200 }, panel, viewport)).toEqual({
      dock: "right",
      collapsed: true,
    });
    expect(dropLayersPanel(layout, { left: 400, top: 900 }, panel, viewport)).toEqual({
      dock: "float",
      position: { left: 400, top: 492 },
      collapsed: true,
    });
  });
});
