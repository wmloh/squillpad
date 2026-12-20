import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { elementBounds, type CanvasElement } from "@squillpad/core-model";

import { viewportWorldBounds, type Bounds, type Camera, type Point } from "./canvas-camera";
import {
  boundsContain,
  fitMinimap,
  minimapToWorld,
  type MinimapLayout,
  type MinimapSize,
} from "./canvas-minimap";

type MinimapPhase = "closed" | "opening" | "open" | "closing";

/** Drawing size in CSS pixels; the stylesheet keeps the rendered box at this aspect. */
const MINIMAP_SIZE: MinimapSize = { width: 240, height: 160 };
/** Upper bound on how often content and fitting follow camera or page changes. */
export const MINIMAP_UPDATE_INTERVAL_MS = 100;

export interface CanvasMinimapProps {
  readonly open: boolean;
  readonly elements: readonly CanvasElement[];
  readonly camera: Camera;
  readonly viewportSize: Readonly<{ width: number; height: number }>;
  /** The page area a bounded canvas maps, in place of the content extent. */
  readonly pageBounds?: Bounds | undefined;
  /** Pans the canvas so the world point is centered, keeping the zoom. */
  readonly onCenter: (point: Point) => void;
}

interface MinimapSnapshot {
  readonly elements: readonly CanvasElement[];
  readonly camera: Camera;
  readonly viewportSize: Readonly<{ width: number; height: number }>;
}

interface MinimapDrag {
  readonly pointerId: number;
  readonly layout: MinimapLayout;
  /** Keeps the grabbed spot of the viewport rectangle under the pointer. */
  readonly offset: Point;
}

/**
 * A fullscreen navigation map in the bottom corner on the control side. It draws simplified element bounds and
 * the visible viewport; clicking centers the camera there and dragging pans continuously.
 */
export function CanvasMinimap({
  open,
  elements,
  camera,
  viewportSize,
  pageBounds,
  onCenter,
}: CanvasMinimapProps) {
  const [phase, setPhase] = useState<MinimapPhase>(open ? "opening" : "closed");
  const visible = phase !== "closed";
  const snapshot = useThrottledSnapshot({ elements, camera, viewportSize }, visible);
  const [dragLayout, setDragLayout] = useState<MinimapLayout | undefined>(undefined);
  const dragRef = useRef<MinimapDrag | undefined>(undefined);
  const svgRef = useRef<SVGSVGElement>(null);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;

  useEffect(() => {
    setPhase((current) =>
      open
        ? current === "open"
          ? "open"
          : "opening"
        : current === "closed"
          ? "closed"
          : "closing",
    );
  }, [open]);

  const rects = useMemo(
    () =>
      snapshot.elements.map((element) => ({
        id: element.id,
        kind: element.kind,
        bounds: elementBounds(element),
      })),
    [snapshot.elements],
  );
  const contentBounds = useMemo(
    () => pageBounds ?? unionBounds(rects.map((rect) => rect.bounds)),
    [pageBounds, rects],
  );
  const fittedLayout = useMemo(
    () =>
      fitMinimap(
        contentBounds,
        viewportWorldBounds(snapshot.camera, snapshot.viewportSize),
        MINIMAP_SIZE,
      ),
    [contentBounds, snapshot.camera, snapshot.viewportSize],
  );
  // A drag keeps the fit it started with so the map does not rescale under the pointer.
  const layout = dragLayout ?? fittedLayout;
  const view = viewportWorldBounds(camera, viewportSize);

  if (!visible) return null;

  const worldAt = (event: PointerEvent, mapLayout: MinimapLayout): Point | undefined => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (rect === undefined || rect.width <= 0 || rect.height <= 0) return undefined;
    return minimapToWorld(
      {
        x: ((event.clientX - rect.left) * MINIMAP_SIZE.width) / rect.width,
        y: ((event.clientY - rect.top) * MINIMAP_SIZE.height) / rect.height,
      },
      mapLayout,
    );
  };
  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = undefined;
    setDragLayout(undefined);
  };

  return (
    <div
      className={`canvas-minimap is-${phase}${dragLayout === undefined ? "" : " is-dragging"}`}
      role="group"
      aria-label="Canvas minimap"
      aria-description="Click to center the view there, or drag the highlighted view. Arrow keys pan."
      title="Click to center the view, or drag the highlighted view"
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0 || phase === "closing") return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.focus({ preventScroll: true });
        const point = worldAt(event, layout);
        if (point === undefined) return;
        const current = viewportWorldBounds(cameraRef.current, viewportSize);
        const center = { x: current.x + current.width / 2, y: current.y + current.height / 2 };
        const offset = boundsContain(current, point)
          ? { x: center.x - point.x, y: center.y - point.y }
          : { x: 0, y: 0 };
        dragRef.current = { pointerId: event.pointerId, layout, offset };
        setDragLayout(layout);
        event.currentTarget.setPointerCapture(event.pointerId);
        if (offset.x === 0 && offset.y === 0) onCenter(point);
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (drag?.pointerId !== event.pointerId) return;
        event.stopPropagation();
        const point = worldAt(event, drag.layout);
        if (point !== undefined) {
          onCenter({ x: point.x + drag.offset.x, y: point.y + drag.offset.y });
        }
      }}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.animationName === "canvas-minimap-in") {
          setPhase((current) => (current === "opening" ? "open" : current));
        } else if (event.animationName === "canvas-minimap-out") {
          setPhase((current) => (current === "closing" ? "closed" : current));
        }
      }}
    >
      <svg
        ref={svgRef}
        className="canvas-minimap__map"
        viewBox={`${layout.world.x} ${layout.world.y} ${layout.world.width} ${layout.world.height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {pageBounds !== undefined && (
          <rect
            className="canvas-minimap__page"
            x={pageBounds.x}
            y={pageBounds.y}
            width={pageBounds.width}
            height={pageBounds.height}
            vectorEffect="non-scaling-stroke"
          />
        )}
        <MinimapElements rects={rects} />
        <rect
          className="canvas-minimap__viewport"
          x={view.x}
          y={view.y}
          width={view.width}
          height={view.height}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}

const MinimapElements = memo(function MinimapElements({
  rects,
}: {
  readonly rects: readonly {
    readonly id: string;
    readonly kind: string;
    readonly bounds: Bounds;
  }[];
}) {
  return (
    <g className="canvas-minimap__elements">
      {rects.map(({ id, kind, bounds }) => (
        <rect
          key={id}
          className={`canvas-minimap__element is-${kind}`}
          x={bounds.x}
          y={bounds.y}
          width={Math.max(bounds.width, 0)}
          height={Math.max(bounds.height, 0)}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </g>
  );
});

/** Follows the latest value at most once per interval, always delivering the trailing value. */
function useThrottledSnapshot(latest: MinimapSnapshot, active: boolean): MinimapSnapshot {
  const [snapshot, setSnapshot] = useState(latest);
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const lastUpdateRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { elements, camera, viewportSize } = latest;

  useEffect(() => {
    if (!active) return;
    if (timerRef.current !== undefined) return;
    const wait = lastUpdateRef.current + MINIMAP_UPDATE_INTERVAL_MS - performance.now();
    const deliver = () => {
      timerRef.current = undefined;
      lastUpdateRef.current = performance.now();
      setSnapshot(latestRef.current);
    };
    if (wait <= 0) deliver();
    else timerRef.current = setTimeout(deliver, wait);
  }, [active, elements, camera, viewportSize]);

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
      timerRef.current = undefined;
    },
    [],
  );
  return snapshot;
}

function unionBounds(bounds: readonly Bounds[]): Bounds | undefined {
  if (bounds.length === 0) return undefined;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const value of bounds) {
    minX = Math.min(minX, value.x);
    minY = Math.min(minY, value.y);
    maxX = Math.max(maxX, value.x + value.width);
    maxY = Math.max(maxY, value.y + value.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
