import type { Bounds, Camera, Point } from "./canvas-camera";

export interface MinimapSize {
  readonly width: number;
  readonly height: number;
}

/** The world rectangle a minimap shows, with the same aspect as the minimap itself. */
export interface MinimapLayout {
  readonly world: Bounds;
  /** Minimap pixels per world unit. */
  readonly scale: number;
}

/** Fraction of the larger fitted side kept clear around the content and viewport. */
const MINIMAP_PADDING = 0.06;

/**
 * Fits the union of the page content and the visible viewport into a minimap, centered and
 * padded, so the viewport rectangle always stays on the map.
 */
export function fitMinimap(
  content: Bounds | undefined,
  view: Bounds,
  size: MinimapSize,
): MinimapLayout {
  const minX = Math.min(view.x, content?.x ?? view.x);
  const minY = Math.min(view.y, content?.y ?? view.y);
  const maxX = Math.max(
    view.x + view.width,
    content === undefined ? -Infinity : content.x + content.width,
  );
  const maxY = Math.max(
    view.y + view.height,
    content === undefined ? -Infinity : content.y + content.height,
  );
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const padding = Math.max(width, height) * MINIMAP_PADDING;
  const mapWidth = Math.max(1, size.width);
  const mapHeight = Math.max(1, size.height);
  const scale = Math.min(mapWidth / (width + padding * 2), mapHeight / (height + padding * 2));
  const worldWidth = mapWidth / scale;
  const worldHeight = mapHeight / scale;
  return {
    world: {
      x: minX + width / 2 - worldWidth / 2,
      y: minY + height / 2 - worldHeight / 2,
      width: worldWidth,
      height: worldHeight,
    },
    scale,
  };
}

/** Converts a point in minimap pixels to world coordinates. */
export function minimapToWorld(point: Point, layout: MinimapLayout): Point {
  return {
    x: layout.world.x + point.x / layout.scale,
    y: layout.world.y + point.y / layout.scale,
  };
}

/** Pans the camera, keeping its zoom, so a world point sits at the viewport center. */
export function cameraCenteredOn(
  camera: Camera,
  point: Point,
  viewport: Readonly<{ width: number; height: number }>,
): Camera {
  return {
    ...camera,
    x: viewport.width / 2 - point.x * camera.zoom,
    y: viewport.height / 2 - point.y * camera.zoom,
  };
}

export function boundsContain(bounds: Bounds, point: Point): boolean {
  return (
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.height
  );
}
