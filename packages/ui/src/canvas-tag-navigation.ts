import type { SourceTagColor } from "@squillpad/core-model";
import { createContext, useContext } from "react";

import { clampZoom, type Camera, type Point } from "./canvas-camera";

/** Where a tag jump started, so Back can return there. */
export interface TagJumpOrigin {
  readonly pageId: string;
  readonly camera: Camera;
}

/** What a canvas shows when it reaches a page after a tag jump or Back. */
export type TagArrival = {
  /** Changes for every arrival, so repeating the same jump arrives again. */
  readonly key: number;
  readonly pageId: string;
  /** Travel smoothly when the page is already shown; otherwise the page opens there. */
  readonly animate: boolean;
} & (
  | {
      /** Centre this source tag and pulse it. */
      readonly elementId: string;
      /** The zoom to arrive at; the current zoom when omitted. */
      readonly zoom?: number;
    }
  | {
      /** Restore this camera, as Back does. */
      readonly camera: Camera;
    }
);

/** A new source tag's ID and optional header. */
export interface SourceTagDraft {
  readonly tagId: string;
  readonly header?: string;
  readonly color?: SourceTagColor;
}

/** Tag dialogs and navigation, provided by the application around its page canvas. */
export interface CanvasTagServices {
  /**
   * Follows a reference target written on `origin.pageId`; the app records `origin` for Back.
   * Without an origin, as from a To-Do task, the target must name its page and Back is not kept.
   */
  readonly follow: (target: string, origin?: TagJumpOrigin) => void;
  /**
   * Asks for a new source tag on a page, first giving the page an ID when it has none. Resolves
   * undefined when cancelled. Absent when tags cannot be created.
   */
  readonly createSourceTag?: (pageId: string) => Promise<SourceTagDraft | undefined>;
  /**
   * Asks for a source tag's new tag ID and header. A changed tag ID is applied by the host, which
   * also rewrites the references that reach the tag, and resolves undefined; so does cancelling.
   * When only the header or color changed, resolves the draft for the canvas to apply as an undoable edit.
   * Absent when tags cannot be edited.
   */
  readonly editSourceTag?: (
    pageId: string,
    tag: SourceTagDraft & { readonly elementId: string },
  ) => Promise<SourceTagDraft | undefined>;
  /** Asks for a reference target; resolves undefined when cancelled. */
  readonly createReference?: (pageId: string) => Promise<string | undefined>;
  /** Asks before deleting source tags that references still point at. */
  readonly confirmSourceTagRemoval?: (tagCount: number, referenceCount: number) => Promise<boolean>;
  /** The latest arrival for a canvas to show once, then report with `onArrivalShown`. */
  readonly arrival?: TagArrival;
  readonly onArrivalShown?: (key: number) => void;
  /** Shown as the Back pill while present. */
  readonly back?: { readonly title: string; readonly go: () => void };
}

export const CanvasTagContext = createContext<CanvasTagServices | undefined>(undefined);

export function useCanvasTags(): CanvasTagServices | undefined {
  return useContext(CanvasTagContext);
}

/** How long a source tag pulses after an arrival. */
export const TAG_ARRIVAL_PULSE_MS = 1600;

interface Viewport {
  readonly width: number;
  readonly height: number;
}

/** The camera that centres a world point at a zoom. */
export function cameraCentredAt(point: Point, zoom: number, viewport: Viewport): Camera {
  const value = clampZoom(zoom);
  return {
    x: viewport.width / 2 - point.x * value,
    y: viewport.height / 2 - point.y * value,
    zoom: value,
  };
}

/** The world point a camera shows at the viewport centre. */
export function cameraCentre(camera: Camera, viewport: Viewport): Point {
  return {
    x: (viewport.width / 2 - camera.x) / camera.zoom,
    y: (viewport.height / 2 - camera.y) / camera.zoom,
  };
}

/** A planned camera flight between two views. */
export interface TagTravel {
  readonly durationMs: number;
  /** The camera at `progress` from 0 (start) to 1 (end). */
  readonly at: (progress: number) => Camera;
}

const TRAVEL_MIN_MS = 360;
const TRAVEL_MAX_MS = 950;

/**
 * Plans smooth travel from one camera to another. The centre moves along a straight line with
 * easing; when the destination lies beyond the viewport, the zoom dips mid-flight so both ends
 * fit on screen, then settles on the destination zoom.
 */
export function planTagTravel(from: Camera, to: Camera, viewport: Viewport): TagTravel {
  const start = cameraCentre(from, viewport);
  const end = cameraCentre(to, viewport);
  const distance = Math.hypot(end.x - start.x, end.y - start.y);
  const span = Math.max(1, Math.min(viewport.width, viewport.height));
  // Zoom that shows both centres with some margin; below the start zoom only for long trips.
  const fitZoom = (span * 0.7) / Math.max(1, distance);
  const midZoom = clampZoom(Math.min(from.zoom, to.zoom, fitZoom));
  const dips = midZoom < Math.min(from.zoom, to.zoom) - 1e-6;
  const screenDistance = distance * Math.min(from.zoom, to.zoom);
  const durationMs = Math.round(
    Math.min(
      TRAVEL_MAX_MS,
      Math.max(TRAVEL_MIN_MS, TRAVEL_MIN_MS + (screenDistance / span) * 140 + (dips ? 240 : 0)),
    ),
  );
  const logFrom = Math.log(from.zoom);
  const logTo = Math.log(to.zoom);
  const logMid = Math.log(midZoom);
  return {
    durationMs,
    at(progress) {
      const t = Math.min(1, Math.max(0, progress));
      if (t >= 1) return to;
      const eased = easeInOutCubic(t);
      let logZoom = logFrom + (logTo - logFrom) * eased;
      if (dips) {
        // A smooth dip that is deepest at the midpoint and absent at both ends.
        const straight = logFrom + (logTo - logFrom) * 0.5;
        logZoom += (logMid - straight) * Math.sin(Math.PI * t);
      }
      const zoom = Math.exp(logZoom);
      const centre = {
        x: start.x + (end.x - start.x) * eased,
        y: start.y + (end.y - start.y) * eased,
      };
      return cameraCentredAt(centre, zoom, viewport);
    },
  };
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}
