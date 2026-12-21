import {
  arrowFromPoints,
  arrowHeadAngle,
  canonicalCoordinate,
  elementBounds,
  isLockedElement,
  isNativeDiagramMember,
  isTableShape,
  pathMarkerOutlines,
  isPointShape,
  shapeOutline,
  tableLayout,
  tableMinimumSize,
  tableStrokePaths,
  type CanvasElement,
  type InkCanvasRecord,
  type InkPoint,
  type InkStyle,
  type ProfileDrawingTool,
  type ProfileEraserMode,
  type ProfileTablePreferences,
  type ShapeCanvasRecord,
  type TableGeometry,
  type TableShapeRecord,
  type ShapeGeometry,
  type ShapeStyle,
} from "@squillpad/core-model";

import type { Point } from "./canvas-camera";
import { clampInkWidth, clampShapeWidth } from "./drawing-limits";
import { createInkRecord, strokeOutline } from "./ink-engine";

export type ShapeTool = Extract<ProfileDrawingTool, "line" | "arrow" | "rectangle" | "ellipse">;
export type EraserMode = ProfileEraserMode;

/** Decides whether one primary pointer may begin a drawing-tool gesture. */
export function acceptsDrawingPointer(
  pointerType: string,
  button: number,
  isPrimary: boolean,
  penDrawsTouchNavigates: boolean,
): boolean {
  if (!isPrimary || (button !== 0 && !(pointerType === "pen" && button === 5))) return false;
  return pointerType !== "touch" || !penDrawsTouchNavigates;
}

/** Creates semantic shape geometry from a drag in world space. */
export function createShapeRecord(
  id: string,
  z: number,
  kind: ShapeTool,
  start: Point,
  end: Point,
  style: ShapeStyle,
  constrained = false,
): ShapeCanvasRecord {
  const adjusted = constrained ? constrainEnd(kind, start, end) : end;
  const left = Math.min(start.x, adjusted.x);
  const top = Math.min(start.y, adjusted.y);
  const width = Math.max(1, Math.abs(adjusted.x - start.x));
  const height = Math.max(1, Math.abs(adjusted.y - start.y));
  const position = [canonicalCoordinate(left), canonicalCoordinate(top)] as const;
  let geometry: ShapeGeometry;
  if (kind === "rectangle" || kind === "ellipse") {
    geometry = {
      kind,
      width: canonicalCoordinate(width),
      height: canonicalCoordinate(height),
    };
  } else {
    geometry = {
      kind,
      start: [canonicalCoordinate(start.x - left), canonicalCoordinate(start.y - top)],
      end: [canonicalCoordinate(adjusted.x - left), canonicalCoordinate(adjusted.y - top)],
    };
  }
  return {
    id,
    kind: "shape",
    position,
    z,
    geometry,
    style: { ...style, strokeWidth: clampShapeWidth(style.strokeWidth) },
  };
}

/**
 * Creates an arrow from its placed points. Without a bend point it is straight; with one it
 * curves through that point. Shift snaps the end to 45° steps, or a bend onto the perpendicular
 * bisector of start and end so the curve is symmetric.
 */
export function createCurvedArrowRecord(
  id: string,
  z: number,
  start: Point,
  end: Point,
  bend: Point | undefined,
  style: ShapeStyle,
  constrained = false,
): ShapeCanvasRecord {
  const via = bend === undefined ? undefined : constrained ? symmetricBend(start, end, bend) : bend;
  const finish = bend === undefined && constrained ? constrainEnd("arrow", start, end) : end;
  return {
    id,
    kind: "shape",
    z,
    ...arrowFromPoints("arrow", start, finish, via),
    style: { ...style, fillColor: null, strokeWidth: clampShapeWidth(style.strokeWidth) },
  };
}

/** Snaps the end of a curved arrow being placed to 45° steps from its start. */
export function constrainCurvedArrowEnd(start: Point, end: Point): Point {
  return constrainEnd("arrow", start, end);
}

function symmetricBend(start: Point, end: Point, bend: Point): Point {
  const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  if (length === 0) return bend;
  const normal = { x: -(end.y - start.y) / length, y: (end.x - start.x) / length };
  const offset = (bend.x - middle.x) * normal.x + (bend.y - middle.y) * normal.y;
  return { x: middle.x + normal.x * offset, y: middle.y + normal.y * offset };
}

/**
 * Creates a table from a drag in world space. Shift-constrained drags make square cells; the
 * table never shrinks below the size that keeps each cell wider than its border.
 */
export function createTableRecord(
  id: string,
  z: number,
  start: Point,
  end: Point,
  preferences: ProfileTablePreferences,
  squareCells = false,
): TableShapeRecord {
  const { rows, columns, gap } = preferences;
  const strokeWidth = clampShapeWidth(preferences.strokeWidth);
  const minimum = tableMinimumSize({ rows, columns, gap }, strokeWidth);
  let width = Math.abs(end.x - start.x);
  let height = Math.abs(end.y - start.y);
  if (squareCells) {
    const cell = Math.max(
      (width - gap * (columns - 1)) / columns,
      (height - gap * (rows - 1)) / rows,
    );
    width = cell * columns + gap * (columns - 1);
    height = cell * rows + gap * (rows - 1);
  }
  width = canonicalCoordinate(Math.max(minimum.width, width));
  height = canonicalCoordinate(Math.max(minimum.height, height));
  const left = end.x < start.x ? start.x - width : start.x;
  const top = end.y < start.y ? start.y - height : start.y;
  return {
    id,
    kind: "shape",
    position: [canonicalCoordinate(left), canonicalCoordinate(top)],
    z,
    geometry: tableGeometry({ width, height, rows, columns, gap }, preferences),
    style: {
      strokeColor: preferences.strokeColor,
      strokeWidth,
      fillColor: preferences.fillColor,
      opacity: preferences.opacity,
    },
  };
}

/** Updates the border and fill style of selected tables only. */
export function updateSelectedTableStyle(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
  patch: Partial<Pick<ShapeStyle, "strokeColor" | "strokeWidth" | "fillColor" | "opacity">>,
): readonly CanvasElement[] {
  return elements.map((element) => {
    if (element.kind !== "shape" || !ids.has(element.id) || !isTableShape(element)) {
      return element;
    }
    const style = {
      ...element.style,
      ...patch,
      ...(patch.strokeWidth === undefined
        ? {}
        : { strokeWidth: clampShapeWidth(patch.strokeWidth) }),
    };
    // A thicker border can need more room per cell than the table currently has.
    const minimum = tableMinimumSize(element.geometry, style.strokeWidth);
    return {
      ...element,
      style,
      geometry: {
        ...element.geometry,
        width: canonicalCoordinate(Math.max(minimum.width, element.geometry.width)),
        height: canonicalCoordinate(Math.max(minimum.height, element.geometry.height)),
      },
    };
  });
}

/** Grid settings that can be changed on an existing table. */
export type TableGeometryPatch = Partial<
  Pick<ProfileTablePreferences, "rows" | "columns" | "gap" | "border" | "cornerRadius">
>;

/**
 * Applies grid settings to selected tables. The table keeps its top-left corner and grows only
 * when the new grid needs more room than its current size.
 */
export function updateSelectedTableGeometry(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
  patch: TableGeometryPatch,
): readonly CanvasElement[] {
  return elements.map((element) => {
    if (element.kind !== "shape" || !ids.has(element.id) || !isTableShape(element)) {
      return element;
    }
    const current = element.geometry;
    const rows = patch.rows ?? current.rows;
    const columns = patch.columns ?? current.columns;
    const gap = canonicalCoordinate(Math.max(0, patch.gap ?? current.gap));
    const minimum = tableMinimumSize({ rows, columns, gap }, element.style.strokeWidth);
    const border = patch.border ?? (current.cornerRadius === undefined ? "sharp" : "rounded");
    const geometry = tableGeometry(
      {
        width: canonicalCoordinate(Math.max(minimum.width, current.width)),
        height: canonicalCoordinate(Math.max(minimum.height, current.height)),
        rows,
        columns,
        gap,
      },
      { border, cornerRadius: patch.cornerRadius ?? current.cornerRadius ?? 8 },
    );
    return { ...element, geometry };
  });
}

function tableGeometry(
  size: Omit<TableGeometry, "kind" | "cornerRadius">,
  corners: Pick<ProfileTablePreferences, "border" | "cornerRadius">,
): TableGeometry {
  const rounded = corners.border === "rounded" && size.gap > 0 && corners.cornerRadius > 0;
  return {
    kind: "table",
    ...size,
    ...(rounded ? { cornerRadius: canonicalCoordinate(corners.cornerRadius) } : {}),
  };
}

/** Updates only selected ink records while preserving all canonical point data. */
export function updateSelectedInkStyle(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
  patch: Partial<Pick<InkStyle, "color" | "width" | "opacity">>,
): readonly CanvasElement[] {
  return elements.map((element) =>
    element.kind === "ink" && ids.has(element.id)
      ? {
          ...element,
          style: {
            ...element.style,
            ...patch,
            ...(!("width" in patch) || patch.width === undefined
              ? {}
              : { width: clampInkWidth(patch.width, element.style.highlighter) }),
          },
        }
      : element,
  );
}

/** Updates only selected shape records while preserving their semantic geometry. */
export function updateSelectedShapeStyle(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
  patch: Partial<Pick<ShapeStyle, "strokeColor" | "strokeWidth" | "fillColor" | "opacity">>,
): readonly CanvasElement[] {
  return elements.map((element) => {
    // Tables have their own controls; see updateSelectedTableStyle.
    if (
      element.kind !== "shape" ||
      !ids.has(element.id) ||
      isTableShape(element) ||
      element.geometry.kind === "label"
    )
      return element;
    const applicablePatch = { ...patch };
    if (
      element.geometry.kind === "line" ||
      element.geometry.kind === "arrow" ||
      (element.geometry.kind === "path" && !element.geometry.closed)
    ) {
      delete applicablePatch.fillColor;
    }
    if (Object.keys(applicablePatch).length === 0) return element;
    return {
      ...element,
      style: {
        ...element.style,
        ...applicablePatch,
        ...(applicablePatch.strokeWidth === undefined
          ? {}
          : { strokeWidth: clampShapeWidth(applicablePatch.strokeWidth) }),
      },
    };
  });
}

/** Erases intersected drawing elements or emits surviving ink fragments. */
export function eraseElements(
  elements: readonly CanvasElement[],
  path: readonly Point[],
  radius: number,
  mode: EraserMode,
  recordedStrokeIds?: ReadonlySet<string>,
): readonly CanvasElement[] {
  if (path.length === 0) return elements;
  const pathBounds = paddedPointBounds(path, radius);
  const result: CanvasElement[] = [];
  const diagrams = elements.filter(isNativeDiagramMember);
  const erasedGroups = new Set(
    diagrams
      .filter(
        (element) =>
          !isLockedElement(element) &&
          boundsOverlap(elementBounds(element), pathBounds) &&
          shapeIntersectsPath(element, path, radius),
      )
      .map((element) => element.groupId),
  );
  for (const element of elements) {
    if (isNativeDiagramMember(element)) {
      if (!erasedGroups.has(element.groupId)) result.push(element);
      continue;
    }
    if (isLockedElement(element)) {
      result.push(element);
      continue;
    }
    if (element.kind === "shape") {
      // Tables are structure for handwriting; only explicit deletion removes them.
      if (isTableShape(element)) {
        result.push(element);
        continue;
      }
      if (
        !boundsOverlap(elementBounds(element), pathBounds) ||
        !shapeIntersectsPath(element, path, radius)
      ) {
        result.push(element);
      }
      continue;
    }
    if (element.kind !== "ink" || !boundsOverlap(elementBounds(element), pathBounds)) {
      result.push(element);
      continue;
    }
    const absolute = absoluteInkPoints(element);
    if (!strokeIntersectsPath(absolute, path, radius + element.style.width / 2)) {
      result.push(element);
      continue;
    }
    if (mode === "stroke") continue;
    const fragments = survivingFragments(absolute, path, radius + element.style.width / 2);
    const recordedId =
      element.inkReplaySourceId ?? (recordedStrokeIds?.has(element.id) ? element.id : undefined);
    fragments.forEach((points, index) => {
      result.push({
        ...element,
        ...createInkRecord(
          index === 0 ? element.id : deterministicFragmentId(element.id, points),
          diagrams.length ? element.z : result.length,
          points,
          element.style,
        ),
        ...(index !== 0 && recordedId !== undefined ? { inkReplaySourceId: recordedId } : {}),
      });
    });
  }
  return diagrams.length
    ? result
    : result.map((element, z) => (element.z === z ? element : { ...element, z }));
}

/** Keeps the historical API name while applying the general drawing eraser. */
export function eraseInk(
  elements: readonly CanvasElement[],
  path: readonly Point[],
  radius: number,
  mode: EraserMode,
): readonly CanvasElement[] {
  return eraseElements(elements, path, radius, mode);
}

/** Tests strokes and shape outlines, leaving their empty interiors available to selection. */
export function elementContainsSelectionPoint(
  element: CanvasElement,
  point: Point,
  tolerance = 0,
): boolean {
  if (element.kind === "ink") {
    const outline = selectionInkOutline(element);
    return pointInPolygon(point, outline) || pointNearPath(point, closePath(outline), tolerance);
  }
  if (element.kind === "shape" && isTableShape(element)) {
    const radius = tolerance + element.style.strokeWidth / 2;
    return (
      tableStrokePaths(element).some((path) => pointNearPath(point, path, radius)) ||
      (element.style.fillColor !== null &&
        tableFillRegions(element).some((region) => pointInPolygon(point, region)))
    );
  }
  if (element.kind === "shape") {
    if (element.geometry.kind === "label") return pointInPolygon(point, shapeOutline(element));
    const paths = selectionShapePaths(element);
    return (
      (isPointShape(element) &&
        element.style.fillColor !== null &&
        shapeContainsPoint(element, point)) ||
      paths.some((path, index) =>
        index > 0
          ? pointInPolygon(point, path) || pointNearPath(point, path, tolerance)
          : pointNearPath(point, path, tolerance + element.style.strokeWidth / 2),
      )
    );
  }
  const bounds = elementBounds(element);
  return (
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.height
  );
}

/** Selects elements whose strokes or outlines are enclosed by or cross a lasso polygon. */
export function lassoSelectElements(
  elements: readonly CanvasElement[],
  polygon: readonly Point[],
): ReadonlySet<string> {
  if (polygon.length < 3) return new Set();
  const bounds = paddedPointBounds(polygon, 0);
  const selected = elements
    .filter((element) => {
      const candidate = elementBounds(element);
      const padding =
        element.kind === "shape" && element.geometry.kind === "arrow"
          ? 5 * element.style.strokeWidth
          : 0;
      return boundsOverlap(
        {
          x: candidate.x - padding,
          y: candidate.y - padding,
          width: candidate.width + 2 * padding,
          height: candidate.height + 2 * padding,
        },
        bounds,
      );
    })
    .filter((element) => elementTouchesPolygon(element, polygon));
  const hasOtherElement = selected.length > 1;
  return new Set(
    selected
      .filter((element) => !hasOtherElement || !isTextBoxGroupBlock(element))
      .map((element) => element.id),
  );
}

/**
 * Inserts or removes space along a drag from `origin` by `vector`, with cuts perpendicular to the
 * drag. Inserting moves every object with any part past the cut through `origin` by `vector`.
 * Removing collapses the swept band: every object with any part past the cut through the drag end
 * moves back by `vector`.
 */
export function insertSpace(
  elements: readonly CanvasElement[],
  origin: Point,
  vector: Point,
  remove = false,
): readonly CanvasElement[] {
  const length = Math.hypot(vector.x, vector.y);
  if (!Number.isFinite(length) || length === 0) return elements;
  const offsetX = canonicalCoordinate(remove ? -vector.x : vector.x);
  const offsetY = canonicalCoordinate(remove ? -vector.y : vector.y);
  if (offsetX === 0 && offsetY === 0) return elements;
  const normalX = vector.x / length;
  const normalY = vector.y / length;
  const cut = remove ? { x: origin.x + vector.x, y: origin.y + vector.y } : origin;
  const reachesCut = (element: CanvasElement) => {
    const bounds = elementBounds(element);
    // The bounds corner farthest along the drag decides whether any part reaches the drag side.
    const farX = normalX >= 0 ? bounds.x + bounds.width : bounds.x;
    const farY = normalY >= 0 ? bounds.y + bounds.height : bounds.y;
    return (farX - cut.x) * normalX + (farY - cut.y) * normalY >= 0;
  };
  const diagramGroups = new Set(
    elements
      .filter(isNativeDiagramMember)
      .filter(reachesCut)
      .map((element) => element.groupId),
  );
  return elements.map((element) => {
    if (isNativeDiagramMember(element) ? !diagramGroups.has(element.groupId) : !reachesCut(element))
      return element;
    return {
      ...element,
      position: [
        canonicalCoordinate(element.position[0] + offsetX),
        canonicalCoordinate(element.position[1] + offsetY),
      ],
    };
  });
}

/** Keeps the historical API name while selecting all drawing elements. */
export function lassoSelectInk(
  elements: readonly CanvasElement[],
  polygon: readonly Point[],
): ReadonlySet<string> {
  return lassoSelectElements(elements, polygon);
}

function constrainEnd(kind: ShapeTool, start: Point, end: Point): Point {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (kind === "rectangle" || kind === "ellipse") {
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    return { x: start.x + Math.sign(dx || 1) * size, y: start.y + Math.sign(dy || 1) * size };
  }
  const length = Math.hypot(dx, dy);
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length };
}

function absoluteInkPoints(element: InkCanvasRecord): readonly Point[] {
  return element.points.map((point) => ({
    x: element.position[0] + point[0],
    y: element.position[1] + point[1],
  }));
}

function isTextBoxGroupBlock(element: CanvasElement): boolean {
  return element.kind === "markdown" && element.textGroupId !== undefined;
}

function elementTouchesPolygon(element: CanvasElement, polygon: readonly Point[]): boolean {
  if (element.kind === "ink") {
    const outline = selectionInkOutline(element);
    return (
      strokeTouchesPolygon(closePath(outline), polygon) ||
      polygon.some((point) => pointInPolygon(point, outline))
    );
  }
  if (
    element.kind === "markdown" ||
    element.kind === "image" ||
    element.kind === "board" ||
    element.kind === "source-tag" ||
    element.kind === "tag-reference"
  ) {
    const bounds = elementBounds(element);
    const corners = [
      { x: bounds.x, y: bounds.y },
      { x: bounds.x + bounds.width, y: bounds.y },
      { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
      { x: bounds.x, y: bounds.y + bounds.height },
    ];
    return (
      strokeTouchesPolygon([...corners, corners[0] as Point], polygon) ||
      polygon.some(
        (point) =>
          point.x >= bounds.x &&
          point.x <= bounds.x + bounds.width &&
          point.y >= bounds.y &&
          point.y <= bounds.y + bounds.height,
      )
    );
  }
  if (isTableShape(element)) {
    return (
      tableStrokePaths(element).some(
        (path) =>
          strokeTouchesPolygon(path, polygon) ||
          strokeIntersectsPath(path, closePath(polygon), element.style.strokeWidth / 2),
      ) ||
      (element.style.fillColor !== null &&
        tableFillRegions(element).some((region) =>
          polygon.some((point) => pointInPolygon(point, region)),
        ))
    );
  }
  if (
    ((isPointShape(element) && element.style.fillColor !== null) ||
      element.geometry.kind === "label") &&
    polygon.some((point) => shapeContainsPoint(element, point))
  )
    return true;
  return selectionShapePaths(element).some(
    (path, index) =>
      strokeTouchesPolygon(path, polygon) ||
      strokeIntersectsPath(
        path,
        closePath(polygon),
        index > 0 ? 0 : element.style.strokeWidth / 2,
      ) ||
      (index > 0 && polygon.some((point) => pointInPolygon(point, path))),
  );
}

const selectionInkOutlineCache = new WeakMap<InkCanvasRecord, readonly Point[]>();

function selectionInkOutline(element: InkCanvasRecord): readonly Point[] {
  const cached = selectionInkOutlineCache.get(element);
  if (cached !== undefined) return cached;
  const outline = strokeOutline(
    element.points,
    element.style.width,
    element.style.smoothing ?? 0.65,
    0,
    element.style.highlighter,
  ).map((point) => ({
    x: point.x + element.position[0],
    y: point.y + element.position[1],
  }));
  selectionInkOutlineCache.set(element, outline);
  return outline;
}

function closePath(points: readonly Point[]): readonly Point[] {
  return points.length === 0 ? points : [...points, points[0] as Point];
}

/** Table cells are tinted rather than solid so handwriting inside them stays legible. */
export const TABLE_FILL_OPACITY = 0.2;

/** One SVG primitive of a rendered table, relative to a caller-chosen origin. */
export type TableSvgPart =
  | {
      readonly kind: "rect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radius: number;
    }
  | {
      readonly kind: "line";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    };

/** Lists a table's frame or cell rectangles followed by its dividers, offset by an origin. */
export function tableSvgParts(element: TableShapeRecord, origin: Point): readonly TableSvgPart[] {
  const layout = tableLayout(element);
  const boxes = layout.frame === undefined ? layout.cells : [layout.frame];
  return [
    ...boxes.map(
      (box): TableSvgPart => ({
        kind: "rect",
        x: box.x - origin.x,
        y: box.y - origin.y,
        width: box.width,
        height: box.height,
        radius: layout.cornerRadius,
      }),
    ),
    ...layout.dividers.map(
      ([start, end]): TableSvgPart => ({
        kind: "line",
        x1: start.x - origin.x,
        y1: start.y - origin.y,
        x2: end.x - origin.x,
        y2: end.y - origin.y,
      }),
    ),
  ];
}

function tableFillRegions(element: TableShapeRecord): readonly (readonly Point[])[] {
  const layout = tableLayout(element);
  return (layout.frame === undefined ? layout.cells : [layout.frame]).map((box) => [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height },
    { x: box.x, y: box.y + box.height },
  ]);
}

function selectionShapePaths(element: ShapeCanvasRecord): readonly (readonly Point[])[] {
  const { geometry, style } = element;
  if (isPointShape(element)) {
    const outline = shapeOutline(element);
    return [
      geometry.kind === "path" && !geometry.closed ? outline : closePath(outline),
      ...pathMarkerOutlines(element).map(closePath),
    ];
  }
  if (geometry.kind === "line" || geometry.kind === "arrow") {
    const shaft = shapePath(element);
    if (geometry.kind === "line") return [shaft];
    const end = shaft[shaft.length - 1] as Point;
    const angle = arrowHeadAngle(element);
    const head = [
      [-4, -2.5],
      [1, 0],
      [-4, 2.5],
    ].map(([x, y]) => ({
      x:
        end.x +
        ((x as number) * Math.cos(angle) - (y as number) * Math.sin(angle)) * style.strokeWidth,
      y:
        end.y +
        ((x as number) * Math.sin(angle) + (y as number) * Math.cos(angle)) * style.strokeWidth,
    }));
    return [shaft, closePath(head)];
  }
  // Match the inset stroke centerline used by CanvasElementView; triangles stroke their vertices.
  return [
    closePath(shapeOutline(element, geometry.kind === "triangle" ? 0 : style.strokeWidth / 2)),
  ];
}

function shapeIntersectsPath(
  element: ShapeCanvasRecord,
  path: readonly Point[],
  radius: number,
): boolean {
  if (isPointShape(element)) {
    return (
      selectionShapePaths(element).some(
        (points, index) =>
          strokeIntersectsPath(points, path, radius + element.style.strokeWidth / 2) ||
          (index > 0 && path.some((p) => pointInPolygon(p, points))),
      ) ||
      (element.style.fillColor !== null && path.some((point) => shapeContainsPoint(element, point)))
    );
  }
  if (element.geometry.kind === "label")
    return (
      path.some((point) => shapeContainsPoint(element, point)) ||
      strokeIntersectsPath(closePath(shapeOutline(element)), path, radius)
    );
  const points = shapePath(element);
  const strokeRadius = radius + element.style.strokeWidth / 2;
  if (element.geometry.kind === "line" || element.geometry.kind === "arrow") {
    return strokeIntersectsPath(points, path, strokeRadius);
  }
  const closed = [...points, points[0] as Point];
  return (
    strokeIntersectsPath(closed, path, strokeRadius) ||
    (element.style.fillColor !== null && path.some((point) => shapeContainsPoint(element, point)))
  );
}

function shapePath(element: ShapeCanvasRecord): readonly Point[] {
  return shapeOutline(element);
}

function shapeContainsPoint(element: ShapeCanvasRecord, point: Point): boolean {
  const kind = element.geometry.kind;
  return (
    kind !== "line" &&
    kind !== "arrow" &&
    !(element.geometry.kind === "path" && !element.geometry.closed) &&
    pointInPolygon(point, shapeOutline(element))
  );
}

function survivingFragments(
  points: readonly Point[],
  eraserPath: readonly Point[],
  radius: number,
): readonly (readonly InkPoint[])[] {
  const dense = densify(points, Math.max(1, radius / 2));
  const fragments: InkPoint[][] = [];
  let current: InkPoint[] = [];
  for (const point of dense) {
    if (pointNearPath(point, eraserPath, radius)) {
      if (current.length > 0) fragments.push(current);
      current = [];
    } else {
      current.push([point.x, point.y]);
    }
  }
  if (current.length > 0) fragments.push(current);
  return fragments;
}

function densify(points: readonly Point[], spacing: number): readonly Point[] {
  if (points.length < 2) return points;
  const result: Point[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1] as Point;
    const end = points[index] as Point;
    const steps = Math.max(1, Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / spacing));
    for (let step = index === 1 ? 0 : 1; step <= steps; step += 1) {
      const ratio = step / steps;
      result.push({
        x: canonicalCoordinate(start.x + (end.x - start.x) * ratio),
        y: canonicalCoordinate(start.y + (end.y - start.y) * ratio),
      });
    }
  }
  return result;
}

function strokeIntersectsPath(
  stroke: readonly Point[],
  path: readonly Point[],
  radius: number,
): boolean {
  if (stroke.length === 1) return pointNearPath(stroke[0] as Point, path, radius);
  for (let left = 1; left < stroke.length; left += 1) {
    for (let right = 1; right < path.length; right += 1) {
      if (
        segmentDistance(
          stroke[left - 1] as Point,
          stroke[left] as Point,
          path[right - 1] as Point,
          path[right] as Point,
        ) <= radius
      ) {
        return true;
      }
    }
  }
  return path.length === 1 && stroke.some((point) => distance(point, path[0] as Point) <= radius);
}

function pointNearPath(point: Point, path: readonly Point[], radius: number): boolean {
  if (path.length === 1) return distance(point, path[0] as Point) <= radius;
  return path
    .slice(1)
    .some((end, index) => pointSegmentDistance(point, path[index] as Point, end) <= radius);
}

function strokeTouchesPolygon(stroke: readonly Point[], polygon: readonly Point[]): boolean {
  if (stroke.some((point) => pointInPolygon(point, polygon))) return true;
  const edges = polygon.map(
    (point, index) => [point, polygon[(index + 1) % polygon.length] as Point] as const,
  );
  return stroke
    .slice(1)
    .some((point, index) =>
      edges.some(([start, end]) => segmentsIntersect(stroke[index] as Point, point, start, end)),
    );
}

function pointInPolygon(point: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (
    let index = 0, previous = polygon.length - 1;
    index < polygon.length;
    previous = index, index += 1
  ) {
    const a = polygon[index] as Point;
    const b = polygon[previous] as Point;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function segmentDistance(a: Point, b: Point, c: Point, d: Point): number {
  if (segmentsIntersect(a, b, c, d)) return 0;
  return Math.min(
    pointSegmentDistance(a, c, d),
    pointSegmentDistance(b, c, d),
    pointSegmentDistance(c, a, b),
    pointSegmentDistance(d, a, b),
  );
}

function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const cross = (p: Point, q: Point, r: Point) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const abC = cross(a, b, c);
  const abD = cross(a, b, d);
  const cdA = cross(c, d, a);
  const cdB = cross(c, d, b);
  if (abC === 0 && pointOnSegment(c, a, b)) return true;
  if (abD === 0 && pointOnSegment(d, a, b)) return true;
  if (cdA === 0 && pointOnSegment(a, c, d)) return true;
  if (cdB === 0 && pointOnSegment(b, c, d)) return true;
  return abC > 0 !== abD > 0 && cdA > 0 !== cdB > 0;
}

function pointOnSegment(point: Point, start: Point, end: Point): boolean {
  return (
    point.x >= Math.min(start.x, end.x) &&
    point.x <= Math.max(start.x, end.x) &&
    point.y >= Math.min(start.y, end.y) &&
    point.y <= Math.max(start.y, end.y)
  );
}

function pointSegmentDistance(point: Point, start: Point, end: Point): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const denominator = dx * dx + dy * dy;
  if (denominator === 0) return distance(point, start);
  const ratio = Math.min(
    1,
    Math.max(0, ((point.x - start.x) * dx + (point.y - start.y) * dy) / denominator),
  );
  return distance(point, { x: start.x + dx * ratio, y: start.y + dy * ratio });
}

function distance(left: Point, right: Point): number {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

function paddedPointBounds(points: readonly Point[], padding: number) {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const minX = Math.min(...xs) - padding;
  const minY = Math.min(...ys) - padding;
  const maxX = Math.max(...xs) + padding;
  const maxY = Math.max(...ys) + padding;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function boundsOverlap(
  left: { x: number; y: number; width: number; height: number },
  right: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    left.x <= right.x + right.width &&
    left.x + left.width >= right.x &&
    left.y <= right.y + right.height &&
    left.y + left.height >= right.y
  );
}

function deterministicFragmentId(id: string, points: readonly InkPoint[]): string {
  const input = `${id}:${points.map((point) => `${point[0]},${point[1]}`).join(";")}`;
  const first = stableHash(input, 2166136261);
  const second = stableHash(input, 3339675911);
  const tail = `${first.toString(16).padStart(8, "0")}${second.toString(16).padStart(8, "0").slice(0, 4)}`;
  return `${id.slice(0, 24)}${tail}`;
}

function stableHash(value: string, seed: number): number {
  let hash = seed;
  for (const character of value) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
