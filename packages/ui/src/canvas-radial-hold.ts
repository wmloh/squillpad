import type { Point } from "./canvas-camera";

export const RADIAL_LONG_PRESS_MS = 500;
export const RADIAL_HOLD_CANCEL_DISTANCE_SCREEN_PX = 8;

interface Hold {
  readonly pointerId: number;
  readonly point: Point;
}

export class CanvasRadialHold {
  private pending: (Hold & { readonly timer: number }) | undefined;

  start(pointerId: number, point: Point, onHold: (hold: Hold) => void): void {
    this.cancel();
    const timer = window.setTimeout(() => {
      const pending = this.pending;
      if (pending?.timer !== timer) return;
      this.pending = undefined;
      onHold(pending);
    }, RADIAL_LONG_PRESS_MS);
    this.pending = { pointerId, point, timer };
  }

  cancel(pointerId?: number): void {
    const pending = this.pending;
    if (pending === undefined || (pointerId !== undefined && pending.pointerId !== pointerId)) {
      return;
    }
    window.clearTimeout(pending.timer);
    this.pending = undefined;
  }

  interrupt(pointerId: number): void {
    if (this.pending?.pointerId !== pointerId) this.cancel();
  }

  move(pointerId: number, point: Point): void {
    const pending = this.pending;
    if (pending?.pointerId !== pointerId) return;
    const distance = Math.hypot(point.x - pending.point.x, point.y - pending.point.y);
    if (distance > RADIAL_HOLD_CANCEL_DISTANCE_SCREEN_PX) this.cancel(pointerId);
  }
}
