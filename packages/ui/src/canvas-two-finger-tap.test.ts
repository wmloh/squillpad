import { describe, expect, it } from "vitest";

import { CanvasTwoFingerTap } from "./canvas-two-finger-tap";

function tap(gesture: CanvasTwoFingerTap, time: number, ids = [1, 2], x = 100) {
  const [first = 1, second = 2] = ids;
  gesture.down(first, { x, y: 100 }, time);
  const joined = gesture.down(second, { x: x + 80, y: 100 }, time + 20);
  gesture.up(first, time + 90);
  return { joined: joined?.pointerId, center: gesture.up(second, time + 100) };
}

describe("two-finger double tap", () => {
  it("reports the second tap's center and the first finger of each joined tap", () => {
    const gesture = new CanvasTwoFingerTap();
    expect(tap(gesture, 0)).toEqual({ joined: 1, center: undefined });
    expect(tap(gesture, 250, [3, 4], 110)).toEqual({ joined: 3, center: { x: 150, y: 100 } });
    // A third tap starts a new sequence rather than undoing twice.
    expect(tap(gesture, 500, [5, 6]).center).toBeUndefined();
  });

  it("ignores pinches, pans, slow taps, late second fingers and single-finger taps", () => {
    const pinch = new CanvasTwoFingerTap();
    tap(pinch, 0);
    pinch.down(3, { x: 100, y: 100 }, 250);
    pinch.down(4, { x: 180, y: 100 }, 260);
    pinch.move(4, { x: 230, y: 100 });
    pinch.up(3, 300);
    expect(pinch.up(4, 310)).toBeUndefined();

    const slowGap = new CanvasTwoFingerTap();
    tap(slowGap, 0);
    expect(tap(slowGap, 450).center).toBeUndefined();

    const longHold = new CanvasTwoFingerTap();
    tap(longHold, 0);
    longHold.down(3, { x: 100, y: 100 }, 200);
    longHold.down(4, { x: 180, y: 100 }, 210);
    longHold.up(3, 600);
    expect(longHold.up(4, 610)).toBeUndefined();

    const lateFinger = new CanvasTwoFingerTap();
    lateFinger.down(1, { x: 100, y: 100 }, 0);
    expect(lateFinger.down(2, { x: 180, y: 100 }, 400)).toBeUndefined();

    const singleBetween = new CanvasTwoFingerTap();
    tap(singleBetween, 0);
    singleBetween.down(3, { x: 100, y: 100 }, 150);
    singleBetween.up(3, 180);
    expect(tap(singleBetween, 220).center).toBeUndefined();

    const threeFingers = new CanvasTwoFingerTap();
    tap(threeFingers, 0);
    threeFingers.down(3, { x: 100, y: 100 }, 200);
    threeFingers.down(4, { x: 150, y: 100 }, 210);
    threeFingers.down(5, { x: 200, y: 100 }, 220);
    for (const id of [3, 4]) threeFingers.up(id, 260);
    expect(threeFingers.up(5, 270)).toBeUndefined();
  });

  it("requires both taps near each other and drops a tap whose pointer is cancelled", () => {
    const apart = new CanvasTwoFingerTap();
    tap(apart, 0);
    expect(tap(apart, 250, [3, 4], 400).center).toBeUndefined();

    const cancelled = new CanvasTwoFingerTap();
    tap(cancelled, 0);
    cancelled.down(3, { x: 100, y: 100 }, 250);
    cancelled.down(4, { x: 180, y: 100 }, 260);
    cancelled.cancel(3);
    expect(cancelled.up(4, 300)).toBeUndefined();
  });

  it("stays possible only while two still fingers are within the tap window", () => {
    const gesture = new CanvasTwoFingerTap();
    gesture.down(1, { x: 100, y: 100 }, 0);
    expect(gesture.isTapPossible(10)).toBe(false);
    gesture.down(2, { x: 180, y: 100 }, 20);
    gesture.move(2, { x: 186, y: 103 });
    expect(gesture.isTapPossible(200)).toBe(true);
    expect(gesture.isTapPossible(301)).toBe(false);
    gesture.move(1, { x: 89, y: 100 });
    expect(gesture.isTapPossible(200)).toBe(false);
  });
});
