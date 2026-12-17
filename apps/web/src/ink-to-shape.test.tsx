import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_DRAWING_PREFERENCES, SpatialCanvas, type SpatialCanvasProps } from "@squillpad/ui";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root;
let container: HTMLDivElement;
let canvas: HTMLDivElement;
let frames: Map<number, FrameRequestCallback>;
const penPreferences = {
  ...DEFAULT_DRAWING_PREFERENCES,
  lastTool: "pen" as const,
};
const camera = { x: 0, y: 0, zoom: 1 };

beforeEach(() => {
  vi.useFakeTimers();
  frames = new Map();
  let nextFrame = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function render(props: Partial<SpatialCanvasProps> = {}) {
  act(() =>
    root.render(
      <SpatialCanvas
        pageId="page-a"
        camera={camera}
        drawingPreferences={penPreferences}
        {...props}
      />,
    ),
  );
  canvas = container.querySelector<HTMLDivElement>(".spatial-canvas")!;
  canvas.setPointerCapture = vi.fn();
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 800,
    bottom: 600,
    width: 800,
    height: 600,
    toJSON: () => ({}),
  });
  Object.defineProperty(canvas, "clientWidth", {
    configurable: true,
    value: 800,
  });
  Object.defineProperty(canvas, "clientHeight", {
    configurable: true,
    value: 600,
  });
}

function pointer(type: string, x: number, y: number, coalesced: readonly number[] = []) {
  const event = new MouseEvent(type, {
    bubbles: true,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
  });
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: "pen" },
    isPrimary: { value: true },
    getCoalescedEvents: {
      value: () => coalesced.map((clientX) => ({ clientX, clientY: y, pointerType: "pen" })),
    },
  });
  act(() => {
    canvas.dispatchEvent(event);
  });
}

function takeFrames() {
  const callbacks = [...frames.values()];
  frames.clear();
  return callbacks;
}

function paint(callbacks = takeFrames()) {
  act(() => callbacks.forEach((callback) => callback(0)));
}

function drawRectangle() {
  pointer("pointerdown", 100, 100);
  for (const [x, y] of [
    [200, 100],
    [200, 180],
    [100, 180],
    [100, 100],
  ])
    pointer("pointermove", x!, y!);
}

describe("canvas ink-to-shape boundaries", () => {
  it("batches preview frames and commits all distinct samples before the last frame runs", () => {
    const changes = vi.fn();
    render({ camera: { ...camera, zoom: 2 }, onElementsChange: changes });
    takeFrames();
    const preview = container.querySelector<HTMLDivElement>(".canvas-ink-preview")!;
    pointer("pointerdown", 100, 100);
    pointer("pointermove", 120, 100, [100, 110, 120]);
    pointer("pointermove", 140, 100, [130, 130]);
    expect(frames.size).toBe(1);
    expect(preview.hidden).toBe(true);
    paint();
    expect(preview.hidden).toBe(false);
    expect(preview.querySelector("path")?.getAttribute("d")).toMatch(/^M .+ Z$/);

    pointer("pointermove", 160, 100, [150, 160]);
    const queued = takeFrames();
    pointer("pointerup", 190, 100, [170, 180]);
    paint(queued);
    expect(preview.hidden).toBe(true);
    expect(changes.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({
        kind: "ink",
        position: [50, 50],
        points: Array.from({ length: 10 }, (_, index) => [index * 5, 0]),
      }),
    ]);
  });

  it.each(["cancel", "page", "shape"])("discards a queued preview on %s", (transition) => {
    render();
    takeFrames();
    drawRectangle();
    const queued = takeFrames();
    expect(queued).toHaveLength(1);
    if (transition === "cancel") pointer("pointercancel", 100, 100);
    if (transition === "page") render({ pageId: "page-b" });
    if (transition === "shape") {
      act(() => {
        vi.advanceTimersByTime(650);
      });
    }
    paint(queued);
    expect(container.querySelector<HTMLDivElement>(".canvas-ink-preview")?.hidden).toBe(true);
  });

  it("does not start drawing or recognition in a read-only canvas", () => {
    const changes = vi.fn();
    render({ readOnly: true, onElementsChange: changes });
    drawRectangle();
    act(() => {
      vi.advanceTimersByTime(900);
    });
    pointer("pointerup", 100, 100);
    expect(container.querySelector(".canvas-shape-preview")).toBeNull();
    expect(changes).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "read-only transition cancels the stroke (recognized: %s)",
    (recognized) => {
      const changes = vi.fn();
      render({ onElementsChange: changes });
      drawRectangle();
      if (recognized) {
        act(() => {
          vi.advanceTimersByTime(650);
        });
        expect(container.querySelector(".canvas-shape-preview rect")).not.toBeNull();
      }
      render({ readOnly: true, onElementsChange: changes });
      act(() => {
        vi.advanceTimersByTime(900);
      });
      pointer("pointerup", 100, 100);
      expect(container.querySelector(".canvas-shape-preview")).toBeNull();
      expect(changes).not.toHaveBeenCalled();
    },
  );

  it("page changes discard recognized geometry instead of committing it into the new page", () => {
    const changes = vi.fn();
    render({ onElementsChange: changes });
    drawRectangle();
    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(container.querySelector(".canvas-shape-preview rect")).not.toBeNull();
    render({ pageId: "page-b", onElementsChange: changes });
    pointer("pointerup", 100, 100);
    expect(container.querySelector(".canvas-shape-preview")).toBeNull();
    expect(changes).not.toHaveBeenCalled();
  });

  it("camera changes cancel a pending hold before coordinates can become stale", () => {
    const changes = vi.fn();
    render({ onElementsChange: changes });
    drawRectangle();
    render({ camera: { ...camera, zoom: 2 }, onElementsChange: changes });
    act(() => {
      vi.advanceTimersByTime(900);
    });
    pointer("pointerup", 100, 100);
    expect(container.querySelector(".canvas-shape-preview")).toBeNull();
    expect(changes).not.toHaveBeenCalled();
  });

  it("unmount clears the recognition timer", () => {
    const changes = vi.fn();
    render({ onElementsChange: changes });
    drawRectangle();
    act(() => root.render(null));
    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(changes).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("Escape cancels an active shape before requesting fullscreen exit", () => {
    const changes = vi.fn();
    const fullscreenChange = vi.fn();
    render({
      fullscreen: true,
      onElementsChange: changes,
      onFullscreenChange: fullscreenChange,
    });
    drawRectangle();
    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(container.querySelector(".canvas-shape-preview rect")).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    pointer("pointerup", 100, 100);
    expect(container.querySelector(".canvas-shape-preview")).toBeNull();
    expect(changes).not.toHaveBeenCalled();
    expect(fullscreenChange).not.toHaveBeenCalled();
  });
});
