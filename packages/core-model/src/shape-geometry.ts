import {
  canonicalCoordinate,
  type CanonicalPoint,
  type ShapeCanvasRecord,
  type ShapeGeometry,
  type TableGeometry,
  type TriangleGeometry,
} from "./canonical-format.js";

/** A world-space point used by shape geometry helpers. */
export interface ShapePoint {
  readonly x: number;
  readonly y: number;
}

/** An axis-aligned world-space rectangle. */
export interface ShapeBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Shape records whose geometry is a rotatable width-by-height box. */
export type BoxShapeRecord = ShapeCanvasRecord & {
  readonly geometry: { readonly kind: "rectangle" | "ellipse" };
};

/** Shape records whose geometry is a table grid. */
export type TableShapeRecord = ShapeCanvasRecord & { readonly geometry: TableGeometry };

/** The stroke centerlines and fill regions of a table in absolute world coordinates. */
export interface TableLayout {
  /** The shared outer border when the gap is zero. */
  readonly frame?: ShapeBounds;
  /** Inner row and column dividers when the gap is zero. */
  readonly dividers: readonly (readonly [ShapePoint, ShapePoint])[];
  /** Separate cell borders when the gap is positive. */
  readonly cells: readonly ShapeBounds[];
  /** The corner radius applied to each separate cell, already fitted to the cell size. */
  readonly cornerRadius: number;
}

const ELLIPSE_OUTLINE_SEGMENTS = 64;
const TABLE_CORNER_SEGMENTS = 6;

/** Returns canonical clockwise degrees in (-180, 180], or undefined for no rotation. */
export function normalizeShapeRotation(degrees: number): number | undefined {
  if (!Number.isFinite(degrees)) return undefined;
  let normalized = canonicalCoordinate(degrees % 360);
  if (normalized <= -180) normalized = canonicalCoordinate(normalized + 360);
  if (normalized > 180) normalized = canonicalCoordinate(normalized - 360);
  return normalized === 0 ? undefined : normalized;
}

/** Reads a geometry's rotation in degrees, treating an omitted value as zero. */
export function shapeRotation(geometry: ShapeGeometry): number {
  return geometry.kind === "rectangle" || geometry.kind === "ellipse"
    ? (geometry.rotation ?? 0)
    : 0;
}

/** Rotates a point clockwise on screen (y down) around a center. */
export function rotatePoint(point: ShapePoint, center: ShapePoint, degrees: number): ShapePoint {
  if (degrees === 0) return point;
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return { x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos };
}

export function isTableShape(element: ShapeCanvasRecord): element is TableShapeRecord {
  return element.geometry.kind === "table";
}

/** Smallest table width and height that keep every cell wider than its border. */
export function tableMinimumSize(
  geometry: Pick<TableGeometry, "rows" | "columns" | "gap">,
  strokeWidth: number,
): { readonly width: number; readonly height: number } {
  const cell = strokeWidth + 4;
  return {
    width: geometry.columns * cell + geometry.gap * (geometry.columns - 1),
    height: geometry.rows * cell + geometry.gap * (geometry.rows - 1),
  };
}

/**
 * Lays out a table's border centerlines. Borders sit half a stroke inside the table box so the
 * drawn table matches its bounds, as rectangles do.
 */
export function tableLayout(element: TableShapeRecord): TableLayout {
  const { geometry, position, style } = element;
  const [left, top] = position;
  const half = style.strokeWidth / 2;
  if (geometry.gap <= 0) {
    const frame = {
      x: left + half,
      y: top + half,
      width: Math.max(0, geometry.width - style.strokeWidth),
      height: Math.max(0, geometry.height - style.strokeWidth),
    };
    const dividers: (readonly [ShapePoint, ShapePoint])[] = [];
    for (let column = 1; column < geometry.columns; column += 1) {
      const x = frame.x + (frame.width * column) / geometry.columns;
      dividers.push([
        { x, y: frame.y },
        { x, y: frame.y + frame.height },
      ]);
    }
    for (let row = 1; row < geometry.rows; row += 1) {
      const y = frame.y + (frame.height * row) / geometry.rows;
      dividers.push([
        { x: frame.x, y },
        { x: frame.x + frame.width, y },
      ]);
    }
    return { frame, dividers, cells: [], cornerRadius: 0 };
  }
  const cellWidth = Math.max(
    0,
    (geometry.width - geometry.gap * (geometry.columns - 1)) / geometry.columns,
  );
  const cellHeight = Math.max(
    0,
    (geometry.height - geometry.gap * (geometry.rows - 1)) / geometry.rows,
  );
  const insetX = Math.min(half, cellWidth / 2);
  const insetY = Math.min(half, cellHeight / 2);
  const cells: ShapeBounds[] = [];
  for (let row = 0; row < geometry.rows; row += 1) {
    for (let column = 0; column < geometry.columns; column += 1) {
      cells.push({
        x: left + column * (cellWidth + geometry.gap) + insetX,
        y: top + row * (cellHeight + geometry.gap) + insetY,
        width: cellWidth - 2 * insetX,
        height: cellHeight - 2 * insetY,
      });
    }
  }
  const cornerRadius = Math.max(
    0,
    Math.min(
      geometry.cornerRadius ?? 0,
      (cellWidth - 2 * insetX) / 2,
      (cellHeight - 2 * insetY) / 2,
    ),
  );
  return { dividers: [], cells, cornerRadius };
}

/**
 * Returns a table's border centerlines as polylines: closed loops for the frame or cells, with
 * rounded corners sampled, and two-point segments for dividers.
 */
export function tableStrokePaths(element: TableShapeRecord): readonly (readonly ShapePoint[])[] {
  const layout = tableLayout(element);
  const loops = (layout.frame === undefined ? layout.cells : [layout.frame]).map((box) =>
    roundedBoxPath(box, layout.cornerRadius),
  );
  return [...loops, ...layout.dividers];
}

function roundedBoxPath(box: ShapeBounds, radius: number): readonly ShapePoint[] {
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  if (radius <= 0) {
    return [
      { x: box.x, y: box.y },
      { x: right, y: box.y },
      { x: right, y: bottom },
      { x: box.x, y: bottom },
      { x: box.x, y: box.y },
    ];
  }
  const corners = [
    { x: right - radius, y: box.y + radius, start: -Math.PI / 2 },
    { x: right - radius, y: bottom - radius, start: 0 },
    { x: box.x + radius, y: bottom - radius, start: Math.PI / 2 },
    { x: box.x + radius, y: box.y + radius, start: Math.PI },
  ];
  const points: ShapePoint[] = [];
  for (const corner of corners) {
    for (let step = 0; step <= TABLE_CORNER_SEGMENTS; step += 1) {
      const angle = corner.start + (step / TABLE_CORNER_SEGMENTS) * (Math.PI / 2);
      points.push({
        x: corner.x + radius * Math.cos(angle),
        y: corner.y + radius * Math.sin(angle),
      });
    }
  }
  points.push(points[0] as ShapePoint);
  return points;
}

/** Resizes a table to a new box, keeping its gap, stroke width and corner radius fixed. */
export function resizeTableShape(element: TableShapeRecord, bounds: ShapeBounds): TableShapeRecord {
  const minimum = tableMinimumSize(element.geometry, element.style.strokeWidth);
  return {
    ...element,
    position: [canonicalCoordinate(bounds.x), canonicalCoordinate(bounds.y)],
    geometry: {
      ...element.geometry,
      width: canonicalCoordinate(Math.max(minimum.width, bounds.width)),
      height: canonicalCoordinate(Math.max(minimum.height, bounds.height)),
    },
  };
}

export function isBoxShape(element: ShapeCanvasRecord): element is BoxShapeRecord {
  return element.geometry.kind === "rectangle" || element.geometry.kind === "ellipse";
}

/** Returns the center of a box shape's unrotated frame. */
export function boxShapeCenter(element: BoxShapeRecord): ShapePoint {
  const geometry = element.geometry as { width: number; height: number };
  return {
    x: element.position[0] + geometry.width / 2,
    y: element.position[1] + geometry.height / 2,
  };
}

/** Returns absolute triangle vertices. */
export function triangleVertices(
  element: ShapeCanvasRecord & { readonly geometry: TriangleGeometry },
): readonly [ShapePoint, ShapePoint, ShapePoint] {
  const [a, b, c] = element.geometry.vertices.map((vertex) => ({
    x: element.position[0] + vertex[0],
    y: element.position[1] + vertex[1],
  })) as [ShapePoint, ShapePoint, ShapePoint];
  return [a, b, c];
}

/**
 * Returns a shape's absolute outline: two endpoints for lines and arrows, otherwise a polygon
 * without its closing point. `inset` shrinks box shapes toward their stroke centerline.
 */
export function shapeOutline(element: ShapeCanvasRecord, inset = 0): readonly ShapePoint[] {
  const { geometry, position } = element;
  if (geometry.kind === "line" || geometry.kind === "arrow") {
    return [
      { x: position[0] + geometry.start[0], y: position[1] + geometry.start[1] },
      { x: position[0] + geometry.end[0], y: position[1] + geometry.end[1] },
    ];
  }
  if (geometry.kind === "triangle") return triangleVertices({ ...element, geometry });
  if (geometry.kind === "table") {
    const left = position[0] + Math.min(inset, geometry.width / 2);
    const top = position[1] + Math.min(inset, geometry.height / 2);
    const right = position[0] + geometry.width - Math.min(inset, geometry.width / 2);
    const bottom = position[1] + geometry.height - Math.min(inset, geometry.height / 2);
    return [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom },
    ];
  }
  const center = { x: position[0] + geometry.width / 2, y: position[1] + geometry.height / 2 };
  const halfWidth = Math.max(0, geometry.width / 2 - inset);
  const halfHeight = Math.max(0, geometry.height / 2 - inset);
  const rotation = geometry.rotation ?? 0;
  const local =
    geometry.kind === "rectangle"
      ? [
          { x: -halfWidth, y: -halfHeight },
          { x: halfWidth, y: -halfHeight },
          { x: halfWidth, y: halfHeight },
          { x: -halfWidth, y: halfHeight },
        ]
      : Array.from({ length: ELLIPSE_OUTLINE_SEGMENTS }, (_, index) => {
          const angle = (index / ELLIPSE_OUTLINE_SEGMENTS) * Math.PI * 2;
          return { x: halfWidth * Math.cos(angle), y: halfHeight * Math.sin(angle) };
        });
  return local.map((point) =>
    rotatePoint({ x: center.x + point.x, y: center.y + point.y }, center, rotation),
  );
}

/** Returns axis-aligned world bounds that contain a shape and its stroke. */
export function shapeBounds(element: ShapeCanvasRecord): ShapeBounds {
  const { geometry, position } = element;
  if (geometry.kind === "table") {
    return { x: position[0], y: position[1], width: geometry.width, height: geometry.height };
  }
  if (geometry.kind === "rectangle" || geometry.kind === "ellipse") {
    const rotation = geometry.rotation ?? 0;
    if (rotation === 0) {
      return { x: position[0], y: position[1], width: geometry.width, height: geometry.height };
    }
    const angle = (rotation * Math.PI) / 180;
    const cos = Math.abs(Math.cos(angle));
    const sin = Math.abs(Math.sin(angle));
    const a = geometry.width / 2;
    const b = geometry.height / 2;
    const halfWidth =
      geometry.kind === "rectangle" ? a * cos + b * sin : Math.hypot(a * cos, b * sin);
    const halfHeight =
      geometry.kind === "rectangle" ? a * sin + b * cos : Math.hypot(a * sin, b * cos);
    const center = { x: position[0] + a, y: position[1] + b };
    return {
      x: center.x - halfWidth,
      y: center.y - halfHeight,
      width: halfWidth * 2,
      height: halfHeight * 2,
    };
  }
  const padding = element.style.strokeWidth / 2;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of shapeOutline(element)) {
    minX = Math.min(minX, point.x - padding);
    minY = Math.min(minY, point.y - padding);
    maxX = Math.max(maxX, point.x + padding);
    maxY = Math.max(maxY, point.y + padding);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Builds canonical triangle position and geometry from absolute vertices. */
export function triangleFromVertices(vertices: readonly ShapePoint[]): {
  readonly position: CanonicalPoint;
  readonly geometry: TriangleGeometry;
} {
  const left = canonicalCoordinate(Math.min(...vertices.map((vertex) => vertex.x)));
  const top = canonicalCoordinate(Math.min(...vertices.map((vertex) => vertex.y)));
  const relative = vertices
    .slice(0, 3)
    .map(
      (vertex) =>
        [canonicalCoordinate(vertex.x - left), canonicalCoordinate(vertex.y - top)] as const,
    ) as unknown as TriangleGeometry["vertices"];
  return { position: [left, top], geometry: { kind: "triangle", vertices: relative } };
}

/** Builds a canonical box shape from its center, size and rotation. */
export function boxShapeFromCenter(
  element: BoxShapeRecord,
  center: ShapePoint,
  width: number,
  height: number,
  rotation: number,
): ShapeCanvasRecord {
  const canonicalWidth = canonicalCoordinate(Math.max(0.001, width));
  const canonicalHeight = canonicalCoordinate(Math.max(0.001, height));
  const normalized = normalizeShapeRotation(rotation);
  return {
    ...element,
    position: [
      canonicalCoordinate(center.x - canonicalWidth / 2),
      canonicalCoordinate(center.y - canonicalHeight / 2),
    ],
    geometry: {
      kind: element.geometry.kind,
      width: canonicalWidth,
      height: canonicalHeight,
      ...(normalized === undefined ? {} : { rotation: normalized }),
    },
  };
}

/**
 * Rotates a shape by a clockwise delta in degrees. Box shapes keep their center and store the
 * angle; point-based shapes rotate their points around the center of their bounds.
 */
export function rotateShape(element: ShapeCanvasRecord, degrees: number): ShapeCanvasRecord {
  // Tables stay page-aligned so their rows and columns keep reading horizontally.
  if (!Number.isFinite(degrees) || degrees === 0 || isTableShape(element)) return element;
  if (isBoxShape(element)) {
    const geometry = element.geometry as { width: number; height: number };
    return boxShapeFromCenter(
      element,
      boxShapeCenter(element),
      geometry.width,
      geometry.height,
      shapeRotation(element.geometry) + degrees,
    );
  }
  const bounds = shapeBounds(element);
  const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  const rotated = shapeOutline(element).map((point) => rotatePoint(point, center, degrees));
  const kind = element.geometry.kind;
  if (kind === "triangle") return { ...element, ...triangleFromVertices(rotated) };
  if (kind !== "line" && kind !== "arrow") return element;
  const start = rotated[0] as ShapePoint;
  const end = rotated[1] as ShapePoint;
  const left = canonicalCoordinate(Math.min(start.x, end.x));
  const top = canonicalCoordinate(Math.min(start.y, end.y));
  return {
    ...element,
    position: [left, top],
    geometry: {
      kind,
      start: [canonicalCoordinate(start.x - left), canonicalCoordinate(start.y - top)],
      end: [canonicalCoordinate(end.x - left), canonicalCoordinate(end.y - top)],
    },
  };
}

/**
 * Resizes a box shape to a rectangle given in its own unrotated frame, where (0, 0) is the
 * current frame's top-left corner. The world position follows the frame's rotation so that
 * the edge or corner opposite the dragged handle stays still.
 */
export function resizeBoxShapeInFrame(
  element: BoxShapeRecord,
  frame: ShapeBounds,
): ShapeCanvasRecord {
  const geometry = element.geometry as { width: number; height: number };
  const center = boxShapeCenter(element);
  const rotation = shapeRotation(element.geometry);
  const localCenter = {
    x: center.x + frame.x + frame.width / 2 - geometry.width / 2,
    y: center.y + frame.y + frame.height / 2 - geometry.height / 2,
  };
  return boxShapeFromCenter(
    element,
    rotatePoint(localCenter, center, rotation),
    frame.width,
    frame.height,
    rotation,
  );
}

/** Moves one triangle vertex to an absolute world point. */
export function moveTriangleVertex(
  element: ShapeCanvasRecord,
  index: number,
  point: ShapePoint,
): ShapeCanvasRecord {
  const geometry = element.geometry;
  if (geometry.kind !== "triangle" || index < 0 || index > 2) return element;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return element;
  const vertices = [...triangleVertices({ ...element, geometry })];
  vertices[index] = point;
  return { ...element, ...triangleFromVertices(vertices) };
}
