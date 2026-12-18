import { describe, expect, it } from "vitest";

import { DEFAULT_CAMERA } from "./canvas-camera";
import { CanvasNavigationGesture } from "./canvas-navigation-gesture";

describe("canvas navigation gestures", () => {
  it("zooms around two touch pointers and resumes panning from the remaining touch", () => {
    const gesture = new CanvasNavigationGesture();
    gesture.track(1, { x: 100, y: 100 }, "touch");
    gesture.startPan(1, { x: 100, y: 100 });
    gesture.track(2, { x: 200, y: 100 }, "touch");
    expect(gesture.startPinch(DEFAULT_CAMERA)).toBe(true);
    const scaled = gesture.move(2, { x: 300, y: 100 }, "touch", DEFAULT_CAMERA);
    expect(scaled).toEqual({ x: -100, y: -100, zoom: 2 });

    expect(gesture.end(2, true)).toBe(true);
    expect(gesture.move(1, { x: 110, y: 115 }, "touch", scaled!)).toEqual({
      x: -90,
      y: -85,
      zoom: 2,
    });
    expect(gesture.end(1, true)).toBe(false);
  });

  it("requires two touches for pinch and leaves a selection pointer idle after pinch", () => {
    const gesture = new CanvasNavigationGesture();
    gesture.track(1, { x: 0, y: 0 }, "pen");
    gesture.track(2, { x: 10, y: 0 }, "touch");
    expect(gesture.startPinch(DEFAULT_CAMERA)).toBe(false);
    gesture.track(3, { x: 20, y: 0 }, "touch");
    expect(gesture.startPinch(DEFAULT_CAMERA)).toBe(true);
    gesture.cancel(1);
    gesture.end(3, false);
    expect(gesture.move(2, { x: 30, y: 0 }, "touch", DEFAULT_CAMERA)).toBeUndefined();
    gesture.reset();
    expect(gesture.end(2, true)).toBe(false);
  });

  it("holds a pinch still and resumes from the last held position without a jump", () => {
    const gesture = new CanvasNavigationGesture();
    gesture.track(1, { x: 100, y: 100 }, "touch");
    gesture.track(2, { x: 200, y: 100 }, "touch");
    expect(gesture.startPinch(DEFAULT_CAMERA)).toBe(true);
    expect(gesture.move(2, { x: 206, y: 100 }, "touch", DEFAULT_CAMERA, true)).toBeUndefined();
    // Distance 106 -> 212 from the held position doubles the zoom; the held jitter is dropped.
    expect(gesture.move(2, { x: 312, y: 100 }, "touch", DEFAULT_CAMERA)).toEqual({
      x: -100,
      y: -100,
      zoom: 2,
    });
  });
});
