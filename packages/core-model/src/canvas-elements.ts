import { isNativeDiagramMember, nativeDiagramGroups } from "./diagram-native.js";
import { isPointShape, pointShapeHandles, rebuildPointShape } from "./path-geometry.js";
import { countCanvasWork } from "./canvas-measurement.js";
import {
  BOARD_SCALE_MAX,
  BOARD_SCALE_MIN,
  canonicalCoordinate,
  type BoardCanvasRecord,
  type CanvasRecord,
  type ImageCanvasRecord,
  type MarkdownCanvasRecord,
  type ShapeCanvasRecord,
  type SourceTagCanvasRecord,
  type TagReferenceCanvasRecord,
} from "./canonical-format.js";
import {
  boxShapeFromCenter,
  isBoxShape,
  isTableShape,
  resizeTableShape,
  shapeBounds,
  shapeRotation,
  triangleFromVertices,
  triangleVertices,
} from "./shape-geometry.js";
import { boardLayout, remapBoardIds } from "./kanban-board.js";
import { SOURCE_TAG_MIN_WIDTH } from "./page-tags.js";

/** A heterogeneous object that participates in the shared page canvas model. */
export type CanvasElement = CanvasRecord;

/** An axis-aligned rectangle in world coordinates. */
export interface CanvasBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A world-coordinate displacement. */
export interface CanvasDelta {
  readonly x: number;
  readonly y: number;
}

/** A pluggable policy used by canvas tools to evaluate one element. */
export interface CanvasHitTestPolicy {
  readonly hit: (element: CanvasElement, point: CanvasDelta, bounds: CanvasBounds) => boolean;
}

const elementBoundsCache = new WeakMap<object, CanvasBounds>();
const geometrySources = new WeakMap<CanvasElement, CanvasElement>();

/** Returns the original geometry record behind a display-only projection. */
export function canvasGeometrySource(element: CanvasElement): CanvasElement {
  return geometrySources.get(element) ?? element;
}

/** Projects display metadata while retaining the bounds and ink path cache key. */
export function projectCanvasElement(
  element: CanvasElement,
  metadata: { readonly z: number } | { readonly locked: true },
): CanvasElement {
  const projected = { ...element, ...metadata };
  geometrySources.set(projected, canvasGeometrySource(element));
  return projected;
}

/** Result of duplication, including the new transient selection. */
export interface DuplicateElementsResult {
  readonly elements: readonly CanvasElement[];
  readonly duplicatedIds: ReadonlySet<string>;
  /** Each copied Markdown source ID (a block or card notes) mapped to the original's. */
  readonly sourceIds: ReadonlyMap<string, string>;
}

/** Estimate the initial tag width from its header's rendered font size. */
export function sourceTagWidth(header: string | undefined, headerFontSize: number): number {
  return canonicalCoordinate(
    Math.min(
      380,
      Math.max(SOURCE_TAG_MIN_WIDTH, 56 + (header?.length ?? 0) * headerFontSize * 0.625),
    ),
  );
}

/**
 * World-space size of a source tag or reference, estimated from its text so bounds stay
 * deterministic without measuring fonts. Tags scale with the canvas like other objects.
 */
export function tagElementSize(element: SourceTagCanvasRecord | TagReferenceCanvasRecord): {
  readonly width: number;
  readonly height: number;
} {
  if (element.kind === "source-tag") {
    return {
      // Preserve the original automatic width of records saved before resizing was supported.
      width: element.width ?? sourceTagWidth(element.header, 16),
      height: 48,
    };
  }
  return {
    width: canonicalCoordinate(Math.min(360, Math.max(120, 72 + element.target.length * 7.5))),
    height: 32,
  };
}

/** Padding between grouped Markdown blocks and their visual frame. */
export const TEXT_BOX_GROUP_PADDING = 12;

/** Returns the Markdown blocks that define one text-box group. */
export function textBoxGroupBlocks(
  elements: readonly CanvasElement[],
  textGroupId: string,
): readonly MarkdownCanvasRecord[] {
  return elements
    .filter(
      (element): element is MarkdownCanvasRecord =>
        element.kind === "markdown" && element.textGroupId === textGroupId,
    )
    .sort((left, right) => left.position[1] - right.position[1] || compareIds(left.id, right.id));
}

/** Returns the padded frame defined by the text boxes in a group. */
export function textBoxGroupBounds(
  elements: readonly CanvasElement[],
  textGroupId: string,
  padding = TEXT_BOX_GROUP_PADDING,
): CanvasBounds | undefined {
  const blocks = textBoxGroupBlocks(elements, textGroupId);
  if (blocks.length === 0) return undefined;
  const minX = Math.min(...blocks.map((block) => block.position[0]));
  const minY = Math.min(...blocks.map((block) => block.position[1]));
  const maxX = Math.max(...blocks.map((block) => block.position[0] + block.width));
  const maxY = Math.max(...blocks.map((block) => block.position[1] + block.height));
  return {
    x: canonicalCoordinate(minX - padding),
    y: canonicalCoordinate(minY - padding),
    width: canonicalCoordinate(maxX - minX + padding * 2),
    height: canonicalCoordinate(maxY - minY + padding * 2),
  };
}

/** Returns explicit text members and non-text elements centered within a group's frame. */
export function textBoxGroupMemberIds(
  elements: readonly CanvasElement[],
  textGroupId: string,
): ReadonlySet<string> {
  const bounds = textBoxGroupBounds(elements, textGroupId);
  if (bounds === undefined) return new Set();
  return new Set(
    elements
      .filter((element) => {
        if (element.kind === "markdown") return element.textGroupId === textGroupId;
        const candidate = elementBounds(element);
        return boundsContainPoint(bounds, {
          x: candidate.x + candidate.width / 2,
          y: candidate.y + candidate.height / 2,
        });
      })
      .map((element) => element.id),
  );
}

/** Assigns one Markdown block to a newly created or existing text-box group. */
export function assignTextBoxGroup(
  elements: readonly CanvasElement[],
  markdownId: string,
  textGroupId: string,
): readonly CanvasElement[] {
  return elements.map((element) =>
    element.id === markdownId && element.kind === "markdown"
      ? { ...element, textGroupId }
      : element,
  );
}

/** Applies a Markdown color style to one box or every box in its text-box group. */
export function setMarkdownColorStyle(
  elements: readonly CanvasElement[],
  markdownId: string,
  markdownStyleId: string | undefined,
): readonly CanvasElement[] {
  const target = elements.find((element) => element.id === markdownId);
  if (target?.kind !== "markdown") return elements;
  return elements.map((element) => {
    if (
      element.kind !== "markdown" ||
      (target.textGroupId === undefined
        ? element.id !== markdownId
        : element.textGroupId !== target.textGroupId)
    ) {
      return element;
    }
    if (markdownStyleId === undefined) {
      const { markdownStyleId: _removed, ...original } = element;
      return original;
    }
    return { ...element, markdownStyleId };
  });
}

/** Returns deterministic world-space bounds for every canonical element kind. */
export function elementBounds(element: CanvasElement): CanvasBounds {
  element = canvasGeometrySource(element);
  const cached = elementBoundsCache.get(element);
  if (cached !== undefined) return cached;

  const bounds = calculateElementBounds(element);
  elementBoundsCache.set(element, bounds);
  return bounds;
}

export function measuredIndexBounds(
  element: CanvasElement,
  work: Record<string, number>,
): CanvasBounds {
  if (!elementBoundsCache.has(canvasGeometrySource(element))) {
    countCanvasWork(work, "indexing.boundsCacheMisses", 1);
    if (element.kind === "ink")
      countCanvasWork(work, "indexing.pointsScanned", element.points.length);
  }
  return elementBounds(element);
}

function calculateElementBounds(element: CanvasElement): CanvasBounds {
  if (element.kind === "markdown" || element.kind === "image") {
    return {
      x: element.position[0],
      y: element.position[1],
      width: element.width,
      height: element.height,
    };
  }
  if (element.kind === "ink") {
    return pointBounds(element.position, element.points, element.style.width / 2);
  }
  if (element.kind === "source-tag" || element.kind === "tag-reference") {
    const { width, height } = tagElementSize(element);
    return { x: element.position[0], y: element.position[1], width, height };
  }
  if (element.kind === "board") {
    const { width, height } = boardLayout(element);
    const scale = element.scale ?? 1;
    return {
      x: element.position[0],
      y: element.position[1],
      width: width * scale,
      height: height * scale,
    };
  }
  return shapeBounds(element);
}

function pointBounds(
  position: readonly [number, number],
  points: readonly (readonly [number, number])[],
  padding: number,
): CanvasBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point[0] + position[0] - padding);
    minY = Math.min(minY, point[1] + position[1] - padding);
    maxX = Math.max(maxX, point[0] + position[0] + padding);
    maxY = Math.max(maxY, point[1] + position[1] + padding);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Returns elements in deterministic back-to-front stacking order. */
export function elementsByZ(elements: readonly CanvasElement[]): readonly CanvasElement[] {
  if (insertionMembership.has(elements) || elementIndexes.get(elements)?.ordered) return elements;
  for (let index = 1; index < elements.length; index += 1) {
    if (compareElementStacking(elements[index - 1]!, elements[index]!) > 0) {
      return [...elements].sort(compareElementStacking);
    }
  }
  return elements;
}

export function compareElementStacking(left: CanvasElement, right: CanvasElement): number {
  return left.z - right.z || compareIds(left.id, right.id);
}

const insertionMembership = new WeakMap<readonly CanvasElement[], Set<string>>();
const elementIndexes = new WeakMap<
  readonly CanvasElement[],
  { readonly byId: ReadonlyMap<string, CanvasElement>; readonly ordered: boolean }
>();

/** Indexes an immutable collection by ID for editing and membership checks. */
export function canvasElementsById(
  elements: readonly CanvasElement[],
): ReadonlyMap<string, CanvasElement> {
  const indexed = elementIndexes.get(elements);
  if (indexed !== undefined) return indexed.byId;
  const byId = new Map<string, CanvasElement>();
  let ordered = true;
  let previous: CanvasElement | undefined;
  for (const element of elements) {
    byId.set(element.id, element);
    if (ordered && previous !== undefined && compareElementStacking(previous, element) > 0) {
      ordered = false;
    }
    previous = element;
  }
  elementIndexes.set(elements, { byId, ordered });
  return byId;
}

/** Inserts an element at the front through the common immutable model API. */
export function insertElement(
  elements: readonly CanvasElement[],
  element: CanvasElement,
): readonly CanvasElement[] {
  const cached = insertionMembership.get(elements);
  const ids = cached ?? elementIndexes.get(elements)?.byId ?? new Set(elements.map(({ id }) => id));
  if (ids.has(element.id)) {
    throw new Error(`Canvas element ID already exists: ${element.id}`);
  }
  const ordered = cached === undefined ? elementsByZ(elements) : elements;
  const z = Math.max(ordered.at(-1)?.z ?? -1, -1) + 1;
  const next = Number.isSafeInteger(z)
    ? [...ordered, { ...element, z }]
    : [...normalizeZ(ordered), { ...element, z: ordered.length }];
  // Transfer the index to the new immutable version. Older arrays can rebuild on demand.
  insertionMembership.delete(elements);
  if (ids instanceof Set) {
    ids.add(element.id);
    insertionMembership.set(next, ids);
  }
  return next;
}

/** Deletes elements by stable ID through the common immutable model API. */
export function deleteElements(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
): readonly CanvasElement[] {
  const diagrams = new Set(
    elements
      .filter(isNativeDiagramMember)
      .filter((member) => ids.has(member.id))
      .map((member) => member.groupId),
  );
  const retained = elementsByZ(elements).filter(
    (element) =>
      !ids.has(element.id) && (element.groupId === undefined || !diagrams.has(element.groupId)),
  );
  return retained.some(isNativeDiagramMember) ? retained : normalizeZ(retained);
}

/** Moves all selected elements by one world-coordinate displacement. */
export function moveElements(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
  delta: CanvasDelta,
): readonly CanvasElement[] {
  const movedIds = expandGroupedSelection(elements, ids);
  return elements.map((element) =>
    movedIds.has(element.id)
      ? {
          ...element,
          position: [
            canonicalCoordinate(
              element.position[0] +
                (isNativeDiagramMember(element) ? canonicalCoordinate(delta.x) : delta.x),
            ),
            canonicalCoordinate(
              element.position[1] +
                (isNativeDiagramMember(element) ? canonicalCoordinate(delta.y) : delta.y),
            ),
          ],
        }
      : element,
  );
}

/** Expands a selection to include every member of each selected group. */
export function expandGroupedSelection(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
): ReadonlySet<string> {
  const groupIds = new Set(
    elements
      .filter((element) => ids.has(element.id) && element.groupId !== undefined)
      .map((element) => element.groupId),
  );
  return new Set(
    elements
      .filter(
        (element) =>
          ids.has(element.id) || (element.groupId !== undefined && groupIds.has(element.groupId)),
      )
      .map((element) => element.id),
  );
}

/** Assigns a stable group identifier to every selected group member. */
export function groupElements(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
  groupId: string,
): readonly CanvasElement[] {
  const groupedIds = expandGroupedSelection(elements, ids);
  if (elements.some((element) => groupedIds.has(element.id) && isNativeDiagramMember(element)))
    return elements;
  return elements.map((element) =>
    groupedIds.has(element.id) ? { ...element, groupId } : element,
  );
}

/** Removes group membership from every selected group member. */
export function ungroupElements(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
): readonly CanvasElement[] {
  const groupedIds = expandGroupedSelection(elements, ids);
  return elements.map((element) => {
    if (!groupedIds.has(element.id) || element.groupId === undefined) return element;
    if (isNativeDiagramMember(element)) return element;
    const { groupId: _groupId, ...ungrouped } = element;
    return ungrouped;
  });
}

/** Reports whether an element is locked against edits other than unlocking. */
export function isLockedElement(element: CanvasElement): boolean {
  return element.locked === true;
}

/** Returns the selected IDs whose elements may be edited. */
export function unlockedElementIds(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set(
    elements
      .filter((element) => ids.has(element.id) && !isLockedElement(element))
      .map((element) => element.id),
  );
}

/** Locks or unlocks every selected element and every member of its groups. */
export function setElementsLocked(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
  locked: boolean,
): readonly CanvasElement[] {
  const targets = expandGroupedSelection(elements, ids);
  return elements.map((element) => {
    if (!targets.has(element.id) || isLockedElement(element) === locked) return element;
    if (locked) return { ...element, locked: true };
    const { locked: _locked, ...unlocked } = element;
    return unlocked;
  });
}

/**
 * Reverts any change an edit made to a locked element, restoring removed ones. A locked element
 * keeps its new z so stacking stays normalized when other elements are inserted or reordered.
 */
export function preserveLockedElements(
  previous: readonly CanvasElement[],
  next: readonly CanvasElement[],
): readonly CanvasElement[] {
  const locked = new Map(
    previous.filter(isLockedElement).map((element) => [element.id, element] as const),
  );
  if (locked.size === 0) return next;
  let changed = false;
  const kept = new Set<string>();
  const result = next.map((element) => {
    const before = locked.get(element.id);
    if (before === undefined) return element;
    kept.add(element.id);
    if (element === before) return element;
    changed = true;
    return element.z === before.z ? before : { ...before, z: element.z };
  });
  const removed = [...locked.values()].filter((element) => !kept.has(element.id));
  if (removed.length > 0) return normalizeZ(elementsByZ([...result, ...removed]));
  return changed ? result : next;
}

/** Reports whether an element supports rectangular resize handles. */
export function isResizableElement(
  element: CanvasElement,
): element is
  | BoardCanvasRecord
  | ImageCanvasRecord
  | MarkdownCanvasRecord
  | ShapeCanvasRecord
  | SourceTagCanvasRecord {
  return (
    element.kind === "board" ||
    element.kind === "image" ||
    element.kind === "markdown" ||
    element.kind === "shape" ||
    element.kind === "source-tag"
  );
}

/** Resizes one supported element to an absolute world-space rectangle. */
export function resizeElement(
  elements: readonly CanvasElement[],
  id: string,
  bounds: CanvasBounds,
  minimumSize = 24,
): readonly CanvasElement[] {
  const target = elements.find((element) => element.id === id);
  if (target?.kind === "markdown" && target.textGroupId !== undefined) {
    return resizeTextBoxGroupBlock(elements, target, bounds, minimumSize);
  }
  return elements.map((element) => {
    if (element.id !== id || !isResizableElement(element)) return element;
    if (element.kind === "source-tag") {
      const width = canonicalCoordinate(Math.max(SOURCE_TAG_MIN_WIDTH, bounds.width));
      const x = canonicalCoordinate(bounds.x);
      if (x === element.position[0] && width === tagElementSize(element).width) return element;
      return { ...element, position: [x, element.position[1]], width };
    }
    const position = [canonicalCoordinate(bounds.x), canonicalCoordinate(bounds.y)] as const;
    if (element.kind === "board") {
      const scale = Math.min(
        BOARD_SCALE_MAX,
        Math.max(BOARD_SCALE_MIN, bounds.width / boardLayout(element).width),
      );
      if (
        Math.abs(scale - (element.scale ?? 1)) < 1e-9 &&
        position[0] === element.position[0] &&
        position[1] === element.position[1]
      )
        return element;
      return { ...element, position, scale };
    }
    const minimumHeight = element.kind === "markdown" ? Math.max(72, minimumSize) : minimumSize;
    const width = canonicalCoordinate(Math.max(minimumSize, bounds.width));
    const height = canonicalCoordinate(Math.max(minimumHeight, bounds.height));
    if (element.kind === "markdown" || element.kind === "image") {
      return { ...element, position, width, height };
    }
    if (isTableShape(element)) {
      return resizeTableShape(element, { x: bounds.x, y: bounds.y, width, height });
    }
    const current = elementBounds(element);
    if (isBoxShape(element)) {
      const rotation = shapeRotation(element.geometry);
      if (rotation === 0) {
        return boxShapeFromCenter(
          element,
          { x: position[0] + width / 2, y: position[1] + height / 2 },
          width,
          height,
          0,
        );
      }
      // Rotated boxes scale their own frame by the change in their axis-aligned bounds.
      return boxShapeFromCenter(
        element,
        { x: bounds.x + width / 2, y: bounds.y + height / 2 },
        element.geometry.width * (width / Math.max(current.width, 0.001)),
        element.geometry.height * (height / Math.max(current.height, 0.001)),
        rotation,
      );
    }
    const scaleX = width / Math.max(current.width, 0.001);
    const scaleY = height / Math.max(current.height, 0.001);
    const resizePoint = (point: readonly [number, number]) =>
      [
        canonicalCoordinate((element.position[0] + point[0] - current.x) * scaleX),
        canonicalCoordinate((element.position[1] + point[1] - current.y) * scaleY),
      ] as const;
    if (isPointShape(element)) {
      const padding = element.style.strokeWidth / 2;
      const sx =
        Math.max(width - 2 * padding, 0.001) / Math.max(current.width - 2 * padding, 0.001);
      const sy =
        Math.max(height - 2 * padding, 0.001) / Math.max(current.height - 2 * padding, 0.001);
      return rebuildPointShape(
        element,
        pointShapeHandles(element).map((point) => ({
          x: bounds.x + padding + (point.x - current.x - padding) * sx,
          y: bounds.y + padding + (point.y - current.y - padding) * sy,
        })),
      );
    }
    const geometry = element.geometry;
    if (geometry.kind !== "line" && geometry.kind !== "arrow" && geometry.kind !== "triangle") {
      return element;
    }
    if (geometry.kind === "triangle") {
      const padding = element.style.strokeWidth / 2;
      const innerScaleX =
        Math.max(width - 2 * padding, 0.001) / Math.max(current.width - 2 * padding, 0.001);
      const innerScaleY =
        Math.max(height - 2 * padding, 0.001) / Math.max(current.height - 2 * padding, 0.001);
      return {
        ...element,
        ...triangleFromVertices(
          triangleVertices({ ...element, geometry }).map((vertex) => ({
            x: bounds.x + padding + (vertex.x - current.x - padding) * innerScaleX,
            y: bounds.y + padding + (vertex.y - current.y - padding) * innerScaleY,
          })),
        ),
      };
    }
    return {
      ...element,
      position,
      geometry: {
        ...element.geometry,
        start: resizePoint(geometry.start),
        end: resizePoint(geometry.end),
        ...(geometry.kind === "arrow" && geometry.via !== undefined
          ? { via: resizePoint(geometry.via) }
          : {}),
      },
    };
  });
}

function resizeTextBoxGroupBlock(
  elements: readonly CanvasElement[],
  target: MarkdownCanvasRecord,
  bounds: CanvasBounds,
  minimumSize: number,
): readonly CanvasElement[] {
  const memberIds = textBoxGroupMemberIds(elements, target.textGroupId as string);
  const minimumHeight = Math.max(72, minimumSize);
  const nextBounds = {
    x: canonicalCoordinate(bounds.x),
    y: canonicalCoordinate(bounds.y),
    width: canonicalCoordinate(Math.max(minimumSize, bounds.width)),
    height: canonicalCoordinate(Math.max(minimumHeight, bounds.height)),
  };
  const oldBottom = target.position[1] + target.height;
  const bottomDelta = canonicalCoordinate(nextBounds.y + nextBounds.height - oldBottom);
  return elements.map((element) => {
    if (element.kind === "markdown" && element.textGroupId === target.textGroupId) {
      if (element.id === target.id) {
        return {
          ...element,
          position: [nextBounds.x, nextBounds.y],
          width: nextBounds.width,
          height: nextBounds.height,
        };
      }
      const shift = element.position[1] >= oldBottom ? bottomDelta : 0;
      return {
        ...element,
        position: [nextBounds.x, canonicalCoordinate(element.position[1] + shift)],
        width: nextBounds.width,
      };
    }
    if (!memberIds.has(element.id)) return element;
    const candidate = elementBounds(element);
    if (candidate.y + candidate.height / 2 < oldBottom) return element;
    return {
      ...element,
      position: [
        element.position[0],
        canonicalCoordinate(element.position[1] + bottomDelta),
      ] as const,
    };
  });
}

/** Moves one grouped text box vertically without overlapping its preceding text box. */
export function moveTextBoxGroupBlock(
  elements: readonly CanvasElement[],
  markdownId: string,
  deltaY: number,
): readonly CanvasElement[] {
  const target = elements.find(
    (element): element is MarkdownCanvasRecord =>
      element.id === markdownId && element.kind === "markdown",
  );
  if (target?.textGroupId === undefined || deltaY === 0 || !Number.isFinite(deltaY)) {
    return elements;
  }
  const blocks = textBoxGroupBlocks(elements, target.textGroupId);
  const targetIndex = blocks.findIndex((block) => block.id === target.id);
  const previous = blocks[targetIndex - 1];
  const minimumDeltaY =
    previous === undefined
      ? -Infinity
      : previous.position[1] + previous.height - target.position[1];
  const constrainedDeltaY = Math.max(deltaY, minimumDeltaY);
  if (constrainedDeltaY === 0) return elements;
  const memberIds = textBoxGroupMemberIds(elements, target.textGroupId);
  const cutY = target.position[1] + target.height;
  return elements.map((element) => {
    const isTarget = element.id === target.id;
    const isLaterText =
      element.kind === "markdown" &&
      element.textGroupId === target.textGroupId &&
      element.position[1] > target.position[1];
    const candidate = elementBounds(element);
    const isContentBelow =
      element.kind !== "markdown" &&
      memberIds.has(element.id) &&
      candidate.y + candidate.height / 2 >= cutY;
    if (!isTarget && !isLaterText && !isContentBelow) return element;
    return {
      ...element,
      position: [
        element.position[0],
        canonicalCoordinate(element.position[1] + constrainedDeltaY),
      ] as const,
    };
  });
}

/** Inserts a Markdown block below one group member and opens matching local space. */
export function insertTextBoxGroupBlock(
  elements: readonly CanvasElement[],
  afterId: string,
  block: MarkdownCanvasRecord,
  gap = 48,
): readonly CanvasElement[] {
  const after = elements.find(
    (element): element is MarkdownCanvasRecord =>
      element.id === afterId && element.kind === "markdown",
  );
  if (after?.textGroupId === undefined) return elements;
  const memberIds = textBoxGroupMemberIds(elements, after.textGroupId);
  const shift = block.height + gap;
  const cutY = after.position[1] + after.height;
  const opened: readonly CanvasElement[] = elements.map((element) => {
    const candidate = elementBounds(element);
    const isLaterText =
      element.kind === "markdown" &&
      element.textGroupId === after.textGroupId &&
      element.position[1] > after.position[1];
    const isContentBelow =
      element.kind !== "markdown" &&
      memberIds.has(element.id) &&
      candidate.y + candidate.height / 2 >= cutY;
    if (!isLaterText && !isContentBelow) return element;
    return {
      ...element,
      position: [element.position[0], canonicalCoordinate(element.position[1] + shift)] as const,
    };
  });
  return insertElement(opened, {
    ...block,
    textGroupId: after.textGroupId,
    position: [after.position[0], canonicalCoordinate(cutY + gap)] as const,
    width: after.width,
  });
}

/** Returns the top edge where a Markdown block would be inserted in a text-box group. */
export function textBoxGroupInsertionY(
  elements: readonly CanvasElement[],
  textGroupId: string,
  dropY: number,
  gap = 48,
): number | undefined {
  if (!Number.isFinite(dropY) || !Number.isFinite(gap) || gap < 0) return undefined;
  const blocks = textBoxGroupBlocks(elements, textGroupId);
  if (blocks.length === 0) return undefined;
  const insertionIndex = blocks.findIndex((block) => dropY < block.position[1] + block.height / 2);
  const boundedInsertionIndex = insertionIndex < 0 ? blocks.length : insertionIndex;
  const previous = blocks[boundedInsertionIndex - 1];
  const first = blocks[0];
  if (first === undefined) return undefined;
  return previous === undefined ? first.position[1] : previous.position[1] + previous.height + gap;
}

/** Attaches one ungrouped Markdown block to a text-box group and opens local space. */
export function attachTextBoxGroupBlock(
  elements: readonly CanvasElement[],
  markdownId: string,
  textGroupId: string,
  dropY: number,
  gap = 48,
): readonly CanvasElement[] {
  const target = elements.find(
    (element): element is MarkdownCanvasRecord =>
      element.id === markdownId && element.kind === "markdown",
  );
  const blocks = textBoxGroupBlocks(elements, textGroupId);
  if (
    target === undefined ||
    target.textGroupId !== undefined ||
    target.groupId !== undefined ||
    blocks.length === 0 ||
    !Number.isFinite(dropY) ||
    !Number.isFinite(gap) ||
    gap < 0
  ) {
    return elements;
  }

  const memberIds = textBoxGroupMemberIds(elements, textGroupId);
  const insertionIndex = blocks.findIndex((block) => dropY < block.position[1] + block.height / 2);
  const boundedInsertionIndex = insertionIndex < 0 ? blocks.length : insertionIndex;
  const insertionY = textBoxGroupInsertionY(elements, textGroupId, dropY, gap);
  if (insertionY === undefined) return elements;
  const contentX = Math.min(...blocks.map((block) => block.position[0]));
  const contentWidth = Math.max(...blocks.map((block) => block.width));
  const groupMarkdownStyleId = blocks[0]?.markdownStyleId;
  const shiftedTextIds = new Set(blocks.slice(boundedInsertionIndex).map((block) => block.id));
  const shift = target.height + gap;

  return elements.map((element) => {
    if (element.id === target.id && element.kind === "markdown") {
      const { markdownStyleId: _previousStyleId, ...unstyled } = element;
      return {
        ...unstyled,
        textGroupId,
        position: [canonicalCoordinate(contentX), canonicalCoordinate(insertionY)] as const,
        width: canonicalCoordinate(contentWidth),
        ...(groupMarkdownStyleId === undefined ? {} : { markdownStyleId: groupMarkdownStyleId }),
      };
    }
    const isLaterText = shiftedTextIds.has(element.id);
    const candidate = elementBounds(element);
    const isContentBelow =
      element.kind !== "markdown" &&
      memberIds.has(element.id) &&
      candidate.y + candidate.height / 2 >= insertionY;
    if (!isLaterText && !isContentBelow) return element;
    return {
      ...element,
      position: [element.position[0], canonicalCoordinate(element.position[1] + shift)] as const,
    };
  });
}

/** Detaches one text box, moves it right, and closes its former vertical space. */
export function detachTextBoxGroupBlock(
  elements: readonly CanvasElement[],
  markdownId: string,
  gap = 48,
): readonly CanvasElement[] {
  const target = elements.find(
    (element): element is MarkdownCanvasRecord =>
      element.id === markdownId && element.kind === "markdown",
  );
  if (target?.textGroupId === undefined) return elements;
  const frame = textBoxGroupBounds(elements, target.textGroupId);
  if (frame === undefined) return elements;
  const memberIds = textBoxGroupMemberIds(elements, target.textGroupId);
  const shift = target.height + gap;
  const cutY = target.position[1] + target.height;
  return elements.map((element) => {
    if (element.id === target.id && element.kind === "markdown") {
      const detached = { ...element };
      delete detached.textGroupId;
      return {
        ...detached,
        position: [canonicalCoordinate(frame.x + frame.width + gap), element.position[1]] as const,
      };
    }
    const candidate = elementBounds(element);
    const isLaterText =
      element.kind === "markdown" &&
      element.textGroupId === target.textGroupId &&
      element.position[1] > target.position[1];
    const isContentBelow =
      element.kind !== "markdown" &&
      memberIds.has(element.id) &&
      candidate.y + candidate.height / 2 >= cutY;
    if (!isLaterText && !isContentBelow) return element;
    return {
      ...element,
      position: [element.position[0], canonicalCoordinate(element.position[1] - shift)] as const,
    };
  });
}

/** Native diagrams share one stacking position, with their own stable internal paint order. */
export function canvasStackBlocks(
  elements: readonly CanvasElement[],
): readonly (readonly CanvasElement[])[] {
  const ordered = elementsByZ(elements);
  const groups = nativeDiagramGroups(ordered);
  const shown = new Set<string>();
  const blocks: CanvasElement[][] = [];
  for (const record of ordered) {
    const group = record.groupId;
    if (group === undefined || !groups.has(group)) {
      blocks.push([record]);
      continue;
    }
    if (!shown.has(group)) {
      blocks.push([...groups.get(group)!]);
      shown.add(group);
    }
  }
  return blocks;
}

function reorderDiagramBlocks(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
  direction: "forward" | "backward" | "front" | "back",
): readonly CanvasElement[] {
  const blocks = [...canvasStackBlocks(elements)];
  const selected = (block: readonly CanvasElement[]) => block.some((record) => ids.has(record.id));
  if (direction === "front" || direction === "back") {
    const a = blocks.filter(selected);
    const b = blocks.filter((block) => !selected(block));
    return normalizeZ((direction === "front" ? [...b, ...a] : [...a, ...b]).flat());
  }
  const step = direction === "forward" ? 1 : -1;
  for (
    let index = step === 1 ? blocks.length - 2 : 1;
    index >= 0 && index < blocks.length;
    index -= step
  ) {
    const current = blocks[index];
    const adjacent = blocks[index + step];
    if (current && adjacent && selected(current) && !selected(adjacent)) {
      blocks[index] = adjacent;
      blocks[index + step] = current;
    }
  }
  return normalizeZ(blocks.flat());
}

/** Moves selected elements one layer toward the front. */
export function bringForward(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
): readonly CanvasElement[] {
  if (elements.some(isNativeDiagramMember)) return reorderDiagramBlocks(elements, ids, "forward");
  const ordered = [...elementsByZ(elements)];
  for (let index = ordered.length - 2; index >= 0; index -= 1) {
    const current = ordered[index];
    const next = ordered[index + 1];
    if (current !== undefined && next !== undefined && ids.has(current.id) && !ids.has(next.id)) {
      ordered[index] = next;
      ordered[index + 1] = current;
    }
  }
  return normalizeZ(ordered);
}

/** Moves selected elements one layer toward the back. */
export function sendBackward(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
): readonly CanvasElement[] {
  if (elements.some(isNativeDiagramMember)) return reorderDiagramBlocks(elements, ids, "backward");
  const ordered = [...elementsByZ(elements)];
  for (let index = 1; index < ordered.length; index += 1) {
    const current = ordered[index];
    const previous = ordered[index - 1];
    if (
      current !== undefined &&
      previous !== undefined &&
      ids.has(current.id) &&
      !ids.has(previous.id)
    ) {
      ordered[index] = previous;
      ordered[index - 1] = current;
    }
  }
  return normalizeZ(ordered);
}

/** Moves selected elements above every unselected element. */
export function bringToFront(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
): readonly CanvasElement[] {
  return elements.some(isNativeDiagramMember)
    ? reorderDiagramBlocks(elements, ids, "front")
    : partitionLayers(elements, ids, false);
}

/** Moves selected elements below every unselected element. */
export function sendToBack(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
): readonly CanvasElement[] {
  return elements.some(isNativeDiagramMember)
    ? reorderDiagramBlocks(elements, ids, "back")
    : partitionLayers(elements, ids, true);
}

/** Duplicates selected objects with stable new IDs and a visible world-space offset. */
export function duplicateElements(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
  createId: () => string,
  offset: CanvasDelta = { x: 24, y: 24 },
  createGroupId: () => string = createId,
): DuplicateElementsResult {
  let result = elements;
  const existingIds = new Set(elements.map((element) => element.id));
  const duplicatedIds = new Set<string>();
  const duplicatedGroupIds = new Map<string, string>();
  const duplicatedTextGroupIds = new Map<string, string>();
  const sourceIds = new Map<string, string>();
  const selectedDiagramGroups = new Set(
    elements
      .filter(isNativeDiagramMember)
      .filter((element) => ids.has(element.id))
      .map((element) => element.groupId),
  );
  for (const element of elementsByZ(elements)) {
    if (
      !ids.has(element.id) &&
      (element.groupId === undefined || !selectedDiagramGroups.has(element.groupId))
    )
      continue;
    const id = createId();
    if (existingIds.has(id)) {
      throw new Error(`Canvas element ID already exists: ${id}`);
    }
    const groupId =
      element.groupId === undefined
        ? undefined
        : (duplicatedGroupIds.get(element.groupId) ??
          (() => {
            const nextGroupId = createGroupId();
            duplicatedGroupIds.set(element.groupId, nextGroupId);
            return nextGroupId;
          })());
    const textGroupId =
      element.kind !== "markdown" || element.textGroupId === undefined
        ? undefined
        : (duplicatedTextGroupIds.get(element.textGroupId) ??
          (() => {
            const nextTextGroupId = createGroupId();
            duplicatedTextGroupIds.set(element.textGroupId, nextTextGroupId);
            return nextTextGroupId;
          })());
    const cardIds = new Map<string, string>();
    const copy = duplicateWithId(element, id, offset, groupId, textGroupId, createGroupId, cardIds);
    if (element.kind === "markdown") sourceIds.set(id, element.id);
    if (copy.kind === "board") {
      for (const [original, copied] of cardIds) {
        if (copy.cards[copied]?.notes === true) sourceIds.set(copied, original);
      }
    }
    existingIds.add(id);
    result = insertElement(result, copy);
    duplicatedIds.add(id);
  }
  return { elements: result, duplicatedIds, sourceIds };
}

/** Finds hits from front to back using a tool-selected policy. */
export function hitTestElements(
  elements: readonly CanvasElement[],
  point: CanvasDelta,
  policy: CanvasHitTestPolicy = boundsHitTestPolicy,
): readonly CanvasElement[] {
  return [...elementsByZ(elements)].reverse().filter((element) => {
    const bounds = elementBounds(element);
    return boundsContainPoint(bounds, point) && policy.hit(element, point, bounds);
  });
}

/** General-purpose policy that accepts any point inside deterministic bounds. */
export const boundsHitTestPolicy: CanvasHitTestPolicy = {
  hit: (_element, point, bounds) => boundsContainPoint(bounds, point),
};

/** Returns whether an axis-aligned point lies inside or on a rectangle. */
export function boundsContainPoint(bounds: CanvasBounds, point: CanvasDelta): boolean {
  return (
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.height
  );
}

/** Returns whether two axis-aligned rectangles overlap or touch. */
export function boundsOverlap(left: CanvasBounds, right: CanvasBounds): boolean {
  return (
    left.x <= right.x + right.width &&
    left.x + left.width >= right.x &&
    left.y <= right.y + right.height &&
    left.y + left.height >= right.y
  );
}

function duplicateWithId(
  original: CanvasElement,
  id: string,
  offset: CanvasDelta,
  groupId: string | undefined,
  textGroupId: string | undefined,
  createId: () => string,
  cardIds: Map<string, string>,
): CanvasElement {
  // Copies start unlocked so they can be placed after pasting or duplicating.
  const { locked: _locked, ...element } = original;
  const position = [
    canonicalCoordinate(
      element.position[0] +
        (isNativeDiagramMember(original) ? canonicalCoordinate(offset.x) : offset.x),
    ),
    canonicalCoordinate(
      element.position[1] +
        (isNativeDiagramMember(original) ? canonicalCoordinate(offset.y) : offset.y),
    ),
  ] as const;
  const group = groupId === undefined ? {} : { groupId };
  if (element.kind === "markdown") {
    const textGroup = textGroupId === undefined ? {} : { textGroupId };
    return { ...element, ...group, ...textGroup, id, position, source: `markdown/${id}.md` };
  }
  if (element.kind === "board") {
    return { ...remapBoardIds(element, createId, cardIds), ...group, id, position };
  }
  if (element.kind === "ink" && element.inkReplaySourceId !== undefined) {
    const { inkReplaySourceId: _recordedStroke, ...copy } = element;
    return { ...copy, ...group, id, position };
  }
  return { ...element, ...group, id, position };
}

function partitionLayers(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
  selectedFirst: boolean,
): readonly CanvasElement[] {
  const ordered = elementsByZ(elements);
  const selected = ordered.filter((element) => ids.has(element.id));
  const unselected = ordered.filter((element) => !ids.has(element.id));
  return normalizeZ(selectedFirst ? [...selected, ...unselected] : [...unselected, ...selected]);
}

function normalizeZ(elements: readonly CanvasElement[]): readonly CanvasElement[] {
  return elements.map((element, z) => (element.z === z ? element : { ...element, z }));
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
