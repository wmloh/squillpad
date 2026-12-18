import { describe, expect, it } from "vitest";

import {
  canvasControlSide,
  dropLayersPanel,
  LAYERS_PANEL_LAYOUT_KEY,
  LEGACY_LAYERS_PANEL_LAYOUT_KEY,
  readLayersPanelLayout,
  resolveLayersPanelDock,
  writeLayersPanelLayout,
} from "./layers-panel-layout";

describe("layers panel layout", () => {
  const memoryStorage = () => {
    const stored = new Map<string, string>();
    return {
      stored,
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    };
  };

  it("round-trips dock, edge height, position and collapsed state, ignoring malformed storage", () => {
    const storage = memoryStorage();
    expect(readLayersPanelLayout(storage)).toEqual({ dock: "default", collapsed: false });
    writeLayersPanelLayout(
      { dock: "float", position: { left: 40, top: 60 }, collapsed: true },
      storage,
    );
    expect(readLayersPanelLayout(storage)).toEqual({
      dock: "float",
      position: { left: 40, top: 60 },
      collapsed: true,
    });
    writeLayersPanelLayout({ dock: "right", top: 120, collapsed: false }, storage);
    expect(readLayersPanelLayout(storage)).toEqual({ dock: "right", top: 120, collapsed: false });
    storage.stored.set(LAYERS_PANEL_LAYOUT_KEY, '{"dock":"float","position":{"left":"x","top":1}}');
    expect(readLayersPanelLayout(storage)).toEqual({ dock: "default", collapsed: false });
    storage.stored.set(LAYERS_PANEL_LAYOUT_KEY, "not json");
    expect(readLayersPanelLayout(storage)).toEqual({ dock: "default", collapsed: false });
  });

  it("treats an old right dock as the default side and keeps other old placements", () => {
    const storage = memoryStorage();
    storage.stored.set(LEGACY_LAYERS_PANEL_LAYOUT_KEY, '{"dock":"right","collapsed":true}');
    expect(readLayersPanelLayout(storage)).toEqual({ dock: "default", collapsed: true });
    storage.stored.set(LEGACY_LAYERS_PANEL_LAYOUT_KEY, '{"dock":"left","collapsed":false}');
    expect(readLayersPanelLayout(storage)).toEqual({ dock: "left", collapsed: false });
    writeLayersPanelLayout({ dock: "right", collapsed: false }, storage);
    expect(readLayersPanelLayout(storage)).toEqual({ dock: "right", collapsed: false });
  });

  it("resolves the default dock to the control side of the handedness", () => {
    expect(resolveLayersPanelDock("default", canvasControlSide(false))).toBe("left");
    expect(resolveLayersPanelDock("default", canvasControlSide(true))).toBe("right");
    expect(resolveLayersPanelDock("left", canvasControlSide(true))).toBe("left");
  });

  it("docks near a side edge at the dropped height and floats elsewhere", () => {
    const panel = { width: 280, height: 300 };
    const viewport = { width: 1200, height: 800 };
    const layout = { dock: "default", collapsed: true } as const;
    expect(dropLayersPanel(layout, { left: 20, top: 200 }, panel, viewport)).toEqual({
      dock: "left",
      top: 200,
      collapsed: true,
    });
    expect(dropLayersPanel(layout, { left: 890, top: 900 }, panel, viewport)).toEqual({
      dock: "right",
      top: 492,
      collapsed: true,
    });
    expect(dropLayersPanel(layout, { left: 400, top: 900 }, panel, viewport)).toEqual({
      dock: "float",
      position: { left: 400, top: 492 },
      collapsed: true,
    });
  });
});
