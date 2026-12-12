import type { Point } from "./canvas-camera";

export interface LaserPointer {
  readonly active: boolean;
  readonly color: string;
  readonly id: string;
  readonly points: readonly Point[];
}

/** An image asset an undo or redo needs, with the bytes this browser retained, if any. */
export interface RestorableImageAsset {
  readonly asset: string;
  readonly blob?: Blob;
}
