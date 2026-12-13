import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { shapeOutline } from "@squillpad/core-model";

import {
  InkShapeGesture,
  INK_SHAPE_HOLD_MS,
  inkShapeRecord,
  type InkShapePreview,
  type InkShapeStroke,
} from "./ink-shape-gesture";

const stroke: InkShapeStroke = {
  id: "stroke-id",
  pointerId: 7,
  samples: [
    [0, 0],
    [100, 0],
    [100, 80],
    [0, 80],
    [0, 0],
  ],
  style: { color: "#60a5fa", width: 6, opacity: 0.7, highlighter: false },
};

describe("hold-to-shape gesture", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("converts while still held without needing another pointer event", () => {
    const preview = vi.fn();
    const gesture = new InkShapeGesture(preview);
    gesture.begin(stroke, { x: 50, y: 50 }, { x: 0, y: 0 }, 1);
    vi.advanceTimersByTime(INK_SHAPE_HOLD_MS - 1);
    expect(preview).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({
        id: stroke.id,
        kind: "rectangle",
        center: { x: 50, y: 40 },
        width: 100,
        height: 80,
        rotation: 0,
        style: {
          strokeColor: stroke.style.color,
          strokeWidth: 6,
          opacity: 0.7,
          fillColor: null,
        },
      }),
    );
    expect(gesture.recognized).toBe(true);
  });

  it("tolerates jitter but restarts the hold after cumulative movement exceeds the deadband", () => {
    const preview = vi.fn();
    const gesture = new InkShapeGesture(preview);
    gesture.begin(stroke, { x: 0, y: 0 }, { x: 0, y: 0 }, 1);
    vi.advanceTimersByTime(400);
    gesture.move(stroke, { x: 2, y: 0 }, { x: 2, y: 0 }, 1);
    gesture.move(stroke, { x: 7, y: 0 }, { x: 7, y: 0 }, 1);
    gesture.move(stroke, { x: 9, y: 0 }, { x: 9, y: 0 }, 1);
    vi.advanceTimersByTime(INK_SHAPE_HOLD_MS - 1);
    expect(preview).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(preview).toHaveBeenCalledOnce();
  });

  it("recognizes a completed triangle while the held pointer wobbles six pixels", () => {
    const preview = vi.fn();
    const gesture = new InkShapeGesture(preview);
    const samples: InkShapeStroke["samples"] = [
      [0, 60], [11, 39], [24, 1], [32, 26], [47, 64], [28, 62], [2, 60],
    ];
    gesture.begin({ ...stroke, samples }, { x: 2, y: 60 }, { x: 2, y: 60 }, 1);
    let current = samples;
    for (let index = 0; index < 6; index++) {
      vi.advanceTimersByTime(100);
      const tip = { x: index % 2 === 0 ? -4 : 8, y: 60 };
      current = [...current, [tip.x, tip.y]];
      gesture.move({ ...stroke, samples: current }, tip, tip, 1);
    }
    vi.advanceTimersByTime(50);
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ kind: "triangle" }));
    expect(gesture.finish(stroke.pointerId, { x: 8, y: 60 })?.kind).toBe("triangle");
  });

  it("resizes from the nearest corner by delta without jumping and includes the release position", () => {
    const preview = vi.fn();
    const gesture = new InkShapeGesture(preview);
    gesture.begin(stroke, { x: 0, y: 0 }, { x: 30, y: 0 }, 1);
    vi.advanceTimersByTime(INK_SHAPE_HOLD_MS);
    expect(preview.mock.lastCall?.[0]).toMatchObject({ width: 100, height: 80 });
    gesture.move(stroke, { x: 10, y: 20 }, { x: 40, y: 20 }, 1);
    expect(preview.mock.lastCall?.[0]).toMatchObject({
      center: { x: 55, y: 50 },
      width: 90,
      height: 60,
      kind: "rectangle",
    });
    expect(gesture.finish(7, { x: 45, y: 25 })).toMatchObject({
      center: { x: 57.5, y: 52.5 },
      width: 85,
      height: 55,
      kind: "rectangle",
    });
    expect(preview).toHaveBeenLastCalledWith(undefined);
  });

  it("resizes a rotated box along its own axes while keeping the opposite corner", () => {
    const angle = (30 * Math.PI) / 180;
    const turn = ([x, y]: readonly number[]) =>
      [x! * Math.cos(angle) - y! * Math.sin(angle), x! * Math.sin(angle) + y! * Math.cos(angle)] as [
        number,
        number,
      ];
    const tilted = {
      ...stroke,
      samples: Array.from({ length: 121 }, (_, index) => {
        const along = (index / 120) * 520;
        const point =
          along < 160
            ? [along, 0]
            : along < 260
              ? [160, along - 160]
              : along < 420
                ? [420 - along, 100]
                : [0, 520 - along];
        return turn(point);
      }),
    };
    const gesture = new InkShapeGesture(vi.fn());
    const corner = turn([160, 100]);
    gesture.begin(tilted, { x: 0, y: 0 }, { x: corner[0], y: corner[1] }, 1);
    vi.advanceTimersByTime(INK_SHAPE_HOLD_MS);
    const along = turn([40, 0]);
    const shape = gesture.finish(7, { x: corner[0] + along[0], y: corner[1] + along[1] })!;
    expect(shape).toMatchObject({ kind: "rectangle" });
    const record = inkShapeRecord(shape, 0);
    const geometry = record.geometry as { kind: string; width: number; rotation?: number };
    expect(geometry.kind).toBe("rectangle");
    expect(geometry.rotation).toBeCloseTo(30, 0);
    expect(geometry.width).toBeCloseTo(200, 0);
    const [fixed] = shapeOutline(record);
    expect(fixed!.x).toBeCloseTo(0, 0);
    expect(fixed!.y).toBeCloseTo(0, 0);
  });

  it("moves only the triangle vertex nearest the hold point", () => {
    const gesture = new InkShapeGesture(vi.fn());
    const triangle: [number, number][] = [];
    const vertices = [
      [0, 120],
      [70, 0],
      [140, 120],
    ] as const;
    for (let index = 0; index <= 90; index++) {
      const side = Math.floor(index / 30) % 3;
      const ratio = (index % 30) / 30;
      const [x0, y0] = vertices[side]!;
      const [x1, y1] = vertices[(side + 1) % 3]!;
      triangle.push([x0 + (x1 - x0) * ratio, y0 + (y1 - y0) * ratio]);
    }
    gesture.begin({ ...stroke, samples: triangle }, { x: 0, y: 0 }, { x: 2, y: 118 }, 1);
    vi.advanceTimersByTime(INK_SHAPE_HOLD_MS);
    const shape = gesture.finish(7, { x: -18, y: 128 });
    expect(shape?.kind).toBe("triangle");
    const record = inkShapeRecord(shape!, 0);
    const outline = shapeOutline(record);
    for (const [x, y] of [
      [-20, 130],
      [70, 0],
      [140, 120],
    ] as const) {
      expect(outline.some((point) => Math.hypot(point.x - x, point.y - y) < 2)).toBe(true);
    }
  });

  it("adjusts a line endpoint while fixing its start", () => {
    const gesture = new InkShapeGesture(vi.fn());
    gesture.begin(
      {
        ...stroke,
        samples: [
          [0, 0],
          [100, 50],
        ],
      },
      { x: 100, y: 50 },
      { x: 100, y: 50 },
      1,
    );
    vi.advanceTimersByTime(INK_SHAPE_HOLD_MS);
    const shape = gesture.finish(7, { x: 120, y: 70 });
    expect(shape?.kind).toBe("line");
    if (shape?.kind !== "line") return;
    expect(shape.start.x).toBeCloseTo(0);
    expect(shape.start.y).toBeCloseTo(0);
    expect(shape.end.x).toBeCloseTo(120);
    expect(shape.end.y).toBeCloseTo(70);
  });

  it.each(["finish", "cancel", "dispose"] as const)(
    "clears a pending hold on %s",
    (operation) => {
      const preview = vi.fn();
      const gesture = new InkShapeGesture(preview);
      gesture.begin(stroke, { x: 0, y: 0 }, { x: 0, y: 0 }, 1);
      if (operation === "finish")
        expect(gesture.finish(7, { x: 0, y: 0 })).toBeUndefined();
      else gesture[operation]();
      vi.advanceTimersByTime(INK_SHAPE_HOLD_MS * 2);
      expect(preview).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("ignores moves, releases and cancellations from a different pointer", () => {
    const gesture = new InkShapeGesture(vi.fn());
    gesture.begin(stroke, { x: 0, y: 0 }, { x: 0, y: 0 }, 1);
    gesture.move(
      { ...stroke, pointerId: 8 },
      { x: 200, y: 200 },
      { x: 200, y: 200 },
      1,
    );
    expect(gesture.finish(8, { x: 200, y: 200 })).toBeUndefined();
    gesture.cancel(8);
    vi.advanceTimersByTime(INK_SHAPE_HOLD_MS);
    expect(gesture.recognized).toBe(true);
  });

  it("can retry an unrecognized stroke after drawing continues", () => {
    const gesture = new InkShapeGesture(vi.fn());
    gesture.begin(
      { ...stroke, samples: [[0, 0]] },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      1,
    );
    vi.advanceTimersByTime(INK_SHAPE_HOLD_MS);
    expect(gesture.recognized).toBe(false);
    gesture.move(stroke, { x: 5, y: 0 }, { x: 5, y: 0 }, 1);
    vi.advanceTimersByTime(INK_SHAPE_HOLD_MS);
    expect(gesture.recognized).toBe(true);
  });

  it("preserves thick pen widths when converting strokes to shapes", () => {
    const preview = vi.fn();
    const gesture = new InkShapeGesture(preview);
    gesture.begin(
      { ...stroke, style: { ...stroke.style, width: 30 } },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      1,
    );
    vi.advanceTimersByTime(INK_SHAPE_HOLD_MS);
    expect((preview.mock.lastCall?.[0] as InkShapePreview | undefined)?.style.strokeWidth).toBe(
      30,
    );
  });
});
