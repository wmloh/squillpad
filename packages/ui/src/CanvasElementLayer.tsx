import { isNativeDiagramMember } from "@squillpad/core-model";
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";

import type {
  CanvasBounds,
  CanvasElement,
  CanvasPageLayout,
  CanvasStamp,
  StampElement,
  InkCanvasRecord,
  InkStyle,
  MarkdownCanvasRecord,
  MarkdownBoxAppearance,
  MarkdownColorStyleLibrary,
  ShapeCanvasRecord,
} from "@squillpad/core-model";
import { useReplayStrokeProgress, type InkPlayback } from "./ink-replay";
import {
  arrowCurve,
  countCanvasWork,
  boundsContainPoint,
  canonicalCoordinate,
  fitElementsInLayout,
  boxShapeCenter,
  elementBounds,
  isBoxShape,
  isPointShape,
  SHAPE_LABEL_MAX_LENGTH,
  isLockedElement,
  shapeRotation,
  type BoxShapeRecord,
  expandGroupedSelection,
  isCurvedArrow,
  isResizableElement,
  shapeEditPoints,
  shapeOutline,
  textBoxGroupInsertionY,
  textBoxGroupMemberIds,
} from "@squillpad/core-model";

import type { Camera, Point } from "./canvas-camera";
import { viewportToWorld } from "./canvas-camera";
import { MarkdownBlock } from "./MarkdownBlock";
import {
  BOARD_LOW_DETAIL_ZOOM,
  KanbanBoard,
  type BoardUpdate,
  type KanbanCanvasServices,
} from "./KanbanBoard";
import { normalizeMarkdownBlockHeight } from "./markdown-layout";
import type { MarkdownSearchBlock, MarkdownSearchMatch } from "./markdown-search";
import { outlineToSvgPath, renderInkPath, strokeOutline } from "./ink-engine";
import { randomId } from "./random-id";
import { LockIcon } from "./ToolIcon";
import { SourceTagView, TagReferenceView } from "./CanvasTagViews";
import { TABLE_FILL_OPACITY, tableSvgParts } from "./drawing-tools";
import { NativeLabel, NativePointShape, themedDiagramShape } from "./native-shape-rendering";
import type { LaserPointer } from "./canvas-types";

export type ResizeHandle = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

export interface ResizeDragShape {
  readonly bounds: CanvasBounds;
  readonly elementId: string;
  readonly handle: ResizeHandle;
  readonly pointerId: number;
  readonly point: Point;
  /** A rotated box resizes in its own frame from this starting record. */
  readonly rotatedShape?: BoxShapeRecord;
  readonly diagram?: { readonly groupId: string; readonly revision: string };
}

/** A select-tool rotation or triangle-vertex drag, measured from the starting record. */
export type ShapeEditDrag =
  | {
      readonly kind: "rotate";
      readonly element: ShapeCanvasRecord;
      readonly center: Point;
      readonly startAngle: number;
      readonly pointerId: number;
    }
  | {
      readonly kind: "vertex";
      readonly element: ShapeCanvasRecord;
      readonly index: number;
      readonly point: Point;
      readonly pointerId: number;
    };

export const RESIZE_HANDLES: readonly ResizeHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export interface CanvasElementLayerProps {
  readonly pageId: string;
  readonly transform: string;
  readonly visibleTextBoxGroups: readonly { readonly id: string; readonly bounds: CanvasBounds }[];
  readonly visibleElements: readonly CanvasElement[];
  readonly inkPlayback?: InkPlayback | undefined;
  readonly visibleSelectedElements: readonly CanvasElement[];
  readonly selectedElements: readonly CanvasElement[];
  readonly displayElements: readonly CanvasElement[];
  readonly effectiveSelectedIds: ReadonlySet<string>;
  readonly selectedTextGroupId: string | undefined;
  readonly cursorVisible: boolean;
  readonly cursorWorld: Point;
  readonly textGroupDropTargetId: string | undefined;
  readonly selectionZIndex: number;
  readonly diagramResize:
    | {
        readonly groupId: string;
        readonly revision: string;
        readonly elementId: string;
        readonly bounds: CanvasBounds;
      }
    | undefined;
  readonly onScaleDiagramByKeyboard: (handle: ResizeHandle, scale: number) => void;
  readonly readOnly: boolean;
  readonly dimmedElementIds: ReadonlySet<string> | undefined;
  /** The opacity of an object's layer, or undefined when the layer is fully opaque. */
  readonly layerOpacity?: (element: CanvasElement) => number | undefined;
  readonly tool: string;
  readonly hoveredId: string | undefined;
  readonly effectiveEditingMarkdownId: string | undefined;
  readonly markdownSearchBlocks: ReadonlyMap<string, MarkdownSearchBlock>;
  readonly activeMarkdownSearchElementId: string | undefined;
  readonly activeMarkdownSearchMatch: MarkdownSearchMatch | undefined;
  readonly markdownSearchQuery: string;
  readonly effectiveMarkdownBoxAppearance: MarkdownBoxAppearance;
  readonly effectiveMarkdownColorStyles: MarkdownColorStyleLibrary;
  readonly theme: "light" | "dark";
  readonly markdownSources: Readonly<Record<string, string>>;
  readonly surfaceRef: RefObject<HTMLDivElement | null>;
  readonly editorOverlayRef: RefObject<HTMLDivElement | null>;
  readonly elementsRef: MutableRefObject<readonly CanvasElement[]>;
  readonly cameraRef: MutableRefObject<Camera>;
  readonly gestureHistoryRef: MutableRefObject<string | undefined>;
  readonly resizeDragRef: MutableRefObject<ResizeDragShape | undefined>;
  readonly shapeEditDragRef: MutableRefObject<ShapeEditDrag | undefined>;
  readonly elementDragRef: MutableRefObject<
    | {
        readonly ids: ReadonlySet<string>;
        readonly pointerId: number;
        readonly point: Point;
        readonly attachableMarkdownId?: string;
        readonly textGroupMarkdownId?: string;
      }
    | undefined
  >;
  readonly localPoint: (clientX: number, clientY: number) => Point;
  readonly setSelectedTextGroupId: Dispatch<SetStateAction<string | undefined>>;
  readonly setSelectedIds: Dispatch<SetStateAction<ReadonlySet<string>>>;
  readonly setHoveredId: Dispatch<SetStateAction<string | undefined>>;
  readonly setEditingMarkdownId: Dispatch<SetStateAction<string | undefined>>;
  readonly sourcesRef: MutableRefObject<Readonly<Record<string, string>>>;
  readonly onMarkdownSourceChange?: (elementId: string, source: string) => void;
  readonly commitMarkdown: (elementId: string, source: string) => void;
  readonly removeMarkdown: (elementId: string) => void;
  readonly beginMarkdownEditing: (elementId: string) => void;
  readonly createTextGroup: (elementId: string) => void;
  readonly addTextGroupBlock: (elementId: string) => void;
  readonly detachTextGroupBlock: (elementId: string) => void;
  readonly changeMarkdownStyle: (elementId: string, styleId: string | undefined) => void;
  /** Applies one board edit to the latest copy of the board as one undo step. */
  readonly updateBoard: (boardId: string, update: BoardUpdate) => void;
  readonly updateLabel: (id: string, previous: string, source: string) => void;
  /** Moves content between boards and the canvas, and highlights a card reached from Home. */
  readonly boardCanvas?: KanbanCanvasServices;
  readonly onMarkdownHeightChange: (
    element: MarkdownCanvasRecord,
    bounds: CanvasBounds,
    height: number,
  ) => void;
  readonly loadImageForCanvas?: (asset: string) => Promise<Blob>;
  readonly activeInkPreviewRef: RefObject<HTMLDivElement | null>;
  readonly activeInkPreviewSvgRef: RefObject<SVGSVGElement | null>;
  readonly activeInkPreviewPathRef: RefObject<SVGPathElement | null>;
  readonly activeShape: ShapeCanvasRecord | undefined;
  /** Points already placed for a point-by-point shape; shows its preview as a silhouette. */
  readonly activeShapeGuide?: readonly Point[];
  readonly activePath:
    | { readonly kind: "eraser" | "lasso"; readonly points: readonly Point[] }
    | undefined;
  readonly activeSpace:
    | { readonly origin: Point; readonly vector: Point; readonly remove: boolean }
    | undefined;
  readonly visibleWorldBounds: CanvasBounds;
  readonly cameraZoom: number;
  readonly children?: ReactNode;
  readonly remoteLaserPointers: readonly LaserPointer[];
  readonly localLaserPointers: readonly LaserPointer[];
  readonly laserPointerDecaySeconds: number;
  readonly laserZIndex: number;
  /** A source tag pulsing after a tag jump arrived at it. */
  readonly arrivingTagId?: string | undefined;
  /** Follows a reference's target; references cannot be followed without it. */
  readonly onFollowTag?: ((target: string) => void) | undefined;
}

const LASER_POINTER_TIP_RADIUS = 5;

/**
 * Shades the band between the cut through the drag start and the cut through the pointer. Both
 * cuts run perpendicular to the drag and span the visible canvas.
 */
function InsertSpacePreview({
  space,
  visibleWorldBounds,
  cameraZoom,
}: {
  readonly space: { readonly origin: Point; readonly vector: Point; readonly remove: boolean };
  readonly visibleWorldBounds: CanvasBounds;
  readonly cameraZoom: number;
}) {
  const { origin, vector } = space;
  const length = Math.hypot(vector.x, vector.y);
  // A drag that has not moved yet shows a horizontal cut, as a downward drag would.
  const angle = length === 0 ? Math.PI / 2 : Math.atan2(vector.y, vector.x);
  const thickness = Math.max(2 / cameraZoom, length);
  // Long enough to cross the visible canvas from any point within it at any angle.
  const span = 2 * Math.hypot(visibleWorldBounds.width, visibleWorldBounds.height);
  const centerX = origin.x + vector.x / 2;
  const centerY = origin.y + vector.y / 2;
  return (
    <div
      className={`canvas-insert-space-preview${space.remove ? " is-removing" : ""}`}
      aria-hidden="true"
      style={{
        left: centerX - thickness / 2,
        top: centerY - span / 2,
        width: thickness,
        height: span,
        transform: `rotate(${angle}rad)`,
      }}
    />
  );
}
const TRIANGLE_FRAME_PADDING = 14;
const CURVED_ARROW_POINT_NAMES = ["start", "bend", "end"] as const;

export function CanvasElementLayer({
  pageId,
  arrivingTagId,
  onFollowTag,
  transform,
  visibleTextBoxGroups,
  visibleElements,
  inkPlayback,
  visibleSelectedElements,
  selectedElements,
  displayElements,
  effectiveSelectedIds,
  selectedTextGroupId,
  cursorVisible,
  cursorWorld,
  textGroupDropTargetId,
  selectionZIndex,
  diagramResize,
  onScaleDiagramByKeyboard,
  readOnly,
  dimmedElementIds,
  layerOpacity,
  tool,
  hoveredId,
  effectiveEditingMarkdownId,
  markdownSearchBlocks,
  activeMarkdownSearchElementId,
  activeMarkdownSearchMatch,
  markdownSearchQuery,
  effectiveMarkdownBoxAppearance,
  effectiveMarkdownColorStyles,
  theme,
  markdownSources,
  surfaceRef,
  editorOverlayRef,
  elementsRef,
  cameraRef,
  gestureHistoryRef,
  resizeDragRef,
  shapeEditDragRef,
  elementDragRef,
  localPoint,
  setSelectedTextGroupId,
  setSelectedIds,
  setHoveredId,
  setEditingMarkdownId,
  sourcesRef,
  onMarkdownSourceChange,
  commitMarkdown,
  removeMarkdown,
  beginMarkdownEditing,
  createTextGroup,
  addTextGroupBlock,
  detachTextGroupBlock,
  changeMarkdownStyle,
  updateBoard,
  updateLabel,
  boardCanvas,
  onMarkdownHeightChange,
  loadImageForCanvas,
  activeInkPreviewRef,
  activeInkPreviewSvgRef,
  activeInkPreviewPathRef,
  activeShape,
  activeShapeGuide,
  activePath,
  activeSpace,
  visibleWorldBounds,
  cameraZoom,
  children,
  remoteLaserPointers,
  localLaserPointers,
  laserPointerDecaySeconds,
  laserZIndex,
}: CanvasElementLayerProps) {
  const [editingLabel, setEditingLabel] = useState<string>();
  const selectionOverlays =
    selectedTextGroupId === undefined && !diagramResize ? visibleSelectedElements : [];
  const work = globalThis.__squillpadCanvasMeasurement?.work;
  if (work !== undefined) countCanvasWork(work, "rendering.recordsVisited", visibleElements.length);
  return (
    <div className="canvas-world" style={{ transform }}>
      {visibleTextBoxGroups.map((group) => (
        <div
          key={`text-group-${group.id}`}
          className={`canvas-text-box-group${selectedTextGroupId === group.id ? " is-selected" : ""}${cursorVisible && pointNearBounds(cursorWorld, group.bounds, 24) ? " is-pointer-near" : ""}${textGroupDropTargetId === group.id ? " is-drop-target" : ""}`}
          style={{
            left: group.bounds.x,
            top: group.bounds.y,
            width: group.bounds.width,
            height: group.bounds.height,
            zIndex: selectionZIndex,
          }}
        >
          {!readOnly && tool === "select" && (
            <button
              type="button"
              className="canvas-text-box-group-handle"
              aria-label="Select and move text box group"
              title="Select and move text box group; drop a text box here to attach it"
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const ids = expandGroupedSelection(
                  elementsRef.current,
                  textBoxGroupMemberIds(elementsRef.current, group.id),
                );
                setSelectedTextGroupId(group.id);
                setSelectedIds(ids);
                gestureHistoryRef.current = randomId();
                const point = viewportToWorld(
                  localPoint(event.clientX, event.clientY),
                  cameraRef.current,
                );
                elementDragRef.current = {
                  ids,
                  pointerId: event.pointerId,
                  point,
                };
                event.currentTarget.setPointerCapture(event.pointerId);
                surfaceRef.current?.focus({ preventScroll: true });
              }}
            />
          )}
          {textGroupDropTargetId === group.id && (
            <>
              <span
                className="canvas-text-box-group-drop-line"
                style={{
                  top:
                    (textBoxGroupInsertionY(displayElements, group.id, cursorWorld.y) ??
                      group.bounds.y) - group.bounds.y,
                }}
                aria-hidden="true"
              />
              <span className="canvas-text-box-group-drop-indicator" aria-hidden="true">
                Release to attach
              </span>
            </>
          )}
        </div>
      ))}
      {visibleElements.map((element) => {
        const bounds = elementBounds(element);
        const selected = effectiveSelectedIds.has(element.id);
        const showElementSelection =
          selected && selectedTextGroupId === undefined && !diagramResize;
        const searchBlock = markdownSearchBlocks.get(element.id);
        const isDimmed = dimmedElementIds?.has(element.id) === true;
        const locked = isLockedElement(element);
        const editing = !readOnly && !locked && editingLabel === element.id && tool === "select";
        return (
          <div
            key={element.id}
            data-canvas-element-id={element.id}
            tabIndex={isNativeDiagramMember(element) ? -1 : undefined}
            data-locked={locked ? "true" : undefined}
            className={`canvas-element kind-${element.kind} ${element.kind === "shape" && shapeRotation(element.geometry) !== 0 ? "is-rotated" : ""} ${element.kind === "shape" && shapeEditPoints(element).length > 0 ? "has-edit-points" : ""} ${showElementSelection ? "is-selected" : ""} ${hoveredId === element.id ? "is-hovered" : ""} ${effectiveEditingMarkdownId === element.id ? "is-editing" : ""} ${isDimmed ? "is-dimmed" : ""}`}
            style={{
              left: bounds.x,
              top: bounds.y,
              width: Math.max(1, bounds.width),
              height: Math.max(1, bounds.height),
              zIndex: element.z,
              opacity: elementOpacity(isDimmed, layerOpacity?.(element)),
            }}
            aria-label={`${locked ? "Locked " : ""}${element.kind} element`}
            onPointerEnter={() => {
              if (tool !== "select") setHoveredId(element.id);
            }}
            onPointerLeave={() =>
              setHoveredId((current) => (current === element.id ? undefined : current))
            }
            onClick={(event) => {
              if (
                readOnly ||
                tool !== "text" ||
                element.kind !== "markdown" ||
                isEditableTarget(event.target)
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              beginMarkdownEditing(element.id);
            }}
            onDoubleClick={(event) => {
              if (
                !readOnly &&
                !locked &&
                element.kind === "shape" &&
                element.geometry.kind === "label" &&
                !isNativeDiagramMember(element) &&
                tool === "select"
              ) {
                event.stopPropagation();
                setEditingLabel(element.id);
                return;
              }
              if (readOnly || element.kind !== "markdown" || (tool !== "select" && tool !== "text"))
                return;
              event.stopPropagation();
              beginMarkdownEditing(element.id);
            }}
          >
            {element.kind === "markdown" ? (
              <>
                <MarkdownBlock
                  editorLayoutKey={`${pageId}:${element.id}`}
                  captureDoubleClickCaret={
                    !readOnly && !locked && (tool === "select" || tool === "text")
                  }
                  searchMatchOffset={searchBlock?.matchOffset ?? 0}
                  searchQuery={markdownSearchQuery}
                  {...(activeMarkdownSearchElementId === element.id &&
                  activeMarkdownSearchMatch !== undefined
                    ? { activeSearchMatch: activeMarkdownSearchMatch.index }
                    : {})}
                  boxOpacity={effectiveMarkdownBoxAppearance.opacity}
                  fontSize={effectiveMarkdownBoxAppearance.fontSize}
                  theme={theme}
                  colorStyles={effectiveMarkdownColorStyles.styles}
                  {...(element.markdownStyleId === undefined
                    ? {}
                    : { markdownStyleId: element.markdownStyleId })}
                  {...(() => {
                    const colorStyle = effectiveMarkdownColorStyles.styles.find(
                      (style) => style.id === element.markdownStyleId,
                    );
                    return colorStyle === undefined ? {} : { colorStyle };
                  })()}
                  editing={effectiveEditingMarkdownId === element.id}
                  editorPortalTarget={editorOverlayRef.current}
                  source={markdownSources[element.id] ?? ""}
                  onChange={(source) => onMarkdownSourceChange?.(element.id, source)}
                  onCommit={(source) => commitMarkdown(element.id, source)}
                  onCreateTextGroup={() => createTextGroup(element.id)}
                  onAddTextGroupBlock={() => addTextGroupBlock(element.id)}
                  onDetachTextGroupBlock={() => detachTextGroupBlock(element.id)}
                  onMarkdownStyleChange={(styleId) => changeMarkdownStyle(element.id, styleId)}
                  onFinishEditing={() => {
                    if ((sourcesRef.current[element.id] ?? "").trim().length === 0) {
                      removeMarkdown(element.id);
                    }
                    setEditingMarkdownId(undefined);
                    surfaceRef.current?.focus({ preventScroll: true });
                  }}
                  onHeightChange={(height) => {
                    const normalizedHeight = normalizeMarkdownBlockHeight(height);
                    if (normalizedHeight === undefined) return;
                    onMarkdownHeightChange(element, bounds, normalizedHeight);
                  }}
                  {...(element.textGroupId === undefined
                    ? {}
                    : { textGroupId: element.textGroupId })}
                />
              </>
            ) : element.kind === "board" ? (
              <KanbanBoard
                board={element}
                editable={!readOnly && !locked && tool === "select"}
                navigable={readOnly || tool === "select"}
                lowDetail={cameraZoom * (element.scale ?? 1) < BOARD_LOW_DETAIL_ZOOM}
                onUpdate={(update) => updateBoard(element.id, update)}
                createId={randomId}
                noteSources={markdownSources}
                onNoteChange={onMarkdownSourceChange}
                canvas={boardCanvas}
              />
            ) : element.kind === "source-tag" ? (
              <SourceTagView
                element={element}
                pageId={pageId}
                arriving={arrivingTagId === element.id}
                fontSize={effectiveMarkdownBoxAppearance.fontSize}
              />
            ) : element.kind === "tag-reference" ? (
              <TagReferenceView element={element} pageId={pageId} onFollow={onFollowTag} />
            ) : editing && element.kind === "shape" && element.geometry.kind === "label" ? (
              <LabelSourceEditor
                source={element.geometry.text.source}
                onFinish={(previous, source, restoreFocus) => {
                  setEditingLabel(undefined);
                  if (source !== undefined) updateLabel(element.id, previous, source);
                  if (restoreFocus) surfaceRef.current?.focus({ preventScroll: true });
                }}
              />
            ) : (
              <CanvasElementView
                element={element}
                bounds={bounds}
                inkPlayback={inkPlayback}
                {...(loadImageForCanvas === undefined
                  ? {}
                  : { loadImageAsset: loadImageForCanvas })}
                renderTolerance={0.15 / Math.max(0.1, cameraZoom)}
              />
            )}
            {!readOnly &&
              showElementSelection &&
              !editing &&
              selectedElements.length === 1 &&
              !locked &&
              !isNativeDiagramMember(element) &&
              isResizableElement(element) &&
              (() => {
                const worldPoint = (event: ReactPointerEvent) =>
                  viewportToWorld(localPoint(event.clientX, event.clientY), cameraRef.current);
                const beginHandleDrag = (event: ReactPointerEvent) => {
                  event.preventDefault();
                  event.stopPropagation();
                  gestureHistoryRef.current = randomId();
                  surfaceRef.current?.setPointerCapture(event.pointerId);
                };
                const rotatedShape =
                  element.kind === "shape" &&
                  isBoxShape(element) &&
                  shapeRotation(element.geometry) !== 0
                    ? element
                    : undefined;
                const handles: readonly ResizeHandle[] =
                  element.kind === "source-tag" ? ["e", "w"] : RESIZE_HANDLES;
                const resizeHandles = handles.map((handle) => (
                  <button
                    key={handle}
                    type="button"
                    className={`canvas-resize-handle is-${handle}`}
                    aria-label={`Resize ${element.kind} element${handle === "se" ? "" : ` from ${resizeHandleLabel(handle)}`}`}
                    title={`Resize from ${resizeHandleLabel(handle)}${element.kind === "shape" ? "; Shift keeps proportions" : element.kind === "image" && handle.length === 2 ? "; keeps proportions" : ""}`}
                    onPointerDown={(event) => {
                      beginHandleDrag(event);
                      resizeDragRef.current = {
                        bounds,
                        elementId: element.id,
                        handle,
                        pointerId: event.pointerId,
                        point: worldPoint(event),
                        ...(rotatedShape === undefined ? {} : { rotatedShape }),
                      };
                    }}
                  />
                ));
                if (element.kind !== "shape") return resizeHandles;
                const geometry = element.geometry;
                const editPoints = shapeEditPoints(element);
                const frame = isBoxShape(element)
                  ? {
                      left: element.position[0] - bounds.x,
                      top: element.position[1] - bounds.y,
                      width: (geometry as { width: number }).width,
                      height: (geometry as { height: number }).height,
                      transform:
                        rotatedShape === undefined
                          ? undefined
                          : `rotate(${shapeRotation(geometry)}deg)`,
                    }
                  : editPoints.length > 0
                    ? // Keep frame handles clear of the point handles at its edges.
                      {
                        left: -TRIANGLE_FRAME_PADDING,
                        top: -TRIANGLE_FRAME_PADDING,
                        width: bounds.width + 2 * TRIANGLE_FRAME_PADDING,
                        height: bounds.height + 2 * TRIANGLE_FRAME_PADDING,
                      }
                    : { left: 0, top: 0, width: bounds.width, height: bounds.height };
                const rotatable =
                  geometry.kind !== "line" &&
                  geometry.kind !== "arrow" &&
                  geometry.kind !== "table";
                return (
                  <>
                    <div className="canvas-shape-frame" style={frame}>
                      {resizeHandles}
                      {rotatable && (
                        <button
                          type="button"
                          className="canvas-rotate-handle"
                          aria-label={`Rotate ${geometry.kind}`}
                          title="Rotate; Shift snaps to 15°"
                          onPointerDown={(event) => {
                            beginHandleDrag(event);
                            const point = worldPoint(event);
                            const center = isBoxShape(element)
                              ? boxShapeCenter(element)
                              : { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
                            shapeEditDragRef.current = {
                              kind: "rotate",
                              element,
                              center,
                              startAngle: Math.atan2(point.y - center.y, point.x - center.x),
                              pointerId: event.pointerId,
                            };
                          }}
                        />
                      )}
                    </div>
                    {editPoints.map((vertex, index) => {
                      const label =
                        geometry.kind === "triangle"
                          ? `Move triangle corner ${index + 1}`
                          : geometry.kind === "arrow"
                            ? `Move arrow ${CURVED_ARROW_POINT_NAMES[index] ?? "point"}`
                            : geometry.kind === "rectangle"
                              ? "Adjust corner radius"
                              : `Move ${geometry.kind} point ${index + 1}`;
                      return (
                        <button
                          key={`vertex-${index}`}
                          type="button"
                          className="canvas-vertex-handle"
                          style={{ left: vertex.x - bounds.x, top: vertex.y - bounds.y }}
                          aria-label={label}
                          title={geometry.kind === "triangle" ? "Move corner" : label}
                          onPointerDown={(event) => {
                            beginHandleDrag(event);
                            shapeEditDragRef.current = {
                              kind: "vertex",
                              element,
                              index,
                              point: worldPoint(event),
                              pointerId: event.pointerId,
                            };
                          }}
                        />
                      );
                    })}
                  </>
                );
              })()}
          </div>
        );
      })}
      {diagramResize && (
        <div
          className="canvas-selection-overlay kind-diagram"
          style={{
            left: diagramResize.bounds.x,
            top: diagramResize.bounds.y,
            width: diagramResize.bounds.width,
            height: diagramResize.bounds.height,
            zIndex: selectionZIndex,
          }}
        >
          {(["nw", "ne", "se", "sw"] as const).map((handle) => (
            <button
              key={handle}
              type="button"
              className={`canvas-resize-handle is-${handle}`}
              aria-label={`Scale diagram from ${resizeHandleLabel(handle)}`}
              title="Drag to scale proportionately. Press + or − while focused."
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                gestureHistoryRef.current = randomId();
                resizeDragRef.current = {
                  bounds: diagramResize.bounds,
                  elementId: diagramResize.elementId,
                  handle,
                  pointerId: event.pointerId,
                  point: viewportToWorld(
                    localPoint(event.clientX, event.clientY),
                    cameraRef.current,
                  ),
                  diagram: { groupId: diagramResize.groupId, revision: diagramResize.revision },
                };
                surfaceRef.current?.setPointerCapture(event.pointerId);
              }}
              onKeyDown={(event) => {
                if (event.ctrlKey || event.metaKey || event.altKey) return;
                if (event.key !== "+" && event.key !== "=" && event.key !== "-") return;
                event.preventDefault();
                event.stopPropagation();
                onScaleDiagramByKeyboard(handle, event.key === "-" ? 1 / 1.1 : 1.1);
              }}
            />
          ))}
        </div>
      )}
      {selectionOverlays.map((element) => {
        const bounds = elementBounds(element);
        const rotation =
          element.kind === "shape" && isBoxShape(element) ? shapeRotation(element.geometry) : 0;
        const frame =
          element.kind === "shape" && !isBoxShape(element) && shapeEditPoints(element).length > 0
            ? {
                x: bounds.x - TRIANGLE_FRAME_PADDING,
                y: bounds.y - TRIANGLE_FRAME_PADDING,
                width: bounds.width + 2 * TRIANGLE_FRAME_PADDING,
                height: bounds.height + 2 * TRIANGLE_FRAME_PADDING,
              }
            : rotation === 0 || element.kind !== "shape"
              ? bounds
              : {
                  x: element.position[0],
                  y: element.position[1],
                  width: (element.geometry as { width: number }).width,
                  height: (element.geometry as { height: number }).height,
                };
        return (
          <div
            key={`selection-${element.id}`}
            className={`canvas-selection-overlay kind-${element.kind}`}
            aria-hidden="true"
            style={{
              left: frame.x,
              top: frame.y,
              width: frame.width,
              height: frame.height,
              transform: rotation === 0 ? undefined : `rotate(${rotation}deg)`,
              zIndex: selectionZIndex,
            }}
          >
            {element.kind === "ink" && (
              <InkSelectionOutline
                element={element}
                bounds={bounds}
                renderTolerance={0.15 / Math.max(0.1, cameraZoom)}
              />
            )}
            {isLockedElement(element) && (
              // Counter-scaled so the badge keeps one screen size at every zoom.
              <span
                className="canvas-lock-badge"
                style={{
                  transform: `scale(${1 / Math.max(0.1, cameraZoom)})${rotation === 0 ? "" : ` rotate(${-rotation}deg)`}`,
                }}
              >
                <LockIcon />
              </span>
            )}
          </div>
        );
      })}
      <div
        ref={activeInkPreviewRef}
        className="canvas-element canvas-ink-preview"
        aria-hidden="true"
        hidden
      >
        <svg
          ref={activeInkPreviewSvgRef}
          className="canvas-vector"
          preserveAspectRatio="none"
          shapeRendering="geometricPrecision"
        >
          <path ref={activeInkPreviewPathRef} />
        </svg>
      </div>
      {activeShape !== undefined && (
        <CanvasElementPreview
          element={activeShape}
          className={`canvas-shape-preview${activeShapeGuide === undefined ? "" : " is-silhouette"}`}
        />
      )}
      {activeShapeGuide !== undefined && activeShapeGuide.length > 0 && (
        <svg
          className="canvas-path-preview kind-shape-guide"
          aria-hidden="true"
          style={{ zIndex: (activeShape?.z ?? 0) + 1 }}
        >
          {activeShapeGuide.length > 1 && (
            <path
              d={pointsToSvgPath(activeShapeGuide, false)}
              fill="none"
              strokeDasharray={`${6 / Math.max(0.1, cameraZoom)} ${4 / Math.max(0.1, cameraZoom)}`}
              strokeWidth={1.5 / Math.max(0.1, cameraZoom)}
            />
          )}
          {activeShapeGuide.map((point, index) => (
            <circle
              key={index}
              cx={point.x}
              cy={point.y}
              r={4 / Math.max(0.1, cameraZoom)}
              strokeWidth={2 / Math.max(0.1, cameraZoom)}
            />
          ))}
        </svg>
      )}
      {activePath?.kind === "lasso" && (
        <svg className="canvas-path-preview kind-lasso" aria-hidden="true">
          <path
            d={pointsToSvgPath(activePath.points, true)}
            fill="rgb(112 82 165 / 10%)"
            stroke="#7052a5"
            strokeDasharray="6 4"
            strokeWidth={2}
          />
        </svg>
      )}
      {activeSpace !== undefined && (
        <InsertSpacePreview
          space={activeSpace}
          visibleWorldBounds={visibleWorldBounds}
          cameraZoom={cameraZoom}
        />
      )}
      {children}
      {[...remoteLaserPointers, ...localLaserPointers]
        .filter((pointer) => pointer.points.length > 0)
        .map((pointer) => {
          const tip = pointer.points[pointer.points.length - 1] as Point;
          return (
            <svg
              key={pointer.id}
              className={`canvas-laser-trail ${pointer.active ? "is-active" : "is-fading"}`}
              style={{
                animationDuration: `${laserPointerDecaySeconds}s`,
                zIndex: laserZIndex,
              }}
              aria-hidden="true"
            >
              <path d={pointsToSvgPath(pointer.points, false)} stroke={pointer.color} />
              <circle
                cx={tip.x}
                cy={tip.y}
                r={LASER_POINTER_TIP_RADIUS / cameraZoom}
                fill={pointer.color}
              />
            </svg>
          );
        })}
    </div>
  );
}

type InkCursorTool = "pen" | "highlighter" | "eraser" | "laser";

export function InkToolCursor({
  position,
  style,
  tool,
  visible,
  zoom,
  zIndex,
  eraserWidth,
}: {
  readonly position: Point;
  readonly style: InkStyle;
  readonly tool: InkCursorTool;
  readonly visible: boolean;
  readonly zoom: number;
  readonly zIndex: number;
  readonly eraserWidth: number;
}) {
  const inkWidth = style.width;
  const toolWidth = tool === "eraser" ? eraserWidth : inkWidth;
  const size = tool === "laser" ? LASER_POINTER_TIP_RADIUS * 2 : Math.max(1, toolWidth * zoom);
  const halfSize = size / 2;
  const cursorStyle: CSSProperties = {
    left: position.x - halfSize,
    top: position.y - halfSize,
    width: size,
    height: size,
    opacity: visible ? 1 : 0,
    zIndex,
  };

  if (tool === "laser") {
    return (
      <svg
        className="canvas-ink-cursor canvas-ink-cursor-laser"
        style={cursorStyle}
        viewBox={`-${LASER_POINTER_TIP_RADIUS} -${LASER_POINTER_TIP_RADIUS} ${LASER_POINTER_TIP_RADIUS * 2} ${LASER_POINTER_TIP_RADIUS * 2}`}
        aria-hidden="true"
        focusable="false"
      >
        <circle r={LASER_POINTER_TIP_RADIUS} fill="#ef3e58" fillOpacity="0.55" />
      </svg>
    );
  }

  if (tool === "eraser") {
    const radius = Math.max(0.5, eraserWidth / 2);
    return (
      <svg
        className="canvas-ink-cursor canvas-ink-cursor-eraser"
        style={cursorStyle}
        viewBox={`-${radius} -${radius} ${radius * 2} ${radius * 2}`}
        aria-hidden="true"
        focusable="false"
      >
        <circle r={radius} fill="var(--app-accent)" fillOpacity="0.2" />
      </svg>
    );
  }

  if (tool === "highlighter") {
    const width = Math.max(1, 1 * zoom);
    const height = Math.max(1, inkWidth * zoom);
    const highlighterCursorStyle: CSSProperties = {
      left: position.x - width / 2,
      top: position.y - height / 2,
      width,
      height,
      opacity: visible ? 1 : 0,
      zIndex,
    };
    const cursorOpacity = Math.min(0.6, Math.max(0.22, style.opacity));
    return (
      <svg
        className="canvas-ink-cursor canvas-ink-cursor-highlighter"
        style={highlighterCursorStyle}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        shapeRendering="crispEdges"
        aria-hidden="true"
        focusable="false"
      >
        <rect width={width} height={height} fill={style.color} fillOpacity={cursorOpacity} />
      </svg>
    );
  }

  const outline = strokeOutline([[0, 0]], style.width, style.smoothing ?? 0.65, 0, false);
  const cursorOpacity = Math.min(0.6, Math.max(0.22, style.opacity));
  return (
    <svg
      className={`canvas-ink-cursor canvas-ink-cursor-${tool}`}
      style={cursorStyle}
      viewBox={`-${Math.max(0.5, inkWidth / 2)} -${Math.max(0.5, inkWidth / 2)} ${Math.max(1, inkWidth)} ${Math.max(1, inkWidth)}`}
      preserveAspectRatio="none"
      shapeRendering="geometricPrecision"
      aria-hidden="true"
      focusable="false"
    >
      <path d={outlineToSvgPath(outline)} fill={style.color} fillOpacity={cursorOpacity} />
    </svg>
  );
}

function LabelSourceEditor({
  source,
  onFinish,
}: {
  readonly source: string;
  readonly onFinish: (previous: string, source?: string, restoreFocus?: boolean) => void;
}) {
  const initial = useRef(source);
  const [draft, setDraft] = useState(source);
  const finished = useRef(false);
  const finish = (value?: string, restoreFocus = false) => {
    if (finished.current) return;
    finished.current = true;
    onFinish(initial.current, value, restoreFocus);
  };
  const editor = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    editor.current?.focus();
  }, []);
  return (
    <textarea
      ref={editor}
      aria-label="Edit diagram label"
      maxLength={SHAPE_LABEL_MAX_LENGTH}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => finish(draft)}
      onKeyDown={(event) => {
        if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
          event.preventDefault();
          event.stopPropagation();
          finish(event.key === "Escape" ? undefined : draft, true);
        }
      }}
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        resize: "none",
        font: "inherit",
        background: "var(--app-surface, Canvas)",
        color: "var(--app-text, CanvasText)",
      }}
    />
  );
}

export function CanvasElementView({
  element: record,
  bounds,
  loadImageAsset,
  renderTolerance = 0,
  inkPlayback,
}: {
  readonly element: CanvasElement;
  readonly bounds: CanvasBounds;
  readonly loadImageAsset?: (asset: string) => Promise<Blob>;
  readonly renderTolerance?: number;
  readonly inkPlayback?: InkPlayback | undefined;
}) {
  // Memoized so that label fitting only reruns when the stored record changes.
  const element = useMemo(
    () => (isNativeDiagramMember(record) ? themedDiagramShape(record) : record),
    [record],
  );
  const replayProgress = useReplayStrokeProgress(inkPlayback, element.id, element.kind !== "ink");
  if (replayProgress === 0) return null;
  if (element.kind === "markdown" || element.kind === "board") return null;
  if (element.kind === "source-tag") return <SourceTagView element={element} />;
  if (element.kind === "tag-reference") return <TagReferenceView element={element} />;
  if (element.kind === "image") {
    return (
      <LazyCanvasImage
        asset={element.asset}
        {...(loadImageAsset === undefined ? {} : { loadImageAsset })}
      />
    );
  }
  if (element.kind === "ink") {
    const stroke =
      replayProgress === 1
        ? element
        : {
            ...element,
            points: element.points.slice(
              0,
              1 + Math.floor((element.points.length - 1) * replayProgress),
            ),
          };
    return <InkStrokeVector element={stroke} bounds={bounds} renderTolerance={renderTolerance} />;
  }

  const { geometry, style } = element;
  if (isPointShape(element)) return <NativePointShape element={element} bounds={bounds} />;
  if (geometry.kind === "label")
    return <NativeLabel element={{ ...element, geometry }} bounds={bounds} />;
  if (geometry.kind === "line" || geometry.kind === "arrow") {
    const markerId = `arrow-${element.id}`;
    return (
      <svg
        className="canvas-vector"
        viewBox={`0 0 ${bounds.width} ${bounds.height}`}
        preserveAspectRatio="none"
      >
        {geometry.kind === "arrow" && (
          <defs>
            <marker
              id={markerId}
              markerWidth="5"
              markerHeight="5"
              refX="4"
              refY="2.5"
              orient="auto"
              markerUnits="strokeWidth"
            >
              <path d="M 0 0 L 5 2.5 L 0 5 Z" fill={style.strokeColor} />
            </marker>
          </defs>
        )}
        {isCurvedArrow(element) ? (
          <path
            d={curvedArrowSvgPath(element, bounds)}
            fill="none"
            stroke={style.strokeColor}
            strokeWidth={style.strokeWidth}
            strokeDasharray={style.dash?.join(" ")}
            strokeLinecap="round"
            opacity={style.opacity}
            markerEnd={`url(#${markerId})`}
          />
        ) : (
          <line
            x1={element.position[0] + geometry.start[0] - bounds.x}
            y1={element.position[1] + geometry.start[1] - bounds.y}
            x2={element.position[0] + geometry.end[0] - bounds.x}
            y2={element.position[1] + geometry.end[1] - bounds.y}
            stroke={style.strokeColor}
            strokeWidth={style.strokeWidth}
            strokeDasharray={style.dash?.join(" ")}
            opacity={style.opacity}
            markerEnd={geometry.kind === "arrow" ? `url(#${markerId})` : undefined}
          />
        )}
      </svg>
    );
  }
  const paint = {
    fill: style.fillColor ?? "none",
    stroke: style.strokeColor,
    strokeWidth: style.strokeWidth,
    opacity: style.opacity,
    strokeDasharray: style.dash?.join(" "),
  };
  if (geometry.kind === "table") {
    return (
      <svg
        className="canvas-vector"
        viewBox={`0 0 ${bounds.width} ${bounds.height}`}
        preserveAspectRatio="none"
      >
        {/* Group opacity keeps crossing borders from darkening where they overlap. */}
        <g
          stroke={style.strokeColor}
          strokeWidth={style.strokeWidth}
          strokeDasharray={style.dash?.join(" ")}
          opacity={style.opacity}
        >
          {tableSvgParts({ ...element, geometry }, bounds).map((part, index) =>
            part.kind === "rect" ? (
              <rect
                key={index}
                x={part.x}
                y={part.y}
                width={part.width}
                height={part.height}
                rx={part.radius > 0 ? part.radius : undefined}
                fill={style.fillColor ?? "none"}
                fillOpacity={TABLE_FILL_OPACITY}
              />
            ) : (
              <line key={index} x1={part.x1} y1={part.y1} x2={part.x2} y2={part.y2} />
            ),
          )}
        </g>
      </svg>
    );
  }
  if (geometry.kind === "triangle") {
    return (
      <svg
        className="canvas-vector"
        viewBox={`0 0 ${bounds.width} ${bounds.height}`}
        preserveAspectRatio="none"
      >
        <polygon
          points={shapeOutline(element)
            .map((point) => `${point.x - bounds.x},${point.y - bounds.y}`)
            .join(" ")}
          strokeLinejoin="round"
          {...paint}
        />
      </svg>
    );
  }
  if (geometry.kind !== "rectangle" && geometry.kind !== "ellipse") return null;
  // Box shapes draw in their unrotated frame, offset inside the rotated bounds.
  const left = element.position[0] - bounds.x;
  const top = element.position[1] - bounds.y;
  const rotation = geometry.rotation ?? 0;
  const transform =
    rotation === 0
      ? undefined
      : `rotate(${rotation} ${left + geometry.width / 2} ${top + geometry.height / 2})`;
  return (
    <svg
      className="canvas-vector"
      viewBox={`0 0 ${bounds.width} ${bounds.height}`}
      preserveAspectRatio="none"
    >
      {geometry.kind === "rectangle" ? (
        <rect
          x={left + style.strokeWidth / 2}
          y={top + style.strokeWidth / 2}
          width={Math.max(0, geometry.width - style.strokeWidth)}
          height={Math.max(0, geometry.height - style.strokeWidth)}
          transform={transform}
          rx={geometry.radius}
          {...paint}
        />
      ) : (
        <ellipse
          cx={left + geometry.width / 2}
          cy={top + geometry.height / 2}
          rx={Math.max(0, (geometry.width - style.strokeWidth) / 2)}
          ry={Math.max(0, (geometry.height - style.strokeWidth) / 2)}
          transform={transform}
          {...paint}
        />
      )}
    </svg>
  );
}

function LazyCanvasImage({
  asset,
  loadImageAsset,
}: {
  readonly asset: string;
  readonly loadImageAsset?: (asset: string) => Promise<Blob>;
}) {
  const [source, setSource] = useState<string>();
  const loaderRef = useRef(loadImageAsset);
  loaderRef.current = loadImageAsset;
  useEffect(() => {
    const loader = loaderRef.current;
    if (loader === undefined) return;
    let disposed = false;
    let url: string | undefined;
    loader(asset).then(
      (blob) => {
        if (disposed) return;
        url = URL.createObjectURL(blob);
        setSource(url);
      },
      // An unavailable asset leaves the image empty rather than an unhandled rejection.
      () => undefined,
    );
    return () => {
      disposed = true;
      if (url !== undefined) URL.revokeObjectURL(url);
    };
  }, [asset]);
  return <img className="canvas-image" src={source} alt="" draggable={false} />;
}

/** An SVG path for a curved arrow's shaft, relative to `origin`. */
export function curvedArrowSvgPath(
  element: Parameters<typeof arrowCurve>[0],
  origin: { readonly x: number; readonly y: number },
): string {
  const { start, control, end } = arrowCurve(element);
  const point = (value: Point) => `${value.x - origin.x} ${value.y - origin.y}`;
  return `M ${point(start)} Q ${point(control)} ${point(end)}`;
}

function CanvasElementPreview({
  element,
  className,
  renderTolerance = 0,
}: {
  readonly element: StampElement;
  readonly className: string;
  readonly renderTolerance?: number;
}) {
  const bounds = elementBounds(element);
  return (
    <div
      className={`canvas-element ${className}`}
      style={{
        left: bounds.x,
        top: bounds.y,
        width: Math.max(1, bounds.width),
        height: Math.max(1, bounds.height),
        zIndex: element.z,
      }}
      aria-hidden="true"
    >
      <CanvasElementView element={element} bounds={bounds} renderTolerance={renderTolerance} />
    </div>
  );
}

/** Draw the saved geometry once and translate it with the current placement point. */
const StampPlacementContents = memo(function StampPlacementContents({
  stamp,
  renderTolerance,
}: {
  readonly stamp: CanvasStamp;
  readonly renderTolerance: number;
}) {
  return stamp.elements.map((element) => (
    <CanvasElementPreview
      key={element.id}
      element={{ ...element, id: `stamp-preview-${stamp.id}-${element.id}` }}
      className="canvas-stamp-placement-element"
      renderTolerance={renderTolerance}
    />
  ));
});

export function CanvasStampPlacementPreview({
  stamp,
  point,
  pageLayout,
  zIndex,
  cameraZoom,
}: {
  readonly stamp: CanvasStamp;
  readonly point: Point;
  readonly pageLayout: CanvasPageLayout | undefined;
  readonly zIndex: number;
  readonly cameraZoom: number;
}) {
  const origin = { x: canonicalCoordinate(point.x), y: canonicalCoordinate(point.y) };
  if (pageLayout !== undefined) {
    // Use the same common translation as the eventual paste near bounded page edges.
    const translated = stamp.elements.map((element) => ({
      ...element,
      position: [
        canonicalCoordinate(element.position[0] + origin.x),
        canonicalCoordinate(element.position[1] + origin.y),
      ] as const,
    }));
    const fitted = fitElementsInLayout(translated, pageLayout);
    const first = stamp.elements[0];
    const placed = fitted?.[0];
    if (first === undefined || placed === undefined) return null;
    origin.x = placed.position[0] - first.position[0];
    origin.y = placed.position[1] - first.position[1];
  }
  return (
    <div
      className="canvas-stamp-placement-preview"
      aria-hidden="true"
      style={{ transform: `translate(${origin.x}px, ${origin.y}px)`, zIndex }}
    >
      <StampPlacementContents stamp={stamp} renderTolerance={0.15 / Math.max(0.1, cameraZoom)} />
    </div>
  );
}

function InkSelectionOutline({
  element,
  bounds,
  renderTolerance,
}: {
  readonly element: InkCanvasRecord;
  readonly bounds: CanvasBounds;
  readonly renderTolerance: number;
}) {
  const points = element.points.map(
    (point) =>
      [
        element.position[0] + point[0] - bounds.x,
        element.position[1] + point[1] - bounds.y,
      ] as const,
  );
  const outline = strokeOutline(
    points,
    element.style.width,
    element.style.smoothing ?? 0.65,
    renderTolerance,
    element.style.highlighter,
  );
  const path = outlineToSvgPath(outline);
  return (
    <svg
      className="canvas-selection-outline"
      viewBox={`0 0 ${bounds.width} ${bounds.height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path
        d={path}
        fill="none"
        stroke="white"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="4"
        vectorEffect="non-scaling-stroke"
      />
      <path
        d={path}
        fill="none"
        stroke="#7052a5"
        strokeDasharray="6 4"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function InkStrokeVector({
  element,
  bounds,
  renderTolerance = 0,
}: {
  readonly element: InkCanvasRecord;
  readonly bounds: CanvasBounds;
  readonly renderTolerance?: number;
}) {
  const path = renderInkPath(element, bounds, renderTolerance);
  return (
    <svg
      className="canvas-vector"
      viewBox={`0 0 ${bounds.width} ${bounds.height}`}
      preserveAspectRatio="none"
      shapeRendering="geometricPrecision"
    >
      <path d={path} fill={element.style.color} opacity={element.style.opacity} />
    </svg>
  );
}

export function pointsToSvgPath(points: readonly Point[], closed: boolean): string {
  if (points.length === 0) return "";
  const commands = points.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`);
  return `${commands.join(" ")}${closed && points.length > 2 ? " Z" : ""}`;
}

export function resizeHandleLabel(handle: ResizeHandle): string {
  return (
    {
      n: "top edge",
      ne: "top-right corner",
      e: "right edge",
      se: "bottom-right corner",
      s: "bottom edge",
      sw: "bottom-left corner",
      w: "left edge",
      nw: "top-left corner",
    } as const
  )[handle];
}

export function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(
      "input, textarea, select, .dropdown, [contenteditable='true'], [data-canvas-editor='active']",
    ) !== null
  );
}

function pointNearBounds(point: Point, bounds: CanvasBounds, padding: number): boolean {
  return boundsContainPoint(
    {
      x: bounds.x - padding,
      y: bounds.y - padding,
      width: bounds.width + padding * 2,
      height: bounds.height + padding * 2,
    },
    point,
  );
}

function elementOpacity(dimmed: boolean, layer: number | undefined): number | undefined {
  if (!dimmed && layer === undefined) return undefined;
  return (dimmed ? 0.25 : 1) * (layer ?? 1);
}
