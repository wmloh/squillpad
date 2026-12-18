import type { Point } from "./canvas-camera";

/** The second finger must land this soon after the first for the touches to count as one tap. */
export const TWO_FINGER_TAP_JOIN_MS = 150;
/**
 * Both fingers must lift within this time from the first touch. Until then, or until a finger
 * passes the slop below, the canvas holds pinch navigation still.
 */
export const TWO_FINGER_TAP_MAX_MS = 300;
/** The second tap must start within this time after the first tap ends. */
export const TWO_FINGER_DOUBLE_TAP_GAP_MS = 300;
/** Any finger moving farther than this turns the touch into a pan or pinch. */
export const TWO_FINGER_TAP_SLOP_PX = 10;
/** The two taps' centers must be this close together. */
export const TWO_FINGER_DOUBLE_TAP_DISTANCE_PX = 60;

interface Finger {
  readonly start: Point;
}

interface Tap {
  readonly center: Point;
  readonly end: number;
}

/**
 * Recognizes two quick two-finger taps from touch pointer samples given in screen space.
 * It only reports; the canvas decides what to cancel and what to run.
 */
export class CanvasTwoFingerTap {
  private readonly fingers = new Map<number, Finger>();
  private starts: Point[] = [];
  private firstTime = 0;
  private spoiled = false;
  private previous: Tap | undefined;

  /** Returns the first finger and its start when a second finger joins quickly enough to tap. */
  down(id: number, point: Point, time: number): { pointerId: number; point: Point } | undefined {
    if (this.fingers.size === 0) {
      this.starts = [];
      this.firstTime = time;
      this.spoiled = false;
      if (this.previous !== undefined && time - this.previous.end > TWO_FINGER_DOUBLE_TAP_GAP_MS) {
        this.previous = undefined;
      }
    }
    this.fingers.set(id, { start: point });
    this.starts.push(point);
    if (this.starts.length > 2 || time - this.firstTime > TWO_FINGER_TAP_JOIN_MS) {
      this.spoil();
      return;
    }
    if (this.starts.length !== 2 || this.spoiled) return;
    for (const [pointerId, finger] of this.fingers) {
      if (pointerId !== id) return { pointerId, point: finger.start };
    }
    return;
  }

  move(id: number, point: Point): void {
    const finger = this.fingers.get(id);
    if (finger === undefined) return;
    if (Math.hypot(point.x - finger.start.x, point.y - finger.start.y) > TWO_FINGER_TAP_SLOP_PX) {
      this.spoil();
    }
  }

  /** Returns the center of the second tap when this lift completes a double tap. */
  up(id: number, time: number): Point | undefined {
    if (!this.fingers.delete(id) || this.fingers.size > 0) return;
    const [first, second] = this.starts;
    if (
      this.spoiled ||
      this.starts.length !== 2 ||
      first === undefined ||
      second === undefined ||
      time - this.firstTime > TWO_FINGER_TAP_MAX_MS
    ) {
      this.previous = undefined;
      return;
    }
    const center = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
    const previous = this.previous;
    if (
      previous !== undefined &&
      Math.hypot(center.x - previous.center.x, center.y - previous.center.y) <=
        TWO_FINGER_DOUBLE_TAP_DISTANCE_PX
    ) {
      this.previous = undefined;
      return center;
    }
    this.previous = { center, end: time };
    return;
  }

  /** Whether the two fingers now down can still become a tap, so navigation should hold still. */
  isTapPossible(time: number): boolean {
    return (
      this.fingers.size === 2 &&
      this.starts.length === 2 &&
      !this.spoiled &&
      time - this.firstTime <= TWO_FINGER_TAP_MAX_MS
    );
  }

  cancel(id: number): void {
    if (!this.fingers.has(id)) return;
    this.spoil();
    this.up(id, Number.POSITIVE_INFINITY);
  }

  reset(): void {
    this.fingers.clear();
    this.starts = [];
    this.spoiled = false;
    this.previous = undefined;
  }

  private spoil(): void {
    this.spoiled = true;
    this.previous = undefined;
  }
}
