import type { ReactNode } from "react";

import type { Camera, Point } from "./canvas-camera";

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

/** What a paper backdrop needs to place itself behind the canvas content. */
export interface CanvasPaperView {
  readonly camera: Camera;
  readonly viewport: { readonly width: number; readonly height: number };
}

/** Fixed content, such as a PDF, drawn behind a discrete page stack. */
export interface CanvasPaper {
  /** Theme of the canvas content, matching the paper instead of the application. */
  readonly theme: "light" | "dark";
  /** Slots of sheets that hold paper content and so cannot be removed. */
  readonly lockedSlots: ReadonlySet<string>;
  readonly render: (view: CanvasPaperView) => ReactNode;
}
