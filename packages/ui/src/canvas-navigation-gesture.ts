import { panCamera, zoomCameraAt, type Camera, type Point } from "./canvas-camera";

interface PointerSample {
  readonly point: Point;
  readonly type: string;
}

/** Owns tracked navigation pointers. The surface supplies positions and applies camera changes. */
export class CanvasNavigationGesture {
  private readonly pointers = new Map<number, PointerSample>();
  private pinch: { camera: Camera; center: Point; distance: number } | undefined;
  private drag: { id: number; point: Point } | undefined;

  track(id: number, point: Point, type: string): void {
    this.pointers.set(id, { point, type });
  }

  has(id: number): boolean {
    return this.pointers.has(id);
  }

  forget(id: number): void {
    this.pointers.delete(id);
  }

  startPinch(camera: Camera): boolean {
    const touch = this.touchGeometry();
    if (touch === undefined) return false;
    this.pinch = { camera, ...touch };
    this.drag = undefined;
    return true;
  }

  startPan(id: number, point: Point): void {
    this.drag = { id, point };
  }

  /**
   * Returns the camera for this sample. With `holdPinch`, a pinch keeps the camera still and
   * rebases on each sample, so it resumes from the last held position without a jump.
   */
  move(
    id: number,
    point: Point,
    type: string,
    camera: Camera,
    holdPinch = false,
  ): Camera | undefined {
    if (!this.pointers.has(id)) return;
    this.track(id, point, type);
    if (this.pinch !== undefined) {
      const touch = this.touchGeometry();
      if (touch !== undefined && holdPinch) {
        this.pinch = { camera, ...touch };
        return;
      }
      if (touch !== undefined) {
        const start = this.pinch;
        const zoomed = zoomCameraAt(
          start.camera,
          start.center,
          start.camera.zoom * (touch.distance / Math.max(1, start.distance)),
        );
        return panCamera(zoomed, {
          x: touch.center.x - start.center.x,
          y: touch.center.y - start.center.y,
        });
      }
    }
    if (this.drag?.id !== id) return;
    const previous = this.drag.point;
    this.startPan(id, point);
    return panCamera(camera, { x: point.x - previous.x, y: point.y - previous.y });
  }

  cancel(id: number): void {
    this.forget(id);
    if (this.drag?.id === id) this.drag = undefined;
    this.pinch = undefined;
  }

  end(id: number, resumeTouchPan: boolean): boolean {
    this.cancel(id);
    if (resumeTouchPan && this.pointers.size === 1) {
      for (const [remainingId, sample] of this.pointers) {
        if (sample.type === "touch") this.startPan(remainingId, sample.point);
      }
    }
    return this.pointers.size > 0;
  }

  reset(): void {
    this.pointers.clear();
    this.drag = undefined;
    this.pinch = undefined;
  }

  private touchGeometry() {
    const touch = [...this.pointers.values()].filter((sample) => sample.type === "touch");
    const [first, second] = touch;
    if (touch.length !== 2 || first === undefined || second === undefined) return;
    return {
      center: {
        x: (first.point.x + second.point.x) / 2,
        y: (first.point.y + second.point.y) / 2,
      },
      distance: Math.hypot(second.point.x - first.point.x, second.point.y - first.point.y),
    };
  }
}
