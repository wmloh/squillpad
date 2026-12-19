import { describe, expect, it } from "vitest";

import { viewportToWorld, viewportWorldBounds } from "./canvas-camera";
import { boundsContain, cameraCenteredOn, fitMinimap, minimapToWorld } from "./canvas-minimap";

const SIZE = { width: 240, height: 160 };

describe("fitMinimap", () => {
  it("keeps both the content and the viewport on the map at the minimap aspect", () => {
    const content = { x: -500, y: 200, width: 400, height: 100 };
    const view = { x: 0, y: 0, width: 1000, height: 500 };
    const layout = fitMinimap(content, view, SIZE);

    expect(layout.world.width / layout.world.height).toBeCloseTo(SIZE.width / SIZE.height);
    expect(layout.world.width * layout.scale).toBeCloseTo(SIZE.width);
    for (const corner of [
      { x: -500, y: 0 },
      { x: 1000, y: 500 },
    ]) {
      expect(boundsContain(layout.world, corner)).toBe(true);
    }
    // Padding keeps the union off the map edge and the union stays centered.
    expect(layout.world.x).toBeLessThan(-500);
    expect(layout.world.x + layout.world.width / 2).toBeCloseTo(250);
    expect(layout.world.y + layout.world.height / 2).toBeCloseTo(250);
  });

  it("fits the viewport alone on an empty page and survives a zero-size map", () => {
    const view = { x: 10, y: 20, width: 300, height: 200 };
    const layout = fitMinimap(undefined, view, SIZE);
    expect(boundsContain(layout.world, { x: 10, y: 20 })).toBe(true);
    expect(boundsContain(layout.world, { x: 310, y: 220 })).toBe(true);
    expect(Number.isFinite(fitMinimap(undefined, view, { width: 0, height: 0 }).scale)).toBe(true);
  });
});

describe("minimap navigation", () => {
  it("maps minimap pixels to world points and centers the camera on them", () => {
    const layout = fitMinimap(
      { x: 0, y: 0, width: 2400, height: 1600 },
      { x: 0, y: 0, width: 1, height: 1 },
      SIZE,
    );
    const center = minimapToWorld({ x: SIZE.width / 2, y: SIZE.height / 2 }, layout);
    expect(center.x).toBeCloseTo(1200);
    expect(center.y).toBeCloseTo(800);
    expect(minimapToWorld({ x: 0, y: 0 }, layout)).toEqual({
      x: layout.world.x,
      y: layout.world.y,
    });

    const viewport = { width: 1920, height: 1080 };
    const camera = cameraCenteredOn({ x: 5, y: 9, zoom: 2 }, center, viewport);
    expect(camera.zoom).toBe(2);
    const visibleCenter = viewportToWorld({ x: 960, y: 540 }, camera);
    expect(visibleCenter.x).toBeCloseTo(1200);
    expect(visibleCenter.y).toBeCloseTo(800);
    const view = viewportWorldBounds(camera, viewport);
    expect(view.width).toBeCloseTo(960);
  });
});
