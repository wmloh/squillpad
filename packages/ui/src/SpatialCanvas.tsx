import { ConfirmationDialog } from "./ConfirmationDialog";
import {
  MarkdownDocumentView,
  type MarkdownDocumentBlock,
  type MarkdownDocumentPanes,
} from "./MarkdownDocumentView";
import { findMarkdownFragmentTarget } from "./markdown-fragments";
import { ToolIcon } from "./ToolIcon";
import {
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ForwardedRef,
  type PointerEvent,
  type RefObject,
  type ReactNode,
} from "react";

import {
  DEFAULT_LAYERS,
  DEFAULT_LAYER,
  layerIdOf,
  type CanvasLayer,
  DEFAULT_MARKDOWN_BOX_APPEARANCE,
  EMPTY_MARKDOWN_COLOR_STYLE_LIBRARY,
  DEFAULT_LASER_POINTER_SETTINGS,
  DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER,
  chordFromKeyEvent,
  shortcutCommandsByChord,
  type ShortcutCommandId,
  attachTextBoxGroupBlock,
  boardCardFromMarkdown,
  boardCardsFromText,
  boardLayout,
  BOARD_SCALE_MAX,
  BOARD_SCALE_MIN,
  createBoardRecord,
  boardDuplicateSource,
  deleteBoardCard,
  duplicateElements,
  insertBoardCardDrafts,
  matchTemplateLayers,
  type BoardCanvasRecord,
  type BoardCardDraft,
  boundsContainPoint,
  boundsOverlap,
  bringForward,
  bringToFront,
  canonicalCoordinate,
  captureCanvasStamp,
  isStampElement,
  stampElementsAt,
  CanvasSpatialIndex,
  deleteElements,
  withUniqueSourceTagIds,
  SOURCE_TAG_MIN_WIDTH,
  sourceTagWidth,
  type SourceTagCanvasRecord,
  type TagReferenceCanvasRecord,
  detachTextBoxGroupBlock,
  elementBounds,
  elementFitsLayout,
  elementsByZ,
  expandGroupedSelection,
  fitElementsInLayout,
  groupElements,
  insertElement,
  insertTextBoxGroupBlock,
  isLockedElement,
  isNativeDiagramMember,
  detachNativeDiagramMember,
  materializeNativeDiagram,
  serializeCanonicalJson,
  diagramHeaderChanged,
  scaleDiagramDocument,
  type DiagramDocument,
  type CanvasStamp,
  reconstructNativeDiagram,
  layoutContentBottom,
  scrollPageHeight,
  deletePage,
  insertPage,
  movePage,
  pageElements,
  nearestPageIndex,
  PAGE_GAP,
  pageCountForSlots,
  pageIndexesInSpan,
  pageRectangle,
  pageIsEmpty,
  pageStackHeight,
  removePage,
  type PageStackEdit,
  markdownSourceIds,
  moveShapeEditPoint,
  isShapeGeometry,
  arrowPoints,
  preserveLockedElements,
  resizeBoxShapeInFrame,
  resizeElement,
  rotatePoint,
  rotateShape,
  sendBackward,
  shapeEditPoints,
  shapeRotation,
  sendToBack,
  setElementsLocked,
  setMarkdownColorStyle,
  assignTextBoxGroup,
  textBoxGroupBlocks,
  textBoxGroupBounds,
  ungroupElements,
  unlockedElementIds,
  type CanvasBounds,
  type CanvasElement,
  type CanvasFlow,
  type CanvasPageLayout,
  type CanvasPageSize,
  type InkCanvasRecord,
  type InkPoint,
  type DrawingPalettePreferences,
  type DrawingPaletteSlot,
  type MarkdownBoxAppearance,
  type MarkdownColorStyleLibrary,
  type ProfileDrawingPalettes,
  type ProfileTablePreferences,
  type ShapeCanvasRecord,
  type ShapeStyle,
  type TableShapeRecord,
  localIsoDate,
} from "@squillpad/core-model";

import {
  constrainPageCamera,
  fitCamera,
  panCamera,
  viewportToWorld,
  viewportWorldBounds,
  zoomCameraAt,
  type Bounds,
  type Camera,
  type Point,
} from "./canvas-camera";
import { CanvasRadialHold } from "./canvas-radial-hold";
import { CanvasNavigationGesture } from "./canvas-navigation-gesture";
import { CanvasTwoFingerTap } from "./canvas-two-finger-tap";
import { keyboardPanDelta, useCanvasCamera } from "./useCanvasCamera";
import { selectCanvasElement, selectCanvasLasso } from "./canvas-selection-gesture";
import { randomId } from "./random-id";
import { KanbanBoardContext, KanbanCardDetails } from "./KanbanCardDetails";
import type { CanvasExportRegionMode } from "./CanvasFileMenu";
import { captureSelection, createCanvasClipboardCommands } from "./canvas-clipboard-commands";
import { applyClipboardBatch, prepareClipboardBatch } from "./canvas-clipboard";
import {
  captureTemplateSelection,
  prepareTemplateBatch,
  type CanvasTemplateInsertion,
  type CanvasTemplateServices,
  type TemplateAnchor,
} from "./canvas-templates";
import { createCanvasFileCommands } from "./canvas-file-commands";
import { CanvasSession, type CanvasHistorySnapshot } from "./canvas-history";
import { Dropdown } from "./Dropdown";
import { HoldToConfirmButton } from "./HoldToConfirmButton";
import { TableSettingsPanel } from "./TableSettingsPanel";
import {
  closeAnimatedMenu,
  dismissAnimatedMenuFromInteraction,
  prepareAnimatedMenu,
  refreshAnimatedMenuOrigin,
} from "./animated-menu";
import { clampInkWidth, clampShapeWidth } from "./drawing-limits";
import {
  acceptsDrawingPointer,
  constrainCurvedArrowEnd,
  createCurvedArrowRecord,
  createShapeRecord,
  createTableRecord,
  elementContainsSelectionPoint,
  eraseElements,
  updateSelectedInkStyle,
  updateSelectedShapeStyle,
  updateSelectedTableGeometry,
  updateSelectedTableStyle,
  type ShapeTool,
  type TableGeometryPatch,
} from "./drawing-tools";
import {
  HIGHLIGHTER_WIDTH_MAX,
  HIGHLIGHTER_WIDTH_MIN,
  HIGHLIGHTER_WIDTH_STEP,
  DEFAULT_PROFILE_DRAWING_PALETTES,
  addPaletteSlot,
  canAddPaletteSlot,
  canRemovePaletteSlot,
  INK_WIDTH_MAX,
  INK_WIDTH_MIN,
  loadDrawingPreferences,
  normalizeTablePreferences,
  saveDrawingPreferences,
  SHAPE_WIDTH_MAX,
  tablePreferences,
  type DrawingPreferences,
  type DrawingPaletteKind,
  type DrawingTool,
  removePaletteSlot,
} from "./drawing-preferences";
import { CanvasFloatingPalette } from "./CanvasFloatingPalette";
import {
  readFloatingPaletteLayout,
  writeFloatingPaletteLayout,
  type FloatingPaletteLayout,
} from "./floating-palette-layout";
import { searchMarkdown, type MarkdownSearchResult } from "./markdown-search";
import { applyGeometryPreviews, type GeometryPreview } from "./geometry-preview";
import { ActiveInkStroke, createInkRecord, pointerSampleToWorld } from "./ink-engine";
import { buildInkPlayback, useInkRecording, type InkPlayback } from "./ink-replay";
import { InkShapeGesture, inkShapeRecord } from "./ink-shape-gesture";
import {
  CanvasPerformanceInstrumentation,
  type CanvasPerformanceSnapshot,
} from "./performance-instrumentation";
import {
  CanvasElementLayer,
  CanvasStampPlacementPreview,
  type ShapeEditDrag,
  type ResizeDragShape,
  type ResizeHandle,
  InkToolCursor as CanvasInkToolCursor,
  pointsToSvgPath as canvasPointsToSvgPath,
} from "./CanvasElementLayer";
import {
  CanvasContextMenu,
  type CanvasContextMenuItem,
  type CanvasContextMenuState,
} from "./CanvasContextMenu";
import {
  BoardToolIcon,
  SourceTagIcon,
  TableToolIcon,
  TagReferenceIcon,
  TemplateIcon,
  TextToolIcon,
} from "./canvas-tool-icons";
import {
  cameraCentredAt,
  planTagTravel,
  TAG_ARRIVAL_PULSE_MS,
  useCanvasTags,
  type TagArrival,
} from "./canvas-tag-navigation";
import { TagRegistryContext } from "./tag-registry";
import { TagReferenceContext, type TagReferenceServices } from "./tag-references";
import { prefersReducedMotion } from "./motion";
import {
  CanvasRadialToolbar,
  RADIAL_MENU_EXTENT_SCREEN_PX,
  type RadialMenuState,
  type RadialSectorGlow,
} from "./CanvasRadialToolbar";
import { canUseCanvasTool, toolForCommand, type CanvasTool as Tool } from "./canvas-tool-actions";
import { useShortcutBindings } from "./keyboard-shortcut-context";
import { CanvasToolbar } from "./CanvasToolbar";
import { DiagramEditor } from "./diagram/DiagramEditor";
import type {
  DiagramDraft,
  DiagramCanvasState,
  DiagramEditorServices,
  DiagramEditTarget,
} from "./diagram/diagram-editor-services";
import {
  copyLayerName,
  insertLayerAbove,
  layerView,
  orderWithinLayers,
  onLayer,
} from "./canvas-layers";
import { LayersPanel } from "./LayersPanel";
import { CanvasStampsPanel, StampIcon, type CanvasStampServices } from "./CanvasStampsPanel";
import { canvasControlSide } from "./layers-panel-layout";
import { ActiveLayerPicker } from "./ActiveLayerPicker";
import { CanvasMinimap } from "./CanvasMinimap";
import { cameraCenteredOn } from "./canvas-minimap";
import { registerEscapeInterceptor, useEscapeLayer } from "./escape-stack";
import { usePageLinks } from "./page-links";
import {
  BOARD_LOW_DETAIL_ZOOM,
  dropTarget as boardDropTarget,
  type BoardBlockDrop,
  type BoardUpdate,
  type KanbanCanvasServices,
} from "./KanbanBoard";
import type { CanvasPaper, LaserPointer, RestorableImageAsset } from "./canvas-types";
import {
  describeElementChanges,
  reconcileElementSources,
  type CanvasElementsChange,
} from "./canvas-element-changes";
import {
  describeCanvasOperationFailure,
  type CanvasOperation,
  type CanvasOperationFailure,
} from "./canvas-operation-failure";
export interface SpatialCanvasProps {
  readonly pageBackground?: CanvasBackground;
  readonly session?: CanvasSession;
  readonly children?: ReactNode;
  readonly camera?: Camera;
  /**
   * A view captured with `captureView` to restore when the canvas mounts, in place of the opening
   * fit.
   */
  readonly initialView?: CanvasView;
  readonly layers?: readonly CanvasLayer[] | undefined;
  readonly contentBounds?: Bounds;
  readonly pageSize?: CanvasPageSize;
  /** How a bounded page extends vertically; scroll pages grow with their content. */
  readonly pageFlow?: CanvasFlow;
  /** Slot IDs of a discrete page stack, one per page; missing or empty means one page. */
  readonly pageSlots?: readonly string[] | undefined;
  /** Fixed content drawn behind the canvas, which also sets the content theme. */
  readonly paper?: CanvasPaper | undefined;
  /**
   * Gives a new slot the same paper content as an existing one before the canvas inserts it.
   * Resolves to false when that failed; the owner reports the reason.
   */
  readonly onDuplicatePaperSheet?: (slotId: string, newSlotId: string) => Promise<boolean>;
  /** Element IDs to render at reduced opacity for visual comparison views. */
  readonly dimmedElementIds?: ReadonlySet<string>;
  readonly elements?: readonly CanvasElement[];
  readonly fullscreen?: boolean;
  readonly exportRegionMode?: CanvasExportRegionMode;
  readonly markdownSearchActiveIndex?: number;
  readonly markdownSearchInputRef?: RefObject<HTMLInputElement | null>;
  readonly markdownSearchQuery?: string;
  /**
   * Precomputed `searchMarkdown` result for these elements, sources and query, so a parent's
   * search controls share the same ordered matches. Computed locally when omitted.
   */
  readonly markdownSearchResult?: MarkdownSearchResult;
  readonly markdownBoxAppearance?: MarkdownBoxAppearance;
  readonly markdownColorStyles?: MarkdownColorStyleLibrary;
  readonly markdownSources?: Readonly<Record<string, string>>;
  readonly loadImageAsset?: (asset: string) => Promise<Blob>;
  readonly saveImageAsset?: (blob: Blob) => Promise<string>;
  /**
   * Ensures the host has these image assets before an undo or redo republishes references to them,
   * re-uploading retained bytes when storage cleanup removed a file. Rejects when one cannot be
   * restored, leaving the history step unapplied.
   */
  readonly restoreImageAssets?: (assets: readonly RestorableImageAsset[]) => Promise<void>;
  readonly laserPointerDecaySeconds?: number;
  readonly keyboardPanSpeedMultiplier?: number;
  readonly remoteGeometryPreviews?: readonly GeometryPreview[];
  readonly remoteLaserPointers?: readonly LaserPointer[];
  readonly theme?: "light" | "dark";
  /**
   * Publishes the canonical elements after an edit. Without a layer change, `change` names the
   * records inserted, updated and removed relative to the `elements` prop.
   */
  readonly onElementsChange?: (
    elements: readonly CanvasElement[],
    layers?: readonly CanvasLayer[],
    change?: CanvasElementsChange,
    /** Present when a discrete page was inserted or removed with these elements. */
    pageSlots?: readonly string[],
  ) => void;
  readonly onCameraChange?: (camera: Camera) => void;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
  readonly onExportRegionModeChange?: (mode: CanvasExportRegionMode) => void;
  readonly onMarkdownCommit?: (elementId: string, source: string) => void;
  readonly onMarkdownSearchActiveIndexChange?: (index: number) => void;
  readonly onMarkdownSearchQueryChange?: (query: string) => void;
  readonly onMarkdownSourceChange?: (elementId: string, source: string) => void;
  readonly onMarkdownEditingChange?: (editing: boolean) => void;
  readonly onMarkdownColorStylesChange?: (library: MarkdownColorStyleLibrary) => void;
  readonly onGeometryPreviewChange?: (preview: GeometryPreview | undefined) => void;
  readonly onLaserPointerChange?: (pointers: readonly LaserPointer[]) => void;
  readonly onSelectionChange?: (selectedCount: number) => void;
  /** Shared template picker and saver; template commands are hidden when omitted. */
  readonly templates?: CanvasTemplateServices;
  readonly stamps?: CanvasStampServices;
  readonly diagrams?: DiagramEditorServices | undefined;
  readonly onPictureInPictureCapture?: (capture: PictureInPictureCapture) => void;
  readonly onPerformanceMetrics?: (metrics: CanvasPerformanceSnapshot) => void;
  /**
   * Reports a failed import, clipboard or export command once. Cancellations are not reported, and
   * a supplied retry only acts while the canvas still shows the page where the failure happened.
   */
  readonly onOperationError?: (failure: CanvasOperationFailure) => void;
  readonly drawingPreferences?: DrawingPreferences;
  readonly onDrawingPreferencesChange?: (preferences: DrawingPreferences) => void;
  readonly profileDrawingPalettes?: ProfileDrawingPalettes;
  readonly onProfileDrawingPalettesChange?: (palettes: ProfileDrawingPalettes) => void;
  readonly performanceInstrumentation?: CanvasPerformanceInstrumentation;
  readonly palmRejection?: boolean;
  readonly penDrawsTouchNavigates?: boolean;
  /** Render a non-interactive camera view without canvas controls. */
  readonly presentationOnly?: boolean;
  readonly readOnly?: boolean;
  readonly allowLaserPointer?: boolean;
  readonly toolbarHeight?: number;
  readonly pageId: string;
}

export interface PictureInPictureCapture {
  readonly bounds: Bounds;
  readonly viewportSize: Readonly<{ width: number; height: number }>;
}

export type CanvasBackground = "blank" | "ruled" | "grid";

export const DEFAULT_CANVAS_TOOLBAR_HEIGHT = 44;
export const CANVAS_TOOLBAR_HEIGHT_MIN = 24;
export const CANVAS_TOOLBAR_HEIGHT_MAX = 120;

/** The part of an uncontrolled canvas view that survives unmounting and remounting a page. */
export interface CanvasView {
  readonly camera: Camera;
  readonly selectedIds: readonly string[];
}

export interface SpatialCanvasHandle {
  /** Returns the current camera and selection for a later `initialView`. */
  readonly captureView: () => CanvasView;
  readonly confirmLeaveInkRecording: (confirm: () => void) => boolean;
  /**
   * Centers an element after the page's opening fit, for example a block opened from a list. For a
   * board, `cardId` centers and briefly highlights one card.
   */
  readonly centerElement: (elementId: string, cardId?: string) => void;
  readonly exportMarkdownPage: () => void;
  readonly exportPng: () => Promise<void>;
  readonly exportPdf: () => Promise<void>;
  readonly exportSvg: () => void;
  readonly openMarkdownImport: () => void;
}

export function clampCanvasToolbarHeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CANVAS_TOOLBAR_HEIGHT;
  return Math.min(
    CANVAS_TOOLBAR_HEIGHT_MAX,
    Math.max(CANVAS_TOOLBAR_HEIGHT_MIN, Math.round(value)),
  );
}

export type {
  CanvasPaper,
  CanvasPaperView,
  LaserPointer,
  RestorableImageAsset,
} from "./canvas-types";

/** Pause after the last keyboard scaling press before the combined change is saved. */
const DIAGRAM_KEY_SCALE_DELAY = 250;

interface ElementDrag {
  readonly ids: ReadonlySet<string>;
  readonly pointerId: number;
  readonly point: Point;
  readonly attachableMarkdownId?: string;
  readonly textGroupMarkdownId?: string;
}

interface ActivePath {
  readonly additive?: boolean;
  readonly kind: "eraser" | "lasso";
  readonly pointerId: number;
  readonly points: readonly Point[];
}

interface ActiveSpace {
  readonly origin: Point;
  readonly vector: Point;
  readonly remove: boolean;
  readonly pointerId: number;
}

interface ActiveShape {
  readonly id: string;
  readonly pointerId: number;
  readonly kind: ShapeTool | "table";
  readonly start: Point;
  readonly end: Point;
  readonly constrained: boolean;
}

/**
 * A curved arrow placed point by point: a press sets the start, a drag or a later click sets the
 * end, and a final click sets the bend. `cursor` is the point still being chosen.
 */
interface CurvedArrowDraft {
  readonly id: string;
  readonly start: Point;
  readonly end?: Point;
  readonly cursor: Point;
  readonly constrained: boolean;
  /** The pointer pressed for the current point, if any. */
  readonly pointerId?: number;
}

interface ActivePictureInPicture {
  readonly pointerId: number;
  readonly start: Point;
  readonly end: Point;
  readonly viewportStart: Point;
  readonly viewportEnd: Point;
}

const CULLING_MARGIN_SCREEN_PX = 320;
const TABLE_MINIMUM_DRAG_SCREEN_PX = 6;
const LAYERS_PANEL_STORAGE_KEY = "squillpad:layers-panel";
/** Cell size of a table placed from the context menu, which has no drag to size it. */
const TABLE_PLACED_CELL_WIDTH = 96;
const TABLE_PLACED_CELL_HEIGHT = 40;
const MAX_LASER_TRACE_POINTS = 4096;
const ELEMENT_DRAG_THRESHOLD_SCREEN_PX = 4;
/** How far, in screen pixels, a curved arrow's end must be from its start to be placed. */
const CURVED_ARROW_MIN_SCREEN_PX = 8;
const ROTATION_SNAP_DEGREES = 15;

/** World-space canvas with editing controls or a read-only pan and zoom surface. */
export const SpatialCanvas = forwardRef<SpatialCanvasHandle, SpatialCanvasProps>(SpatialCanvasImpl);

function SpatialCanvasImpl(
  {
    pageBackground = "grid",
    theme = "light",
    session,
    children,
    camera: controlledCamera,
    initialView,
    contentBounds,
    pageSize,
    pageFlow,
    pageSlots,
    paper,
    onDuplicatePaperSheet,
    dimmedElementIds,
    elements: allElements = [],
    layers = DEFAULT_LAYERS,
    fullscreen = false,
    exportRegionMode: controlledExportRegionMode,
    markdownSearchActiveIndex: controlledMarkdownSearchActiveIndex,
    markdownSearchInputRef: providedMarkdownSearchInputRef,
    markdownSearchQuery: controlledMarkdownSearchQuery,
    markdownSearchResult: providedMarkdownSearchResult,
    markdownSources = {},
    loadImageAsset,
    saveImageAsset,
    restoreImageAssets,
    laserPointerDecaySeconds = DEFAULT_LASER_POINTER_SETTINGS.decaySeconds,
    keyboardPanSpeedMultiplier = DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER,
    remoteGeometryPreviews = [],
    remoteLaserPointers = [],
    onElementsChange: publishElements,
    onCameraChange,
    onFullscreenChange,
    markdownBoxAppearance,
    markdownColorStyles: controlledMarkdownColorStyles,
    onMarkdownCommit: emitMarkdownCommit,
    onMarkdownSearchActiveIndexChange,
    onMarkdownSearchQueryChange,
    onMarkdownSourceChange: emitSource,
    onMarkdownEditingChange,
    onMarkdownColorStylesChange,
    onGeometryPreviewChange,
    onLaserPointerChange,
    onPerformanceMetrics,
    onOperationError,
    drawingPreferences: controlledDrawingPreferences,
    onDrawingPreferencesChange,
    profileDrawingPalettes: controlledProfileDrawingPalettes,
    onProfileDrawingPalettesChange,
    performanceInstrumentation,
    palmRejection = false,
    penDrawsTouchNavigates: controlledPenDrawsTouchNavigates,
    presentationOnly = false,
    readOnly = false,
    allowLaserPointer = false,
    onSelectionChange,
    templates,
    stamps,
    diagrams,
    onPictureInPictureCapture,
    toolbarHeight = DEFAULT_CANVAS_TOOLBAR_HEIGHT,
    pageId,
  }: SpatialCanvasProps,
  ref: ForwardedRef<SpatialCanvasHandle>,
) {
  const view = useMemo(() => layerView(allElements, layers), [allElements, layers]);
  const receivedViewRef = useRef({ view, pageId });
  const publishedElementsRef = useRef(allElements);
  const receivedViewChanged =
    receivedViewRef.current.view !== view || receivedViewRef.current.pageId !== pageId;
  if (receivedViewChanged) {
    receivedViewRef.current = { view, pageId };
    publishedElementsRef.current = allElements;
  }
  const guardedPublishRef = useRef<
    (
      records: readonly CanvasElement[],
      nextLayers?: readonly CanvasLayer[],
      nextSlots?: readonly string[],
      recordMutation?: (change: CanvasElementsChange) => void,
      changes?: CanvasElementsChange,
      sourceBefore?: Readonly<Record<string, string>>,
    ) => Promise<readonly CanvasElement[] | undefined> | undefined
  >(() => undefined);
  const publish = useCallback(
    (
      records: readonly CanvasElement[],
      nextLayers?: readonly CanvasLayer[],
      recordMutation?: (change: CanvasElementsChange) => void,
      nextSlots?: readonly string[],
    ) => {
      // Slot edits replace the page so the slots and shifted content land in one transaction.
      const change =
        nextLayers === undefined && nextSlots === undefined
          ? describeElementChanges(publishedElementsRef.current, records)
          : undefined;
      const guarded = guardedPublishRef.current(
        records,
        nextLayers,
        nextSlots,
        recordMutation,
        change,
      );
      if (guarded !== undefined) return guarded;
      publishedElementsRef.current = records;
      if (change !== undefined) recordMutation?.(change);
      if (nextSlots === undefined) publishElements?.(records, nextLayers, change);
      else publishElements?.(records, nextLayers, change, nextSlots);
      return undefined;
    },
    [publishElements],
  );
  const elements = view.elements;
  const [layersPinned, setLayersPinnedState] = useState(() => {
    try {
      return window.localStorage.getItem(LAYERS_PANEL_STORAGE_KEY) === "open";
    } catch {
      return false;
    }
  });
  const setLayersPinned = useCallback((next: boolean) => {
    setLayersPinnedState(next);
    try {
      if (next) window.localStorage.setItem(LAYERS_PANEL_STORAGE_KEY, "open");
      else window.localStorage.removeItem(LAYERS_PANEL_STORAGE_KEY);
    } catch {
      /* Keep the panel state in memory when storage is unavailable. */
    }
  }, []);
  /** The layers panel is a toggle, not a tool: it stays open while any tool is in use. */
  const layersOpen = layersPinned && !presentationOnly;
  const storageKey = "squillpad:active-layer:" + pageId;
  const [active, setActive] = useState<{ key: string; id: string }>();
  const savedLayer = useMemo(() => {
    try {
      return window.localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  }, [storageKey]);
  const activeId = active?.key === storageKey ? active.id : savedLayer;
  const activeLayer = layers.find((layer) => layer.id === activeId) ?? layers[0]!;
  const recording = useInkRecording(pageId);
  const { layerId: recordingLayerId, discard: discardRecording, confirmLeave } = recording;
  const [replayTarget, setReplayTarget] = useState<{ pageId: string; id: string }>();
  const [replay, setReplay] = useState<{
    pageId: string;
    layerId: string;
    playback: InkPlayback;
  }>();
  const inkPlayback =
    replay?.pageId === pageId && replay.layerId === activeLayer.id ? replay.playback : undefined;
  const stopInkPlayback = useCallback(() => setReplay(undefined), []);
  useEffect(() => {
    if (inkPlayback === undefined) return;
    const timer = window.setTimeout(stopInkPlayback, inkPlayback.duration);
    return () => window.clearTimeout(timer);
  }, [inkPlayback, stopInkPlayback]);
  const activate = (id: string) => {
    if (recording.layerId !== undefined && recording.layerId !== id) return;
    if (activeLayer.id !== id) stopInkPlayback();
    setActive({ key: storageKey, id });
    try {
      window.localStorage.setItem(storageKey, id);
    } catch {
      /* Keep the current choice in memory when storage is unavailable. */
    }
  };
  const selectReplayLayer = (id: string) => {
    activate(id);
    setReplayTarget({ pageId, id });
  };
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    setReplayTarget(undefined);
    stopInkPlayback();
  }, [pageId, stopInkPlayback]);
  useEffect(() => {
    if (recordingLayerId !== undefined && !layers.some((layer) => layer.id === recordingLayerId)) {
      discardRecording();
      setNotice("The recording layer was deleted. The unfinished take was discarded.");
    }
  }, [discardRecording, layers, recordingLayerId]);
  /** The layer row an object drag is over, where releasing moves the objects to that layer. */
  const [layerDropTarget, setLayerDropTarget] = useState<string>();
  const layerDropTargetRef = useRef<string>(undefined);
  const updateLayerDropTarget = (next: string | undefined) => {
    if (layerDropTargetRef.current === next) return;
    layerDropTargetRef.current = next;
    setLayerDropTarget(next);
  };
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 3000);
    return () => clearTimeout(timer);
  }, [notice]);
  const canInsert = () => {
    if (activeLayer.visible && !activeLayer.locked) return true;
    setNotice(
      "Layer “" +
        activeLayer.name +
        "” is " +
        (activeLayer.visible ? "locked" : "hidden") +
        ". Choose another layer to draw.",
    );
    return false;
  };
  const emitElements = useCallback(
    (
      records: readonly CanvasElement[],
      recordMutation?: (change: CanvasElementsChange) => void,
    ) => {
      void publish(view.canonical(records, activeLayer.id), undefined, recordMutation);
    },
    [publish, view, activeLayer.id],
  );
  const surfaceRef = useRef<HTMLDivElement>(null);
  const editorOverlayRef = useRef<HTMLDivElement>(null);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const { cardTemplates } = useContext(KanbanBoardContext);
  const canvasTagServices = useCanvasTags();
  const tagRegistry = useContext(TagRegistryContext);
  const markdownImportRef = useRef<HTMLInputElement>(null);
  const shapeMenuRef = useRef<HTMLDetailsElement>(null);
  const shapeOpacityMenuRef = useRef<HTMLDetailsElement>(null);
  const miscellaneousMenuRef = useRef<HTMLDetailsElement>(null);
  const editMenuRef = useRef<HTMLDetailsElement>(null);
  const markdownStyleMenuRef = useRef<HTMLDetailsElement>(null);
  const internalMarkdownSearchInputRef = useRef<HTMLInputElement>(null);
  const markdownSearchInputRef = providedMarkdownSearchInputRef ?? internalMarkdownSearchInputRef;
  const activeInkPreviewRef = useRef<HTMLDivElement>(null);
  const activeInkPreviewSvgRef = useRef<SVGSVGElement>(null);
  const activeInkPreviewPathRef = useRef<SVGPathElement>(null);
  const [navigationGesture] = useState(() => new CanvasNavigationGesture());
  const [twoFingerTap] = useState(() => new CanvasTwoFingerTap());
  const touchOverridePointerIdRef = useRef<number | undefined>(undefined);
  const touchOverrideHeldRef = useRef(false);
  const pendingElementDragRef = useRef<ElementDrag | undefined>(undefined);
  const elementDragRef = useRef<ElementDrag | undefined>(undefined);
  const resizeDragRef = useRef<ResizeDragShape | undefined>(undefined);
  const shapeEditDragRef = useRef<ShapeEditDrag | undefined>(undefined);
  const manualMarkdownHeightRef = useRef(new Set<string>());
  const activeInkRef = useRef<ActiveInkStroke | undefined>(undefined);
  /** The discrete page the active ink stroke started on. */
  const inkPageRef = useRef<number | undefined>(undefined);
  const inkPreviewFrameRef = useRef<number | undefined>(undefined);
  const activePathRef = useRef<ActivePath | undefined>(undefined);
  const activeShapeRef = useRef<ActiveShape | undefined>(undefined);
  const curvedArrowDraftRef = useRef<CurvedArrowDraft | undefined>(undefined);
  const activePictureInPictureRef = useRef<ActivePictureInPicture | undefined>(undefined);
  const activeSpaceRef = useRef<ActiveSpace | undefined>(undefined);
  const [spaceRemove, setSpaceRemove] = useState(false);
  const spaceRemoveRef = useRef(spaceRemove);
  spaceRemoveRef.current = spaceRemove;
  const activeLaserRef = useRef<LaserPointer | undefined>(undefined);
  const activeLaserPointerIdRef = useRef<number | undefined>(undefined);
  const laserClearTimersRef = useRef(new Map<string, number>());
  const activePenPointerRef = useRef<number | undefined>(undefined);
  const pendingTextTapRef = useRef<{ pointerId: number; point: Point; world: Point } | undefined>(
    undefined,
  );
  const [radialHold] = useState(() => new CanvasRadialHold());
  const radialMenuRef = useRef<RadialMenuState | undefined>(undefined);
  const radialMenuPointerReleasedRef = useRef<number | undefined>(undefined);
  const closeRadialMenuRef = useRef<() => void>(() => undefined);
  const performanceRef = useRef<CanvasPerformanceInstrumentation | undefined>(undefined);
  if (performanceRef.current === undefined) {
    performanceRef.current = performanceInstrumentation ?? new CanvasPerformanceInstrumentation();
  }
  const elementsRef = useRef(elements);
  const imageBlobsRef = useRef(new Map<string, Blob>());
  const imageAssetsRef = useRef<ReadonlySet<string>>(imageAssetsOf(allElements));
  const imageAssetsPageRef = useRef(pageId);
  const historyRestoreActiveRef = useRef(false);
  const spaceHeldRef = useRef(false);
  const [preferences, setPreferences] = useState<DrawingPreferences>(
    () =>
      controlledDrawingPreferences ??
      loadDrawingPreferences(typeof window === "undefined" ? undefined : window.localStorage),
  );
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const effectiveEraserWidth = clampInkWidth(preferences.eraserWidth, false);
  const lastControlledDrawingPreferencesRef = useRef(controlledDrawingPreferences);
  const updatePreferences = useCallback(
    (update: (current: DrawingPreferences) => DrawingPreferences) => {
      const current = preferencesRef.current;
      const next = update(current);
      if (next === current) return;
      preferencesRef.current = next;
      setPreferences(next);
      onDrawingPreferencesChange?.(next);
    },
    [onDrawingPreferencesChange],
  );
  const [localProfileDrawingPalettes, setLocalProfileDrawingPalettes] = useState(
    () => controlledProfileDrawingPalettes ?? DEFAULT_PROFILE_DRAWING_PALETTES,
  );
  const profileDrawingPalettes = localProfileDrawingPalettes;
  const profileDrawingPalettesRef = useRef<ProfileDrawingPalettes>(profileDrawingPalettes);
  const shortcutBindings = useShortcutBindings();
  const commandsByChord = useMemo(
    () => shortcutCommandsByChord(shortcutBindings),
    [shortcutBindings],
  );
  const shortcutCommandFor = (event: KeyboardEvent | { nativeEvent: KeyboardEvent }) => {
    const chord = chordFromKeyEvent("nativeEvent" in event ? event.nativeEvent : event);
    return chord === undefined ? undefined : commandsByChord.get(chord);
  };
  profileDrawingPalettesRef.current = profileDrawingPalettes;
  const lastControlledProfileDrawingPalettesRef = useRef(controlledProfileDrawingPalettes);
  const updateProfileDrawingPalettes = useCallback(
    (next: ProfileDrawingPalettes) => {
      profileDrawingPalettesRef.current = next;
      setLocalProfileDrawingPalettes(next);
      onProfileDrawingPalettesChange?.(next);
    },
    [onProfileDrawingPalettesChange],
  );
  useEffect(() => {
    if (
      controlledProfileDrawingPalettes !== undefined &&
      controlledProfileDrawingPalettes !== lastControlledProfileDrawingPalettesRef.current
    ) {
      lastControlledProfileDrawingPalettesRef.current = controlledProfileDrawingPalettes;
      setLocalProfileDrawingPalettes(controlledProfileDrawingPalettes);
    }
  }, [controlledProfileDrawingPalettes]);
  const [localMarkdownColorStyles, setLocalMarkdownColorStyles] = useState(
    () => controlledMarkdownColorStyles ?? EMPTY_MARKDOWN_COLOR_STYLE_LIBRARY,
  );
  const markdownColorStyles = controlledMarkdownColorStyles ?? localMarkdownColorStyles;
  const lastControlledMarkdownColorStylesRef = useRef(controlledMarkdownColorStyles);
  useEffect(() => {
    if (
      controlledMarkdownColorStyles !== undefined &&
      controlledMarkdownColorStyles !== lastControlledMarkdownColorStylesRef.current
    ) {
      lastControlledMarkdownColorStylesRef.current = controlledMarkdownColorStyles;
      setLocalMarkdownColorStyles(controlledMarkdownColorStyles);
    }
  }, [controlledMarkdownColorStyles]);
  const markdownColorStylesRef = useRef<MarkdownColorStyleLibrary>(markdownColorStyles);
  markdownColorStylesRef.current = markdownColorStyles;
  const reportPerformance = useCallback(() => {
    onPerformanceMetrics?.(performanceRef.current!.snapshot());
  }, [onPerformanceMetrics]);
  const pageCount = pageFlow === "pages" ? pageCountForSlots(pageSlots) : 1;
  const pageLayout = useMemo<CanvasPageLayout | undefined>(
    () =>
      pageSize === undefined
        ? undefined
        : pageFlow === undefined
          ? { size: pageSize }
          : pageFlow === "pages"
            ? { size: pageSize, flow: pageFlow, pageCount }
            : { size: pageSize, flow: pageFlow },
    [pageCount, pageFlow, pageSize],
  );
  const contentTheme = paper?.theme ?? theme;
  const scrollPage = pageLayout?.flow === "scroll";
  const discretePages = pageLayout?.flow === "pages";
  const pageSlotsRef = useRef(pageSlots);
  pageSlotsRef.current = pageSlots;
  const canonicalContentBottom = useMemo(
    () => (scrollPage ? layoutContentBottom(allElements) : 0),
    [allElements, scrollPage],
  );
  /** The lowest scroll-page content, including live previews once they render. */
  const scrollContentBottomRef = useRef(canonicalContentBottom);
  scrollContentBottomRef.current = canonicalContentBottom;
  const constrainCamera = useCallback(
    (next: Camera) => {
      const surface = surfaceRef.current;
      if (pageSize === undefined || surface === null) return next;
      const viewport = { width: surface.clientWidth, height: surface.clientHeight };
      const height = scrollPage
        ? scrollPageHeight(pageSize, scrollContentBottomRef.current, viewport.height / next.zoom)
        : pageLayout === undefined
          ? pageSize.height
          : pageStackHeight(pageLayout);
      return constrainPageCamera(next, { width: pageSize.width, height }, viewport);
    },
    [pageLayout, pageSize, scrollPage],
  );
  const { camera, cameraRef, setCamera, startKeyboardPan, stopKeyboardPan, releaseKeyboardPanKey } =
    useCanvasCamera(
      controlledCamera,
      onCameraChange,
      keyboardPanSpeedMultiplier,
      performanceRef.current,
      reportPerformance,
      pageSize === undefined ? undefined : constrainCamera,
    );
  const [tool, setToolState] = useState<Tool>(() => preferences.lastTool);
  const previousDrawingToolRef = useRef<DrawingTool>(preferences.lastTool);
  useEffect(() => {
    if (
      controlledDrawingPreferences !== undefined &&
      controlledDrawingPreferences !== lastControlledDrawingPreferencesRef.current
    ) {
      lastControlledDrawingPreferencesRef.current = controlledDrawingPreferences;
      preferencesRef.current = controlledDrawingPreferences;
      setPreferences(controlledDrawingPreferences);
      setToolState(controlledDrawingPreferences.lastTool);
    }
  }, [controlledDrawingPreferences]);
  const [isPanning, setIsPanning] = useState(false);
  const capturedPointersRef = useRef(new Set<number>());
  const [touchOverrideHeld, setTouchOverrideHeld] = useState(false);
  const [cursorViewport, setCursorViewport] = useState<Point>({ x: 0, y: 0 });
  const [cursorVisible, setCursorVisible] = useState(false);
  const [cursorWorld, setCursorWorld] = useState<Point>({ x: 0, y: 0 });
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [hoveredId, setHoveredId] = useState<string>();
  const [activeStampId, setActiveStampId] = useState<string>();
  const editingReservationRef = useRef<NonNullable<DiagramEditorServices["openReservation"]>>(
    null!,
  );
  const openCanvasDiagramReservation = useCallback<
    NonNullable<DiagramEditorServices["openReservation"]>
  >((target, onStatus) => editingReservationRef.current(target, onStatus), []);
  const [diagramSession, setDiagramSession] = useState<{
    scope: string;
    target: DiagramEditTarget | undefined;
    trigger: () => HTMLElement | null;
    open: boolean;
  }>();
  useEffect(() => setDiagramSession(undefined), [diagrams?.scope]);
  const [diagramPlacement, setDiagramPlacement] = useState<CanvasStamp>();
  const [diagramPlacing, setDiagramPlacing] = useState(false);
  const diagramPlacementPoint = useRef<Point | undefined>(undefined);
  const [diagramKeyboardPoint, setDiagramKeyboardPoint] = useState<Point>();
  const diagramBusy = useRef(false);
  /** Keyboard scaling not yet saved; quick presses combine into one change. */
  const diagramKeyScaleRef = useRef<
    { readonly groupId: string; readonly scale: number; readonly timer: number } | undefined
  >(undefined);
  const diagramKeyHandleRef = useRef<ResizeHandle>("se");
  const commitDiagramKeyScaleRef = useRef(() => {});
  useEffect(() => {
    setDiagramPlacement(undefined);
    setDiagramKeyboardPoint(undefined);
  }, [pageId, readOnly]);
  const [stampTouchPoint, setStampTouchPoint] = useState<Point>();
  const pendingStampTapRef = useRef<{ pointerId: number; point: Point; world: Point }>(undefined);
  const activeStamp = [...(stamps?.permanent ?? []), ...(stamps?.temporary ?? [])].find(
    ({ id }) => id === activeStampId,
  );
  useEffect(() => {
    setActiveStampId(undefined);
    pendingStampTapRef.current = undefined;
    setStampTouchPoint(undefined);
  }, [pageId, readOnly]);
  useEffect(() => {
    if (
      activeStampId !== undefined &&
      (activeStamp === undefined || !stamps?.open || tool !== "select")
    ) {
      setActiveStampId(undefined);
      pendingStampTapRef.current = undefined;
      setStampTouchPoint(undefined);
    }
  }, [activeStamp, activeStampId, stamps?.open, tool]);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const lastSourceTagPressRef = useRef<{ id: string; time: number; point: Point }>(undefined);
  // A key press or a press elsewhere, such as in a dialog, ends a source tag double press.
  useEffect(() => {
    const reset = (event: Event) => {
      if (event.type === "keydown" || !surfaceRef.current?.contains(event.target as Node)) {
        lastSourceTagPressRef.current = undefined;
      }
    };
    window.addEventListener("keydown", reset, true);
    window.addEventListener("pointerdown", reset, true);
    return () => {
      window.removeEventListener("keydown", reset, true);
      window.removeEventListener("pointerdown", reset, true);
    };
  }, []);
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  /** The view to restore for the page this canvas mounted on, dropped once it shows another. */
  const initialViewRef = useRef<{ readonly pageId: string; readonly view: CanvasView }>(
    initialView === undefined ? undefined : { pageId, view: initialView },
  );
  const [selectedTextGroupId, setSelectedTextGroupId] = useState<string>();
  const [textGroupDropTargetId, setTextGroupDropTargetId] = useState<string>();
  /** A lone Markdown block dragged over a board column becomes a card on release. */
  const [boardBlockDrop, setBoardBlockDrop] = useState<BoardBlockDrop>();
  const [cardSelection, setCardSelection] = useState<{
    readonly boardId: string;
    readonly cardId: string;
    readonly pageId: string | undefined;
    readonly trigger: HTMLElement;
  }>();
  const [revealedCard, setRevealedCard] = useState<{
    readonly boardId: string;
    readonly cardId: string;
  }>();
  const [editingMarkdownId, setEditingMarkdownId] = useState<string>();
  const [documentView, setDocumentView] = useState<{
    readonly elementId: string;
    readonly textGroupId: string | undefined;
    readonly panes: MarkdownDocumentPanes;
    readonly open: boolean;
  }>();
  /** Boxes edited in the document view and not yet committed. */
  const documentEditsRef = useRef(new Set<string>());
  const documentEditing = documentView?.open === true && documentView.panes.edit;
  const [activePath, setActivePath] = useState<ActivePath>();
  const [activeShape, setActiveShape] = useState<ShapeCanvasRecord>();
  const [activeShapeGuide, setActiveShapeGuide] = useState<readonly Point[]>();
  const [activePictureInPicture, setActivePictureInPicture] = useState<ActivePictureInPicture>();
  const [activeSpace, setActiveSpace] = useState<ActiveSpace>();
  const [radialMenu, setRadialMenu] = useState<RadialMenuState>();
  const [contextMenu, setContextMenu] = useState<
    CanvasContextMenuState & {
      readonly key: number;
      /** An element was clicked, so the menu holds only that element's own commands. */
      readonly elementHit?: boolean;
      readonly selectionHit?: boolean;
      readonly markdownId?: string;
      readonly sourceTagId?: string;
      readonly diagramGroupId?: string;
      readonly diagramMemberId?: string;
    }
  >();
  const [undoRipples, setUndoRipples] = useState<
    readonly { readonly id: string; readonly point: Point }[]
  >([]);
  const [radialSectorGlow, setRadialSectorGlow] = useState<RadialSectorGlow>();
  const paletteEditorMenuRefs = useRef<
    Partial<Record<DrawingPaletteKind, HTMLDetailsElement | null>>
  >({});
  // The floating palette swatch an open palette editor belongs to; undefined for the toolbar.
  const paletteEditorAnchorRef = useRef<HTMLElement | undefined>(undefined);
  const [floatingPaletteLayout, setFloatingPaletteLayout] = useState<FloatingPaletteLayout>(() =>
    readFloatingPaletteLayout(browserLocalStorage()),
  );
  const updateFloatingPaletteLayout = useCallback((next: FloatingPaletteLayout) => {
    setFloatingPaletteLayout(next);
    writeFloatingPaletteLayout(next, browserLocalStorage());
  }, []);
  const [localLaserPointers, setLocalLaserPointers] = useState<readonly LaserPointer[]>([]);
  const localLaserPointersRef = useRef<readonly LaserPointer[]>([]);
  const [localGeometryPreview, setLocalGeometryPreview] = useState<GeometryPreview>();
  const localGeometryPreviewRef = useRef<GeometryPreview | undefined>(undefined);
  const textGroupDropTargetRef = useRef<string | undefined>(undefined);
  const [, setClipboardRevision] = useState(0);
  // The export region control lives in `CanvasFileMenu`; the canvas only reads the mode.
  const exportRegionMode: CanvasExportRegionMode = controlledExportRegionMode ?? "content";
  const [localMarkdownSearchQuery, setLocalMarkdownSearchQuery] = useState("");
  const [localMarkdownSearchActiveIndex, setLocalMarkdownSearchActiveIndex] = useState(0);
  const effectiveEditingMarkdownId =
    readOnly ||
    !elements.some((element) => element.id === editingMarkdownId && !isLockedElement(element))
      ? undefined
      : editingMarkdownId;
  const markdownSearchQuery = controlledMarkdownSearchQuery ?? localMarkdownSearchQuery;
  const activeMarkdownSearchIndex =
    controlledMarkdownSearchActiveIndex ?? localMarkdownSearchActiveIndex;
  const setMarkdownSearchQuery = useCallback(
    (query: string) => {
      if (onMarkdownSearchQueryChange === undefined) setLocalMarkdownSearchQuery(query);
      else onMarkdownSearchQueryChange(query);
    },
    [onMarkdownSearchQueryChange],
  );
  const setActiveMarkdownSearchIndex = useCallback(
    (index: number) => {
      if (onMarkdownSearchActiveIndexChange === undefined) {
        setLocalMarkdownSearchActiveIndex(index);
      } else {
        onMarkdownSearchActiveIndexChange(index);
      }
    },
    [onMarkdownSearchActiveIndexChange],
  );
  // The page-reset effect clears search through these so new parent callbacks do not rerun it.
  const setMarkdownSearchQueryRef = useRef(setMarkdownSearchQuery);
  setMarkdownSearchQueryRef.current = setMarkdownSearchQuery;
  const setActiveMarkdownSearchIndexRef = useRef(setActiveMarkdownSearchIndex);
  setActiveMarkdownSearchIndexRef.current = setActiveMarkdownSearchIndex;
  const activeInkStyle = useMemo(() => {
    const key = tool === "highlighter" ? "highlighter" : "pen";
    const palette = profileDrawingPalettes[key];
    const slot = palette.slots[palette.selectedIndex] ?? palette.slots[0]!;
    return {
      ...preferences[key],
      color: slot.color,
      width: slot.width,
      opacity: slot.opacity,
    };
  }, [preferences, profileDrawingPalettes, tool]);
  const activeShapeStyle = useMemo(() => {
    const palette = profileDrawingPalettes.shape;
    const slot = palette.slots[palette.selectedIndex] ?? palette.slots[0]!;
    return {
      ...preferences.shape,
      strokeColor: slot.color,
      strokeWidth: slot.width,
      opacity: slot.opacity,
      fillColor: preferences.shape.fillColor === null ? null : slot.color,
    };
  }, [preferences.shape, profileDrawingPalettes]);
  const activeTableSettings = useMemo(() => tablePreferences(preferences), [preferences]);
  const penDrawsTouchNavigates =
    controlledPenDrawsTouchNavigates ??
    controlledDrawingPreferences?.penDrawsTouchNavigates ??
    preferences.penDrawsTouchNavigates;
  const effectiveMarkdownBoxAppearance = markdownBoxAppearance ?? DEFAULT_MARKDOWN_BOX_APPEARANCE;
  const effectiveMarkdownColorStyles = markdownColorStyles;
  const setTool = useCallback(
    (next: Tool) => {
      setActiveStampId(undefined);
      setDiagramPlacement(undefined);
      pendingStampTapRef.current = undefined;
      setStampTouchPoint(undefined);
      if (next === "picture-in-picture") {
        if (tool !== "picture-in-picture") previousDrawingToolRef.current = tool;
        setToolState(next);
        return;
      }
      setToolState(next);
      previousDrawingToolRef.current = next;
      updatePreferences((current) =>
        current.lastTool === next ? current : { ...current, lastTool: next },
      );
    },
    [tool, updatePreferences],
  );
  const finishPictureInPictureTool = useCallback(() => {
    setToolState(previousDrawingToolRef.current);
  }, []);
  const palmRejectionActive = palmRejection && fullscreen;
  const releaseTouchOverride = useCallback((pointerId?: number) => {
    if (
      pointerId !== undefined &&
      touchOverridePointerIdRef.current !== undefined &&
      touchOverridePointerIdRef.current !== pointerId
    ) {
      return;
    }
    touchOverridePointerIdRef.current = undefined;
    touchOverrideHeldRef.current = false;
    setTouchOverrideHeld(false);
  }, []);
  if (receivedViewChanged) elementsRef.current = elements;
  const sourcesRef = useRef(markdownSources);
  sourcesRef.current = markdownSources;
  const onLaserPointerChangeRef = useRef(onLaserPointerChange);
  onLaserPointerChangeRef.current = onLaserPointerChange;
  const publishLocalLaserPointers = useCallback((pointers: readonly LaserPointer[]) => {
    localLaserPointersRef.current = pointers;
    setLocalLaserPointers(pointers);
    onLaserPointerChangeRef.current?.(pointers);
  }, []);
  const onGeometryPreviewChangeRef = useRef(onGeometryPreviewChange);
  onGeometryPreviewChangeRef.current = onGeometryPreviewChange;
  const localSessionRef = useRef(new CanvasSession());
  const canvasSession = session ?? localSessionRef.current;
  const canvasSessionRef = useRef(canvasSession);
  canvasSessionRef.current = canvasSession;
  const pageIdRef = useRef(pageId);
  pageIdRef.current = pageId;
  const mountedRef = useRef(false);
  const onOperationErrorRef = useRef(onOperationError);
  onOperationErrorRef.current = onOperationError;
  const reportOperationFailure = (
    operation: CanvasOperation,
    error: unknown,
    retry?: () => void,
  ) => {
    const failure = describeCanvasOperationFailure(operation, error);
    // Failures that finish after the user left the page are as quiet as an abandoned paste.
    if (failure === undefined || !mountedRef.current || pageIdRef.current !== pageId) return;
    const originPageId = pageId;
    onOperationErrorRef.current?.({
      ...failure,
      ...(retry === undefined
        ? {}
        : {
            retry: () => {
              if (mountedRef.current && pageIdRef.current === originPageId) retry();
            },
          }),
    });
  };
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      window.clearTimeout(diagramKeyScaleRef.current?.timer);
    };
  }, []);
  const renderActiveInkPreview = useCallback(
    (stroke: ActiveInkStroke) => {
      const container = activeInkPreviewRef.current;
      const svg = activeInkPreviewSvgRef.current;
      const path = activeInkPreviewPathRef.current;
      if (container === null || svg === null || path === null) return;
      if (stroke.style.highlighter && stroke.samples.length < 2) {
        container.hidden = true;
        return;
      }

      const { bounds, path: svgPath } = stroke.preview(
        0.15 / Math.max(0.1, cameraRef.current.zoom),
      );
      container.hidden = false;
      container.style.left = `${bounds.x}px`;
      container.style.top = `${bounds.y}px`;
      container.style.width = `${Math.max(1, bounds.width)}px`;
      container.style.height = `${Math.max(1, bounds.height)}px`;
      container.style.zIndex = String(elementsRef.current.length);
      svg.setAttribute("viewBox", `0 0 ${bounds.width} ${bounds.height}`);
      path.setAttribute("d", svgPath);
      path.setAttribute("fill", stroke.style.color);
      path.setAttribute("opacity", String(stroke.style.opacity));
    },
    [cameraRef],
  );
  const clearInkPreview = useCallback(() => {
    const frame = inkPreviewFrameRef.current;
    if (frame !== undefined) cancelAnimationFrame(frame);
    inkPreviewFrameRef.current = undefined;
    if (activeInkPreviewRef.current !== null) activeInkPreviewRef.current.hidden = true;
  }, []);
  const scheduleInkPreview = (stroke: ActiveInkStroke) => {
    if (inkPreviewFrameRef.current !== undefined) return;
    const frame = requestAnimationFrame(() => {
      if (inkPreviewFrameRef.current !== frame) return;
      inkPreviewFrameRef.current = undefined;
      if (activeInkRef.current !== stroke) return;
      const performance = performanceRef.current!;
      const startedAt = performance.now();
      renderActiveInkPreview(stroke);
      performance.recordActiveInkLatency(startedAt);
    });
    inkPreviewFrameRef.current = frame;
  };
  const clearRadialHold = useCallback(
    (pointerId?: number) => radialHold.cancel(pointerId),
    [radialHold],
  );
  const inkShapeGesture = useMemo(
    () =>
      new InkShapeGesture((shape) => {
        if (shape !== undefined) clearInkPreview();
        setActiveShape(
          shape === undefined ? undefined : inkShapeRecord(shape, elementsRef.current.length),
        );
      }),
    [clearInkPreview],
  );
  const cancelActiveInk = useCallback(() => {
    const pointerId = activeInkRef.current?.pointerId;
    if (pointerId !== undefined) clearRadialHold(pointerId);
    activeInkRef.current = undefined;
    if (pointerId !== undefined) setActiveShape(undefined);
    if (pointerId !== undefined && activePenPointerRef.current === pointerId) {
      activePenPointerRef.current = undefined;
    }
    inkShapeGesture.cancel();
    clearInkPreview();
  }, [clearInkPreview, clearRadialHold, inkShapeGesture]);
  useLayoutEffect(() => {
    cancelActiveInk();
    return () => {
      clearInkPreview();
      inkShapeGesture.dispose();
    };
  }, [
    cancelActiveInk,
    clearInkPreview,
    inkShapeGesture,
    pageId,
    tool,
    readOnly,
    camera.x,
    camera.y,
    camera.zoom,
    fullscreen,
  ]);
  const cancelActiveShape = useCallback(
    (pointerId?: number) => {
      const draft = curvedArrowDraftRef.current;
      if (draft !== undefined && (pointerId === undefined || draft.pointerId === pointerId)) {
        if (draft.pointerId !== undefined) {
          clearRadialHold(draft.pointerId);
          if (activePenPointerRef.current === draft.pointerId) {
            activePenPointerRef.current = undefined;
          }
        }
        curvedArrowDraftRef.current = undefined;
        setActiveShapeGuide(undefined);
        setActiveShape(undefined);
      }
      const shape = activeShapeRef.current;
      if (shape === undefined || (pointerId !== undefined && shape.pointerId !== pointerId)) return;
      clearRadialHold(shape.pointerId);
      activeShapeRef.current = undefined;
      if (activePenPointerRef.current === shape.pointerId) activePenPointerRef.current = undefined;
      setActiveShape(undefined);
    },
    [clearRadialHold],
  );
  useLayoutEffect(() => {
    cancelActiveShape();
  }, [cancelActiveShape, pageId, readOnly, tool]);

  const canvasHistory = canvasSession.history;
  const gestureHistoryRef = useRef<string | undefined>(undefined);
  const historyValues = () => ({
    sources: sourcesRef.current,
    markdownColorStyles: markdownColorStylesRef.current,
    profileDrawingPalettes: profileDrawingPalettesRef.current,
  });
  const snapshot = (): CanvasHistorySnapshot => ({
    ...historyValues(),
    layers,
    ...(pageSlots === undefined || pageSlots.length === 0 ? {} : { pageSlots }),
    elements: publishedElementsRef.current,
  });
  editingReservationRef.current = (target, onStatus) => {
    const reservation = diagrams!.openReservation!(target, onStatus);
    return {
      close: () => reservation.close(),
      async apply(draft) {
        const before = snapshot();
        const accepted = await reservation.apply(draft);
        if (accepted && mountedRef.current && pageIdRef.current === pageId) {
          const ids = new Set(
            before.elements
              .filter((record) => record.groupId === target.id)
              .map((record) => record.id),
          );
          const next = [...before.elements.filter((record) => !ids.has(record.id)), ...accepted];
          canvasHistory.record(pageId, before, { ...before, elements: next });
          setSelectedIds(new Set(accepted.map((record) => record.id)));
        }
        return accepted;
      },
    };
  };
  const asDiagramState = (
    records: readonly CanvasElement[],
    canvasLayers: readonly CanvasLayer[],
    slots: readonly string[] | undefined,
    sources: Readonly<Record<string, string>>,
  ): DiagramCanvasState => ({
    canvas: records,
    layers: canvasLayers,
    ...(slots === undefined ? {} : { pageSlots: slots }),
    markdown: Object.fromEntries(markdownSourceIds(records).map((id) => [id, sources[id] ?? ""])),
  });
  const affectsDiagram = (
    before: readonly CanvasElement[],
    after: readonly CanvasElement[],
    nextLayers?: readonly CanvasLayer[],
    nextSlots?: readonly string[],
    changes?: CanvasElementsChange,
  ) => {
    if (
      (nextLayers !== undefined || nextSlots !== undefined) &&
      before.some(
        (record) =>
          isNativeDiagramMember(record) &&
          diagramHeaderChanged(
            record,
            { layers, ...(pageSlots === undefined ? {} : { pageSlots }) },
            {
              layers: nextLayers ?? layers,
              ...((nextSlots ?? pageSlots) === undefined
                ? {}
                : { pageSlots: (nextSlots ?? pageSlots)! }),
            },
          ),
      )
    )
      return true;
    const change = changes ?? describeElementChanges(before, after);
    return (
      change.inserted.some(isNativeDiagramMember) ||
      change.removed.some(isNativeDiagramMember) ||
      change.updated.some(
        ({ before, after }) =>
          (isNativeDiagramMember(before) || isNativeDiagramMember(after)) &&
          serializeCanonicalJson(before) !== serializeCanonicalJson(after),
      )
    );
  };
  guardedPublishRef.current = (records, nextLayers, nextSlots, record, changes, sourceBefore) => {
    const before = publishedElementsRef.current;
    if (!affectsDiagram(before, records, nextLayers, nextSlots, changes)) return undefined;
    elementsRef.current = view.editable(before);
    const sourcesBefore = sourceBefore ?? { ...markdownSources, ...sourcesRef.current };
    const prior = asDiagramState(before, layers, pageSlots, sourcesBefore);
    const next = asDiagramState(
      records,
      nextLayers ?? layers,
      nextSlots ?? pageSlots,
      sourcesRef.current,
    );
    // Sources belonging to a staged mixed operation become visible with its accepted records.
    sourcesRef.current = prior.markdown;
    if (!diagrams?.mutateCanvas || diagramBusy.current) {
      setNotice("Wait for the current diagram operation or reconnect to edit this diagram.");
      return Promise.resolve(undefined);
    }
    diagramBusy.current = true;
    return diagrams
      .mutateCanvas(prior, next)
      .then((accepted) => {
        const change = describeElementChanges(before, accepted);
        if (mountedRef.current && pageIdRef.current === pageId) {
          record?.(change);
        }
        return accepted;
      })
      .catch((error: unknown) => {
        if (mountedRef.current && pageIdRef.current === pageId)
          setNotice(
            error instanceof Error ? error.message : "The diagram change could not be accepted.",
          );
        return undefined;
      })
      .finally(() => {
        diagramBusy.current = false;
      });
  };
  const recordMutation = (before: ReturnType<typeof historyValues>, group?: string) => {
    const requested = historyValues();
    return (change: CanvasElementsChange) => {
      sourcesRef.current = reconcileElementSources(change, sourcesRef.current);
      canvasHistory.recordMutation(
        pageId,
        change,
        before,
        { ...requested, sources: reconcileElementSources(change, requested.sources) },
        group,
        group === undefined ? Date.now() : 0,
      );
    };
  };
  const recordAndEmit = (
    before: ReturnType<typeof historyValues>,
    records?: readonly CanvasElement[],
    group?: string,
  ) => {
    const record = recordMutation(before, group);
    if (records !== undefined) emitElements(records, record);
    else record({ inserted: [], updated: [], removed: [] });
  };
  const setMarkdownColorStylesValue = (next: MarkdownColorStyleLibrary) => {
    markdownColorStylesRef.current = next;
    if (controlledMarkdownColorStyles === undefined) setLocalMarkdownColorStyles(next);
    onMarkdownColorStylesChange?.(next);
  };
  /** The layout a history snapshot's page slots describe. */
  const layoutForSlots = (slots: readonly string[] | undefined) =>
    pageLayout?.flow === "pages"
      ? { ...pageLayout, pageCount: pageCountForSlots(slots) }
      : pageLayout;
  const acceptsPageGeometry = (records: readonly CanvasElement[], layout = pageLayout) => {
    if (layout === undefined || records.every((record) => elementFitsLayout(record, layout)))
      return true;
    setNotice("This change would extend beyond the page edge.");
    return false;
  };
  const fitAdditions = (
    before: readonly CanvasElement[],
    requested: readonly CanvasElement[],
  ): readonly CanvasElement[] | undefined => {
    if (pageLayout === undefined) return requested;
    const existingIds = new Set(before.map((record) => record.id));
    const additions = requested.filter((record) => !existingIds.has(record.id));
    const fitted = fitElementsInLayout(additions, pageLayout);
    if (fitted === undefined) {
      setNotice("The new objects are too large for this page.");
      return undefined;
    }
    if (fitted === additions) return requested;
    const byId = new Map(fitted.map((record) => [record.id, record]));
    return requested.map((record) => byId.get(record.id) ?? record);
  };
  const commitCanvasChange = (
    next: {
      readonly elements?: readonly CanvasElement[];
      readonly markdownColorStyles?: MarkdownColorStyleLibrary;
      readonly profileDrawingPalettes?: ProfileDrawingPalettes;
    },
    group?: string,
  ) => {
    const before = historyValues();
    const records =
      next.elements !== undefined && acceptsPageGeometry(next.elements) ? next.elements : undefined;
    if (records !== undefined) elementsRef.current = records;
    if (next.markdownColorStyles !== undefined) {
      setMarkdownColorStylesValue(next.markdownColorStyles);
    }
    if (next.profileDrawingPalettes !== undefined) {
      updateProfileDrawingPalettes(next.profileDrawingPalettes);
    }
    recordAndEmit(before, records, group);
  };
  const onElementsChange = (requested: readonly CanvasElement[], fitNew = true) => {
    if (readOnlyRef.current) return false;
    const before = historyValues();
    if (requested.some((element) => !view.originals.has(element.id)) && !canInsert()) return false;
    // Edits never change locked objects; only the lock commands bypass this.
    const preserved = preserveLockedElements(elementsRef.current, requested);
    const next = fitNew ? fitAdditions(elementsRef.current, preserved) : preserved;
    if (next === undefined || !acceptsPageGeometry(next)) return false;
    elementsRef.current = next;
    recordAndEmit(before, next, gestureHistoryRef.current);
    return true;
  };
  const stageDiagram = (draft: DiagramDraft) => {
    if (!canInsert() || readOnlyRef.current) throw new Error("Choose a writable layer first.");
    let graph: DiagramDocument = draft.document;
    const groupId = randomId();
    const revision = randomId();
    const project = () =>
      materializeNativeDiagram(graph, [0, 0], {
        groupId,
        revision,
        z: 0,
        createId: randomId,
      });
    let records = project();
    let bounds = combinedBounds(records)!;
    if (
      pageLayout &&
      (bounds.width > pageLayout.size.width ||
        (pageLayout.flow !== "scroll" && bounds.height > pageLayout.size.height))
    ) {
      const factor =
        Math.min(
          pageLayout.size.width / bounds.width,
          pageLayout.flow === "scroll" ? 1 : pageLayout.size.height / bounds.height,
        ) * 0.97;
      graph = scaleDiagramDocument(graph, factor);
      records = project();
      bounds = combinedBounds(records)!;
    }
    const centered = records.map((record) => ({
      ...record,
      position: [
        canonicalCoordinate(record.position[0] - canonicalCoordinate(bounds.x + bounds.width / 2)),
        canonicalCoordinate(record.position[1] - canonicalCoordinate(bounds.y + bounds.height / 2)),
      ] as const,
    }));
    if (pageLayout && !fitElementsInLayout(centered, pageLayout))
      throw new Error("The diagram is too large for this page. Resize it in the editor.");
    setTool("select");
    setSelectedIds(new Set());
    const point = viewportToWorld(
      { x: viewportSize.width / 2, y: viewportSize.height / 2 },
      cameraRef.current,
    );
    setDiagramKeyboardPoint(point);
    diagramPlacementPoint.current = point;
    setDiagramPlacement({ id: groupId, elements: centered });
    setNotice(
      graph === draft.document
        ? "Click or press Enter to place the diagram. Arrow keys move it; Escape cancels."
        : "Diagram scaled to fit the page. Click or press Enter to place it; Escape cancels.",
    );
  };
  const placeDiagram = async (point: Point) => {
    if (
      !diagramPlacement ||
      diagramPlacing ||
      diagramBusy.current ||
      readOnlyRef.current ||
      !canInsert()
    )
      return;
    const records = diagramPlacement.elements.map((record) => ({
      ...record,
      position: [
        canonicalCoordinate(record.position[0] + canonicalCoordinate(point.x)),
        canonicalCoordinate(record.position[1] + canonicalCoordinate(point.y)),
      ] as const,
    }));
    const fitted = pageLayout ? fitElementsInLayout(records, pageLayout) : records;
    if (!fitted) {
      setNotice("The diagram does not fit at this location.");
      return;
    }
    const before = snapshot();
    setDiagramPlacing(true);
    try {
      const existing = before.elements.filter((record) => record.groupId === diagramPlacement.id);
      if (existing.length) {
        // A lost acknowledgement can leave the exact staged group already committed.
        const committed = reconstructNativeDiagram(existing);
        const staged = reconstructNativeDiagram(fitted);
        if (
          serializeCanonicalJson(committed.document) !== serializeCanonicalJson(staged.document) ||
          committed.members.some((record, index) => record.id !== staged.members[index]?.id)
        )
          throw new Error("The staged diagram identity is already in use.");
        canvasHistory.record(
          pageId,
          {
            ...before,
            elements: before.elements.filter((record) => record.groupId !== diagramPlacement.id),
          },
          before,
        );
      } else {
        const next = fitted.reduce<readonly CanvasElement[]>(
          (all, record) => insertElement(all, onLayer(record, activeLayer.id)),
          before.elements,
        );
        const accepted = await publish(next, undefined, recordMutation(before));
        if (!accepted) return;
      }
      if (mountedRef.current && pageIdRef.current === pageId) {
        setSelectedIds(new Set(records.map(({ id }) => id)));
        setDiagramPlacement(undefined);
        setDiagramKeyboardPoint(undefined);
        setNotice(undefined);
      }
      diagrams?.libraryPreferences?.promoteDraft(diagramPlacement.id);
      await diagrams?.drafts.discard(null);
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "The diagram was placed, but its draft could not be cleared.",
      );
    } finally {
      setDiagramPlacing(false);
    }
  };
  const insertCanvasElement = (element: CanvasElement, source?: string) => {
    if (readOnlyRef.current || !canInsert()) return undefined;
    const fitted = fitAdditions([], [element])?.[0];
    if (fitted === undefined) return undefined;
    const before = historyValues();
    const current = publishedElementsRef.current;
    const next = insertElement(current, onLayer(fitted, activeLayer.id));
    const inserted = next.at(-1)!;
    elementsRef.current = view.editable(next);
    if (source !== undefined) sourcesRef.current = { ...sourcesRef.current, [inserted.id]: source };
    void publish(next, undefined, recordMutation(before, gestureHistoryRef.current));
    return inserted;
  };
  useEffect(() => {
    if (readOnly || controlledMarkdownColorStyles === undefined) return;
    const validStyleIds = new Set(effectiveMarkdownColorStyles.styles.map((style) => style.id));
    if (
      !elements.some(
        (element) =>
          element.kind === "markdown" &&
          element.markdownStyleId !== undefined &&
          !validStyleIds.has(element.markdownStyleId),
      )
    ) {
      return;
    }
    const next = elements.map((element) => {
      if (
        element.kind !== "markdown" ||
        element.markdownStyleId === undefined ||
        validStyleIds.has(element.markdownStyleId)
      ) {
        return element;
      }
      const { markdownStyleId: _removed, ...original } = element;
      return original;
    });
    elementsRef.current = next;
    emitElements(next);
  }, [
    controlledMarkdownColorStyles,
    effectiveMarkdownColorStyles.styles,
    elements,
    emitElements,
    readOnly,
  ]);
  const updateGeometryPreview = (preview: GeometryPreview | undefined) => {
    if (readOnlyRef.current && preview !== undefined) return;
    localGeometryPreviewRef.current = preview;
    setLocalGeometryPreview(preview);
    const attached =
      preview?.kind === "move"
        ? elementsRef.current.some(
            (record) => isNativeDiagramMember(record) && preview.elementIds.includes(record.id),
          )
        : preview?.kind === "diagram-scale" ||
          (preview?.kind === "space" && elementsRef.current.some(isNativeDiagramMember));
    onGeometryPreviewChangeRef.current?.(attached ? undefined : preview);
  };
  const setTextGroupDropTarget = useCallback((groupId: string | undefined) => {
    if (textGroupDropTargetRef.current === groupId) return;
    textGroupDropTargetRef.current = groupId;
    setTextGroupDropTargetId(groupId);
  }, []);
  const updateTextGroupDropTarget = (markdownId: string | undefined, point: Point) => {
    if (markdownId === undefined) {
      setTextGroupDropTarget(undefined);
      return;
    }
    const source = elementsRef.current.find((element) => element.id === markdownId);
    if (!isAttachableTextBox(source)) {
      setTextGroupDropTarget(undefined);
      return;
    }
    setTextGroupDropTarget(textBoxGroupAtPoint(textBoxGroups, point));
  };
  const updateShapePreview = (shape: ShapeCanvasRecord) =>
    updateGeometryPreview({
      kind: "shape",
      elementId: shape.id,
      position: shape.position,
      geometry: shape.geometry,
    });
  const commitGeometryPreview = () => {
    const preview = localGeometryPreviewRef.current;
    if (preview === undefined) return;
    onElementsChange(applyGeometryPreviews(elementsRef.current, [preview], pageLayout));
    updateGeometryPreview(undefined);
  };
  const updateMarkdownColorStyles = (next: MarkdownColorStyleLibrary, group?: string) => {
    if (readOnlyRef.current) return;
    const before = historyValues();
    setMarkdownColorStylesValue(next);
    recordAndEmit(before, undefined, group);
  };
  const onMarkdownSourceChange = (id: string, source: string) => {
    if (readOnlyRef.current) return;
    // A source belongs to a Markdown block or to the notes of a card on a board.
    if (
      !elementsRef.current.some(
        (element) =>
          !isLockedElement(element) &&
          (element.id === id || (element.kind === "board" && element.cards[id]?.notes === true)),
      )
    )
      return;
    const before = sourcesRef.current[id];
    sourcesRef.current = { ...sourcesRef.current, [id]: source };
    canvasHistory.recordMarkdownSource(pageId, id, before, source);
    emitSource?.(id, source);
  };
  const removeMarkdown = (id: string) => {
    if (readOnlyRef.current) return;
    if (!elementsRef.current.some((element) => element.id === id)) return;
    const current = elementsRef.current.find((element) => element.id === id);
    const compacted =
      current?.kind === "markdown" && current.textGroupId !== undefined
        ? detachTextBoxGroupBlock(elementsRef.current, id)
        : elementsRef.current;
    onElementsChange(deleteElements(compacted, new Set([id])));
    setSelectedIds((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  };
  const commitMarkdown = (id: string, source: string) => {
    if (
      readOnlyRef.current ||
      !elementsRef.current.some((element) => element.id === id && !isLockedElement(element))
    )
      return;
    if (source.trim().length === 0) {
      sourcesRef.current = { ...sourcesRef.current, [id]: source };
      emitSource?.(id, source);
      removeMarkdown(id);
      return;
    }
    emitMarkdownCommit?.(id, source);
  };
  const addMarkdownSource = (source: string, position: Point) => {
    const id = randomId();
    const element = createElement(
      "markdown",
      id,
      position,
      effectiveMarkdownColorStyles.defaultStyleId,
    );
    const inserted = insertCanvasElement(element, source);
    if (inserted === undefined) return;
    emitSource?.(id, source);
    if (fullscreen) centerCanvasElement(inserted, false);
    setSelectedIds(new Set([id]));
    setEditingMarkdownId(id);
    setTool("select");
  };
  const handleMarkdownImport = (event: ChangeEvent<HTMLInputElement>) => {
    if (readOnlyRef.current) return;
    const file = event.target.files?.[0];
    event.target.value = "";
    // Closing the file picker without a choice is a cancellation and stays quiet.
    if (file === undefined) return;
    void fileCommands.importMarkdown(file);
  };
  const finishGesture = () => {
    gestureHistoryRef.current = undefined;
  };
  const travelHistory = (redo: boolean) => {
    if (readOnlyRef.current || historyRestoreActiveRef.current) return;
    cancelActiveInk();
    finishGesture();
    const before = snapshot();
    const known = imageAssetsOf(before.elements);
    const preview = canvasHistory.preview(pageId, before, redo);
    if (!acceptsPageGeometry(preview.elements, layoutForSlots(preview.pageSlots))) return;
    const returning = [...imageAssetsOf(preview.elements)].filter((asset) => !known.has(asset));
    if (returning.length === 0 || restoreImageAssets === undefined) {
      applyHistoryStep(redo);
      return;
    }
    // Cleanup may have removed these files since the history step was recorded.
    historyRestoreActiveRef.current = true;
    const restoredPageId = pageId;
    void restoreImageAssets(
      returning.map((asset) => {
        const blob = imageBlobsRef.current.get(asset);
        return blob === undefined ? { asset } : { asset, blob };
      }),
    )
      .then(
        () => {
          if (readOnlyRef.current || pageIdRef.current !== restoredPageId) return;
          applyHistoryStep(redo);
        },
        (reason: unknown) => {
          console.warn("Could not restore image assets needed by undo or redo", reason);
        },
      )
      .finally(() => {
        historyRestoreActiveRef.current = false;
      });
  };
  /** Undoes after a two-finger double tap on the focused canvas and marks where it landed. */
  const undoFromTwoFingerTap = (point: Point) => {
    const surface = surfaceRef.current;
    if (
      readOnlyRef.current ||
      historyRestoreActiveRef.current ||
      surface === null ||
      surface.ownerDocument.activeElement !== surface ||
      !canvasHistory.canUndo(pageId)
    ) {
      return;
    }
    travelHistory(false);
    setUndoRipples((current) => [...current, { id: randomId(), point }]);
  };
  /** Applies one history step to the latest canvas state. */
  const applyHistoryStep = (redo: boolean) => {
    if (diagramKeyScaleRef.current !== undefined) {
      // Undo first takes back keyboard scaling that has not been saved yet.
      window.clearTimeout(diagramKeyScaleRef.current.timer);
      diagramKeyScaleRef.current = undefined;
      updateGeometryPreview(undefined);
      if (!redo) return;
    }
    const before = snapshot();
    if (pageSize !== undefined) {
      const preview = canvasHistory.preview(pageId, before, redo);
      if (!acceptsPageGeometry(preview.elements, layoutForSlots(preview.pageSlots))) return;
    }
    const travel = canvasHistory.prepareTravel(pageId, before, redo);
    const preview = travel.snapshot;
    const nextLayers =
      JSON.stringify(preview.layers ?? DEFAULT_LAYERS) === JSON.stringify(layers)
        ? undefined
        : (preview.layers ?? DEFAULT_LAYERS);
    const nextSlots =
      JSON.stringify(preview.pageSlots ?? []) === JSON.stringify(before.pageSlots ?? [])
        ? undefined
        : (preview.pageSlots ?? []);
    if (affectsDiagram(before.elements, preview.elements, nextLayers, nextSlots)) {
      historyRestoreActiveRef.current = true;
      const savedSources = sourcesRef.current;
      sourcesRef.current = preview.sources;
      const pending = guardedPublishRef.current(
        preview.elements,
        nextLayers,
        nextSlots,
        undefined,
        undefined,
        savedSources,
      );
      sourcesRef.current = savedSources;
      void pending
        ?.then((accepted) => {
          if (!accepted || !mountedRef.current || pageIdRef.current !== pageId) return;
          travel.accept();
          if (preview.markdownColorStyles !== before.markdownColorStyles)
            setMarkdownColorStylesValue(preview.markdownColorStyles);
          if (preview.profileDrawingPalettes !== before.profileDrawingPalettes)
            updateProfileDrawingPalettes(preview.profileDrawingPalettes);
          setSelectedIds(new Set());
          surfaceRef.current?.focus();
        })
        .finally(() => {
          historyRestoreActiveRef.current = false;
        });
      return;
    }
    travel.accept();
    const next = preview;
    const stylesChanged =
      JSON.stringify(before.markdownColorStyles) !== JSON.stringify(next.markdownColorStyles);
    const palettesChanged =
      JSON.stringify(before.profileDrawingPalettes) !== JSON.stringify(next.profileDrawingPalettes);
    sourcesRef.current = next.sources;
    elementsRef.current = layerView(next.elements, next.layers).elements;
    markdownColorStylesRef.current = stylesChanged
      ? next.markdownColorStyles
      : before.markdownColorStyles;
    profileDrawingPalettesRef.current = palettesChanged
      ? next.profileDrawingPalettes
      : before.profileDrawingPalettes;
    if (stylesChanged && controlledMarkdownColorStyles === undefined) {
      setLocalMarkdownColorStyles(next.markdownColorStyles);
    }
    if (palettesChanged) setLocalProfileDrawingPalettes(next.profileDrawingPalettes);
    if (next.sources !== before.sources) {
      for (const [id, source] of Object.entries(next.sources)) {
        if (before.sources[id] !== source) emitSource?.(id, source);
      }
    }
    void publish(
      next.elements,
      JSON.stringify(next.layers ?? DEFAULT_LAYERS) === JSON.stringify(layers)
        ? undefined
        : (next.layers ?? DEFAULT_LAYERS),
      undefined,
      JSON.stringify(next.pageSlots ?? []) === JSON.stringify(before.pageSlots ?? [])
        ? undefined
        : (next.pageSlots ?? []),
    );
    if (stylesChanged) onMarkdownColorStylesChange?.(next.markdownColorStyles);
    if (palettesChanged) onProfileDrawingPalettesChange?.(next.profileDrawingPalettes);
    setSelectedIds(new Set());
    setSelectedTextGroupId(undefined);
    surfaceRef.current?.focus();
  };

  const derivedContentBounds = useMemo(
    () =>
      pageSize === undefined
        ? (contentBounds ?? combinedBounds(elements))
        : {
            x: 0,
            y: 0,
            width: pageSize.width,
            height: scrollPage
              ? scrollPageHeight(pageSize, canonicalContentBottom)
              : pageLayout === undefined
                ? pageSize.height
                : pageStackHeight(pageLayout),
          },
    [canonicalContentBottom, contentBounds, elements, pageLayout, pageSize, scrollPage],
  );

  const centerCanvasElement = useCallback(
    (element: CanvasElement | undefined, centerVertically = true) => {
      const surface = surfaceRef.current;
      if (surface === null || element === undefined) return;
      const bounds = elementBounds(element);
      setCamera((current) => ({
        ...current,
        x: surface.clientWidth / 2 - (bounds.x + bounds.width / 2) * current.zoom,
        y: centerVertically
          ? surface.clientHeight / 2 - (bounds.y + bounds.height / 2) * current.zoom
          : current.y,
      }));
    },
    [setCamera],
  );
  const home = useCallback(() => {
    const surface = surfaceRef.current;
    if (surface === null) return;
    setCamera(
      fitCamera(derivedContentBounds, {
        width: surface.clientWidth,
        height: surface.clientHeight,
      }),
    );
  }, [derivedContentBounds, setCamera]);
  /** The view a page opens with: a document starts at its first sheet, not the whole stack. */
  const showOpeningView = () => {
    const surface = surfaceRef.current;
    if (paper === undefined || pageLayout === undefined || surface === null) home();
    else {
      setCamera(
        fitCamera(pageRectangle(pageLayout), {
          width: surface.clientWidth,
          height: surface.clientHeight,
        }),
      );
    }
  };
  const showOpeningViewRef = useRef(showOpeningView);
  showOpeningViewRef.current = showOpeningView;
  const centerCameraOn = useCallback(
    (point: Point) => {
      const surface = surfaceRef.current;
      if (surface === null) return;
      setCamera((current) =>
        cameraCenteredOn(current, point, {
          width: surface.clientWidth,
          height: surface.clientHeight,
        }),
      );
    },
    [setCamera],
  );
  const setCameraRef = useRef(setCamera);
  setCameraRef.current = setCamera;
  const tagServices = presentationOnly ? undefined : canvasTagServices;
  const tagServicesRef = useRef(tagServices);
  tagServicesRef.current = tagServices;
  const tagTravelFrameRef = useRef<number | undefined>(undefined);
  const [arrivingTag, setArrivingTag] = useState<{ readonly id: string; readonly key: number }>();
  const cancelTagTravel = useCallback(() => {
    if (tagTravelFrameRef.current !== undefined) cancelAnimationFrame(tagTravelFrameRef.current);
    tagTravelFrameRef.current = undefined;
  }, []);
  /** Moves the camera to a view, travelling smoothly unless motion is reduced. */
  const travelCamera = useCallback(
    (target: Camera, animate: boolean, onArrive?: () => void) => {
      cancelTagTravel();
      const surface = surfaceRef.current;
      if (surface === null) return;
      const end = constrainCamera(target);
      if (!animate || prefersReducedMotion()) {
        setCamera(end);
        onArrive?.();
        return;
      }
      const travel = planTagTravel(cameraRef.current, end, {
        width: surface.clientWidth,
        height: surface.clientHeight,
      });
      const startedAt = performance.now();
      const step = (now: number) => {
        const progress = (now - startedAt) / travel.durationMs;
        setCamera(travel.at(progress));
        if (progress < 1) {
          tagTravelFrameRef.current = requestAnimationFrame(step);
          return;
        }
        tagTravelFrameRef.current = undefined;
        onArrive?.();
      };
      tagTravelFrameRef.current = requestAnimationFrame(step);
    },
    [cameraRef, cancelTagTravel, constrainCamera, setCamera],
  );
  /** Shows a tag jump or Back arrival; returns false when its source tag is gone. */
  const showTagArrival = (arrival: TagArrival, animate: boolean): boolean => {
    tagServicesRef.current?.onArrivalShown?.(arrival.key);
    const surface = surfaceRef.current;
    if (surface === null) return false;
    if ("camera" in arrival) {
      travelCamera(arrival.camera, animate);
      return true;
    }
    const element = elementsRef.current.find((candidate) => candidate.id === arrival.elementId);
    if (element === undefined) return false;
    const bounds = elementBounds(element);
    const target = cameraCentredAt(
      { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
      arrival.zoom ?? cameraRef.current.zoom,
      { width: surface.clientWidth, height: surface.clientHeight },
    );
    travelCamera(target, animate, () => setArrivingTag({ id: element.id, key: arrival.key }));
    return true;
  };
  const showTagArrivalRef = useRef(showTagArrival);
  showTagArrivalRef.current = showTagArrival;
  /** The last arrival key shown, so each arrival moves the camera once. */
  const shownTagArrivalRef = useRef<number | undefined>(undefined);
  const tagArrival = tagServices?.arrival;
  const tagArrivalRef = useRef(tagArrival);
  tagArrivalRef.current = tagArrival;
  useEffect(() => {
    if (arrivingTag === undefined) return;
    const timer = window.setTimeout(() => setArrivingTag(undefined), TAG_ARRIVAL_PULSE_MS);
    return () => window.clearTimeout(timer);
  }, [arrivingTag]);
  useEffect(() => {
    // Any direct navigation by the person takes over from a running tag flight.
    const surface = surfaceRef.current;
    if (surface === null) return;
    surface.addEventListener("pointerdown", cancelTagTravel, true);
    surface.addEventListener("wheel", cancelTagTravel, { capture: true, passive: true });
    return () => {
      surface.removeEventListener("pointerdown", cancelTagTravel, true);
      surface.removeEventListener("wheel", cancelTagTravel, true);
      cancelTagTravel();
    };
  }, [cancelTagTravel]);
  const revealMarkdownSearchFrameRef = useRef<number | undefined>(undefined);
  const centerMarkdownSearchMatch = useCallback(
    (match: { readonly elementId: string; readonly index: number } | undefined) => {
      const element =
        match === undefined
          ? undefined
          : elementsRef.current.find((candidate) => candidate.id === match.elementId);
      centerCanvasElement(element);
      if (match === undefined || element === undefined) return;
      if (revealMarkdownSearchFrameRef.current !== undefined) {
        window.cancelAnimationFrame(revealMarkdownSearchFrameRef.current);
      }
      // Wait for the centred block to mount, then bring the match itself into a tall block's view.
      revealMarkdownSearchFrameRef.current = window.requestAnimationFrame(() => {
        revealMarkdownSearchFrameRef.current = window.requestAnimationFrame(() => {
          revealMarkdownSearchFrameRef.current = undefined;
          const surface = surfaceRef.current;
          const mark = surface?.querySelector<HTMLElement>(
            `[data-markdown-search-match="${match.index}"]`,
          );
          if (surface === null || surface === undefined || mark === null || mark === undefined) {
            return;
          }
          const view = surface.getBoundingClientRect();
          const target = mark.getBoundingClientRect();
          const outsideX = target.left < view.left || target.right > view.right;
          const outsideY = target.top < view.top || target.bottom > view.bottom;
          if (!outsideX && !outsideY) return;
          setCamera((current) => ({
            ...current,
            x: outsideX
              ? current.x + view.left + view.width / 2 - (target.left + target.width / 2)
              : current.x,
            y: outsideY
              ? current.y + view.top + view.height / 2 - (target.top + target.height / 2)
              : current.y,
          }));
        });
      });
    },
    [centerCanvasElement, setCamera],
  );
  useEffect(
    () => () => {
      if (revealMarkdownSearchFrameRef.current !== undefined) {
        window.cancelAnimationFrame(revealMarkdownSearchFrameRef.current);
      }
    },
    [],
  );
  const moveMarkdownSearch = (direction: number) => {
    const count = markdownSearch.matches.length;
    if (count === 0) return;
    const next = (activeMarkdownSearchIndex + direction + count) % count;
    setActiveMarkdownSearchIndex(next);
    centerMarkdownSearchMatch(markdownSearch.matches[next]);
  };

  useEffect(() => {
    const laserClearTimers = laserClearTimersRef.current;
    stopKeyboardPan();
    gestureHistoryRef.current = undefined;
    performanceRef.current?.beginPage();
    navigationGesture.reset();
    pendingElementDragRef.current = undefined;
    elementDragRef.current = undefined;
    resizeDragRef.current = undefined;
    shapeEditDragRef.current = undefined;
    manualMarkdownHeightRef.current.clear();
    activePathRef.current = undefined;
    activeShapeRef.current = undefined;
    activeSpaceRef.current = undefined;
    activeLaserRef.current = undefined;
    activeLaserPointerIdRef.current = undefined;
    for (const timer of laserClearTimers.values()) {
      window.clearTimeout(timer);
    }
    laserClearTimers.clear();
    activePenPointerRef.current = undefined;
    releaseTouchOverride();
    setHoveredId(undefined);
    setSelectedIds(new Set());
    setEditingMarkdownId(undefined);
    setMarkdownSearchQueryRef.current("");
    setActiveMarkdownSearchIndexRef.current(0);
    setActivePath(undefined);
    setActiveShape(undefined);
    setActiveSpace(undefined);
    setTextGroupDropTarget(undefined);
    publishLocalLaserPointers([]);
    localGeometryPreviewRef.current = undefined;
    setLocalGeometryPreview(undefined);
    onGeometryPreviewChangeRef.current?.(undefined);
    setIsPanning(false);
    // Kept rather than consumed so a repeated mount effect restores the same view.
    if (initialViewRef.current?.pageId !== pageId) initialViewRef.current = undefined;
    const restoredView = initialViewRef.current?.view;
    if (restoredView !== undefined) {
      const present = new Set(elementsRef.current.map((element) => element.id));
      setSelectedIds(new Set(restoredView.selectedIds.filter((id) => present.has(id))));
    }
    // A tag jump or Back that opened this page decides the opening view instead of the fit.
    const arrival = tagArrivalRef.current;
    const arriving =
      arrival !== undefined &&
      arrival.pageId === pageId &&
      shownTagArrivalRef.current !== arrival.key;
    if (arriving) shownTagArrivalRef.current = arrival.key;
    setArrivingTag(undefined);
    const frame = requestAnimationFrame(() => {
      if (arriving && showTagArrivalRef.current(arrival, false)) return;
      if (restoredView === undefined) showOpeningViewRef.current();
      else setCameraRef.current(restoredView.camera);
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelTagTravel();
      for (const timer of laserClearTimers.values()) {
        window.clearTimeout(timer);
      }
      laserClearTimers.clear();
    };
  }, [
    cancelTagTravel,
    navigationGesture,
    pageId,
    publishLocalLaserPointers,
    releaseTouchOverride,
    stopKeyboardPan,
    setTextGroupDropTarget,
  ]);
  useEffect(() => {
    // Declared after the page reset above, which takes an arrival that opens a page itself.
    if (tagArrival === undefined || tagArrival.pageId !== pageId) return;
    if (shownTagArrivalRef.current === tagArrival.key) return;
    shownTagArrivalRef.current = tagArrival.key;
    showTagArrivalRef.current(tagArrival, tagArrival.animate);
  }, [pageId, tagArrival]);

  useEffect(() => {
    if (!readOnly) return;
    stopKeyboardPan();
    navigationGesture.reset();
    pendingElementDragRef.current = undefined;
    elementDragRef.current = undefined;
    resizeDragRef.current = undefined;
    shapeEditDragRef.current = undefined;
    gestureHistoryRef.current = undefined;
    activePathRef.current = undefined;
    activeShapeRef.current = undefined;
    activeSpaceRef.current = undefined;
    activePenPointerRef.current = undefined;
    setEditingMarkdownId(undefined);
    setActivePath(undefined);
    setActiveShape(undefined);
    setActiveSpace(undefined);
    setTextGroupDropTarget(undefined);
    localGeometryPreviewRef.current = undefined;
    setLocalGeometryPreview(undefined);
    onGeometryPreviewChangeRef.current?.(undefined);
    releaseTouchOverride();
    setIsPanning(false);
  }, [navigationGesture, readOnly, releaseTouchOverride, stopKeyboardPan, setTextGroupDropTarget]);

  useEffect(() => {
    if (effectiveEditingMarkdownId !== undefined) stopKeyboardPan();
  }, [effectiveEditingMarkdownId, stopKeyboardPan]);

  useEffect(() => {
    if (
      readOnly &&
      (tool === "picture-in-picture" || !canUseCanvasTool(tool, readOnly, allowLaserPointer))
    ) {
      setTool("pan");
    }
  }, [allowLaserPointer, readOnly, setTool, tool]);

  useEffect(() => {
    if (!palmRejectionActive) releaseTouchOverride();
  }, [palmRejectionActive, releaseTouchOverride]);

  useEffect(() => {
    if (!fullscreen || readOnly || !preferences.radialToolbarEnabled) {
      closeRadialMenuRef.current();
    }
  }, [fullscreen, preferences.radialToolbarEnabled, readOnly]);

  // The context menu belongs to the page, view and permissions it was opened with.
  useEffect(() => setContextMenu(undefined), [pageId, fullscreen, readOnly]);
  useEffect(() => {
    documentEditsRef.current.clear();
    setDocumentView(undefined);
  }, [pageId]);

  useEffect(
    () => () => {
      radialHold.cancel();
      radialMenuRef.current = undefined;
    },
    [radialHold],
  );

  useEffect(() => {
    onMarkdownEditingChange?.(!readOnly && (editingMarkdownId !== undefined || documentEditing));
    return () => onMarkdownEditingChange?.(false);
  }, [documentEditing, editingMarkdownId, onMarkdownEditingChange, readOnly]);

  useEffect(() => () => onFullscreenChange?.(false), [onFullscreenChange]);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (surface === null) return;
    const updateSize = () => {
      const next = { width: surface.clientWidth, height: surface.clientHeight };
      setViewportSize((current) =>
        current.width === next.width && current.height === next.height ? current : next,
      );
    };
    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(surface);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (pageSize !== undefined && viewportSize.width > 0 && viewportSize.height > 0) {
      setCamera((current) => current);
    }
  }, [pageLayout, pageSize, setCamera, viewportSize]);

  useEffect(() => {
    if (controlledDrawingPreferences !== undefined) return;
    saveDrawingPreferences(
      preferences,
      typeof window === "undefined" ? undefined : window.localStorage,
    );
  }, [controlledDrawingPreferences, preferences]);

  useEffect(() => {
    if (
      controlledPenDrawsTouchNavigates === undefined ||
      controlledDrawingPreferences !== undefined
    ) {
      return;
    }
    updatePreferences((current) =>
      current.penDrawsTouchNavigates === controlledPenDrawsTouchNavigates
        ? current
        : { ...current, penDrawsTouchNavigates: controlledPenDrawsTouchNavigates },
    );
  }, [controlledDrawingPreferences, controlledPenDrawsTouchNavigates, updatePreferences]);

  // Held gestures cancel before any open surface closes.
  const cancelGestureRef = useRef({ cancelActiveInk, cancelActiveShape, clearRadialHold });
  cancelGestureRef.current = { cancelActiveInk, cancelActiveShape, clearRadialHold };
  useEffect(
    () =>
      registerEscapeInterceptor(() => {
        if (isBehindModalDialog(surfaceRef.current)) return false;
        const gesture = cancelGestureRef.current;
        if (radialMenuRef.current !== undefined) {
          closeRadialMenuRef.current();
          return true;
        }
        if (activeInkRef.current !== undefined) {
          gesture.clearRadialHold(activeInkRef.current.pointerId);
          gesture.cancelActiveInk();
          return true;
        }
        if (curvedArrowDraftRef.current !== undefined) {
          gesture.cancelActiveShape();
          return true;
        }
        return false;
      }),
    [],
  );
  useEscapeLayer(diagramPlacement !== undefined, {
    onEscape: () => {
      if (!diagramPlacing) {
        setDiagramPlacement(undefined);
        setDiagramKeyboardPoint(undefined);
        setNotice(undefined);
      }
    },
  });
  useEscapeLayer(activeStampId !== undefined, {
    onEscape: () => {
      setActiveStampId(undefined);
      pendingStampTapRef.current = undefined;
      setStampTouchPoint(undefined);
    },
  });
  // Fullscreen is the base layer: presses anywhere on the page reach local handlers first.
  useEscapeLayer(fullscreen, {
    element: () => (typeof document === "undefined" ? null : document.body),
    onEscape: () => onFullscreenChange?.(false),
  });

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (isBehindModalDialog(surfaceRef.current)) return;
      const command = event.ctrlKey || event.metaKey;
      const shortcut = shortcutCommandFor(event);
      const canTravelHistoryFromControl =
        (shortcut === "edit.undo" || shortcut === "edit.redo") &&
        isCanvasHistoryControl(event.target);
      if (
        (isEditableTarget(event.target) && !canTravelHistoryFromControl) ||
        event.defaultPrevented
      )
        return;
      if (diagramPlacement && !diagramPlacing && !command && !event.altKey) {
        if (event.key === "Enter") {
          event.preventDefault();
          if (diagramPlacementPoint.current) void placeDiagram(diagramPlacementPoint.current);
          return;
        }
        const delta = keyboardPanDelta(event.key);
        if (delta !== undefined && diagramPlacementPoint.current) {
          event.preventDefault();
          const point = diagramPlacementPoint.current;
          const next = {
            x: point.x + (event.key === "ArrowLeft" ? -10 : event.key === "ArrowRight" ? 10 : 0),
            y: point.y + (event.key === "ArrowUp" ? -10 : event.key === "ArrowDown" ? 10 : 0),
          };
          diagramPlacementPoint.current = next;
          setDiagramKeyboardPoint(next);
          return;
        }
      }
      // Escape is routed by the shared Escape stack registered above.
      if (event.code === "Space") {
        spaceHeldRef.current = true;
        if (surfaceRef.current?.contains(document.activeElement) === true) event.preventDefault();
        return;
      }
      if (shortcut === "view.search") {
        event.preventDefault();
        markdownSearchInputRef.current?.focus();
        markdownSearchInputRef.current?.select();
        return;
      }
      const keyboardPan =
        effectiveEditingMarkdownId !== undefined || command || event.altKey
          ? undefined
          : keyboardPanDelta(event.key);
      if (keyboardPan !== undefined) {
        event.preventDefault();
        startKeyboardPan(event.key);
        return;
      }
      if (shortcut === undefined) return;
      const nextTool = toolForCommand(shortcut);
      if (readOnlyRef.current) {
        if (nextTool === undefined || !canUseCanvasTool(nextTool, true, allowLaserPointer)) return;
        event.preventDefault();
        setTool(nextTool);
        surfaceRef.current?.focus({ preventScroll: true });
        return;
      }
      if (shortcut === "edit.undo" || shortcut === "edit.redo") {
        event.preventDefault();
        travelHistory(shortcut === "edit.redo");
        surfaceRef.current?.focus({ preventScroll: true });
        return;
      }
      const slot = paletteSlot(shortcut);
      if (slot !== undefined) {
        if (selectContextPaletteSlot(slot)) {
          event.preventDefault();
          surfaceRef.current?.focus({ preventScroll: true });
        }
        return;
      }
      if (nextTool === undefined) return;
      event.preventDefault();
      setTool(nextTool);
      surfaceRef.current?.focus({ preventScroll: true });
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") spaceHeldRef.current = false;
      releaseKeyboardPanKey(event.key);
    };
    const blur = () => {
      spaceHeldRef.current = false;
      stopKeyboardPan();
      releaseTouchOverride();
      clearRadialHold();
      cancelActiveInk();
    };
    window.addEventListener("keydown", keyDown);
    window.addEventListener("keyup", keyUp);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("keyup", keyUp);
      window.removeEventListener("blur", blur);
    };
  });

  const localPoint = useCallback((clientX: number, clientY: number): Point => {
    const surface = surfaceRef.current;
    const rect = surface?.getBoundingClientRect();
    const scale = surfacePointScale(surface, rect);
    return {
      x: (clientX - (rect?.left ?? 0)) * scale.x,
      y: (clientY - (rect?.top ?? 0)) * scale.y,
    };
  }, []);

  const updateCursor = useCallback(
    (point: Point, pointerType?: string) => {
      if (pointerType === "touch") return;
      setCursorViewport(point);
      setCursorWorld(viewportToWorld(point, cameraRef.current));
      setCursorVisible(true);
      diagramPlacementPoint.current = viewportToWorld(point, cameraRef.current);
      setDiagramKeyboardPoint(undefined);
    },
    [cameraRef],
  );

  const handleReadOnlyPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (allowLaserPointer && tool === "laser" && !spaceHeldRef.current) {
      if (isEditableTarget(event.target) || event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      const point = localPoint(event.clientX, event.clientY);
      updateCursor(point, event.pointerType);
      const world = viewportToWorld(point, cameraRef.current);
      const pointer = {
        active: true,
        color: "#ef3e58",
        id: randomId(),
        points: [world],
      };
      activeLaserRef.current = pointer;
      activeLaserPointerIdRef.current = event.pointerId;
      publishLocalLaserPointers([...localLaserPointersRef.current, pointer]);
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.focus({ preventScroll: true });
      return;
    }
    if (isEditableTarget(event.target) || (event.button !== 0 && event.button !== 1)) return;
    event.preventDefault();
    const point = localPoint(event.clientX, event.clientY);
    navigationGesture.track(event.pointerId, point, event.pointerType);
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    if (!navigationGesture.startPinch(cameraRef.current)) {
      navigationGesture.startPan(event.pointerId, point);
    }
    setIsPanning(true);
  };

  const handleReadOnlyPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch" && palmRejectionActive && !touchOverrideHeldRef.current) {
      event.preventDefault();
      return;
    }
    const point = localPoint(event.clientX, event.clientY);
    updateCursor(point, event.pointerType);
    const laser = activeLaserRef.current;
    if (laser !== undefined && activeLaserPointerIdRef.current === event.pointerId) {
      event.preventDefault();
      const world = viewportToWorld(point, cameraRef.current);
      const previous = laser.points[laser.points.length - 1];
      if (previous?.x !== world.x || previous.y !== world.y) {
        const next = { ...laser, points: appendLaserPoint(laser.points, world) };
        activeLaserRef.current = next;
        publishLocalLaserPointers(
          localLaserPointersRef.current.map((pointer) => (pointer.id === next.id ? next : pointer)),
        );
      }
      return;
    }
    const nextCamera = navigationGesture.move(
      event.pointerId,
      point,
      event.pointerType,
      cameraRef.current,
    );
    if (nextCamera !== undefined) {
      event.preventDefault();
      setCamera(nextCamera);
    }
  };

  const addMarkdownAt = (position: Point) => {
    if (readOnlyRef.current || !canInsert()) return;
    const id = randomId();
    const element = createElement(
      "markdown",
      id,
      position,
      effectiveMarkdownColorStyles.defaultStyleId,
    );
    const inserted = insertCanvasElement(element);
    if (inserted === undefined) return;
    if (fullscreen) centerCanvasElement(inserted, false);
    setSelectedIds(new Set([id]));
    setEditingMarkdownId(id);
    setTool("select");
  };
  const beginMarkdownEditing = (id: string) => {
    if (readOnlyRef.current) return;
    const element = elementsRef.current.find((candidate) => candidate.id === id);
    if (element !== undefined && isLockedElement(element)) {
      setSelectedIds(new Set([id]));
      return;
    }
    if (fullscreen) centerCanvasElement(element, false);
    setSelectedIds(new Set([id]));
    setEditingMarkdownId(id);
  };

  const createTextGroup = (markdownId: string) => {
    if (readOnlyRef.current) return;
    const next = assignTextBoxGroup(elementsRef.current, markdownId, randomId());
    onElementsChange(next);
  };

  const updateBoard = (boardId: string, update: BoardUpdate) => {
    if (readOnlyRef.current) return;
    const current = elementsRef.current.find((element) => element.id === boardId);
    if (current?.kind !== "board" || isLockedElement(current)) return;
    const next = update(current);
    if (next === current) return;
    // Each board command is its own undo step, never merged into a canvas gesture.
    gestureHistoryRef.current = undefined;
    onElementsChange(
      elementsRef.current.map((element) => (element.id === boardId ? next : element)),
    );
  };

  /** Adds a board centered in the view, or with its top-left corner at a given point. */
  const insertBoard = (topLeft?: Point) => {
    if (readOnlyRef.current || !canInsert()) return;
    const id = randomId();
    let position = topLeft;
    if (position === undefined) {
      const center = viewportToWorld(
        { x: viewportSize.width / 2, y: viewportSize.height / 2 },
        cameraRef.current,
      );
      const { width, height } = elementBounds(createBoardRecord(id, center, randomId));
      position = { x: center.x - width / 2, y: center.y - height / 2 };
    }
    const board = createBoardRecord(id, position, randomId);
    gestureHistoryRef.current = undefined;
    if (insertCanvasElement(board) === undefined) return;
    setSelectedIds(new Set([id]));
    setTool("select");
  };

  /** Inserts a tag the person described in a dialog, if this canvas still shows the same page. */
  const insertTagRecord = (record: SourceTagCanvasRecord | TagReferenceCanvasRecord) => {
    if (readOnlyRef.current || !canInsert()) return;
    const [unique] = withUniqueSourceTagIds(elementsRef.current, [record]);
    gestureHistoryRef.current = undefined;
    if (unique === undefined || insertCanvasElement(unique) === undefined) return;
    setSelectedIds(new Set([unique.id]));
    setTool("select");
  };
  const insertTagRecordRef = useRef(insertTagRecord);
  insertTagRecordRef.current = insertTagRecord;
  const requestTagInsert = (kind: "source-tag" | "tag-reference", topLeft: Point) => {
    const services = tagServicesRef.current;
    if (readOnlyRef.current || services === undefined || !canInsert()) return;
    const requestedPageId = pageId;
    const stillHere = () =>
      mountedRef.current && !readOnlyRef.current && pageIdRef.current === requestedPageId;
    const base = {
      id: randomId(),
      position: [canonicalCoordinate(topLeft.x), canonicalCoordinate(topLeft.y)] as const,
      z: elementsRef.current.length,
    };
    if (kind === "source-tag") {
      void services.createSourceTag?.(requestedPageId).then((draft) => {
        if (draft === undefined || !stillHere()) return;
        insertTagRecordRef.current({
          ...base,
          kind,
          tagId: draft.tagId,
          width: sourceTagWidth(draft.header, effectiveMarkdownBoxAppearance.fontSize * 1.5),
          ...(draft.header === undefined ? {} : { header: draft.header }),
          ...(draft.color === undefined ? {} : { color: draft.color }),
        });
      });
    } else {
      void services.createReference?.(requestedPageId).then((target) => {
        if (target === undefined || !stillHere()) return;
        insertTagRecordRef.current({ ...base, kind, target });
      });
    }
  };
  /** Edits a source tag's ID and header in a dialog, if this canvas still shows the same page. */
  const requestSourceTagEdit = (elementId: string) => {
    const services = tagServicesRef.current;
    const element = elementsRef.current.find((candidate) => candidate.id === elementId);
    if (
      readOnlyRef.current ||
      services?.editSourceTag === undefined ||
      element?.kind !== "source-tag" ||
      isLockedElement(element)
    ) {
      return;
    }
    const requestedPageId = pageId;
    setSelectedIds(new Set([elementId]));
    void services
      .editSourceTag(requestedPageId, {
        elementId,
        tagId: element.tagId,
        ...(element.header === undefined ? {} : { header: element.header }),
        ...(element.color === undefined ? {} : { color: element.color }),
      })
      .then((draft) => {
        if (
          draft === undefined ||
          !mountedRef.current ||
          readOnlyRef.current ||
          pageIdRef.current !== requestedPageId
        ) {
          return;
        }
        const current = elementsRef.current.find((candidate) => candidate.id === elementId);
        if (current?.kind !== "source-tag" || current.tagId !== draft.tagId) return;
        const color = draft.color ?? current.color;
        if (current.header === draft.header && current.color === color) return;
        const { header: _header, ...rest } = current;
        const next = {
          ...rest,
          ...(draft.header === undefined ? {} : { header: draft.header }),
          ...(color === undefined ? {} : { color }),
        };
        gestureHistoryRef.current = undefined;
        onElementsChange(
          elementsRef.current.map((candidate) => (candidate.id === elementId ? next : candidate)),
        );
      });
  };
  /**
   * Opens the editor on a second press of the same source tag, since pressing an object captures
   * the pointer and the browser's double-click then lands on the canvas. Returns true when it did.
   */
  const sourceTagDoublePress = (
    element: CanvasElement,
    event: React.PointerEvent<HTMLDivElement>,
    point: Point,
  ) => {
    const last = lastSourceTagPressRef.current;
    lastSourceTagPressRef.current =
      element.kind === "source-tag" ? { id: element.id, time: event.timeStamp, point } : undefined;
    if (
      element.kind !== "source-tag" ||
      last?.id !== element.id ||
      event.timeStamp - last.time > SOURCE_TAG_DOUBLE_PRESS_MS ||
      Math.hypot(point.x - last.point.x, point.y - last.point.y) > SOURCE_TAG_DOUBLE_PRESS_SLOP ||
      tagServicesRef.current?.editSourceTag === undefined ||
      isLockedElement(element)
    ) {
      return false;
    }
    lastSourceTagPressRef.current = undefined;
    event.preventDefault();
    requestSourceTagEdit(element.id);
    return true;
  };
  const followTag = useCallback(
    (target: string) => {
      tagServicesRef.current?.follow(target, { pageId, camera: cameraRef.current });
    },
    [cameraRef, pageId],
  );
  const canFollowTags = tagServices !== undefined;
  // Tag tokens in this page's Markdown, card descriptions and comments resolve on this page.
  const tagReferences = useMemo<TagReferenceServices>(
    () => ({ contextPageId: pageId, ...(canFollowTags ? { follow: followTag } : {}) }),
    [canFollowTags, followTag, pageId],
  );
  /**
   * Removes objects after confirming when source tags among them still have references. Runs at
   * once when none do; after a confirmation, only while the canvas still shows the same page.
   */
  const removeWithTagCheck = (
    ids: ReadonlySet<string>,
    remove: () => void,
    candidates: readonly CanvasElement[] = elementsRef.current.filter(
      (element) => !isLockedElement(element),
    ),
  ) => {
    const confirm = tagServicesRef.current?.confirmSourceTagRemoval;
    const lookup = tagRegistry?.lookup;
    let tagCount = 0;
    let referenceCount = 0;
    if (confirm !== undefined && lookup !== undefined) {
      for (const element of candidates) {
        if (element.kind !== "source-tag" || !ids.has(element.id)) continue;
        const resolution = lookup.resolve({ tagId: element.tagId }, pageId);
        if (resolution.status !== "resolved" || resolution.tag.elementId !== element.id) continue;
        tagCount += 1;
        referenceCount += lookup.referenceCount(pageId, element.tagId);
      }
    }
    if (confirm === undefined || referenceCount === 0) {
      remove();
      return;
    }
    const requestedPageId = pageId;
    void confirm(tagCount, referenceCount).then((confirmed) => {
      if (confirmed && mountedRef.current && pageIdRef.current === requestedPageId) remove();
    });
  };
  const hasSourceTags = useMemo(
    () => allElements.some((element) => element.kind === "source-tag"),
    [allElements],
  );
  const retainTagRegistry = tagRegistry?.retain;
  // Deleting a source tag asks first when references remain, so its page keeps the counts loaded.
  useEffect(
    () => (hasSourceTags && !presentationOnly ? retainTagRegistry?.() : undefined),
    [hasSourceTags, presentationOnly, retainTagRegistry],
  );

  /** Adds a table with the current table settings, its top-left corner at a point. */
  const insertTableAt = (topLeft: Point) => {
    if (readOnlyRef.current || !canInsert()) return;
    const { rows, columns, gap } = activeTableSettings;
    const end = {
      x: topLeft.x + columns * TABLE_PLACED_CELL_WIDTH + gap * (columns - 1),
      y: topLeft.y + rows * TABLE_PLACED_CELL_HEIGHT + gap * (rows - 1),
    };
    const table = createTableRecord(
      randomId(),
      elementsRef.current.length,
      topLeft,
      end,
      activeTableSettings,
    );
    gestureHistoryRef.current = undefined;
    if (insertCanvasElement(table) === undefined) return;
    setSelectedIds(new Set([table.id]));
    setTool("select");
  };

  /**
   * Places a chosen template as one undo step: fresh IDs, its images uploaded to this page and its
   * layers matched by name. A template layer that matches a hidden or locked layer blocks it.
   */
  const insertTemplate = async (template: CanvasTemplateInsertion, anchor: TemplateAnchor) => {
    if (!isCurrentCommandPage()) return;
    if (
      pageLayout !== undefined &&
      fitElementsInLayout(template.elements, pageLayout) === undefined
    ) {
      setNotice("The template is too large for this page.");
      return;
    }
    let batch;
    try {
      batch = await prepareTemplateBatch(template, anchor, {
        createId: randomId,
        saveImageAsset,
        isCurrent: isCurrentCommandPage,
      });
    } catch (error) {
      reportOperationFailure("paste", error, () => void insertTemplate(template, anchor));
      return;
    }
    if (batch === undefined || batch.elements.length === 0 || !isCurrentCommandPage()) return;
    const match = matchTemplateLayers(
      template.layers,
      batch.elements,
      layers,
      activeLayer.id,
      randomId,
    );
    const blocked = match.layers.find(
      (layer) =>
        [...match.layerIds.values()].includes(layer.id) && (!layer.visible || layer.locked),
    );
    if (blocked !== undefined) {
      setNotice(
        "Layer “" +
          blocked.name +
          "” is " +
          (blocked.visible ? "locked" : "hidden") +
          ". Show or unlock it to insert this template.",
      );
      return;
    }
    const before = snapshot();
    const fitted =
      pageLayout === undefined ? batch.elements : fitElementsInLayout(batch.elements, pageLayout);
    if (fitted === undefined) {
      setNotice("The template is too large for this page.");
      return;
    }
    let canonical = before.elements;
    const copies: CanvasElement[] = [];
    for (const copy of fitted) {
      const placed = onLayer(copy, match.layerIds.get(layerIdOf(copy)) ?? activeLayer.id);
      canonical = insertElement(canonical, placed);
      copies.push(canonical.find((element) => element.id === placed.id)!);
    }
    const sources = { ...sourcesRef.current, ...batch.sources };
    sourcesRef.current = sources;
    if (!affectsDiagram(before.elements, canonical, match.changed ? match.layers : undefined))
      for (const [id, source] of Object.entries(batch.sources)) emitSource?.(id, source);
    elementsRef.current = [...elementsRef.current, ...copies];
    gestureHistoryRef.current = undefined;
    if (match.changed) {
      const record = (accepted: readonly CanvasElement[]) =>
        canvasHistory.record(pageId, before, {
          ...before,
          layers: match.layers,
          elements: accepted,
          sources,
        });
      const pending = publish(canonical, match.layers);
      if (pending)
        void pending.then((accepted) => {
          if (accepted) record(accepted);
        });
      else record(canonical);
    } else void publish(canonical, undefined, recordMutation(before));
    setSelectedIds(new Set(copies.map((element) => element.id)));
    setTool("select");
  };

  /** Opens the template picker; the template lands at the pointer or centered in the view. */
  const requestTemplateInsert = (at?: Point) => {
    if (templates === undefined || readOnlyRef.current || !canInsert()) return;
    const point = at ?? (cursorVisible ? cursorWorld : undefined);
    const anchor: TemplateAnchor =
      point !== undefined
        ? { point, align: "top-left" }
        : {
            point: viewportToWorld(
              { x: viewportSize.width / 2, y: viewportSize.height / 2 },
              cameraRef.current,
            ),
            align: "center",
          };
    templates.choose((template) => insertTemplate(template, anchor));
  };

  const saveSelectionAsTemplate = () => {
    if (templates === undefined || effectiveSelectedIds.size === 0) return;
    templates.saveSelection(
      captureTemplateSelection(
        view.canonical(elementsRef.current, activeLayer.id),
        effectiveSelectedIds,
        sourcesRef.current,
        layers,
      ),
    );
  };

  /** An unlocked board under a world point that can take dropped content, topmost first. */
  const boardAtPoint = (point: Point, excludeId?: string) => {
    if (readOnlyRef.current) return undefined;
    return [...elementsByZ(elementsRef.current)]
      .reverse()
      .find(
        (element): element is BoardCanvasRecord =>
          element.kind === "board" &&
          element.id !== excludeId &&
          !isLockedElement(element) &&
          cameraRef.current.zoom * (element.scale ?? 1) >= BOARD_LOW_DETAIL_ZOOM &&
          boundsContainPoint(elementBounds(element), point),
      );
  };

  const updateBoardBlockDrop = (markdownId: string | undefined, point: Point, skip: boolean) => {
    const board = markdownId === undefined || skip ? undefined : boardAtPoint(point, markdownId);
    setBoardBlockDrop((current) => {
      if (board === undefined) return undefined;
      const scale = board.scale ?? 1;
      const local = {
        x: (point.x - board.position[0]) / scale,
        y: (point.y - board.position[1]) / scale,
      };
      return current !== undefined &&
        current.boardId === board.id &&
        current.point.x === local.x &&
        current.point.y === local.y
        ? current
        : { boardId: board.id, point: local };
    });
  };

  /**
   * Replaces a board with a copy holding drafted cards, removing `removeId` if given, and stores
   * card notes; all as one undo step.
   */
  const addBoardDrafts = (
    boardId: string,
    columnId: string,
    index: number,
    drafts: readonly BoardCardDraft[],
    removeId?: string,
  ): boolean => {
    if (readOnlyRef.current || drafts.length === 0) return false;
    const board = elementsRef.current.find((element) => element.id === boardId);
    if (board?.kind !== "board" || isLockedElement(board)) return false;
    const entries = drafts.map((draft) => [randomId(), draft] as const);
    const nextBoard = insertBoardCardDrafts(
      board,
      columnId,
      index,
      entries,
      cardTemplates ?? [],
      randomId,
    );
    if (nextBoard === board) return false;
    const before = historyValues();
    const replaced = elementsRef.current.map((element) =>
      element.id === boardId ? nextBoard : element,
    );
    const next = removeId === undefined ? replaced : deleteElements(replaced, new Set([removeId]));
    if (!acceptsPageGeometry(next)) return false;
    elementsRef.current = next;
    const notes = entries.filter(
      ([id, draft]) => draft.notes !== undefined && nextBoard.cards[id] !== undefined,
    );
    for (const [id, draft] of notes) {
      sourcesRef.current = { ...sourcesRef.current, [id]: draft.notes! };
    }
    gestureHistoryRef.current = undefined;
    recordAndEmit(before, next);
    for (const [id, draft] of notes) emitSource?.(id, draft.notes!);
    setSelectedIds(new Set([boardId]));
    return true;
  };

  const dropTextOnBoard = (boardId: string, columnId: string, index: number, text: string) => {
    addBoardDrafts(boardId, columnId, index, boardCardsFromText(text));
  };

  /** Turns a lone Markdown block released over a board column into a card there. */
  const dropBlockOnBoard = (markdownId: string, point: Point): boolean => {
    const block = elementsRef.current.find((element) => element.id === markdownId);
    const board = boardAtPoint(point, markdownId);
    if (block === undefined || isLockedElement(block) || board === undefined) return false;
    const scale = board.scale ?? 1;
    const target = boardDropTarget(
      boardLayout(board),
      { x: (point.x - board.position[0]) / scale, y: (point.y - board.position[1]) / scale },
      "",
    );
    if (target === undefined) return false;
    const draft = boardCardFromMarkdown(sourcesRef.current[markdownId] ?? "") ?? { title: "" };
    const added = addBoardDrafts(board.id, target.columnId, target.index, [draft], markdownId);
    if (added) {
      updateGeometryPreview(undefined);
      setEditingMarkdownId((current) => (current === markdownId ? undefined : current));
    }
    return added;
  };

  const moveCardToNote: NonNullable<KanbanCanvasServices["moveCardToNote"]> = (
    boardId,
    cardId,
    source,
    client,
    grab,
  ) => {
    if (readOnlyRef.current || !canInsert()) return;
    const board = elementsRef.current.find((element) => element.id === boardId);
    if (board?.kind !== "board" || isLockedElement(board) || board.cards[cardId] === undefined) {
      return;
    }
    const world = viewportToWorld(localPoint(client.x, client.y), cameraRef.current);
    const id = randomId();
    const before = historyValues();
    const note = createElement(
      "markdown",
      id,
      { x: world.x - grab.x, y: world.y - grab.y },
      effectiveMarkdownColorStyles.defaultStyleId,
    );
    const requested = insertElement(
      elementsRef.current.map((element) =>
        element.id === boardId ? deleteBoardCard(board, cardId) : element,
      ),
      note,
    );
    const next = fitAdditions(elementsRef.current, requested);
    if (next === undefined || !acceptsPageGeometry(next)) return;
    elementsRef.current = next;
    sourcesRef.current = { ...sourcesRef.current, [id]: source };
    gestureHistoryRef.current = undefined;
    recordAndEmit(before, next);
    emitSource?.(id, source);
    setSelectedIds(new Set([id]));
  };

  /** Gap between a board and its duplicate, in world units. */
  const BOARD_DUPLICATE_GAP = 48;
  const duplicateBoard: NonNullable<KanbanCanvasServices["duplicateBoard"]> = (boardId, empty) => {
    if (readOnlyRef.current || !canInsert()) return;
    const current = elementsRef.current;
    const board = current.find((element) => element.id === boardId);
    if (board?.kind !== "board") return;
    const before = historyValues();
    // The copy goes to the first spot to the right that no other object overlaps.
    const bounds = elementBounds(board);
    const step = bounds.width + BOARD_DUPLICATE_GAP;
    const others = current.filter((element) => element.id !== boardId).map(elementBounds);
    let shift = step;
    while (
      others.some(
        (other) =>
          other.x < bounds.x + shift + bounds.width &&
          bounds.x + shift < other.x + other.width &&
          other.y < bounds.y + bounds.height &&
          bounds.y < other.y + other.height,
      )
    ) {
      shift += step;
    }
    // Duplicating a stand-in for the board copies its card IDs and descriptions in one place.
    const result = duplicateElements(
      current.map((element) =>
        element.id === boardId ? boardDuplicateSource(board, empty) : element,
      ),
      new Set([boardId]),
      randomId,
      { x: shift, y: 0 },
    );
    const [copyId] = result.duplicatedIds;
    if (copyId === undefined) return;
    const requested = result.elements.map((element) => (element.id === boardId ? board : element));
    const next = fitAdditions(current, requested);
    if (next === undefined || !acceptsPageGeometry(next)) return;
    const copiedSources = [...result.sourceIds].map(
      ([copied, original]) => [copied, sourcesRef.current[original] ?? ""] as const,
    );
    elementsRef.current = next;
    sourcesRef.current = { ...sourcesRef.current, ...Object.fromEntries(copiedSources) };
    gestureHistoryRef.current = undefined;
    recordAndEmit(before, next);
    for (const [id, source] of copiedSources) emitSource?.(id, source);
    setSelectedIds(new Set([copyId]));
  };

  const closeLayers = () => {
    stopInkPlayback();
    setLayersPinned(false);
  };

  const showLayers = () => {
    setCardSelection(undefined);
    setLayersPinned(true);
  };

  const boardCanvas: KanbanCanvasServices = {
    selectedCard: cardSelection?.pageId === pageId ? cardSelection : undefined,
    ...(presentationOnly
      ? {}
      : {
          onSelectCard: (boardId: string, cardId: string, trigger: HTMLElement) => {
            if (layersOpen) closeLayers();
            setCardSelection({ boardId, cardId, pageId, trigger });
          },
        }),
    blockDrop: boardBlockDrop,
    revealedCard,
    moveCardToNote,
    dropTextOnBoard,
    ...(presentationOnly ? {} : { duplicateBoard }),
  };

  const changeMarkdownStyle = (markdownId: string, markdownStyleId: string | undefined) => {
    if (readOnlyRef.current) return;
    onElementsChange(setMarkdownColorStyle(elementsRef.current, markdownId, markdownStyleId));
  };

  const deleteMarkdownStyle = (styleId: string) => {
    if (readOnlyRef.current) return;
    const currentLibrary = markdownColorStylesRef.current;
    if (!currentLibrary.styles.some((style) => style.id === styleId)) return;
    const styles = currentLibrary.styles.filter((style) => style.id !== styleId);
    const nextLibrary =
      currentLibrary.defaultStyleId === styleId ? { styles } : { ...currentLibrary, styles };
    const nextElements = elementsRef.current.map((element) => {
      if (element.kind !== "markdown" || element.markdownStyleId !== styleId) return element;
      const { markdownStyleId: _removed, ...original } = element;
      return original;
    });
    commitCanvasChange({
      markdownColorStyles: nextLibrary,
      elements: nextElements,
    });
  };

  const addTextGroupBlock = (afterId: string) => {
    if (readOnlyRef.current || !canInsert()) return;
    const id = randomId();
    const after = elementsRef.current.find((element) => element.id === afterId);
    const block = createElement(
      "markdown",
      id,
      { x: 0, y: 0 },
      after?.kind === "markdown" ? after.markdownStyleId : undefined,
    );
    if (block.kind !== "markdown") return;
    const next = insertTextBoxGroupBlock(elementsRef.current, afterId, block);
    const inserted = next.find((element) => element.id === id);
    if (inserted === undefined) return;
    if (!onElementsChange(next, false)) return;
    if (fullscreen) centerCanvasElement(inserted, false);
    emitSource?.(id, "");
    setSelectedTextGroupId(undefined);
    setSelectedIds(new Set([id]));
    setEditingMarkdownId(id);
  };

  const detachTextGroupBlock = (markdownId: string) => {
    if (readOnlyRef.current) return;
    const next = detachTextBoxGroupBlock(elementsRef.current, markdownId);
    onElementsChange(next);
    setSelectedTextGroupId(undefined);
    setSelectedIds(new Set([markdownId]));
  };

  const eventInkSamples = useCallback(
    (event: React.PointerEvent<HTMLDivElement>, width: number): readonly InkPoint[] => {
      const native = event.nativeEvent;
      const coalesced = native.getCoalescedEvents?.() ?? [];
      const surface = surfaceRef.current;
      const rect = surface?.getBoundingClientRect();
      const viewportOrigin = { x: rect?.left ?? 0, y: rect?.top ?? 0 };
      const scale = surfacePointScale(surface, rect);
      return [...coalesced, native].map((sample) => {
        const [x, y] = pointerSampleToWorld(sample, viewportOrigin, cameraRef.current, scale);
        const point = pointOnPage({ x, y }, pageLayout, width / 2, inkPageRef.current);
        return [canonicalCoordinate(point.x), canonicalCoordinate(point.y)];
      });
    },
    [cameraRef, pageLayout],
  );

  const inkShapeScreenScale = () => {
    const surface = surfaceRef.current;
    const scale = surfacePointScale(surface, surface?.getBoundingClientRect());
    return cameraRef.current.zoom / Math.max(scale.x, scale.y);
  };

  const updateActivePath = useCallback((path: ActivePath) => {
    activePathRef.current = path;
    setActivePath(path);
  }, []);

  const draftShapeRecord = useCallback(
    (shape: ActiveShape, end: Point, constrained: boolean): ShapeCanvasRecord => {
      const padding =
        shape.kind === "arrow"
          ? activeShapeStyle.strokeWidth * 2.5
          : shape.kind === "line"
            ? activeShapeStyle.strokeWidth / 2
            : 0;
      const page = gesturePage(pageLayout, shape.start);
      const start = pointOnPage(shape.start, pageLayout, padding, page);
      const finish = pointOnPage(end, pageLayout, padding, page);
      const record =
        shape.kind === "table"
          ? createTableRecord(
              shape.id,
              elementsRef.current.length,
              start,
              finish,
              activeTableSettings,
              constrained,
            )
          : createShapeRecord(
              shape.id,
              elementsRef.current.length,
              shape.kind,
              start,
              finish,
              activeShapeStyle,
              constrained,
            );
      if (pageLayout === undefined) return record;
      return fitElementsInLayout([record], pageLayout)?.[0] ?? record;
    },
    [activeShapeStyle, activeTableSettings, pageLayout],
  );

  const curvedArrowDraftRecord = useCallback(
    (draft: CurvedArrowDraft): ShapeCanvasRecord => {
      // Leave room for the arrowhead, as straight arrows do.
      const page = gesturePage(pageLayout, draft.start);
      const clamp = (point: Point) =>
        pointOnPage(point, pageLayout, activeShapeStyle.strokeWidth * 2.5, page);
      const record = createCurvedArrowRecord(
        draft.id,
        elementsRef.current.length,
        clamp(draft.start),
        clamp(draft.end ?? draft.cursor),
        draft.end === undefined ? undefined : clamp(draft.cursor),
        activeShapeStyle,
        draft.constrained,
      );
      if (pageLayout === undefined) return record;
      return fitElementsInLayout([record], pageLayout)?.[0] ?? record;
    },
    [activeShapeStyle, pageLayout],
  );

  const updateCurvedArrowDraft = useCallback(
    (draft: CurvedArrowDraft) => {
      curvedArrowDraftRef.current = draft;
      const record = curvedArrowDraftRecord(draft);
      const points = arrowPoints(record);
      setActiveShape(record);
      setActiveShapeGuide(
        draft.end === undefined
          ? points.slice(0, 1)
          : [points[0] as Point, points[points.length - 1] as Point],
      );
    },
    [curvedArrowDraftRecord],
  );

  const updateActiveShape = useCallback(
    (shape: ActiveShape) => {
      activeShapeRef.current = shape;
      setActiveShape(draftShapeRecord(shape, shape.end, shape.constrained));
    },
    [draftShapeRecord],
  );

  const beginCapturedPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
  };

  const handleTouchOverridePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (touchOverridePointerIdRef.current !== undefined) return;
    touchOverridePointerIdRef.current = event.pointerId;
    touchOverrideHeldRef.current = true;
    setTouchOverrideHeld(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleTouchOverridePointerEnd = (event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    releaseTouchOverride(event.pointerId);
  };

  const handleTouchOverrideKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || touchOverridePointerIdRef.current !== undefined) return;
    touchOverrideHeldRef.current = true;
    setTouchOverrideHeld(true);
  };

  const handleTouchOverrideKeyUp = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    if (touchOverridePointerIdRef.current === undefined) releaseTouchOverride();
  };

  const preventTouchOverrideSelection = (event: React.SyntheticEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const handleTouchOverrideTouchStart = (event: React.TouchEvent<HTMLButtonElement>) => {
    preventTouchOverrideSelection(event);
    if (touchOverridePointerIdRef.current !== undefined) return;
    touchOverrideHeldRef.current = true;
    setTouchOverrideHeld(true);
  };

  const handleTouchOverrideTouchEnd = (event: React.TouchEvent<HTMLButtonElement>) => {
    preventTouchOverrideSelection(event);
    if (touchOverridePointerIdRef.current === undefined) releaseTouchOverride();
  };

  const handleBlockedTouchCapture = (event: React.PointerEvent<HTMLDivElement>) => {
    if (
      event.pointerType === "touch" &&
      palmRejectionActive &&
      !touchOverrideHeldRef.current &&
      !(
        event.target instanceof Element &&
        event.target.closest(".canvas-touch-override, .canvas-tag-back, .canvas-page-control") !==
          null
      )
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const isShapeTool = (value: Tool): value is ShapeTool =>
    value === "line" || value === "arrow" || value === "rectangle" || value === "ellipse";

  const finishLaserPointer = (laser: LaserPointer) => {
    const finished = { ...laser, active: false };
    activeLaserRef.current = undefined;
    activeLaserPointerIdRef.current = undefined;
    publishLocalLaserPointers(
      localLaserPointersRef.current.map((pointer) =>
        pointer.id === finished.id ? finished : pointer,
      ),
    );
    const previousTimer = laserClearTimersRef.current.get(finished.id);
    if (previousTimer !== undefined) window.clearTimeout(previousTimer);
    const timer = window.setTimeout(() => {
      laserClearTimersRef.current.delete(finished.id);
      publishLocalLaserPointers(
        localLaserPointersRef.current.filter((pointer) => pointer.id !== finished.id),
      );
    }, laserPointerDecaySeconds * 1000);
    laserClearTimersRef.current.set(finished.id, timer);
  };

  const closeRadialMenu = () => {
    clearRadialHold();
    radialMenuRef.current = undefined;
    radialMenuPointerReleasedRef.current = undefined;
    setRadialSectorGlow(undefined);
    setRadialMenu(undefined);
  };
  closeRadialMenuRef.current = closeRadialMenu;

  const cancelActiveLaser = (pointerId: number) => {
    if (activeLaserPointerIdRef.current !== pointerId) return;
    const activeLaser = activeLaserRef.current;
    activeLaserRef.current = undefined;
    activeLaserPointerIdRef.current = undefined;
    if (activeLaser !== undefined) {
      publishLocalLaserPointers(
        localLaserPointersRef.current.filter((pointer) => pointer.id !== activeLaser.id),
      );
    }
  };

  /** Drops work a pointer began but has not committed, leaving navigation alone. */
  const cancelPointerEditing = (pointerId: number) => {
    clearRadialHold(pointerId);
    if (pendingStampTapRef.current?.pointerId === pointerId) {
      pendingStampTapRef.current = undefined;
      setStampTouchPoint(undefined);
    }
    inkShapeGesture.cancel(pointerId);
    if (activeInkRef.current?.pointerId === pointerId) {
      activeInkRef.current = undefined;
      clearInkPreview();
    }
    if (activePathRef.current?.pointerId === pointerId) {
      activePathRef.current = undefined;
      setActivePath(undefined);
    }
    cancelActiveShape(pointerId);
    if (activeSpaceRef.current?.pointerId === pointerId) {
      activeSpaceRef.current = undefined;
      setActiveSpace(undefined);
    }
    cancelActiveLaser(pointerId);
    if (pendingTextTapRef.current?.pointerId === pointerId) {
      pendingTextTapRef.current = undefined;
    }
    if (pendingElementDragRef.current?.pointerId === pointerId) {
      pendingElementDragRef.current = undefined;
    }
    if (elementDragRef.current?.pointerId === pointerId) elementDragRef.current = undefined;
    if (resizeDragRef.current?.pointerId === pointerId) resizeDragRef.current = undefined;
    if (shapeEditDragRef.current?.pointerId === pointerId) shapeEditDragRef.current = undefined;
    if (activePenPointerRef.current === pointerId) activePenPointerRef.current = undefined;
    finishGesture();
    setTextGroupDropTarget(undefined);
    updateGeometryPreview(undefined);
  };

  const cancelPointerGestureForRadial = (pointerId: number) => {
    cancelPointerEditing(pointerId);
    navigationGesture.cancel(pointerId);
    activePenPointerRef.current = undefined;
    setCursorVisible(false);
    setIsPanning(false);
  };

  const radialAnchorForPoint = (point: Point): Point => {
    const surface = surfaceRef.current;
    const width = surface?.clientWidth ?? viewportSize.width;
    const height = surface?.clientHeight ?? viewportSize.height;
    const clampAxis = (value: number, size: number) => {
      if (size <= RADIAL_MENU_EXTENT_SCREEN_PX * 2) return size / 2;
      return Math.min(
        size - RADIAL_MENU_EXTENT_SCREEN_PX,
        Math.max(RADIAL_MENU_EXTENT_SCREEN_PX, value),
      );
    };
    return {
      x: width > 0 ? clampAxis(point.x, width) : point.x,
      y: height > 0 ? clampAxis(point.y, height) : point.y,
    };
  };

  const openRadialMenu = (pending: { readonly pointerId: number; readonly point: Point }) => {
    if (!fullscreen || readOnlyRef.current || !preferences.radialToolbarEnabled) return;
    cancelPointerGestureForRadial(pending.pointerId);
    const next = { anchor: radialAnchorForPoint(pending.point), pointerId: pending.pointerId };
    radialMenuPointerReleasedRef.current = undefined;
    radialMenuRef.current = next;
    setRadialMenu(next);
  };

  const scheduleRadialHold = (event: React.PointerEvent<HTMLDivElement>, point: Point) => {
    if (
      !fullscreen ||
      readOnlyRef.current ||
      !preferences.radialToolbarEnabled ||
      event.button !== 0 ||
      !event.isPrimary ||
      spaceHeldRef.current
    ) {
      return;
    }
    radialHold.start(event.pointerId, point, openRadialMenu);
  };

  const handleRadialPointerMove = (event: React.PointerEvent<HTMLDivElement>, point: Point) => {
    const menu = radialMenuRef.current;
    if (menu?.pointerId === event.pointerId) {
      event.preventDefault();
      return true;
    }
    radialHold.move(event.pointerId, point);
    return false;
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (inkPlayback !== undefined && event.button === 0 && tool !== "pan" && !spaceHeldRef.current)
      stopInkPlayback();
    if (radialMenuRef.current !== undefined) {
      event.preventDefault();
      closeRadialMenu();
      return;
    }
    radialHold.interrupt(event.pointerId);
    if (
      tool === "picture-in-picture" &&
      event.button === 0 &&
      (event.isPrimary || event.pointerType === "touch") &&
      !(event.pointerType === "touch" && palmRejectionActive && !touchOverrideHeldRef.current) &&
      !isEditableTarget(event.target)
    ) {
      const viewportPoint = localPoint(event.clientX, event.clientY);
      const worldPoint = viewportToWorld(viewportPoint, cameraRef.current);
      const capture = {
        pointerId: event.pointerId,
        start: worldPoint,
        end: worldPoint,
        viewportStart: viewportPoint,
        viewportEnd: viewportPoint,
      };
      beginCapturedPointer(event);
      activePictureInPictureRef.current = capture;
      setActivePictureInPicture(capture);
      return;
    }
    if (readOnlyRef.current) {
      handleReadOnlyPointerDown(event);
      return;
    }
    if (event.pointerType === "touch" && palmRejectionActive && !touchOverrideHeldRef.current) {
      event.preventDefault();
      return;
    }
    if (isEditableTarget(event.target)) return;
    const point = localPoint(event.clientX, event.clientY);
    updateCursor(point, event.pointerType);
    if (event.pointerType === "touch" && activeStamp !== undefined) setCursorVisible(false);
    const joined =
      event.pointerType === "touch" &&
      !presentationOnly &&
      activePenPointerRef.current === undefined
        ? twoFingerTap.down(event.pointerId, point, event.timeStamp)
        : undefined;
    if (joined !== undefined) {
      // Two fingers landing together navigate or tap, so drop what the first one began.
      cancelPointerEditing(joined.pointerId);
      if (!navigationGesture.has(joined.pointerId)) {
        navigationGesture.track(joined.pointerId, joined.point, event.pointerType);
      }
      navigationGesture.track(event.pointerId, point, event.pointerType);
      beginCapturedPointer(event);
      if (navigationGesture.startPinch(cameraRef.current)) setIsPanning(true);
      return;
    }
    const world = viewportToWorld(point, cameraRef.current);
    const elementHost =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-canvas-element-id]")
        : null;
    const elementId = elementHost?.dataset.canvasElementId;
    const element =
      tool === "select"
        ? selectionElementAt(world)
        : elementsRef.current.find((candidate) => candidate.id === elementId);
    if (
      tool === "text" &&
      event.button === 0 &&
      (event.isPrimary || event.pointerType === "touch") &&
      element?.kind === "markdown" &&
      !spaceHeldRef.current
    ) {
      event.preventDefault();
      beginMarkdownEditing(element.id);
      return;
    }
    scheduleRadialHold(event, point);
    const penEraser = event.pointerType === "pen" && event.button === 5;
    const drawingPointer =
      !spaceHeldRef.current &&
      acceptsDrawingPointer(
        event.pointerType,
        event.button,
        event.isPrimary,
        penDrawsTouchNavigates,
      );
    if (event.pointerType === "touch" && activePenPointerRef.current !== undefined) {
      event.preventDefault();
      return;
    }
    if (
      tool === "select" &&
      event.button === 0 &&
      (event.isPrimary || event.pointerType === "touch") &&
      !spaceHeldRef.current
    ) {
      navigationGesture.track(event.pointerId, point, event.pointerType);
      if (navigationGesture.startPinch(cameraRef.current)) {
        beginCapturedPointer(event);
        if (activePathRef.current?.kind === "lasso") {
          activePathRef.current = undefined;
          setActivePath(undefined);
        }
        pendingElementDragRef.current = undefined;
        commitGeometryPreview();
        elementDragRef.current = undefined;
        setIsPanning(true);
        return;
      }

      if (
        diagramPlacement !== undefined ||
        (activeStamp !== undefined &&
          (element === undefined || !effectiveSelectedIds.has(element.id)))
      ) {
        if (!canInsert()) return;
        beginCapturedPointer(event);
        pendingStampTapRef.current = { pointerId: event.pointerId, point, world };
        setStampTouchPoint(event.pointerType === "touch" ? point : undefined);
        return;
      }
      if (element !== undefined) {
        if (!(event.shiftKey || event.ctrlKey || event.metaKey)) {
          if (sourceTagDoublePress(element, event, point)) return;
        } else {
          lastSourceTagPressRef.current = undefined;
        }
        setTextGroupDropTarget(undefined);
        const wasTextGroupSelected = selectedTextGroupId !== undefined;
        setSelectedTextGroupId(undefined);
        const additive = event.shiftKey || event.ctrlKey || event.metaKey;
        const nextSelection = selectCanvasElement(
          elementsRef.current,
          effectiveSelectedIds,
          element,
          additive,
          wasTextGroupSelected,
        );
        setSelectedIds(nextSelection);
        // Locked members of the selection stay put; a fully locked selection does not drag.
        const dragIds = unlockedElementIds(elementsRef.current, nextSelection);
        if (nextSelection.has(element.id) && dragIds.size > 0) {
          const elementLocked = isLockedElement(element);
          const nextDrag = {
            ids: dragIds,
            pointerId: event.pointerId,
            point: world,
            // A lone free text box dragged onto a text box group attaches to it on release.
            ...(!elementLocked && isAttachableTextBox(element) && nextSelection.size === 1
              ? { attachableMarkdownId: element.id }
              : {}),
            ...(!elementLocked && element.kind === "markdown" && element.textGroupId !== undefined
              ? { textGroupMarkdownId: element.id }
              : {}),
          };
          if (
            element.kind === "markdown" ||
            (element.kind === "shape" && element.geometry.kind === "label")
          ) {
            if (event.pointerType !== "mouse") {
              event.currentTarget.setPointerCapture(event.pointerId);
            }
            event.currentTarget.focus({ preventScroll: true });
            pendingElementDragRef.current = nextDrag;
          } else {
            beginCapturedPointer(event);
            gestureHistoryRef.current = randomId();
            elementDragRef.current = nextDrag;
          }
        }
        return;
      }

      setSelectedTextGroupId(undefined);
      beginCapturedPointer(event);
      updateActivePath({
        additive: event.shiftKey || event.ctrlKey || event.metaKey,
        kind: "lasso",
        pointerId: event.pointerId,
        points: [world],
      });
      return;
    }
    if (
      drawingPointer &&
      !penEraser &&
      (tool === "pen" ||
        tool === "highlighter" ||
        isShapeTool(tool) ||
        tool === "curved-arrow" ||
        tool === "table" ||
        tool === "text") &&
      !canInsert()
    ) {
      event.preventDefault();
      return;
    }
    if ((tool === "pen" || tool === "highlighter") && drawingPointer && !penEraser) {
      beginCapturedPointer(event);
      if (activeInkRef.current !== undefined) cancelActiveInk();
      setSelectedIds(new Set());
      if (event.pointerType === "pen") activePenPointerRef.current = event.pointerId;
      const stroke = new ActiveInkStroke(randomId(), event.pointerId, activeInkStyle);
      recording.startStroke(stroke.id);
      inkPageRef.current = gesturePage(pageLayout, world);
      stroke.append(eventInkSamples(event, stroke.style.width));
      activeInkRef.current = stroke;
      scheduleInkPreview(stroke);
      if (tool === "pen") {
        inkShapeGesture.begin(
          stroke,
          { x: event.clientX, y: event.clientY },
          pointOnPage(world, pageLayout, activeInkStyle.width / 2, inkPageRef.current),
          inkShapeScreenScale(),
        );
      }
      setCursorVisible(false);
      return;
    }
    if ((tool === "eraser" || penEraser) && drawingPointer) {
      beginCapturedPointer(event);
      if (event.pointerType === "pen") activePenPointerRef.current = event.pointerId;
      updateActivePath({ kind: "eraser", pointerId: event.pointerId, points: [world] });
      return;
    }
    if (tool === "insert-space" && event.button === 0 && event.isPrimary && !spaceHeldRef.current) {
      beginCapturedPointer(event);
      const space = {
        origin: world,
        vector: { x: 0, y: 0 },
        remove: spaceRemoveRef.current !== event.altKey,
        pointerId: event.pointerId,
      };
      gestureHistoryRef.current = randomId();
      activeSpaceRef.current = space;
      setActiveSpace(space);
      setSelectedIds(new Set());
      return;
    }
    if (tool === "laser" && event.button === 0 && event.isPrimary && !spaceHeldRef.current) {
      beginCapturedPointer(event);
      const pointer = {
        active: true,
        color: "#ef3e58",
        id: randomId(),
        points: [world],
      };
      activeLaserRef.current = pointer;
      activeLaserPointerIdRef.current = event.pointerId;
      publishLocalLaserPointers([...localLaserPointersRef.current, pointer]);
      return;
    }
    if (tool === "curved-arrow" && drawingPointer) {
      const draft = curvedArrowDraftRef.current;
      event.preventDefault();
      // One point at a time: ignore other pointers while one is pressed.
      if (draft?.pointerId !== undefined) return;
      beginCapturedPointer(event);
      setSelectedIds(new Set());
      if (event.pointerType === "pen") activePenPointerRef.current = event.pointerId;
      updateCurvedArrowDraft(
        draft === undefined
          ? {
              id: randomId(),
              start: world,
              cursor: world,
              constrained: event.shiftKey,
              pointerId: event.pointerId,
            }
          : { ...draft, cursor: world, constrained: event.shiftKey, pointerId: event.pointerId },
      );
      return;
    }
    if ((isShapeTool(tool) || tool === "table") && drawingPointer) {
      beginCapturedPointer(event);
      setSelectedIds(new Set());
      if (event.pointerType === "pen") activePenPointerRef.current = event.pointerId;
      updateActiveShape({
        id: randomId(),
        pointerId: event.pointerId,
        kind: tool,
        start: world,
        end: world,
        constrained: event.shiftKey,
      });
      return;
    }
    if (
      tool === "text" &&
      event.button === 0 &&
      event.target instanceof Element &&
      event.target.closest("[data-canvas-element-id]") === null &&
      !spaceHeldRef.current
    ) {
      event.preventDefault();
      beginCapturedPointer(event);
      pendingTextTapRef.current = { pointerId: event.pointerId, point, world };
      return;
    }
    navigationGesture.track(event.pointerId, point, event.pointerType);
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });

    if (navigationGesture.startPinch(cameraRef.current)) {
      event.preventDefault();
      setIsPanning(true);
    } else if (
      (event.pointerType === "touch" && tool !== "select") ||
      event.button === 1 ||
      (event.button === 0 && (tool === "pan" || spaceHeldRef.current))
    ) {
      event.preventDefault();
      navigationGesture.startPan(event.pointerId, point);
      setIsPanning(true);
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") {
      twoFingerTap.move(event.pointerId, localPoint(event.clientX, event.clientY));
    }
    const pictureInPicture = activePictureInPictureRef.current;
    if (pictureInPicture?.pointerId === event.pointerId) {
      event.preventDefault();
      const viewportPoint = localPoint(event.clientX, event.clientY);
      const next = {
        ...pictureInPicture,
        end: viewportToWorld(viewportPoint, cameraRef.current),
        viewportEnd: viewportPoint,
      };
      activePictureInPictureRef.current = next;
      setActivePictureInPicture(next);
      return;
    }
    if (readOnlyRef.current) {
      handleReadOnlyPointerMove(event);
      return;
    }
    if (event.pointerType === "touch" && palmRejectionActive && !touchOverrideHeldRef.current) {
      event.preventDefault();
      return;
    }
    const point = localPoint(event.clientX, event.clientY);
    if (handleRadialPointerMove(event, point)) return;
    const pendingStampTap = pendingStampTapRef.current;
    if (pendingStampTap?.pointerId === event.pointerId) {
      if (
        Math.hypot(point.x - pendingStampTap.point.x, point.y - pendingStampTap.point.y) >
        ELEMENT_DRAG_THRESHOLD_SCREEN_PX
      ) {
        pendingStampTapRef.current = undefined;
        setStampTouchPoint(undefined);
      }
      return;
    }
    const pendingTextTap = pendingTextTapRef.current;
    if (pendingTextTap?.pointerId === event.pointerId) {
      const distance = Math.hypot(
        point.x - pendingTextTap.point.x,
        point.y - pendingTextTap.point.y,
      );
      if (distance > ELEMENT_DRAG_THRESHOLD_SCREEN_PX) pendingTextTapRef.current = undefined;
      return;
    }
    const activeStroke = activeInkRef.current;
    if (activeStroke?.pointerId === event.pointerId) {
      event.preventDefault();
      if (
        !inkShapeGesture.recognized &&
        activeStroke.append(eventInkSamples(event, activeStroke.style.width))
      ) {
        scheduleInkPreview(activeStroke);
      }
      inkShapeGesture.move(
        activeStroke,
        { x: event.clientX, y: event.clientY },
        pointOnPage(
          viewportToWorld(point, cameraRef.current),
          pageLayout,
          activeStroke.style.width / 2,
          inkPageRef.current,
        ),
        inkShapeScreenScale(),
      );
      return;
    }
    updateCursor(point, event.pointerType);
    const world = viewportToWorld(point, cameraRef.current);
    if (tool === "select" && !readOnlyRef.current) {
      setHoveredId(selectionElementAt(world)?.id);
    }
    const curvedArrow = curvedArrowDraftRef.current;
    if (
      curvedArrow !== undefined &&
      (curvedArrow.pointerId === event.pointerId ||
        (curvedArrow.pointerId === undefined && event.pointerType !== "touch"))
    ) {
      // Hovering mice and pens preview the next point too; pressed pointers own the gesture.
      updateCurvedArrowDraft({ ...curvedArrow, cursor: world, constrained: event.shiftKey });
      if (curvedArrow.pointerId === event.pointerId) {
        event.preventDefault();
        return;
      }
    }
    const space = activeSpaceRef.current;
    if (space?.pointerId === event.pointerId) {
      event.preventDefault();
      const next = {
        ...space,
        vector: { x: world.x - space.origin.x, y: world.y - space.origin.y },
        remove: spaceRemoveRef.current !== event.altKey,
      };
      activeSpaceRef.current = next;
      setActiveSpace(next);
      updateGeometryPreview({
        kind: "space",
        origin: next.origin,
        vector: next.vector,
        remove: next.remove,
      });
      return;
    }
    const laser = activeLaserRef.current;
    if (laser !== undefined && activeLaserPointerIdRef.current === event.pointerId) {
      event.preventDefault();
      const previous = laser.points[laser.points.length - 1];
      if (previous?.x !== world.x || previous.y !== world.y) {
        const next = { ...laser, points: appendLaserPoint(laser.points, world) };
        activeLaserRef.current = next;
        publishLocalLaserPointers(
          localLaserPointersRef.current.map((pointer) => (pointer.id === next.id ? next : pointer)),
        );
      }
      return;
    }
    const path = activePathRef.current;
    if (path?.pointerId === event.pointerId) {
      event.preventDefault();
      const previous = path.points[path.points.length - 1];
      if (previous?.x !== world.x || previous.y !== world.y) {
        updateActivePath({ ...path, points: [...path.points, world] });
      }
      return;
    }
    const shape = activeShapeRef.current;
    if (shape?.pointerId === event.pointerId) {
      event.preventDefault();
      updateActiveShape({ ...shape, end: world, constrained: event.shiftKey });
      return;
    }
    const resizeDrag = resizeDragRef.current;
    if (resizeDrag?.pointerId === event.pointerId) {
      event.preventDefault();
      const delta = { x: world.x - resizeDrag.point.x, y: world.y - resizeDrag.point.y };
      if (resizeDrag.diagram !== undefined) {
        const { bounds, handle } = resizeDrag;
        const x = (handle.includes("e") ? 1 : -1) * bounds.width;
        const y = (handle.includes("s") ? 1 : -1) * bounds.height;
        const projected = 1 + (delta.x * x + delta.y * y) / (x * x + y * y);
        updateGeometryPreview({
          kind: "diagram-scale",
          ...resizeDrag.diagram,
          anchor: diagramScaleAnchor(bounds, handle),
          scale: Math.max(Math.min(1, 12 / Math.max(bounds.width, bounds.height)), projected),
        });
        return;
      }
      const resizedElement = elementsRef.current.find(
        (element) => element.id === resizeDrag.elementId,
      );
      if (resizedElement?.kind === "markdown" && Math.abs(delta.y) > 1) {
        manualMarkdownHeightRef.current.add(resizeDrag.elementId);
      }
      // Image corners scale proportionally; image edges and other elements stretch.
      const keepAspect =
        resizedElement?.kind === "image"
          ? resizeDrag.handle.length === 2
          : event.shiftKey && resizedElement?.kind === "shape";
      const rotated = resizeDrag.rotatedShape;
      if (rotated !== undefined) {
        // Rotated boxes resize along their own axes so the opposite handle stays still.
        const {
          width,
          height,
          rotation = 0,
        } = rotated.geometry as {
          width: number;
          height: number;
          rotation?: number;
        };
        const local = rotatePoint(delta, { x: 0, y: 0 }, -rotation);
        const frame = resizeBoundsForHandle(
          { x: 0, y: 0, width, height },
          resizeDrag.handle,
          local,
          24,
          keepAspect,
        );
        updateShapePreview(resizeBoxShapeInFrame(rotated, frame));
        return;
      }
      const resizedBounds =
        resizedElement?.kind === "board"
          ? proportionalBoundsForHandle(resizeDrag.bounds, resizeDrag.handle, delta, {
              boardScale: resizedElement.scale ?? 1,
            })
          : resizeBoundsForHandle(
              resizeDrag.bounds,
              resizeDrag.handle,
              delta,
              resizedElement?.kind === "markdown" ? 72 : 24,
              keepAspect,
              resizedElement?.kind === "source-tag" ? SOURCE_TAG_MIN_WIDTH : 24,
            );
      updateGeometryPreview({
        kind: "resize",
        elementId: resizeDrag.elementId,
        bounds: resizedBounds,
      });
      return;
    }
    const shapeEdit = shapeEditDragRef.current;
    if (shapeEdit?.pointerId === event.pointerId) {
      event.preventDefault();
      if (shapeEdit.kind === "vertex") {
        const start = shapeEditPoints(shapeEdit.element)[shapeEdit.index];
        if (start === undefined) return;
        updateShapePreview(
          moveShapeEditPoint(shapeEdit.element, shapeEdit.index, {
            x: start.x + world.x - shapeEdit.point.x,
            y: start.y + world.y - shapeEdit.point.y,
          }),
        );
        return;
      }
      const angle = Math.atan2(world.y - shapeEdit.center.y, world.x - shapeEdit.center.x);
      let delta = ((angle - shapeEdit.startAngle) * 180) / Math.PI;
      if (event.shiftKey) {
        // Box shapes snap their absolute angle; triangles snap the turn applied to them.
        const current = shapeRotation(shapeEdit.element.geometry);
        delta =
          Math.round((current + delta) / ROTATION_SNAP_DEGREES) * ROTATION_SNAP_DEGREES - current;
      }
      updateShapePreview(rotateShape(shapeEdit.element, delta));
      return;
    }
    const pendingElementDrag = pendingElementDragRef.current;
    if (pendingElementDrag?.pointerId === event.pointerId) {
      const delta = {
        x: world.x - pendingElementDrag.point.x,
        y: world.y - pendingElementDrag.point.y,
      };
      const threshold = ELEMENT_DRAG_THRESHOLD_SCREEN_PX / Math.max(0.1, cameraRef.current.zoom);
      if (Math.hypot(delta.x, delta.y) > threshold) {
        event.preventDefault();
        beginCapturedPointer(event);
        gestureHistoryRef.current = randomId();
        pendingElementDragRef.current = undefined;
        updateGeometryPreview(
          pendingElementDrag.textGroupMarkdownId === undefined
            ? { kind: "move", elementIds: [...pendingElementDrag.ids], delta }
            : {
                kind: "text-group-move",
                elementId: pendingElementDrag.textGroupMarkdownId,
                deltaY: delta.y,
              },
        );
        elementDragRef.current = { ...pendingElementDrag, point: world };
        updateTextGroupDropTarget(pendingElementDrag.attachableMarkdownId, world);
        updateBoardBlockDrop(pendingElementDrag.attachableMarkdownId, world, event.altKey);
        return;
      }
    }
    const elementDrag = elementDragRef.current;
    if (elementDrag?.pointerId === event.pointerId) {
      const preview = localGeometryPreviewRef.current;
      const delta = { x: world.x - elementDrag.point.x, y: world.y - elementDrag.point.y };
      if (elementDrag.textGroupMarkdownId === undefined) {
        const previousDelta = preview?.kind === "move" ? preview.delta : { x: 0, y: 0 };
        updateGeometryPreview({
          kind: "move",
          elementIds: [...elementDrag.ids],
          delta: { x: previousDelta.x + delta.x, y: previousDelta.y + delta.y },
        });
      } else {
        const previousDeltaY = preview?.kind === "text-group-move" ? preview.deltaY : 0;
        updateGeometryPreview({
          kind: "text-group-move",
          elementId: elementDrag.textGroupMarkdownId,
          deltaY: previousDeltaY + delta.y,
        });
      }
      elementDragRef.current = { ...elementDrag, point: world };
      updateTextGroupDropTarget(elementDrag.attachableMarkdownId, world);
      updateBoardBlockDrop(elementDrag.attachableMarkdownId, world, event.altKey);
      updateLayerDropTarget(layerDropAt(event.clientX, event.clientY, elementDrag.ids));
      return;
    }
    // Hold a pinch still while it may be a two-finger tap, so double-tap undo doesn't wobble.
    const nextCamera = navigationGesture.move(
      event.pointerId,
      point,
      event.pointerType,
      cameraRef.current,
      event.pointerType === "touch" && twoFingerTap.isTapPossible(event.timeStamp),
    );
    if (nextCamera !== undefined) setCamera(nextCamera);
  };

  const endNavigationPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    finishGesture();
    updateLayerDropTarget(undefined);
    setTextGroupDropTarget(undefined);
    setBoardBlockDrop(undefined);
    if (pendingElementDragRef.current?.pointerId === event.pointerId) {
      pendingElementDragRef.current = undefined;
    }
    if (elementDragRef.current?.pointerId === event.pointerId) elementDragRef.current = undefined;
    if (resizeDragRef.current?.pointerId === event.pointerId) resizeDragRef.current = undefined;
    if (shapeEditDragRef.current?.pointerId === event.pointerId) {
      shapeEditDragRef.current = undefined;
    }
    const hasPointers = navigationGesture.end(event.pointerId, tool !== "select");
    setIsPanning((readOnly || tool !== "select") && hasPointers);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const doubleTap =
      event.pointerType === "touch" ? twoFingerTap.up(event.pointerId, event.timeStamp) : undefined;
    // Undo after this lift finishes its own gesture cleanup.
    if (doubleTap !== undefined) queueMicrotask(() => undoFromTwoFingerTap(doubleTap));
    if (radialMenuRef.current?.pointerId === event.pointerId) {
      event.preventDefault();
      clearRadialHold(event.pointerId);
      radialMenuPointerReleasedRef.current = event.pointerId;
      navigationGesture.forget(event.pointerId);
      return;
    }
    clearRadialHold(event.pointerId);
    const pictureInPicture = activePictureInPictureRef.current;
    if (pictureInPicture?.pointerId === event.pointerId) {
      const viewportPoint = localPoint(event.clientX, event.clientY);
      const end = viewportToWorld(viewportPoint, cameraRef.current);
      const viewportWidth = Math.abs(viewportPoint.x - pictureInPicture.viewportStart.x);
      const viewportHeight = Math.abs(viewportPoint.y - pictureInPicture.viewportStart.y);
      activePictureInPictureRef.current = undefined;
      setActivePictureInPicture(undefined);
      if (viewportWidth >= 8 && viewportHeight >= 8) {
        onPictureInPictureCapture?.({
          bounds: normalizedBounds(pictureInPicture.start, end),
          viewportSize: { width: viewportWidth, height: viewportHeight },
        });
      }
      finishPictureInPictureTool();
      endNavigationPointer(event);
      return;
    }
    const pendingStampTap = pendingStampTapRef.current;
    if (pendingStampTap?.pointerId === event.pointerId) {
      pendingStampTapRef.current = undefined;
      setStampTouchPoint(undefined);
      if (diagramPlacement !== undefined) {
        void placeDiagram(pendingStampTap.world);
      } else if (activeStamp !== undefined && !readOnlyRef.current && canInsert()) {
        const copies = stampElementsAt(
          activeStamp,
          pendingStampTap.world,
          stamps?.grouped === true,
          randomId,
        );
        const next = copies.reduce<readonly CanvasElement[]>(
          (records, copy) => insertElement(records, copy),
          elementsRef.current,
        );
        if (onElementsChange(next)) {
          setSelectedTextGroupId(undefined);
          setSelectedIds(new Set(copies.map(({ id }) => id)));
        }
      }
      endNavigationPointer(event);
      return;
    }
    const pendingTextTap = pendingTextTapRef.current;
    if (pendingTextTap?.pointerId === event.pointerId) {
      pendingTextTapRef.current = undefined;
      addMarkdownAt(pendingTextTap.world);
      endNavigationPointer(event);
      return;
    }
    if (readOnlyRef.current) {
      if (allowLaserPointer && activeLaserPointerIdRef.current === event.pointerId) {
        const laser = activeLaserRef.current;
        if (laser !== undefined) finishLaserPointer(laser);
        return;
      }
      if (touchOverridePointerIdRef.current === event.pointerId) {
        releaseTouchOverride(event.pointerId);
        return;
      }
      endNavigationPointer(event);
      return;
    }
    if (touchOverridePointerIdRef.current === event.pointerId) {
      releaseTouchOverride(event.pointerId);
      return;
    }
    const space = activeSpaceRef.current;
    if (space?.pointerId === event.pointerId) {
      const world = viewportToWorld(localPoint(event.clientX, event.clientY), cameraRef.current);
      updateGeometryPreview({
        kind: "space",
        origin: space.origin,
        vector: { x: world.x - space.origin.x, y: world.y - space.origin.y },
        remove: spaceRemoveRef.current !== event.altKey,
      });
      commitGeometryPreview();
      activeSpaceRef.current = undefined;
      setActiveSpace(undefined);
      finishGesture();
      return;
    }
    const elementDrag = elementDragRef.current;
    if (elementDrag?.pointerId === event.pointerId) {
      const layerDrop = layerDropAt(event.clientX, event.clientY, elementDrag.ids);
      if (layerDrop !== undefined) {
        // Dropping onto a layer row moves the objects to that layer and keeps them in place.
        updateGeometryPreview(undefined);
        moveToLayer(elementDrag.ids, layerDrop);
        setTextGroupDropTarget(undefined);
        endNavigationPointer(event);
        return;
      }
      const point = localPoint(event.clientX, event.clientY);
      const world = viewportToWorld(point, cameraRef.current);
      const attachableMarkdownId = elementDrag.attachableMarkdownId;
      const targetGroupId =
        attachableMarkdownId === undefined ? undefined : textBoxGroupAtPoint(textBoxGroups, world);
      if (
        targetGroupId === undefined &&
        attachableMarkdownId !== undefined &&
        !event.altKey &&
        dropBlockOnBoard(attachableMarkdownId, world)
      ) {
        // The block became a card; Alt keeps it as a block placed over the board.
      } else if (targetGroupId === undefined || attachableMarkdownId === undefined) {
        commitGeometryPreview();
      } else {
        const preview = localGeometryPreviewRef.current;
        const previewed =
          preview === undefined
            ? elementsRef.current
            : applyGeometryPreviews(elementsRef.current, [preview], pageLayout);
        const attached = attachTextBoxGroupBlock(
          previewed,
          attachableMarkdownId,
          targetGroupId,
          world.y,
        );
        onElementsChange(attached);
        updateGeometryPreview(undefined);
      }
      setTextGroupDropTarget(undefined);
      endNavigationPointer(event);
      return;
    }
    if (
      resizeDragRef.current?.pointerId === event.pointerId ||
      shapeEditDragRef.current?.pointerId === event.pointerId
    ) {
      commitGeometryPreview();
      endNavigationPointer(event);
      return;
    }
    const laser = activeLaserRef.current;
    if (laser !== undefined && activeLaserPointerIdRef.current === event.pointerId) {
      finishLaserPointer(laser);
      return;
    }
    const activeStroke = activeInkRef.current;
    if (activeStroke?.pointerId === event.pointerId) {
      const point = localPoint(event.clientX, event.clientY);
      const shape = inkShapeGesture.finish(
        event.pointerId,
        pointOnPage(
          viewportToWorld(point, cameraRef.current),
          pageLayout,
          activeStroke.style.width / 2,
          inkPageRef.current,
        ),
      );
      if (shape === undefined) {
        activeStroke.append(eventInkSamples(event, activeStroke.style.width));
      }
      const record =
        shape === undefined
          ? createInkRecord(
              activeStroke.id,
              elementsRef.current.length,
              activeStroke.samples,
              activeStroke.style,
            )
          : inkShapeRecord(shape, elementsRef.current.length);
      activeInkRef.current = undefined;
      activePenPointerRef.current = undefined;
      clearInkPreview();
      updateCursor(point, event.pointerType);
      const inserted = insertCanvasElement(record);
      if (inserted !== undefined)
        recording.commitStroke(activeStroke.id, inserted.id, layerIdOf(inserted));
      reportPerformance();
      return;
    }
    const path = activePathRef.current;
    if (path?.pointerId === event.pointerId) {
      const point = viewportToWorld(localPoint(event.clientX, event.clientY), cameraRef.current);
      const points = appendDistinctPoints(path.points, [point]);
      activePathRef.current = undefined;
      activePenPointerRef.current = undefined;
      setActivePath(undefined);
      if (path.kind === "eraser") {
        onElementsChange?.(
          eraseElements(
            elementsRef.current,
            points,
            effectiveEraserWidth / 2,
            preferences.eraserMode,
            recordedStrokeIds(),
          ),
        );
        setSelectedIds(new Set());
        endNavigationPointer(event);
      } else {
        setSelectedIds(
          selectCanvasLasso(elementsRef.current, points, effectiveSelectedIds, path.additive),
        );
        endNavigationPointer(event);
      }
      return;
    }
    const curvedArrow = curvedArrowDraftRef.current;
    if (curvedArrow?.pointerId === event.pointerId) {
      const point = viewportToWorld(localPoint(event.clientX, event.clientY), cameraRef.current);
      if (activePenPointerRef.current === event.pointerId) activePenPointerRef.current = undefined;
      const released: CurvedArrowDraft = {
        id: curvedArrow.id,
        start: curvedArrow.start,
        cursor: point,
        constrained: event.shiftKey,
        ...(curvedArrow.end === undefined ? {} : { end: curvedArrow.end }),
      };
      if (curvedArrow.end !== undefined) {
        const record = curvedArrowDraftRecord(released);
        curvedArrowDraftRef.current = undefined;
        setActiveShapeGuide(undefined);
        setActiveShape(undefined);
        insertCanvasElement(record);
        return;
      }
      // A drag from the start places the end at once; a click leaves it for the next click.
      const distance =
        Math.hypot(point.x - curvedArrow.start.x, point.y - curvedArrow.start.y) *
        cameraRef.current.zoom;
      updateCurvedArrowDraft(
        distance < CURVED_ARROW_MIN_SCREEN_PX
          ? released
          : {
              ...released,
              end: event.shiftKey ? constrainCurvedArrowEnd(curvedArrow.start, point) : point,
              constrained: false,
            },
      );
      return;
    }
    const shape = activeShapeRef.current;
    if (shape?.pointerId === event.pointerId) {
      const point = viewportToWorld(localPoint(event.clientX, event.clientY), cameraRef.current);
      const record = draftShapeRecord(shape, point, event.shiftKey);
      activeShapeRef.current = undefined;
      activePenPointerRef.current = undefined;
      setActiveShape(undefined);
      // A table needs a drag to size it; a click without one places nothing.
      const dragDistance =
        Math.hypot(point.x - shape.start.x, point.y - shape.start.y) * cameraRef.current.zoom;
      if (shape.kind === "table" && dragDistance < TABLE_MINIMUM_DRAG_SCREEN_PX) return;
      insertCanvasElement(record);
      return;
    }
    endNavigationPointer(event);
  };

  // Marks the surface while any pointer is captured on it, so the host can hold layout still.
  const markCanvasGesture = (event: React.PointerEvent<HTMLDivElement>, captured: boolean) => {
    const pointers = capturedPointersRef.current;
    if (captured) pointers.add(event.pointerId);
    else pointers.delete(event.pointerId);
    event.currentTarget.toggleAttribute("data-canvas-gesture", pointers.size > 0);
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    twoFingerTap.cancel(event.pointerId);
    if (pendingStampTapRef.current?.pointerId === event.pointerId) {
      pendingStampTapRef.current = undefined;
      setStampTouchPoint(undefined);
    }
    inkShapeGesture.cancel(event.pointerId);
    if (radialMenuRef.current?.pointerId === event.pointerId) {
      if (radialMenuPointerReleasedRef.current === event.pointerId) return;
      closeRadialMenu();
      return;
    }
    clearRadialHold(event.pointerId);
    if (activePictureInPictureRef.current?.pointerId === event.pointerId) {
      activePictureInPictureRef.current = undefined;
      setActivePictureInPicture(undefined);
      finishPictureInPictureTool();
      return;
    }
    if (pendingTextTapRef.current?.pointerId === event.pointerId) {
      pendingTextTapRef.current = undefined;
    }
    if (readOnlyRef.current) {
      if (allowLaserPointer && activeLaserPointerIdRef.current === event.pointerId) {
        const laser = activeLaserRef.current;
        if (laser !== undefined) finishLaserPointer(laser);
        return;
      }
      if (touchOverridePointerIdRef.current === event.pointerId) {
        releaseTouchOverride(event.pointerId);
        return;
      }
      endNavigationPointer(event);
      return;
    }
    if (touchOverridePointerIdRef.current === event.pointerId) {
      releaseTouchOverride(event.pointerId);
      return;
    }
    if (
      elementDragRef.current?.pointerId === event.pointerId ||
      resizeDragRef.current?.pointerId === event.pointerId ||
      shapeEditDragRef.current?.pointerId === event.pointerId
    ) {
      if (resizeDragRef.current?.diagram) updateGeometryPreview(undefined);
      else commitGeometryPreview();
    }
    if (activeSpaceRef.current?.pointerId === event.pointerId) {
      commitGeometryPreview();
      activeSpaceRef.current = undefined;
      setActiveSpace(undefined);
      finishGesture();
    }
    if (activeLaserPointerIdRef.current === event.pointerId) {
      const laser = activeLaserRef.current;
      if (laser !== undefined) {
        finishLaserPointer(laser);
      }
    }
    if (activeInkRef.current?.pointerId === event.pointerId) {
      activeInkRef.current = undefined;
      clearInkPreview();
      setCursorVisible(false);
    }
    if (activePathRef.current?.pointerId === event.pointerId) {
      activePathRef.current = undefined;
      setActivePath(undefined);
    }
    cancelActiveShape(event.pointerId);
    if (activePenPointerRef.current === event.pointerId) activePenPointerRef.current = undefined;
    endNavigationPointer(event);
  };

  const handleMarkdownFragmentClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const anchor =
      event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (anchor === null || !event.currentTarget.contains(anchor)) return;
    const href = anchor.getAttribute("href");
    if (href === null || !href.startsWith("#")) return;
    const target = findMarkdownFragmentTarget(anchor, event.currentTarget, href);
    if (target === undefined) return;

    event.preventDefault();
    event.currentTarget.scrollLeft = 0;
    event.currentTarget.scrollTop = 0;
    const surfaceRect = event.currentTarget.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    setCamera((current) =>
      panCamera(current, {
        x: surfaceRect.left + surfaceRect.width / 2 - (targetRect.left + targetRect.width / 2),
        y: surfaceRect.top + surfaceRect.height / 2 - (targetRect.top + targetRect.height / 2),
      }),
    );
  };

  const gridSize = 24 * camera.zoom;
  const backgroundSize =
    pageBackground === "grid"
      ? `${gridSize}px ${gridSize}px`
      : pageBackground === "ruled"
        ? `100% ${32 * camera.zoom}px`
        : undefined;
  const transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;
  const effectiveSelectedIds = useMemo(
    () => expandGroupedSelection(elements, selectedIds),
    [elements, selectedIds],
  );
  // Commands that change objects act on this unlocked part of the selection.
  const editableSelectedIds = useMemo(
    () => unlockedElementIds(elements, effectiveSelectedIds),
    [effectiveSelectedIds, elements],
  );
  const effectiveSelectionSignature = [...effectiveSelectedIds].sort().join("\u0000");
  useEffect(() => {
    const shapeMenu = shapeMenuRef.current;
    if (shapeMenu !== null) closeAnimatedMenu(shapeMenu);
    const shapeOpacityMenu = shapeOpacityMenuRef.current;
    if (shapeOpacityMenu !== null) closeAnimatedMenu(shapeOpacityMenu);
    const miscellaneousMenu = miscellaneousMenuRef.current;
    if (miscellaneousMenu !== null) closeAnimatedMenu(miscellaneousMenu);
    const editMenu = editMenuRef.current;
    if (editMenu !== null) closeAnimatedMenu(editMenu);
    const markdownStyleMenu = markdownStyleMenuRef.current;
    if (markdownStyleMenu !== null) closeAnimatedMenu(markdownStyleMenu);
    for (const paletteMenu of Object.values(paletteEditorMenuRefs.current)) {
      if (paletteMenu !== null && paletteMenu !== undefined) closeAnimatedMenu(paletteMenu);
    }
    onSelectionChange?.(effectiveSelectedIds.size);
  }, [effectiveSelectedIds.size, effectiveSelectionSignature, onSelectionChange, pageId]);
  useEffect(() => {
    const dismissCanvasMenus = (event: Event) => {
      dismissAnimatedMenuFromInteraction(shapeMenuRef.current, event.target);
      dismissAnimatedMenuFromInteraction(shapeOpacityMenuRef.current, event.target);
      dismissAnimatedMenuFromInteraction(miscellaneousMenuRef.current, event.target);
      dismissAnimatedMenuFromInteraction(editMenuRef.current, event.target);
      dismissAnimatedMenuFromInteraction(markdownStyleMenuRef.current, event.target);
      for (const paletteMenu of Object.values(paletteEditorMenuRefs.current)) {
        dismissAnimatedMenuFromInteraction(paletteMenu ?? null, event.target);
      }
    };
    document.addEventListener("pointerdown", dismissCanvasMenus, true);
    document.addEventListener("focusin", dismissCanvasMenus, true);
    return () => {
      document.removeEventListener("pointerdown", dismissCanvasMenus, true);
      document.removeEventListener("focusin", dismissCanvasMenus, true);
    };
  }, []);
  const selectedElements = elements.filter((element) => effectiveSelectedIds.has(element.id));
  const selectedDiagram = useMemo(() => {
    if (!diagrams || effectiveSelectedIds.size === 0) return undefined;
    const selected = elements.filter((element) => effectiveSelectedIds.has(element.id));
    const first = selected[0];
    if (
      !first ||
      !isNativeDiagramMember(first) ||
      selected.some((record) => record.groupId !== first.groupId)
    )
      return undefined;
    try {
      const diagram = reconstructNativeDiagram(
        elements.filter((record) => record.groupId === first.groupId),
      );
      if (diagram.members.length !== selected.length || diagram.locked) return undefined;
      return { id: first.groupId, document: diagram.document, revision: diagram.revision };
    } catch {
      return undefined;
    }
  }, [diagrams, elements, effectiveSelectedIds]);
  const localMarkdownSearch = useMemo(
    () =>
      providedMarkdownSearchResult === undefined
        ? searchMarkdown(elements, markdownSources, markdownSearchQuery)
        : undefined,
    [elements, markdownSearchQuery, markdownSources, providedMarkdownSearchResult],
  );
  const markdownSearch = providedMarkdownSearchResult ?? localMarkdownSearch!;
  const activeMarkdownSearchMatch =
    markdownSearch.matches[activeMarkdownSearchIndex] ?? markdownSearch.matches[0];
  const activeMarkdownSearchElementId = activeMarkdownSearchMatch?.elementId;
  const activeMarkdownSearchMatchIndex = activeMarkdownSearchMatch?.index;
  // Recentre only when the active match changes, not when an edit rebuilds the match objects.
  const activeMarkdownSearchMatchRef = useRef(activeMarkdownSearchMatch);
  activeMarkdownSearchMatchRef.current = activeMarkdownSearchMatch;
  const markdownSearchBlocks = useMemo(
    () => new Map(markdownSearch.blocks.map((block) => [block.elementId, block])),
    [markdownSearch.blocks],
  );
  useEffect(() => {
    const nextIndex =
      markdownSearch.matches.length === 0
        ? 0
        : Math.min(activeMarkdownSearchIndex, markdownSearch.matches.length - 1);
    if (nextIndex !== activeMarkdownSearchIndex) setActiveMarkdownSearchIndex(nextIndex);
  }, [activeMarkdownSearchIndex, markdownSearch.matches.length, setActiveMarkdownSearchIndex]);
  useEffect(() => {
    if (markdownSearchQuery.trim().length === 0) return;
    centerMarkdownSearchMatch(activeMarkdownSearchMatchRef.current);
  }, [activeMarkdownSearchMatchIndex, centerMarkdownSearchMatch, markdownSearchQuery]);
  const layerOpacity = useCallback(
    (element: CanvasElement) => view.layerOf(element).opacity,
    [view],
  );
  const displayElements = useMemo(
    () =>
      view.display(
        applyGeometryPreviews(
          elements,
          [
            ...remoteGeometryPreviews,
            ...(localGeometryPreview === undefined ? [] : [localGeometryPreview]),
          ],
          pageLayout,
        ),
      ),
    [view, elements, localGeometryPreview, remoteGeometryPreviews, pageLayout],
  );
  const scrollContentBottom = useMemo(
    () =>
      scrollPage
        ? Math.max(canonicalContentBottom, layoutContentBottom(displayElements))
        : canonicalContentBottom,
    [canonicalContentBottom, displayElements, scrollPage],
  );
  scrollContentBottomRef.current = scrollContentBottom;
  const textBoxGroups = useMemo(() => {
    const ids = new Set(
      displayElements.flatMap((element) =>
        element.kind === "markdown" && element.textGroupId !== undefined
          ? [element.textGroupId]
          : [],
      ),
    );
    return [...ids].flatMap((id) => {
      const bounds = textBoxGroupBounds(displayElements, id);
      return bounds === undefined ? [] : [{ bounds, id }];
    });
  }, [displayElements]);
  useEffect(() => {
    if (
      selectedTextGroupId !== undefined &&
      !elements.some(
        (element) => element.kind === "markdown" && element.textGroupId === selectedTextGroupId,
      )
    ) {
      setSelectedTextGroupId(undefined);
    }
  }, [elements, selectedTextGroupId]);
  const spatialIndexRef = useRef<{ pageId: string; index: CanvasSpatialIndex }>(undefined);
  const spatialIndex = useCallback(() => {
    // Reconcile before every query so a committed handler can still use its own display snapshot.
    const previous = spatialIndexRef.current;
    if (previous?.pageId === pageId) {
      previous.index.update(displayElements);
      return previous.index;
    }
    const index = new CanvasSpatialIndex(displayElements);
    spatialIndexRef.current = { pageId, index };
    return index;
  }, [displayElements, pageId]);
  const selectionElementAt = (point: Point): CanvasElement | undefined => {
    const tolerance = 4 / cameraRef.current.zoom;
    // Arrow markers extend beyond the shaft bounds held by the broad-phase index.
    return spatialIndex()
      .hitCandidates(point, tolerance + 5 * SHAPE_WIDTH_MAX)
      .find((element) => elementContainsSelectionPoint(element, point, tolerance));
  };
  const effectiveViewportSize = useMemo(
    () => ({
      width: viewportSize.width || surfaceRef.current?.clientWidth || 0,
      height: viewportSize.height || surfaceRef.current?.clientHeight || 0,
    }),
    [viewportSize],
  );
  const visibleWorldBounds = useMemo(
    () =>
      viewportWorldBounds(
        camera,
        effectiveViewportSize,
        CULLING_MARGIN_SCREEN_PX / Math.max(0.1, camera.zoom),
      ),
    [camera, effectiveViewportSize],
  );
  const visibleTextBoxGroups = useMemo(
    () =>
      effectiveViewportSize.width <= 0 || effectiveViewportSize.height <= 0
        ? textBoxGroups
        : textBoxGroups.filter((group) => boundsOverlap(group.bounds, visibleWorldBounds)),
    [effectiveViewportSize, textBoxGroups, visibleWorldBounds],
  );
  const visibleElements = useMemo(() => {
    if (effectiveViewportSize.width <= 0 || effectiveViewportSize.height <= 0) {
      return elementsByZ(displayElements);
    }
    const byId = new Map(
      spatialIndex()
        .query(visibleWorldBounds)
        .map((element) => [element.id, element]),
    );
    for (const element of displayElements) {
      if (
        element.id === effectiveEditingMarkdownId ||
        element.id === activeMarkdownSearchElementId
      ) {
        byId.set(element.id, element);
      }
    }
    return elementsByZ([...byId.values()]);
  }, [
    activeMarkdownSearchElementId,
    displayElements,
    effectiveEditingMarkdownId,
    effectiveViewportSize,
    spatialIndex,
    visibleWorldBounds,
  ]);
  const visibleSelectedElements = visibleElements.filter((element) =>
    effectiveSelectedIds.has(element.id),
  );
  const diagramResize =
    selectedDiagram &&
    diagrams?.mutateCanvas &&
    !readOnly &&
    tool === "select" &&
    visibleSelectedElements.length > 0
      ? {
          groupId: selectedDiagram.id,
          revision: selectedDiagram.revision,
          elementId: selectedElements[0]!.id,
          bounds: combinedBounds(
            displayElements.filter((record) => record.groupId === selectedDiagram.id),
          )!,
        }
      : undefined;
  const diagramKeyScalePreview = (scale: number): GeometryPreview | undefined =>
    diagramResize && {
      kind: "diagram-scale",
      groupId: diagramResize.groupId,
      revision: diagramResize.revision,
      anchor: diagramScaleAnchor(diagramResize.bounds, diagramKeyHandleRef.current),
      scale,
    };
  const scaleDiagramByKeyboard = (handle: ResizeHandle, factor: number) => {
    if (!diagramResize || resizeDragRef.current) return;
    const { groupId, revision, bounds } = diagramResize;
    const pending = diagramKeyScaleRef.current;
    window.clearTimeout(pending?.timer);
    let scale = pending?.groupId === groupId ? pending.scale : 1;
    const shown = localGeometryPreviewRef.current;
    if (shown?.kind === "diagram-scale" && shown.revision === revision) {
      // Continue from the size the page or graph limits allowed, not from the requested one.
      const saved = combinedBounds(elements.filter((record) => record.groupId === groupId))!;
      const actual = bounds.width / saved.width;
      if (Math.abs(actual / scale - 1) > 0.01) scale = actual;
    }
    scale *= factor;
    diagramKeyHandleRef.current = handle;
    diagramKeyScaleRef.current = {
      groupId,
      scale,
      timer: window.setTimeout(() => commitDiagramKeyScaleRef.current(), DIAGRAM_KEY_SCALE_DELAY),
    };
    // A change still being saved replaces the revision, so its follow-up is shown on commit.
    if (!diagramBusy.current) updateGeometryPreview(diagramKeyScalePreview(scale));
  };
  commitDiagramKeyScaleRef.current = () => {
    const pending = diagramKeyScaleRef.current;
    if (pending === undefined) return;
    if (diagramBusy.current) {
      diagramKeyScaleRef.current = {
        ...pending,
        timer: window.setTimeout(() => commitDiagramKeyScaleRef.current(), 50),
      };
      return;
    }
    diagramKeyScaleRef.current = undefined;
    // A pointer drag that started meanwhile owns the preview.
    if (resizeDragRef.current) return;
    const preview =
      diagramResize?.groupId === pending.groupId && Math.abs(pending.scale - 1) > 1e-9
        ? diagramKeyScalePreview(pending.scale)
        : undefined;
    if (preview) {
      gestureHistoryRef.current = undefined;
      onElementsChange(applyGeometryPreviews(elementsRef.current, [preview], pageLayout));
    }
    if (localGeometryPreviewRef.current?.kind === "diagram-scale") updateGeometryPreview(undefined);
  };
  const selectionZIndex = useMemo(
    () => Math.max(0, ...displayElements.map((element) => element.z)) + 1,
    [displayElements],
  );
  const laserZIndex = selectionZIndex + 1;
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      performanceRef.current!.markPageOpened(elements.length, visibleElements.length);
      reportPerformance();
    });
    return () => cancelAnimationFrame(frame);
  }, [elements.length, pageId, reportPerformance, visibleElements.length]);
  const selectedInk = selectedElements.filter(
    (element): element is InkCanvasRecord => element.kind === "ink",
  );
  const selectedShapes = selectedElements.filter(
    (element): element is ShapeCanvasRecord =>
      element.kind === "shape" &&
      !isNativeDiagramMember(element) &&
      element.geometry.kind !== "table" &&
      element.geometry.kind !== "label",
  );
  const selectedTables = selectedElements.filter(
    (element): element is TableShapeRecord =>
      element.kind === "shape" && element.geometry.kind === "table",
  );
  const tableSettingsForControls = tableControlSettings(selectedTables[0], activeTableSettings);
  const penPaletteColors = profileDrawingPalettes.pen.slots.map((slot) => slot.color);
  const inkHighlighterForControls = selectedInk[0]?.style.highlighter ?? tool === "highlighter";
  const inkPaletteKind: DrawingPaletteKind = inkHighlighterForControls ? "highlighter" : "pen";
  const inkPaletteForControls = profileDrawingPalettes[inkPaletteKind];
  const shapePaletteForControls = profileDrawingPalettes.shape;
  const shapeStyleForControls = selectedShapes[0]?.style ?? activeShapeStyle;
  // Ink and shapes selected together share the shape palette, which restyles both.
  const combinedStyleSelection =
    selectedInk.length > 0 && selectedShapes.length > 0 && tool !== "pen" && tool !== "highlighter";
  // The floating palette follows the toolbar's style groups: ink first, then shapes.
  const floatingPaletteKind: DrawingPaletteKind | undefined =
    tool === "pen" || tool === "highlighter" || (selectedInk.length > 0 && !combinedStyleSelection)
      ? inkPaletteKind
      : isShapeTool(tool) || tool === "curved-arrow" || selectedShapes.length > 0
        ? "shape"
        : undefined;
  const shapeStrokeWidthForControls = clampShapeWidth(shapeStyleForControls.strokeWidth);
  const inkWidthMin = inkHighlighterForControls ? HIGHLIGHTER_WIDTH_MIN : INK_WIDTH_MIN;
  const inkWidthMax = inkHighlighterForControls ? HIGHLIGHTER_WIDTH_MAX : INK_WIDTH_MAX;
  const inkWidthStep = inkHighlighterForControls ? HIGHLIGHTER_WIDTH_STEP : 1;
  const inkWidthForControls = clampInkWidth(
    selectedInk[0]?.style.width ?? activeInkStyle.width,
    inkHighlighterForControls,
  );
  const inkDimensionLabel = inkHighlighterForControls ? "Height" : "Thickness";
  const inkDimensionAriaLabel = inkHighlighterForControls ? "Ink height" : "Ink thickness";
  const hasNativeDiagramSelection = selectedElements.some(isNativeDiagramMember);
  const hasGroupedSelection = selectedElements.some(
    (element) =>
      element.groupId !== undefined && !isNativeDiagramMember(element) && !isLockedElement(element),
  );
  const lockedSelectedCount = selectedElements.filter(isLockedElement).length;

  const updateStackingOrder = (operation: typeof bringForward) => {
    if (readOnlyRef.current || editableSelectedIds.size === 0) return;
    onElementsChange?.(orderWithinLayers(elementsRef.current, editableSelectedIds, operation));
  };

  const groupSelection = () => {
    if (
      readOnlyRef.current ||
      editableSelectedIds.size < 2 ||
      selectedElements.some(isNativeDiagramMember)
    )
      return;
    const next = groupElements(elementsRef.current, editableSelectedIds, randomId());
    onElementsChange?.(next);
    setSelectedIds(expandGroupedSelection(next, effectiveSelectedIds));
  };

  const ungroupSelection = () => {
    if (readOnlyRef.current || !hasGroupedSelection) return;
    const next = ungroupElements(elementsRef.current, editableSelectedIds);
    onElementsChange?.(next);
    setSelectedIds(new Set(effectiveSelectedIds));
  };

  const detachDiagramSelection = () => {
    if (readOnlyRef.current || !selectedDiagram) return;
    onElementsChange(
      elementsRef.current.map((record) =>
        isNativeDiagramMember(record) &&
        record.groupId === selectedDiagram.id &&
        !isLockedElement(record)
          ? detachNativeDiagramMember(record)
          : record,
      ),
    );
  };

  const setSelectionLocked = (locked: boolean) => {
    if (readOnlyRef.current || effectiveSelectedIds.size === 0) return;
    const next = setElementsLocked(
      elementsRef.current,
      new Set(
        selectedElements
          .filter((element) => !view.layerOf(element).locked)
          .map((element) => element.id),
      ),
      locked,
    );
    if (next.every((element, index) => element === elementsRef.current[index])) return;
    commitCanvasChange({ elements: next });
  };

  const setShapePreference = (
    patch: Partial<Pick<ShapeStyle, "strokeColor" | "strokeWidth" | "fillColor" | "opacity">>,
  ) => {
    if (readOnlyRef.current) return;
    const normalizedPatch =
      patch.strokeWidth === undefined
        ? patch
        : { ...patch, strokeWidth: clampShapeWidth(patch.strokeWidth) };
    updatePreferences((current) => ({
      ...current,
      shape: { ...current.shape, ...normalizedPatch },
    }));
    if (selectedShapes.length > 0) {
      onElementsChange?.(
        updateSelectedShapeStyle(elementsRef.current, editableSelectedIds, normalizedPatch),
      );
    }
  };

  const setTablePreference = (patch: Partial<ProfileTablePreferences>) => {
    if (readOnlyRef.current) return;
    const strokeColor = patch.strokeColor ?? tableSettingsForControls.strokeColor;
    const filled =
      patch.fillColor === undefined
        ? tableSettingsForControls.fillColor !== null
        : patch.fillColor !== null;
    // Fill follows the border color, as it does for other shapes.
    const normalized: Partial<ProfileTablePreferences> = {
      ...patch,
      ...(patch.strokeColor === undefined && patch.fillColor === undefined
        ? {}
        : { fillColor: filled ? strokeColor : null }),
      ...(patch.strokeWidth === undefined
        ? {}
        : { strokeWidth: clampShapeWidth(patch.strokeWidth) }),
    };
    updatePreferences((current) => ({
      ...current,
      table: normalizeTablePreferences({ ...tablePreferences(current), ...normalized }),
    }));
    if (selectedTables.length === 0) return;
    const ids = unlockedElementIds(
      elementsRef.current,
      new Set(selectedTables.map((table) => table.id)),
    );
    const { strokeColor: color, strokeWidth, fillColor, opacity, ...grid } = normalized;
    const stylePatch = Object.fromEntries(
      Object.entries({ strokeColor: color, strokeWidth, fillColor, opacity }).filter(
        ([, value]) => value !== undefined,
      ),
    );
    let next = elementsRef.current;
    if (Object.keys(stylePatch).length > 0) {
      next = updateSelectedTableStyle(next, ids, stylePatch);
    }
    if (Object.keys(grid).length > 0) {
      next = updateSelectedTableGeometry(next, ids, grid as TableGeometryPatch);
    }
    if (next !== elementsRef.current) onElementsChange?.(next);
  };

  const positionPaletteEditor = (details: HTMLDetailsElement) => {
    const summary = details.firstElementChild;
    const menu = [...details.children].find(
      (child): child is HTMLElement =>
        child instanceof HTMLElement && child.dataset.animatedMenu !== undefined,
    );
    const anchor = paletteEditorAnchorRef.current;
    if (anchor?.isConnected !== true || !fullscreen)
      details.classList.remove("has-floating-anchor");
    if (!(summary instanceof HTMLElement) || menu === undefined || !fullscreen) return;
    if (anchor?.isConnected === true) {
      // Opened from the floating palette: anchor the summary on that swatch so the editor grows
      // from it, and place the editor beside the panel instead of under the toolbar.
      const anchorBounds = anchor.getBoundingClientRect();
      const panelBounds = (
        anchor.closest(".canvas-floating-palette") ?? anchor
      ).getBoundingClientRect();
      details.classList.add("has-floating-anchor");
      details.style.setProperty("--palette-editor-anchor-left", `${anchorBounds.left}px`);
      details.style.setProperty("--palette-editor-anchor-top", `${anchorBounds.top}px`);
      details.style.setProperty("--palette-editor-anchor-width", `${anchorBounds.width}px`);
      details.style.setProperty("--palette-editor-anchor-height", `${anchorBounds.height}px`);
      const menuBounds = menu.getBoundingClientRect();
      const menuWidth = menuBounds.width || Math.min(24 * 16, window.innerWidth - 24);
      const menuHeight = menuBounds.height || 24 * 16;
      const gap = 8;
      const left =
        panelBounds.right + gap + menuWidth <= window.innerWidth - 8
          ? panelBounds.right + gap
          : Math.max(8, panelBounds.left - gap - menuWidth);
      const top = Math.max(8, Math.min(anchorBounds.top, window.innerHeight - menuHeight - 8));
      details.style.setProperty("--palette-editor-left", `${left}px`);
      details.style.setProperty("--palette-editor-top", `${top}px`);
      return;
    }
    const summaryBounds = summary.getBoundingClientRect();
    const menuWidth =
      menu.getBoundingClientRect().width || Math.min(24 * 16, window.innerWidth - 24);
    const left = Math.max(8, Math.min(summaryBounds.left, window.innerWidth - menuWidth - 8));
    details.style.setProperty("--palette-editor-left", `${left}px`);
    details.style.setProperty("--palette-editor-top", `${summaryBounds.bottom + 6}px`);
  };

  const openPaletteEditorMenu = (kind: DrawingPaletteKind) => {
    const details = paletteEditorMenuRefs.current[kind];
    if (details === null || details === undefined) return;
    if (!details.open) details.open = true;
    positionPaletteEditor(details);
    prepareAnimatedMenu(details, "opening");
  };

  const closePaletteEditorMenu = (kind: DrawingPaletteKind) => {
    const details = paletteEditorMenuRefs.current[kind];
    if (details !== null && details !== undefined) closeAnimatedMenu(details);
  };

  const togglePaletteEditorMenu = (kind: DrawingPaletteKind) => {
    const details = paletteEditorMenuRefs.current[kind];
    if (details?.open) closePaletteEditorMenu(kind);
    else openPaletteEditorMenu(kind);
  };

  const updatePalette = (
    kind: DrawingPaletteKind,
    updater: (palette: DrawingPalettePreferences) => DrawingPalettePreferences,
  ): ProfileDrawingPalettes => {
    const current = profileDrawingPalettesRef.current;
    return { ...current, [kind]: updater(current[kind]) };
  };

  /** Applies the given palette fields to the selected ink or shapes; undefined when none. */
  const elementsForPaletteStyle = (
    kind: DrawingPaletteKind,
    style: Partial<DrawingPaletteSlot>,
  ): readonly CanvasElement[] | undefined => {
    if (kind === "pen" || kind === "highlighter") {
      return selectedInk.length === 0
        ? undefined
        : updateSelectedInkStyle(elementsRef.current, editableSelectedIds, {
            ...(style.color === undefined ? {} : { color: style.color }),
            ...(style.width === undefined ? {} : { width: style.width }),
            ...(style.opacity === undefined ? {} : { opacity: style.opacity }),
          });
    }
    const shapePatch: Partial<Pick<ShapeStyle, "strokeColor" | "strokeWidth" | "opacity">> = {
      ...(style.color === undefined ? {} : { strokeColor: style.color }),
      ...(style.width === undefined ? {} : { strokeWidth: clampShapeWidth(style.width) }),
      ...(style.opacity === undefined ? {} : { opacity: style.opacity }),
    };
    if (selectedShapes.length === 0) return undefined;
    let next = updateSelectedShapeStyle(elementsRef.current, editableSelectedIds, shapePatch);
    if (combinedStyleSelection) {
      next = updateSelectedInkStyle(next, editableSelectedIds, {
        ...(style.color === undefined ? {} : { color: style.color }),
        ...(style.width === undefined ? {} : { width: style.width }),
        ...(style.opacity === undefined ? {} : { opacity: style.opacity }),
      });
    }
    if (style.color !== undefined) {
      const filledShapeIds = new Set(
        selectedShapes.filter((shape) => shape.style.fillColor !== null).map((shape) => shape.id),
      );
      if (filledShapeIds.size > 0) {
        next = updateSelectedShapeStyle(next, filledShapeIds, { fillColor: style.color });
      }
    }
    return next;
  };

  const updatePaletteSlot = (
    kind: DrawingPaletteKind,
    index: number,
    patch: Partial<DrawingPaletteSlot>,
    group?: string,
  ): DrawingPaletteSlot => {
    const nextPalettes = updatePalette(kind, (palette) => {
      const currentSlot = palette.slots[index] ?? palette.slots[0]!;
      const nextSlot: DrawingPaletteSlot = {
        color:
          patch.color !== undefined && /^#[0-9a-fA-F]{6}$/u.test(patch.color)
            ? patch.color.toLowerCase()
            : currentSlot.color,
        width:
          patch.width === undefined || !Number.isFinite(patch.width)
            ? currentSlot.width
            : kind === "shape"
              ? clampShapeWidth(patch.width)
              : clampInkWidth(patch.width, kind === "highlighter"),
        opacity:
          patch.opacity === undefined || !Number.isFinite(patch.opacity)
            ? currentSlot.opacity
            : Math.min(1, Math.max(0, patch.opacity)),
      };
      return {
        ...palette,
        slots: palette.slots.map((slot, slotIndex) => (slotIndex === index ? nextSlot : slot)),
      };
    });
    const nextPalette = nextPalettes[kind];
    const nextSlot = nextPalette.slots[index] ?? nextPalette.slots[0]!;
    // Only the edited fields reach the selection, so a thickness change keeps selected colors.
    const appliedPatch = Object.fromEntries(
      (Object.keys(patch) as (keyof DrawingPaletteSlot)[]).map((key) => [key, nextSlot[key]]),
    ) as Partial<DrawingPaletteSlot>;
    const nextElements =
      nextPalette.selectedIndex === index ? elementsForPaletteStyle(kind, appliedPatch) : undefined;
    commitCanvasChange(
      {
        profileDrawingPalettes: nextPalettes,
        ...(nextElements === undefined ? {} : { elements: nextElements }),
      },
      group,
    );
    return nextSlot;
  };

  /**
   * Selects a palette color and applies it to the selection. Choosing the already selected color
   * with `openEditor` toggles its editor, anchored on `anchor` when it comes from the floating
   * palette.
   */
  const selectPaletteSlot = (
    kind: DrawingPaletteKind,
    index: number,
    openEditor: boolean,
    anchor?: HTMLElement,
  ) => {
    if (readOnlyRef.current) return;
    const current = profileDrawingPalettesRef.current;
    const palette = current[kind];
    const boundedIndex = Math.min(palette.slots.length - 1, Math.max(0, Math.round(index)));
    const wasSelected = palette.selectedIndex === boundedIndex;
    const nextPalettes = updatePalette(kind, (value) => ({
      ...value,
      selectedIndex: boundedIndex,
    }));
    const nextPalette = nextPalettes[kind];
    const slot = nextPalette.slots[boundedIndex] ?? nextPalette.slots[0]!;
    const nextElements = elementsForPaletteStyle(kind, slot);
    if (openEditor && wasSelected) {
      paletteEditorAnchorRef.current = anchor;
      togglePaletteEditorMenu(kind);
    } else if (!wasSelected) closePaletteEditorMenu(kind);
    commitCanvasChange({
      profileDrawingPalettes: nextPalettes,
      ...(nextElements === undefined ? {} : { elements: nextElements }),
    });
  };

  /** Appends a copy of the selected color, selects it, and opens its editor to adjust it. */
  const addPaletteColor = (kind: DrawingPaletteKind, anchor?: () => HTMLElement | undefined) => {
    if (readOnlyRef.current) return;
    const palette = profileDrawingPalettesRef.current[kind];
    if (!canAddPaletteSlot(palette)) return;
    const slot = palette.slots[palette.selectedIndex] ?? palette.slots[0]!;
    const nextPalettes = updatePalette(kind, (value) => addPaletteSlot(value, slot));
    commitCanvasChange({ profileDrawingPalettes: nextPalettes });
    // Open once the new swatch has rendered, so the editor can grow from it.
    requestAnimationFrame(() => {
      paletteEditorAnchorRef.current = anchor?.();
      openPaletteEditorMenu(kind);
    });
  };

  const deletePaletteColor = (kind: DrawingPaletteKind, index: number) => {
    if (readOnlyRef.current) return;
    const palette = profileDrawingPalettesRef.current[kind];
    if (!canRemovePaletteSlot(palette)) return;
    closePaletteEditorMenu(kind);
    commitCanvasChange({
      profileDrawingPalettes: updatePalette(kind, (value) => removePaletteSlot(value, index)),
    });
  };

  /**
   * The palette that colors act on right now: tables borrow pen colors, ink and shapes use their
   * own palettes, and anything else has no palette context.
   */
  const contextPaletteKind = (): DrawingPaletteKind | "table" | undefined => {
    if (
      tool === "table" ||
      (selectedTables.length > 0 && selectedShapes.length === 0 && selectedInk.length === 0)
    ) {
      return "table";
    }
    const inkContext =
      tool === "pen" ||
      tool === "highlighter" ||
      (selectedInk.length > 0 && selectedShapes.length === 0);
    if (inkContext) {
      return tool === "highlighter" || selectedInk[0]?.style.highlighter === true
        ? "highlighter"
        : "pen";
    }
    return isShapeTool(tool) || tool === "curved-arrow" || selectedShapes.length > 0
      ? "shape"
      : undefined;
  };

  /** Selects a color by position in the current context's palette; false when there is none. */
  const selectContextPaletteSlot = (index: number): boolean => {
    const kind = contextPaletteKind();
    if (kind === undefined) return false;
    if (kind === "table") {
      const color = penPaletteColors[index];
      if (color === undefined) return false;
      setTablePreference({ strokeColor: color });
      return true;
    }
    if (index >= profileDrawingPalettesRef.current[kind].slots.length) return false;
    selectPaletteSlot(kind, index, false);
    return true;
  };

  const radialContextKind = contextPaletteKind();
  const radialPaletteKind: DrawingPaletteKind =
    radialContextKind === undefined || radialContextKind === "table"
      ? tool === "highlighter"
        ? "highlighter"
        : "pen"
      : radialContextKind;
  const radialPalette = profileDrawingPalettes[radialPaletteKind].slots.map((slot) => slot.color);
  const radialActiveIndex =
    radialContextKind === "table"
      ? penPaletteColors.findIndex(
          (color) => color.toLowerCase() === tableSettingsForControls.strokeColor.toLowerCase(),
        )
      : profileDrawingPalettes[radialPaletteKind].selectedIndex;

  const selectRadialPaletteSlot = (index: number) => {
    if (readOnlyRef.current) return;
    if (!selectContextPaletteSlot(index)) selectPaletteSlot(radialPaletteKind, index, false);
    closeRadialMenu();
  };

  const loadImageForCanvas = useCallback(
    async (asset: string): Promise<Blob> => {
      const cached = imageBlobsRef.current.get(asset);
      if (cached !== undefined) return cached;
      if (loadImageAsset === undefined) throw new Error("Image asset loading is unavailable");
      const blob = await loadImageAsset(asset);
      imageBlobsRef.current.set(asset, blob);
      return blob;
    },
    [loadImageAsset],
  );
  useEffect(() => {
    const previous = imageAssetsRef.current;
    const current = imageAssetsOf(allElements);
    imageAssetsRef.current = current;
    if (imageAssetsPageRef.current !== pageId) {
      imageAssetsPageRef.current = pageId;
      // The previous page's images were not removed. Keep only bytes that undo, redo or paste in
      // this session can still need, so visiting many pages does not accumulate every image.
      const retained = new Set([
        ...current,
        ...canvasSession.history.imageAssets(),
        ...imageAssetsOf(canvasSession.clipboard?.elements ?? []),
      ]);
      for (const asset of imageBlobsRef.current.keys()) {
        if (!retained.has(asset)) imageBlobsRef.current.delete(asset);
      }
      return;
    }
    if (loadImageAsset === undefined) return;
    // Retain removed images' bytes while the host still has them, so undo can restore them.
    for (const asset of previous) {
      if (!current.has(asset) && !imageBlobsRef.current.has(asset)) {
        void loadImageForCanvas(asset).catch(() => undefined);
      }
    }
  }, [canvasSession, allElements, loadImageAsset, loadImageForCanvas, pageId]);

  const isCurrentCommandPage = () =>
    mountedRef.current &&
    !readOnlyRef.current &&
    pageIdRef.current === pageId &&
    canvasSessionRef.current === canvasSession;
  const clipboardContext = useRef<Parameters<typeof createCanvasClipboardCommands>[0]>(null!);
  clipboardContext.current = () => ({
    session: canvasSession,
    isCurrent: isCurrentCommandPage,
    elements: elementsRef.current,
    sources: sourcesRef.current,
    selectedIds,
    effectiveSelectedIds,
    position: cursorWorld,
    pageLayout,
    onOutsidePage: () => setNotice("The new objects are too large for this page."),
    loadImage: loadImageForCanvas,
    saveImage: saveImageAsset,
    reportFailure: reportOperationFailure,
    onCopy: () => setClipboardRevision((current) => current + 1),
    insertImage: (element) => {
      if (insertCanvasElement(element) === undefined) return;
      setSelectedIds(new Set([element.id]));
      setTool("select");
    },
    applyBatch: (batch) => {
      if (!canInsert()) return;
      const before = historyValues();
      const next = applyClipboardBatch(
        { elements: elementsRef.current, sources: sourcesRef.current },
        batch,
      );
      const placed = fitAdditions(elementsRef.current, next.elements);
      if (placed === undefined || !acceptsPageGeometry(placed)) return;
      sourcesRef.current = next.sources;
      if (!affectsDiagram(publishedElementsRef.current, view.canonical(placed, activeLayer.id)))
        for (const [id, source] of Object.entries(batch.sources)) emitSource?.(id, source);
      elementsRef.current = placed;
      recordAndEmit(before, placed);
      setSelectedIds(new Set(batch.elements.map((element) => element.id)));
    },
    deleteSelection: (ids) => {
      removeWithTagCheck(ids, () => {
        onElementsChange(
          deleteElements(elementsRef.current, unlockedElementIds(elementsRef.current, ids)),
        );
        setSelectedIds(new Set());
      });
    },
  });
  const [clipboardCommands] = useState(() =>
    createCanvasClipboardCommands(() => clipboardContext.current()),
  );
  /** Records one layer edit as an undoable step and publishes it with the layer list. */
  const commitLayers = (
    nextLayers: readonly CanvasLayer[],
    nextElements: readonly CanvasElement[],
    group?: string,
    newSources?: Readonly<Record<string, string>>,
  ) => {
    if (readOnlyRef.current) return;
    const before = snapshot();
    if (!acceptsPageGeometry(nextElements)) return;
    if (newSources !== undefined) {
      sourcesRef.current = { ...sourcesRef.current, ...newSources };
      if (!affectsDiagram(before.elements, nextElements, nextLayers))
        for (const [id, source] of Object.entries(newSources)) emitSource?.(id, source);
    }
    const sources = Object.fromEntries(
      markdownSourceIds(nextElements).map((id) => [id, sourcesRef.current[id] ?? ""]),
    );
    sourcesRef.current = sources;
    const record = (accepted: readonly CanvasElement[]) =>
      canvasHistory.record(
        pageId,
        before,
        { ...before, layers: nextLayers, elements: accepted, sources },
        group,
      );
    const pending = publish(nextElements, nextLayers);
    if (pending)
      void pending.then((accepted) => {
        if (accepted) record(accepted);
      });
    else record(nextElements);
    if (!nextLayers.some((layer) => layer.id === activeLayer.id)) activate(DEFAULT_LAYER.id);
    setSelectedIds(
      new Set(
        nextElements
          .filter(
            (e) =>
              effectiveSelectedIds.has(e.id) &&
              nextLayers.some((layer) => layer.id === layerIdOf(e) && layer.visible),
          )
          .map((e) => e.id),
      ),
    );
  };
  const commitLayersRef = useRef(commitLayers);
  commitLayersRef.current = commitLayers;
  /** Publishes a page stack edit with its content shift as one undoable step. */
  const commitPageEdit = (edit: PageStackEdit<CanvasElement>, onAccepted?: () => void) => {
    cancelActiveInk();
    finishGesture();
    const before = snapshot();
    const sourceIds = new Set(markdownSourceIds(edit.elements));
    const sources = Object.fromEntries(
      Object.entries(sourcesRef.current).filter(([id]) => sourceIds.has(id)),
    );
    sourcesRef.current = sources;
    const accept = (accepted: readonly CanvasElement[]) => {
      canvasHistory.record(pageId, before, {
        ...before,
        elements: accepted,
        pageSlots: edit.pageSlots,
        sources,
      });
      if (mountedRef.current && pageIdRef.current === pageId) onAccepted?.();
    };
    const pending = publish(edit.elements, undefined, undefined, edit.pageSlots);
    if (pending)
      void pending.then((accepted) => {
        if (accepted) accept(accepted);
      });
    else {
      accept(edit.elements);
      elementsRef.current = layerView(edit.elements, layers).elements;
      pageSlotsRef.current = edit.pageSlots;
    }
  };
  /** Inserts a blank page or removes an empty one. */
  const commitPageStack = (index: number, remove: boolean, createId = randomId) => {
    if (readOnlyRef.current || pageLayout?.flow !== "pages") return;
    const current = publishedElementsRef.current;
    const edit = remove
      ? removePage(current, pageLayout, pageSlotsRef.current, index)
      : insertPage(current, pageLayout, pageSlotsRef.current, index, createId);
    if (edit === undefined) {
      setNotice("Only an empty page can be removed, and one page always remains.");
      return;
    }
    commitPageEdit(edit);
  };
  const commitPageStackRef = useRef(commitPageStack);
  commitPageStackRef.current = commitPageStack;
  /** Deletes a sheet of a paper stack with its annotations on every layer. */
  const deletePaperSheet = (slot: string) => {
    const index = pageSlotsRef.current?.indexOf(slot) ?? -1;
    if (readOnlyRef.current || pageLayout?.flow !== "pages" || index < 0) return;
    const edit = deletePage(publishedElementsRef.current, pageLayout, pageSlotsRef.current, index);
    if (edit === undefined) {
      setNotice("One page always remains.");
      return;
    }
    const kept = new Set(edit.elements.map((element) => element.id));
    commitPageEdit(edit, () =>
      setSelectedIds((current) => new Set([...current].filter((id) => kept.has(id)))),
    );
  };
  const deletePaperSheetRef = useRef(deletePaperSheet);
  deletePaperSheetRef.current = deletePaperSheet;
  const requestPaperSheetDeletion = (index: number) => {
    const slot = pageSlotsRef.current?.[index];
    if (pageLayout === undefined || slot === undefined) return;
    const removed = pageElements(publishedElementsRef.current, pageLayout, index);
    // Pages may be edited while the tag confirmation is open, so the sheet is found again by slot.
    removeWithTagCheck(
      new Set(removed.map((element) => element.id)),
      () => deletePaperSheetRef.current(slot),
      removed,
    );
  };
  /** Moves a sheet with its annotations; the view follows, so the sheet stays where it was. */
  const movePaperSheet = (from: number, to: number) => {
    if (readOnlyRef.current || pageLayout?.flow !== "pages") return;
    const edit = movePage(publishedElementsRef.current, pageLayout, pageSlotsRef.current, from, to);
    if (edit === undefined) return;
    const distance = pageRectangle(pageLayout, to).y - pageRectangle(pageLayout, from).y;
    commitPageEdit(edit, () =>
      setCamera((current) => ({ ...current, y: current.y - distance * current.zoom })),
    );
  };
  /** Adds an unannotated copy of a sheet's paper content directly below it. */
  const duplicatePaperSheet = async (index: number) => {
    const slot = pageSlotsRef.current?.[index];
    if (readOnlyRef.current || slot === undefined || onDuplicatePaperSheet === undefined) return;
    const newSlot = randomId();
    if (!(await onDuplicatePaperSheet(slot, newSlot))) return;
    if (!mountedRef.current || pageIdRef.current !== pageId) return;
    // Pages may have been added or removed while the request ran.
    const current = pageSlotsRef.current?.indexOf(slot) ?? -1;
    if (current >= 0) commitPageStackRef.current(current + 1, false, () => newSlot);
  };
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const canonicalNowRef = useRef(() => view.canonical(elementsRef.current, activeLayer.id));
  canonicalNowRef.current = () => view.canonical(elementsRef.current, activeLayer.id);
  const recordedStrokeIds = () =>
    new Set([
      ...recording.steps().map(({ elementId }) => elementId),
      ...layers.flatMap((layer) =>
        Object.values(layer.inkReplayTakes ?? {}).flatMap((take) =>
          take.steps.map(({ elementId }) => elementId),
        ),
      ),
    ]);
  const canStartInkRecording =
    !readOnly &&
    inkPlayback === undefined &&
    replayTarget?.pageId === pageId &&
    replayTarget.id === activeLayer.id &&
    activeLayer.visible &&
    !activeLayer.locked;
  const startInkRecording = () => {
    if (!canStartInkRecording) return;
    recording.start(activeLayer.id);
    if (tool !== "pen" && tool !== "highlighter") setTool("pen");
  };
  const stopInkRecording = () => {
    if (readOnlyRef.current || recording.layerId !== activeLayer.id) return;
    const steps = recording.steps();
    if (steps.length > 0) {
      const id = randomId();
      const next = layers.map((layer) =>
        layer.id === recording.layerId
          ? {
              ...layer,
              inkReplayTakes: { ...layer.inkReplayTakes, [id]: { createdAt: Date.now(), steps } },
            }
          : layer,
      );
      void publish(publishedElementsRef.current, next);
    } else {
      setNotice("No strokes were recorded.");
    }
    recording.discard();
  };
  const replayableIds = useMemo(() => {
    const ids = new Set<string>();
    if (!layersOpen || activeLayer.inkReplayTakes === undefined) return ids;
    for (const element of elements) {
      if (element.kind === "ink") ids.add(element.inkReplaySourceId ?? element.id);
      if (element.kind === "shape") ids.add(element.id);
    }
    return ids;
  }, [activeLayer.inkReplayTakes, elements, layersOpen]);
  const playInkTake = (id: string) => {
    const take = activeLayer.inkReplayTakes?.[id];
    if (take === undefined || recording.layerId !== undefined) return;
    const playback = buildInkPlayback(take, view.display(elements));
    if (playback === undefined) return;
    setSelectedIds(new Set());
    setSelectedTextGroupId(undefined);
    setReplay({ pageId, layerId: activeLayer.id, playback });
  };
  /** Moves the given unlocked objects to a layer without changing where they sit on the page. */
  const moveToLayer = (ids: ReadonlySet<string>, id: string) => {
    if (readOnlyRef.current) return;
    const selected = expandGroupedSelection(elementsRef.current, ids);
    onElementsChange(
      elementsRef.current.map((element) =>
        selected.has(element.id) && !isLockedElement(element) ? onLayer(element, id) : element,
      ),
    );
  };
  /** The visible, unlocked layer row under a point that would take at least one dragged object. */
  const layerDropAt = (x: number, y: number, ids: ReadonlySet<string>) => {
    if (!layersOpen || readOnlyRef.current) return undefined;
    const row = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>(".layers-panel [data-layer-drop]");
    const layer = layers.find((candidate) => candidate.id === row?.dataset.layerDrop);
    if (!layer?.visible || layer.locked) return undefined;
    return elementsRef.current.some(
      (element) =>
        ids.has(element.id) && !isLockedElement(element) && layerIdOf(element) !== layer.id,
    )
      ? layer.id
      : undefined;
  };
  /** Copies a layer and its objects, including Markdown text and image files, directly above it. */
  const duplicateLayer = async (id: string) => {
    const source = layers.find((layer) => layer.id === id);
    if (readOnlyRef.current || source === undefined) return;
    const current = view.canonical(elementsRef.current, activeLayer.id);
    const onSource = current.filter((element) => layerIdOf(element) === id);
    const copyId = randomId();
    const { order: _order, inkReplayTakes: _takes, ...rest } = source;
    const copy = { ...rest, id: copyId, name: copyLayerName(layers, source.name), locked: false };
    const finish = (elements: readonly CanvasElement[], sources?: Record<string, string>) => {
      commitLayersRef.current(
        insertLayerAbove(layersRef.current, id, copy),
        elements,
        undefined,
        sources,
      );
      activate(copyId);
    };
    if (onSource.length === 0) {
      finish(current);
      return;
    }
    try {
      const copied = await captureSelection({
        elements: current,
        selectedIds: new Set(onSource.map((element) => element.id)),
        sources: sourcesRef.current,
        loadImage: loadImageForCanvas,
      });
      if (!isCurrentCommandPage()) return;
      const batch = await prepareClipboardBatch(
        // Grouped selection can reach objects on other layers; only this layer is copied.
        { ...copied, elements: copied.elements.filter((element) => layerIdOf(element) === id) },
        {
          createId: randomId,
          saveImageAsset,
          isCurrent: isCurrentCommandPage,
          offset: { x: 0, y: 0 },
        },
      );
      if (batch === undefined || !isCurrentCommandPage()) return;
      const latest = applyClipboardBatch(
        { elements: canonicalNowRef.current(), sources: sourcesRef.current },
        { ...batch, elements: batch.elements.map((element) => onLayer(element, copyId)) },
      );
      finish(latest.elements, batch.sources);
    } catch (error) {
      if (isCurrentCommandPage())
        reportOperationFailure("duplicate", error, () => void duplicateLayer(id));
    }
  };
  const pageLinks = usePageLinks();
  const fileContext = useRef<Parameters<typeof createCanvasFileCommands>[0]>(null!);
  fileContext.current = () => ({
    pageId,
    pageLinkIndex: pageLinks?.index,
    tagLookup: tagRegistry?.lookup,
    markdownElements: allElements,
    elements: view.display(elementsRef.current),
    sources: sourcesRef.current,
    selectedIds: exportRegionMode === "selection" ? new Set(effectiveSelectedIds) : undefined,
    region:
      exportRegionMode === "visible"
        ? viewportWorldBounds(cameraRef.current, effectiveViewportSize)
        : exportRegionMode === "content" && (scrollPage || discretePages)
          ? derivedContentBounds
          : undefined,
    pageLayout,
    theme: contentTheme,
    markdownFontSize: effectiveMarkdownBoxAppearance.fontSize,
    loadImage: loadImageAsset === undefined ? undefined : loadImageForCanvas,
    position: cursorWorld,
    canImport: isCurrentCommandPage,
    addMarkdown: addMarkdownSource,
    reportFailure: reportOperationFailure,
  });
  const [fileCommands] = useState(() => createCanvasFileCommands(() => fileContext.current()));
  const effectiveToolbarHeight = clampCanvasToolbarHeight(toolbarHeight);
  useImperativeHandle(
    ref,
    () => ({
      captureView: () => ({
        camera: cameraRef.current,
        selectedIds: [...selectedIdsRef.current],
      }),
      confirmLeaveInkRecording: confirmLeave,
      centerElement: (elementId: string, cardId?: string) => {
        // The opening fit runs on the next frame; center after it.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const element = elementsRef.current.find((candidate) => candidate.id === elementId);
            const card =
              element?.kind === "board" && cardId !== undefined
                ? boardLayout(element)
                    .columns.flatMap((column) => column.cards)
                    .find((candidate) => candidate.id === cardId)
                : undefined;
            if (element?.kind !== "board" || card === undefined || cardId === undefined) {
              centerCanvasElement(element);
              return;
            }
            const scale = element.scale ?? 1;
            centerCameraOn({
              x: element.position[0] + (card.x + card.width / 2) * scale,
              y: element.position[1] + (card.y + card.height / 2) * scale,
            });
            setRevealedCard({ boardId: elementId, cardId });
          }),
        );
      },
      exportMarkdownPage: fileCommands.exportMarkdownPage,
      exportPng: fileCommands.exportPng,
      exportPdf: fileCommands.exportPdf,
      exportSvg: fileCommands.exportSvg,
      openMarkdownImport: () => {
        if (!readOnlyRef.current) markdownImportRef.current?.click();
      },
    }),
    [cameraRef, centerCameraOn, centerCanvasElement, confirmLeave, fileCommands],
  );
  useEffect(() => {
    if (revealedCard === undefined) return;
    const timer = window.setTimeout(() => setRevealedCard(undefined), CARD_REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [revealedCard]);
  useEffect(() => {
    const handleWindowPaste = (event: ClipboardEvent) => {
      if (
        event.defaultPrevented ||
        isBehindModalDialog(surfaceRef.current) ||
        isEditableTarget(event.target)
      )
        return;
      clipboardCommands.handlePaste(event);
    };
    window.addEventListener("paste", handleWindowPaste);
    return () => window.removeEventListener("paste", handleWindowPaste);
  }, [clipboardCommands]);

  const deleteSelection = () => {
    if (readOnlyRef.current || editableSelectedIds.size === 0) return;
    const removed = editableSelectedIds;
    const kept = [...effectiveSelectedIds].filter((id) => !removed.has(id));
    removeWithTagCheck(removed, () => {
      onElementsChange(deleteElements(elementsRef.current, removed));
      // Locked objects survive deletion and stay selected.
      setSelectedIds(new Set(kept));
    });
  };

  useEffect(() => {
    // Fixed toolbar menus follow their triggers through toolbar, layout and viewport changes.
    const repositionToolbarMenus = () => {
      for (const details of [
        shapeMenuRef.current,
        shapeOpacityMenuRef.current,
        miscellaneousMenuRef.current,
        editMenuRef.current,
      ]) {
        if (details === null || !details.open) continue;
        positionToolbarMenu(details);
        refreshAnimatedMenuOrigin(details);
      }
    };
    // Toolbar density settles a frame after a resize and can move triggers back, so measure
    // again once layout has settled.
    let settleFrame: number | undefined;
    const repositionAfterResize = () => {
      repositionToolbarMenus();
      if (settleFrame !== undefined) window.cancelAnimationFrame(settleFrame);
      settleFrame = window.requestAnimationFrame(() => {
        settleFrame = window.requestAnimationFrame(() => {
          settleFrame = undefined;
          repositionToolbarMenus();
        });
      });
    };
    window.addEventListener("resize", repositionAfterResize);
    window.addEventListener("scroll", repositionToolbarMenus, true);
    window.visualViewport?.addEventListener("resize", repositionAfterResize);
    return () => {
      if (settleFrame !== undefined) window.cancelAnimationFrame(settleFrame);
      window.removeEventListener("resize", repositionAfterResize);
      window.removeEventListener("scroll", repositionToolbarMenus, true);
      window.visualViewport?.removeEventListener("resize", repositionAfterResize);
    };
  }, []);
  const positionMarkdownStyleMenu = useCallback((details: HTMLDetailsElement) => {
    const summary = details.firstElementChild;
    const menu = [...details.children].find(
      (child): child is HTMLElement =>
        child instanceof HTMLElement && child.dataset.animatedMenu !== undefined,
    );
    if (!(summary instanceof HTMLElement) || menu === undefined) return;

    const summaryBounds = summary.getBoundingClientRect();
    // Layout width ignores the open/close scale transform, which a transition may still hold.
    const menuWidth = menu.offsetWidth || Math.min(46 * 16, window.innerWidth - 24);
    const left = Math.max(8, Math.min(summaryBounds.left, window.innerWidth - menuWidth - 8));
    details.style.setProperty("--markdown-style-editor-left", `${left}px`);
    details.style.setProperty("--markdown-style-editor-top", `${summaryBounds.bottom + 6}px`);
  }, []);
  useEffect(() => {
    const repositionMarkdownStyleMenu = () => {
      const details = markdownStyleMenuRef.current;
      if (details === null || !details.open) return;
      positionMarkdownStyleMenu(details);
      refreshAnimatedMenuOrigin(details);
    };
    window.addEventListener("resize", repositionMarkdownStyleMenu);
    window.addEventListener("scroll", repositionMarkdownStyleMenu, true);
    window.visualViewport?.addEventListener("resize", repositionMarkdownStyleMenu);
    window.visualViewport?.addEventListener("scroll", repositionMarkdownStyleMenu);
    return () => {
      window.removeEventListener("resize", repositionMarkdownStyleMenu);
      window.removeEventListener("scroll", repositionMarkdownStyleMenu, true);
      window.visualViewport?.removeEventListener("resize", repositionMarkdownStyleMenu);
      window.visualViewport?.removeEventListener("scroll", repositionMarkdownStyleMenu);
    };
  }, [positionMarkdownStyleMenu]);
  const handleMarkdownHeightChange = (
    element: Extract<CanvasElement, { kind: "markdown" }>,
    bounds: CanvasBounds,
    height: number,
  ) => {
    if (
      readOnlyRef.current ||
      manualMarkdownHeightRef.current.has(element.id) ||
      height <= element.height + 1
    ) {
      return;
    }
    const current = elementsRef.current;
    if (pageSize === undefined) {
      elementsRef.current = resizeElement(current, element.id, { ...bounds, height });
      emitElements?.(elementsRef.current);
      return;
    }
    const resized = applyGeometryPreviews(
      current,
      [{ kind: "resize", elementId: element.id, bounds: { ...bounds, height } }],
      pageLayout,
    );
    const resizedBlock = resized.find((record) => record.id === element.id);
    if (resizedBlock?.kind === "markdown" && resizedBlock.height > element.height + 0.001) {
      elementsRef.current = resized;
      emitElements?.(resized);
    }
  };
  const openContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    if (presentationOnly || isEditableTarget(event.target)) return;
    // Touch and pen long presses belong to drawing and the radial toolbar.
    const native = event.nativeEvent;
    const pointerType = "pointerType" in native ? String(native.pointerType) : "mouse";
    if (pointerType === "touch" || pointerType === "pen") return;
    const size = effectiveViewportSize;
    let anchor = localPoint(event.clientX, event.clientY);
    // The context menu key reports a point that may lie off the canvas: open at its center then.
    if (anchor.x < 0 || anchor.y < 0 || anchor.x > size.width || anchor.y > size.height) {
      anchor = { x: size.width / 2, y: size.height / 2 };
    }
    const world = viewportToWorld(anchor, cameraRef.current);
    const hit = selectionElementAt(world);
    const markdownHit = hit?.kind === "markdown" ? { markdownId: hit.id } : {};
    if (readOnlyRef.current) {
      // Reading a text box as a document is the only command that changes nothing.
      if (hit?.kind === "markdown")
        setContextMenu({ anchor, world, key: event.timeStamp, elementHit: true, ...markdownHit });
      return;
    }
    const selectable =
      tool === "select" && activeStamp === undefined && diagramPlacement === undefined;
    if (hit !== undefined && selectable && !effectiveSelectedIds.has(hit.id)) {
      setSelectedTextGroupId(undefined);
      setSelectedIds(
        selectCanvasElement(elementsRef.current, effectiveSelectedIds, hit, false, false),
      );
    }
    const diagramHit =
      diagrams &&
      !diagramPlacement &&
      hit &&
      isNativeDiagramMember(hit) &&
      !isLockedElement(hit) &&
      !view.layerOf(hit).locked
        ? hit
        : undefined;
    setContextMenu({
      anchor,
      world,
      key: event.timeStamp,
      elementHit: hit !== undefined,
      selectionHit:
        tool === "select" && hit !== undefined && (selectable || effectiveSelectedIds.has(hit.id)),
      ...markdownHit,
      ...(hit?.kind === "source-tag" && !isLockedElement(hit) ? { sourceTagId: hit.id } : {}),
      ...(diagramHit ? { diagramGroupId: diagramHit.groupId, diagramMemberId: diagramHit.id } : {}),
    });
  };
  const selectedStampElements = selectedElements.filter(isStampElement);
  const recolorableElements = selectedStampElements.filter(
    (element) => editableSelectedIds.has(element.id) && !isNativeDiagramMember(element),
  );
  // Follow the palette currently shown for this selection in the drawing toolbar.
  const selectionPalette =
    combinedStyleSelection || (selectedInk.length === 0 && selectedShapes.length > 0)
      ? shapePaletteForControls
      : selectedInk.length > 0
        ? inkPaletteForControls
        : profileDrawingPalettes.pen;
  const selectionColors = [...new Set(selectionPalette.slots.map((slot) => slot.color))];
  const stampCommand: CanvasContextMenuItem | undefined =
    selectedStampElements.length === 0 || stamps === undefined
      ? undefined
      : {
          id: "create-stamp",
          label: "Create temporary stamp",
          title: "Save the selected drawings and shapes for this browser session",
          icon: <StampIcon />,
          select: () => {
            const stamp = captureCanvasStamp(
              view.display(elementsRef.current),
              effectiveSelectedIds,
              randomId(),
            );
            if (stamp !== undefined) stamps.capture(stamp);
          },
        };
  const colorCommand: CanvasContextMenuItem | undefined =
    recolorableElements.length === 0
      ? undefined
      : {
          id: "change-color",
          label: "Change color",
          title: "Change selected ink and shape outlines",
          icon: (
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <path d="m4 16 12-12 4 4L8 20H4zM12 8l4 4" />
            </svg>
          ),
          color: {
            colors: selectionColors,
            apply: (color) =>
              onElementsChange(
                elementsRef.current.map((element) => {
                  if (!editableSelectedIds.has(element.id)) return element;
                  if (element.kind === "ink")
                    return { ...element, style: { ...element.style, color } };
                  if (element.kind === "shape" && !isNativeDiagramMember(element))
                    return { ...element, style: { ...element.style, strokeColor: color } };
                  return element;
                }),
                false,
              ),
          },
        };
  const contextMenuItems = (world: Point): readonly CanvasContextMenuItem[] => [
    {
      id: "markdown",
      label: "Markdown text box",
      title: "Add a Markdown text box here",
      icon: <TextToolIcon />,
      select: () => addMarkdownAt(world),
    },
    {
      id: "table",
      label: "Table",
      title: "Add a table here with the current table settings",
      icon: <TableToolIcon />,
      select: () => insertTableAt(world),
    },
    {
      id: "board",
      label: "Board",
      title: "Add a Kanban board here",
      icon: <BoardToolIcon />,
      select: () => insertBoard(world),
    },
    ...(tagServices?.createSourceTag === undefined
      ? []
      : [
          {
            id: "source-tag",
            label: "Source tag…",
            title: "Add a source tag here that references can jump to",
            icon: <SourceTagIcon />,
            select: () => requestTagInsert("source-tag", world),
          },
        ]),
    ...(tagServices?.createReference === undefined
      ? []
      : [
          {
            id: "tag-reference",
            label: "Reference tag…",
            title: "Add a reference here that jumps to a source tag",
            icon: <TagReferenceIcon />,
            select: () => requestTagInsert("tag-reference", world),
          },
        ]),
    ...(templates === undefined
      ? []
      : [
          {
            id: "template",
            label: "Template…",
            title: "Insert a saved template here",
            icon: <TemplateIcon />,
            select: () => requestTemplateInsert(world),
          },
        ]),
  ];
  const diagramServices = diagrams && {
    ...diagrams,
    hasNativeDiagramSelection,
    ...(selectedDiagram ? { selectedDiagram, detach: detachDiagramSelection } : {}),
    ...(diagrams.mutateCanvas
      ? { stageInsert: stageDiagram, placementActive: diagramPlacement !== undefined }
      : {}),
    ...(diagrams.openReservation ? { openReservation: openCanvasDiagramReservation } : {}),
  };
  function openDiagram(target: DiagramEditTarget | undefined, trigger: () => HTMLElement | null) {
    if (!diagrams || diagramPlacement || (readOnly && !diagrams.allowOfflineDrafts)) return;
    setDiagramSession({ scope: diagrams.scope, target, trigger, open: true });
  }
  const documentBlocks: readonly MarkdownDocumentBlock[] =
    documentView === undefined
      ? []
      : (documentView.textGroupId === undefined
          ? elements.filter((element) => element.id === documentView.elementId)
          : textBoxGroupBlocks(elements, documentView.textGroupId)
        ).flatMap((element) => {
          if (element.kind !== "markdown") return [];
          const colorStyle = effectiveMarkdownColorStyles.styles.find(
            (style) => style.id === element.markdownStyleId,
          );
          return [
            {
              id: element.id,
              source: markdownSources[element.id] ?? "",
              locked: isLockedElement(element),
              ...(colorStyle === undefined ? {} : { colorStyle }),
            },
          ];
        });
  function openDocumentView(elementId: string) {
    const element = elementsRef.current.find((candidate) => candidate.id === elementId);
    if (element?.kind !== "markdown") return;
    setEditingMarkdownId(undefined);
    documentEditsRef.current.clear();
    setDocumentView({
      elementId,
      textGroupId: element.textGroupId,
      panes: { read: true, edit: false },
      open: true,
    });
  }
  /** Commits boxes edited in the document. An emptied box is removed only once it closes. */
  const commitDocumentEdits = (closing: boolean) => {
    for (const id of [...documentEditsRef.current]) {
      const source = sourcesRef.current[id] ?? "";
      if (!closing && source.trim().length === 0) continue;
      documentEditsRef.current.delete(id);
      commitMarkdown(id, source);
    }
  };
  const closeDocumentView = () => {
    commitDocumentEdits(true);
    // Reported now, not after rendering, so a followed page link is not blocked by editing.
    onMarkdownEditingChange?.(false);
    setDocumentView((current) => current && { ...current, open: false });
  };
  const documentMissing = documentView?.open === true && documentBlocks.length === 0;
  useEffect(() => {
    // The text boxes were deleted elsewhere while the document was open.
    if (documentMissing) setDocumentView((current) => current && { ...current, open: false });
  }, [documentMissing]);
  const diagramMenuItems: readonly CanvasContextMenuItem[] = contextMenu?.diagramGroupId
    ? [
        {
          id: "edit-diagram",
          label: "Edit diagram…",
          title: "Open this diagram in the diagram editor",
          icon: (
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <rect x="2" y="3" width="8" height="6" rx="1" />
              <rect x="14" y="15" width="8" height="6" rx="1" />
              <path d="M6 9v9h8" />
            </svg>
          ),
          select: () => {
            try {
              const diagram = reconstructNativeDiagram(
                elementsRef.current.filter(
                  (record) => record.groupId === contextMenu.diagramGroupId,
                ),
              );
              if (
                diagram.locked ||
                diagram.members.some(
                  (member) => view.layerOf(member).locked || !view.layerOf(member).visible,
                )
              )
                return;
              setSelectedTextGroupId(undefined);
              setSelectedIds(new Set(diagram.members.map(({ id }) => id)));
              setTool("select");
              openDiagram(
                {
                  id: contextMenu.diagramGroupId!,
                  revision: diagram.revision,
                  document: diagram.document,
                },
                () =>
                  surfaceRef.current?.querySelector<HTMLElement>(
                    `[data-canvas-element-id="${CSS.escape(contextMenu.diagramMemberId!)}"]`,
                  ) ?? surfaceRef.current,
              );
            } catch {
              // A diagram may have changed or disappeared while the context menu was open.
            }
          },
        },
      ]
    : [];
  const elementMenuItems: readonly CanvasContextMenuItem[] = [
    ...(contextMenu?.markdownId === undefined
      ? []
      : [
          {
            id: "document-view",
            label: "Document view",
            title: "Read or edit this text in a large window",
            icon: (
              <ToolIcon>
                <path d="M6 3h9l4 4v14H6zM15 3v4h4M9 11h7M9 14.5h7M9 18h4" />
              </ToolIcon>
            ),
            select: () => openDocumentView(contextMenu.markdownId!),
          },
        ]),
    ...(contextMenu?.sourceTagId === undefined || tagServices?.editSourceTag === undefined
      ? []
      : [
          {
            id: "edit-source-tag",
            label: "Edit source tag…",
            title: "Change this source tag's ID or header",
            icon: <SourceTagIcon />,
            select: () => requestSourceTagEdit(contextMenu.sourceTagId!),
          },
        ]),
    ...diagramMenuItems,
    ...(contextMenu?.selectionHit
      ? [stampCommand, colorCommand].filter((item) => item !== undefined)
      : []),
  ];
  const shownMenuItems =
    contextMenu === undefined
      ? []
      : contextMenu.elementHit
        ? elementMenuItems
        : contextMenuItems(contextMenu.world);
  // An element without commands of its own shows no menu.
  const contextMenuShown = shownMenuItems.length > 0;
  const contextMenuEmpty = contextMenu !== undefined && !contextMenuShown;
  useLayoutEffect(() => {
    if (contextMenuEmpty) setContextMenu(undefined);
  }, [contextMenuEmpty]);
  const stampPointer =
    pendingStampTapRef.current !== undefined && stampTouchPoint !== undefined
      ? stampTouchPoint
      : cursorVisible
        ? cursorViewport
        : undefined;
  const stampPreviewWorld =
    stampPointer === undefined ? undefined : viewportToWorld(stampPointer, camera);
  const stampPreviewHit =
    activeStamp !== undefined && stampPreviewWorld !== undefined && effectiveSelectedIds.size > 0
      ? selectionElementAt(stampPreviewWorld)
      : undefined;
  const showStampPreview =
    activeStamp !== undefined &&
    stampPreviewWorld !== undefined &&
    !readOnly &&
    !isPanning &&
    !spaceHeldRef.current &&
    radialMenu === undefined &&
    !contextMenuShown &&
    activeLayer.visible &&
    !activeLayer.locked &&
    elementDragRef.current === undefined &&
    resizeDragRef.current === undefined &&
    shapeEditDragRef.current === undefined &&
    (stampPreviewHit === undefined || !effectiveSelectedIds.has(stampPreviewHit.id));
  const contextMenuOverlay = contextMenu !== undefined && contextMenuShown && (
    <CanvasContextMenu
      key={contextMenu.key}
      menu={contextMenu}
      surfaceSize={effectiveViewportSize}
      zIndex={laserZIndex + 3}
      label={
        contextMenu.diagramGroupId
          ? "Diagram commands"
          : contextMenu.markdownId
            ? "Text box commands"
            : contextMenu.sourceTagId
              ? "Source tag commands"
              : contextMenu.elementHit
                ? "Selected canvas elements"
                : "Add to canvas"
      }
      items={shownMenuItems}
      onClosed={() =>
        setContextMenu((current) => (current?.key === contextMenu.key ? undefined : current))
      }
      onDismissWithKeyboard={() => surfaceRef.current?.focus({ preventScroll: true })}
    />
  );
  const radialMenuOverlay = (
    <CanvasRadialToolbar
      radialMenu={radialMenu}
      overlayZIndex={laserZIndex + 2}
      readOnly={readOnly}
      tool={tool === "picture-in-picture" ? previousDrawingToolRef.current : tool}
      radialPalette={radialPalette}
      radialActiveIndex={radialActiveIndex}
      radialSectorGlow={radialSectorGlow}
      onSectorGlowChange={setRadialSectorGlow}
      onToolChange={setTool}
      onColorChange={selectRadialPaletteSlot}
      onClose={closeRadialMenu}
    />
  );
  const inspectedBoard =
    cardSelection?.pageId === pageId
      ? displayElements.find((element) => element.id === cardSelection?.boardId)
      : undefined;
  const inspectedCard =
    inspectedBoard?.kind === "board" && cardSelection !== undefined
      ? inspectedBoard.cards[cardSelection.cardId]
      : undefined;

  const controlSide = canvasControlSide(preferences.leftHandedMode);
  const minimapOpen = fullscreen && preferences.minimapEnabled === true;
  const layerPickerShown = !presentationOnly && !layersOpen && layers.length > 1;
  const frame = (
    <div
      className="spatial-canvas-frame"
      data-control-side={controlSide}
      data-minimap={(!presentationOnly && minimapOpen) || undefined}
      data-touch-release={palmRejectionActive || undefined}
      data-layer-picker={layerPickerShown || undefined}
    >
      <input
        ref={markdownImportRef}
        className="visually-hidden"
        type="file"
        accept=".md,text/markdown,text/plain"
        onChange={handleMarkdownImport}
      />
      {!presentationOnly && (
        <CanvasToolbar
          fullscreen={fullscreen}
          diagrams={diagramServices}
          onOpenDiagram={openDiagram}
          readOnly={readOnly}
          allowLaserPointer={allowLaserPointer}
          toolbarHeight={effectiveToolbarHeight}
          tool={tool}
          preferences={preferences}
          selectedInk={selectedInk}
          selectedShapes={selectedShapes}
          activeShapeStyle={activeShapeStyle}
          inkPaletteKind={inkPaletteKind}
          inkPaletteForControls={inkPaletteForControls}
          shapePaletteForControls={shapePaletteForControls}
          combinedStyleSelection={combinedStyleSelection}
          paletteFloating={floatingPaletteLayout.floating}
          shapeStyleForControls={shapeStyleForControls}
          shapeStrokeWidthForControls={shapeStrokeWidthForControls}
          inkWidthMin={inkWidthMin}
          inkWidthMax={inkWidthMax}
          inkWidthStep={inkWidthStep}
          inkWidthForControls={inkWidthForControls}
          inkDimensionLabel={inkDimensionLabel}
          inkDimensionAriaLabel={inkDimensionAriaLabel}
          eraserWidthForControls={effectiveEraserWidth}
          spaceRemove={spaceRemove}
          onSetSpaceRemove={setSpaceRemove}
          hasGroupedSelection={hasGroupedSelection}
          editableSelectedCount={editableSelectedIds.size}
          layersOpen={layersOpen}
          stampsOpen={stamps?.open === true}
          onStamps={
            stamps === undefined
              ? undefined
              : () => {
                  if (stamps.open) setActiveStampId(undefined);
                  stamps.setOpen(!stamps.open);
                }
          }
          layersToggleDisabled={layersOpen && recording.layerId !== undefined}
          onInsertBoard={() => insertBoard()}
          onInsertTemplate={templates === undefined ? undefined : () => requestTemplateInsert()}
          onSaveSelectionAsTemplate={templates === undefined ? undefined : saveSelectionAsTemplate}
          onLayers={layersOpen ? closeLayers : showLayers}
          canUnlock={selectedElements.some(
            (element) => !view.layerOf(element).locked && isLockedElement(element),
          )}
          lockedSelectedCount={lockedSelectedCount}
          markdownColorStyles={effectiveMarkdownColorStyles}
          markdownSearchControlled={controlledMarkdownSearchQuery !== undefined}
          markdownSearchInputRef={markdownSearchInputRef}
          markdownSearchQuery={markdownSearchQuery}
          markdownSearchMatchCount={markdownSearch.matches.length}
          markdownSearchActiveIndex={activeMarkdownSearchIndex}
          history={{
            canUndo: canvasHistory.canUndo(pageId),
            canRedo: canvasHistory.canRedo(pageId),
          }}
          hasClipboard={canvasSession.clipboard !== undefined}
          selectedCount={effectiveSelectedIds.size}
          shapeMenuRef={shapeMenuRef}
          shapeOpacityMenuRef={shapeOpacityMenuRef}
          miscellaneousMenuRef={miscellaneousMenuRef}
          editMenuRef={editMenuRef}
          markdownStyleMenuRef={markdownStyleMenuRef}
          paletteEditorMenuRefs={paletteEditorMenuRefs}
          onToolChange={setTool}
          onMarkdownColorStylesChange={updateMarkdownColorStyles}
          onDeleteMarkdownStyle={deleteMarkdownStyle}
          onMarkdownSearchQueryChange={(query) => {
            setMarkdownSearchQuery(query);
            setActiveMarkdownSearchIndex(0);
          }}
          onMoveMarkdownSearch={moveMarkdownSearch}
          onUpdatePreferences={updatePreferences}
          onSelectPaletteSlot={selectPaletteSlot}
          onAddPaletteColor={(kind) => addPaletteColor(kind)}
          onDeletePaletteColor={deletePaletteColor}
          onTogglePaletteFloating={() =>
            updateFloatingPaletteLayout({
              ...floatingPaletteLayout,
              floating: !floatingPaletteLayout.floating,
            })
          }
          onSetShapePreference={setShapePreference}
          onUpdatePaletteSlot={updatePaletteSlot}
          onClosePaletteEditorMenu={closePaletteEditorMenu}
          onPositionPaletteEditor={positionPaletteEditor}
          onPositionShapeMenu={positionToolbarMenu}
          onPositionMiscellaneousMenu={positionToolbarMenu}
          onPositionMarkdownStyleMenu={positionMarkdownStyleMenu}
          onSendToBack={() => updateStackingOrder(sendToBack)}
          onSendBackward={() => updateStackingOrder(sendBackward)}
          onBringForward={() => updateStackingOrder(bringForward)}
          onBringToFront={() => updateStackingOrder(bringToFront)}
          onGroupSelection={groupSelection}
          onUngroupSelection={ungroupSelection}
          onLockSelection={() => setSelectionLocked(true)}
          onUnlockSelection={() => setSelectionLocked(false)}
          onCopySelection={clipboardCommands.copySelection}
          onPasteSelection={clipboardCommands.pasteSelection}
          onDeleteSelection={deleteSelection}
          onTravelHistory={travelHistory}
          onFullscreenChange={(next) => onFullscreenChange?.(next)}
        />
      )}
      <div
        className="canvas-viewport"
        data-stamps-open={!presentationOnly && !readOnly && stamps?.open ? "true" : undefined}
      >
        <div
          ref={surfaceRef}
          className={`spatial-canvas ${activeStamp !== undefined ? "is-stamping" : ""} ${pageSize === undefined ? `page-background-${pageBackground}` : "has-page-boundary"} ${fullscreen ? "is-fullscreen" : ""} ${isPanning ? "is-panning" : ""} ${radialMenu !== undefined ? "is-radial-menu-open" : ""} ${palmRejectionActive ? "is-palm-rejection" : ""} ${palmRejectionActive && touchOverrideHeld ? "is-touch-unlocked" : ""} ${readOnly ? `read-only ${tool === "laser" ? "tool-laser" : "tool-pan"}` : `tool-${tool}`}`}
          style={{
            backgroundPosition:
              pageBackground === "ruled" ? `0 ${camera.y}px` : `${camera.x}px ${camera.y}px`,
            ...(backgroundSize === undefined ? {} : { backgroundSize }),
          }}
          tabIndex={presentationOnly ? -1 : 0}
          aria-label={
            presentationOnly
              ? "Picture-in-picture canvas view"
              : readOnly
                ? pageSize === undefined
                  ? "Read-only page canvas"
                  : "Read-only bounded page canvas"
                : pageSize === undefined
                  ? "Infinite page canvas"
                  : "Bounded page canvas"
          }
          onKeyDown={(event) => {
            if (readOnlyRef.current || isEditableTarget(event.target)) return;
            const shortcut = shortcutCommandFor(event);
            if (shortcut === "edit.undo" || shortcut === "edit.redo") {
              event.preventDefault();
              travelHistory(shortcut === "edit.redo");
              return;
            }
            if (shortcut === "edit.selectAll") {
              event.preventDefault();
              setSelectedIds(new Set(elementsRef.current.map((element) => element.id)));
              return;
            }
            const selectedId =
              effectiveSelectedIds.size === 1 ? [...effectiveSelectedIds][0] : undefined;
            const selected = elementsRef.current.find((element) => element.id === selectedId);
            if (
              shortcut === "edit.editText" &&
              selected?.kind === "markdown" &&
              !isLockedElement(selected)
            ) {
              event.preventDefault();
              setEditingMarkdownId(selected.id);
            } else if (shortcut === "edit.delete" && effectiveSelectedIds.size > 0) {
              event.preventDefault();
              deleteSelection();
            } else if (shortcut === "edit.duplicate") {
              event.preventDefault();
              clipboardCommands.duplicateSelection();
            }
          }}
          onCopy={(event) => {
            if (isEditableTarget(event.target) || effectiveSelectedIds.size === 0) return;
            event.preventDefault();
            clipboardCommands.copyToSystemClipboard();
          }}
          onCut={(event) => {
            if (
              readOnlyRef.current ||
              isEditableTarget(event.target) ||
              effectiveSelectedIds.size === 0
            )
              return;
            event.preventDefault();
            void clipboardCommands.cutToSystemClipboard();
          }}
          onPaste={(event) => {
            if (!isEditableTarget(event.target)) clipboardCommands.handlePaste(event.nativeEvent);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            openContextMenu(event);
          }}
          onDragStart={(event) => {
            if (!isEditableTarget(event.target)) event.preventDefault();
          }}
          onGotPointerCapture={(event) => markCanvasGesture(event, true)}
          onLostPointerCapture={(event) => {
            markCanvasGesture(event, false);
            handlePointerCancel(event);
          }}
          onPointerCancel={(event) => {
            markCanvasGesture(event, false);
            handlePointerCancel(event);
          }}
          onPointerDownCapture={handleBlockedTouchCapture}
          onPointerDown={handlePointerDown}
          onPointerEnter={(event) => {
            updateCursor(localPoint(event.clientX, event.clientY), event.pointerType);
          }}
          onPointerLeave={() => {
            setCursorVisible(false);
            setHoveredId(undefined);
          }}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => {
            // A completed gesture no longer needs to hold the layout, even if the browser
            // dispatches lostpointercapture later.
            markCanvasGesture(event, false);
            handlePointerUp(event);
          }}
          onClick={handleMarkdownFragmentClick}
          onWheel={(event) => {
            if (isWheelEditorTarget(event.target)) return;
            const textBox =
              event.target instanceof Element ? event.target.closest(".markdown-block") : null;
            if (
              !spaceHeldRef.current &&
              textBox !== null &&
              (textBox.scrollHeight > textBox.clientHeight ||
                textBox.scrollWidth > textBox.clientWidth)
            )
              return;
            event.preventDefault();
            if (spaceHeldRef.current) {
              const horizontalWheelDelta = event.shiftKey
                ? event.deltaX || event.deltaY
                : event.deltaX;
              const deltaX =
                horizontalWheelDelta *
                (event.deltaMode === 1
                  ? 16
                  : event.deltaMode === 2
                    ? event.currentTarget.clientWidth
                    : 1);
              const deltaY =
                (event.shiftKey ? 0 : event.deltaY) *
                (event.deltaMode === 1
                  ? 16
                  : event.deltaMode === 2
                    ? event.currentTarget.clientHeight
                    : 1);
              setCamera((value) => panCamera(value, { x: -deltaX, y: -deltaY }));
              return;
            }
            const point = localPoint(event.clientX, event.clientY);
            setCamera((value) =>
              zoomCameraAt(value, point, value.zoom * Math.exp(-event.deltaY * 0.0015)),
            );
            updateCursor(point);
          }}
        >
          <div className="canvas-interaction-plane" aria-hidden="true" />
          {pageSize === undefined ? (
            <div className="canvas-origin" style={{ transform }} aria-hidden="true" />
          ) : discretePages && pageLayout !== undefined ? (
            stackPageIndexes(pageLayout, camera, viewportSize.height).map((index) => (
              <div
                key={pageSlots?.[index] ?? index}
                className={`canvas-page-boundary page-background-${pageBackground}`}
                data-page-index={index}
                style={{
                  transform: `translate(${camera.x}px, ${camera.y + pageRectangle(pageLayout, index).y * camera.zoom}px)`,
                  width: pageSize.width * camera.zoom,
                  height: pageSize.height * camera.zoom,
                  backgroundSize,
                }}
                aria-hidden="true"
              />
            ))
          ) : (
            <div
              className={`canvas-page-boundary page-background-${pageBackground}`}
              style={{
                transform: `translate(${camera.x}px, ${camera.y}px)`,
                width: pageSize.width * camera.zoom,
                height:
                  (scrollPage
                    ? scrollPageHeight(
                        pageSize,
                        scrollContentBottom,
                        viewportSize.height / camera.zoom,
                      )
                    : pageSize.height) * camera.zoom,
                backgroundSize,
              }}
              aria-hidden="true"
            />
          )}
          {paper?.render({ camera, viewport: viewportSize })}
          {activePictureInPicture !== undefined && (
            <svg
              className="canvas-picture-in-picture-preview"
              style={{ transform, transformOrigin: "0 0" }}
              aria-hidden="true"
            >
              <rect
                {...normalizedBounds(activePictureInPicture.start, activePictureInPicture.end)}
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          )}
          <ContentTheme theme={paper?.theme}>
            <CanvasElementLayer
              pageId={pageId}
              arrivingTagId={arrivingTag?.id}
              onFollowTag={tagServices === undefined ? undefined : followTag}
              transform={transform}
              inkPlayback={inkPlayback}
              visibleTextBoxGroups={visibleTextBoxGroups}
              visibleElements={visibleElements}
              visibleSelectedElements={visibleSelectedElements}
              selectedElements={selectedElements}
              displayElements={displayElements}
              effectiveSelectedIds={effectiveSelectedIds}
              selectedTextGroupId={selectedTextGroupId}
              cursorVisible={cursorVisible}
              cursorWorld={cursorWorld}
              textGroupDropTargetId={textGroupDropTargetId}
              selectionZIndex={selectionZIndex}
              diagramResize={diagramResize}
              onScaleDiagramByKeyboard={scaleDiagramByKeyboard}
              readOnly={readOnly}
              dimmedElementIds={dimmedElementIds}
              layerOpacity={layerOpacity}
              tool={tool === "picture-in-picture" ? previousDrawingToolRef.current : tool}
              hoveredId={hoveredId}
              effectiveEditingMarkdownId={effectiveEditingMarkdownId}
              markdownSearchBlocks={markdownSearchBlocks}
              activeMarkdownSearchElementId={activeMarkdownSearchElementId}
              activeMarkdownSearchMatch={activeMarkdownSearchMatch}
              markdownSearchQuery={markdownSearchQuery}
              effectiveMarkdownBoxAppearance={effectiveMarkdownBoxAppearance}
              effectiveMarkdownColorStyles={effectiveMarkdownColorStyles}
              theme={contentTheme}
              markdownSources={markdownSources}
              surfaceRef={surfaceRef}
              editorOverlayRef={editorOverlayRef}
              elementsRef={elementsRef}
              cameraRef={cameraRef}
              gestureHistoryRef={gestureHistoryRef}
              resizeDragRef={resizeDragRef}
              shapeEditDragRef={shapeEditDragRef}
              elementDragRef={elementDragRef}
              localPoint={localPoint}
              setSelectedTextGroupId={setSelectedTextGroupId}
              setSelectedIds={setSelectedIds}
              setHoveredId={setHoveredId}
              setEditingMarkdownId={setEditingMarkdownId}
              sourcesRef={sourcesRef}
              onMarkdownSourceChange={onMarkdownSourceChange}
              commitMarkdown={commitMarkdown}
              removeMarkdown={removeMarkdown}
              beginMarkdownEditing={beginMarkdownEditing}
              createTextGroup={createTextGroup}
              addTextGroupBlock={addTextGroupBlock}
              detachTextGroupBlock={detachTextGroupBlock}
              changeMarkdownStyle={changeMarkdownStyle}
              updateBoard={updateBoard}
              updateLabel={(id, previous, source) => {
                const current = elementsRef.current.find((record) => record.id === id);
                if (
                  current?.kind !== "shape" ||
                  current.geometry.kind !== "label" ||
                  current.geometry.text.source !== previous ||
                  previous === source
                )
                  return;
                const geometry = {
                  ...current.geometry,
                  text: { ...current.geometry.text, source },
                };
                if (!isShapeGeometry(geometry)) return;
                gestureHistoryRef.current = undefined;
                onElementsChange(
                  elementsRef.current.map((record) =>
                    record.id === id ? { ...current, geometry } : record,
                  ),
                );
              }}
              boardCanvas={boardCanvas}
              onMarkdownHeightChange={handleMarkdownHeightChange}
              {...(loadImageAsset === undefined ? {} : { loadImageForCanvas })}
              activeInkPreviewRef={activeInkPreviewRef}
              activeInkPreviewSvgRef={activeInkPreviewSvgRef}
              activeInkPreviewPathRef={activeInkPreviewPathRef}
              activeShape={activeShape}
              {...(activeShapeGuide === undefined ? {} : { activeShapeGuide })}
              activePath={activePath}
              activeSpace={activeSpace}
              visibleWorldBounds={visibleWorldBounds}
              cameraZoom={camera.zoom}
              remoteLaserPointers={remoteLaserPointers}
              localLaserPointers={localLaserPointers}
              laserPointerDecaySeconds={laserPointerDecaySeconds}
              laserZIndex={laserZIndex}
            >
              {children}
              {diagramPlacement !== undefined &&
                !diagramPlacing &&
                (diagramKeyboardPoint ?? stampPreviewWorld) !== undefined && (
                  <CanvasStampPlacementPreview
                    stamp={diagramPlacement}
                    point={(diagramKeyboardPoint ?? stampPreviewWorld)!}
                    pageLayout={pageLayout}
                    zIndex={selectionZIndex}
                    cameraZoom={camera.zoom}
                  />
                )}
              {showStampPreview && activeStamp !== undefined && stampPreviewWorld !== undefined && (
                <CanvasStampPlacementPreview
                  stamp={activeStamp}
                  point={stampPreviewWorld}
                  pageLayout={pageLayout}
                  zIndex={selectionZIndex}
                  cameraZoom={camera.zoom}
                />
              )}
            </CanvasElementLayer>
          </ContentTheme>
          {discretePages && pageLayout !== undefined && !readOnly && !presentationOnly && (
            <DiscretePageControls
              layout={pageLayout}
              elements={allElements}
              slots={pageSlots}
              paper={paper}
              camera={camera}
              viewportHeight={viewportSize.height}
              zIndex={laserZIndex}
              onInsert={(index) => commitPageStack(index, false)}
              onRemove={(index) => commitPageStack(index, true)}
              onDelete={requestPaperSheetDeletion}
              onMove={movePaperSheet}
              {...(onDuplicatePaperSheet === undefined
                ? {}
                : { onDuplicate: (index) => void duplicatePaperSheet(index) })}
            />
          )}
          {activePath?.kind === "eraser" && (
            <svg
              className="canvas-path-preview canvas-eraser-trace kind-eraser"
              style={{ transform, transformOrigin: "0 0", zIndex: laserZIndex + 1 }}
              aria-hidden="true"
            >
              <path
                d={canvasPointsToSvgPath(activePath.points, false)}
                fill="none"
                stroke="var(--app-accent)"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={effectiveEraserWidth}
              />
            </svg>
          )}
          {(tool === "pen" || tool === "highlighter" || tool === "eraser" || tool === "laser") && (
            <CanvasInkToolCursor
              position={cursorViewport}
              style={activeInkStyle}
              tool={tool}
              visible={cursorVisible}
              zoom={camera.zoom}
              zIndex={laserZIndex + 1}
              eraserWidth={effectiveEraserWidth}
            />
          )}
          {palmRejectionActive && (
            <button
              className={
                touchOverrideHeld ? "canvas-touch-override is-held" : "canvas-touch-override"
              }
              type="button"
              aria-label="Hold to enable canvas touch interactions"
              aria-pressed={touchOverrideHeld}
              title="Hold to enable canvas touch interactions for panning or zooming"
              onPointerCancel={handleTouchOverridePointerEnd}
              onPointerDown={handleTouchOverridePointerDown}
              onPointerMove={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onPointerUp={handleTouchOverridePointerEnd}
              onLostPointerCapture={handleTouchOverridePointerEnd}
              onKeyDown={handleTouchOverrideKeyDown}
              onKeyUp={handleTouchOverrideKeyUp}
              onBlur={() => {
                if (touchOverridePointerIdRef.current === undefined) releaseTouchOverride();
              }}
              onMouseDown={preventTouchOverrideSelection}
              onTouchStart={handleTouchOverrideTouchStart}
              onTouchMove={preventTouchOverrideSelection}
              onTouchEnd={handleTouchOverrideTouchEnd}
              onContextMenu={preventTouchOverrideSelection}
              onDragStart={preventTouchOverrideSelection}
              onSelect={preventTouchOverrideSelection}
              draggable={false}
            />
          )}
          {radialMenuOverlay}
          {contextMenuOverlay}
          <TagBackPill back={tagServices?.back} zIndex={laserZIndex + 1} />
          {undoRipples.map((ripple) => (
            <span
              key={ripple.id}
              className="canvas-undo-ripple"
              aria-hidden="true"
              style={{ left: ripple.point.x, top: ripple.point.y, zIndex: laserZIndex + 1 }}
              onAnimationEnd={() =>
                setUndoRipples((current) => current.filter((entry) => entry.id !== ripple.id))
              }
            />
          ))}
        </div>
        <div
          ref={editorOverlayRef}
          className={`canvas-screen-overlay ${fullscreen ? "is-fullscreen" : ""}`}
        >
          {!presentationOnly && (
            <LayersPanel
              open={layersOpen}
              controlSide={controlSide}
              controlStack={{ minimap: minimapOpen, touchRelease: palmRejectionActive }}
              layers={layers}
              active={activeLayer.id}
              readOnly={readOnly}
              elements={allElements}
              selected={selectedElements}
              editableIds={editableSelectedIds}
              dropTarget={layerDropTarget}
              onActivate={activate}
              onSelect={selectReplayLayer}
              onClose={closeLayers}
              onChange={commitLayers}
              onDuplicate={(id) => void duplicateLayer(id)}
              onMove={(id) => moveToLayer(editableSelectedIds, id)}
              replay={{
                ready: canStartInkRecording,
                recording: recording.layerId !== undefined,
                playing: inkPlayback !== undefined,
                canPlay: (id) =>
                  (activeLayer.inkReplayTakes?.[id]?.steps ?? []).some(({ elementId }) =>
                    replayableIds.has(elementId),
                  ),
                start: startInkRecording,
                stop: stopInkRecording,
                play: playInkTake,
                stopPlayback: stopInkPlayback,
              }}
            />
          )}
          {layerPickerShown && (
            <ActiveLayerPicker
              layers={layers}
              active={activeLayer}
              onActivate={selectReplayLayer}
              onShowPanel={showLayers}
            />
          )}
          {(notice || diagramPlacement) && (
            <div className="layer-notice" role="status">
              {notice ??
                (diagramPlacing
                  ? "Placing diagram…"
                  : "Click or press Enter to place the diagram. Escape cancels.")}
            </div>
          )}
          {!presentationOnly && (
            <CanvasFloatingPalette
              open={
                fullscreen &&
                floatingPaletteLayout.floating &&
                !readOnly &&
                floatingPaletteKind !== undefined
              }
              kind={floatingPaletteKind ?? inkPaletteKind}
              palette={profileDrawingPalettes[floatingPaletteKind ?? inkPaletteKind]}
              width={
                floatingPaletteKind === "shape" ? shapeStrokeWidthForControls : inkWidthForControls
              }
              widthMin={floatingPaletteKind === "shape" ? INK_WIDTH_MIN : inkWidthMin}
              widthMax={floatingPaletteKind === "shape" ? INK_WIDTH_MAX : inkWidthMax}
              widthStep={floatingPaletteKind === "shape" ? 1 : inkWidthStep}
              layout={floatingPaletteLayout}
              onLayoutChange={updateFloatingPaletteLayout}
              onSelect={(index, anchor) => {
                if (floatingPaletteKind !== undefined) {
                  selectPaletteSlot(floatingPaletteKind, index, true, anchor);
                }
              }}
              onAdd={(anchor) => {
                if (floatingPaletteKind !== undefined) addPaletteColor(floatingPaletteKind, anchor);
              }}
              onWidthChange={(width, group) => {
                if (floatingPaletteKind === undefined) return;
                updatePaletteSlot(
                  floatingPaletteKind,
                  profileDrawingPalettes[floatingPaletteKind].selectedIndex,
                  { width },
                  group,
                );
              }}
              onDock={() =>
                updateFloatingPaletteLayout({ ...floatingPaletteLayout, floating: false })
              }
              onReturnFocus={() => surfaceRef.current?.focus({ preventScroll: true })}
            />
          )}
          {!presentationOnly && (
            <TableSettingsPanel
              open={!readOnly && (tool === "table" || selectedTables.length > 0)}
              heading={
                selectedTables.length === 0
                  ? "New table"
                  : selectedTables.length === 1
                    ? "Selected table"
                    : `${selectedTables.length} selected tables`
              }
              settings={tableSettingsForControls}
              colors={penPaletteColors}
              onChange={setTablePreference}
              onReturnFocus={() => surfaceRef.current?.focus({ preventScroll: true })}
            />
          )}
          {!presentationOnly && (
            <div className="canvas-status">
              <span aria-label="Cursor world coordinates">
                ({Math.round(cursorWorld.x)}, {Math.round(cursorWorld.y)})
              </span>
              <span aria-hidden="true"> | </span>
              <output aria-label="Zoom level">{Math.round(camera.zoom * 100)}%</output>
            </div>
          )}
          {!presentationOnly && (
            <CanvasMinimap
              open={minimapOpen}
              elements={displayElements}
              camera={camera}
              viewportSize={viewportSize}
              pageBounds={scrollPage || discretePages ? derivedContentBounds : undefined}
              onCenter={centerCameraOn}
            />
          )}
        </div>
        {!presentationOnly &&
          inspectedBoard?.kind === "board" &&
          inspectedCard !== undefined &&
          cardSelection !== undefined && (
            <KanbanCardDetails
              key={`${inspectedBoard.id}/${cardSelection.cardId}`}
              board={inspectedBoard}
              cardId={cardSelection.cardId}
              card={inspectedCard}
              editable={!readOnly && !isLockedElement(inspectedBoard) && tool === "select"}
              notes={markdownSources[cardSelection.cardId] ?? ""}
              today={localIsoDate()}
              createId={randomId}
              onUpdate={(update) => updateBoard(inspectedBoard.id, update)}
              onNotesChange={(source) => {
                if (!readOnly && !isLockedElement(inspectedBoard) && tool === "select") {
                  onMarkdownSourceChange?.(cardSelection.cardId, source);
                }
              }}
              onClose={() => {
                setCardSelection(undefined);
                const target = cardSelection.trigger.isConnected
                  ? cardSelection.trigger
                  : surfaceRef.current;
                target?.focus({ preventScroll: true });
              }}
            />
          )}
        {!presentationOnly && !readOnly && stamps?.open && (
          <CanvasStampsPanel
            services={stamps}
            activeId={activeStamp?.id}
            theme={theme}
            canPlace={activeLayer.visible && !activeLayer.locked}
            onSelect={(id) => {
              setTool("select");
              setActiveStampId(id === activeStampId ? undefined : id);
              if (id !== activeStampId) {
                setSelectedIds(new Set());
                setSelectedTextGroupId(undefined);
              }
              surfaceRef.current?.focus({ preventScroll: true });
            }}
            onClose={() => {
              stamps.setOpen(false);
              setActiveStampId(undefined);
              surfaceRef.current
                ?.closest(".spatial-canvas-frame")
                ?.querySelector<HTMLElement>("[data-stamp-trigger]")
                ?.focus({ preventScroll: true });
            }}
          />
        )}
      </div>
    </div>
  );
  return (
    <TagReferenceContext.Provider value={tagReferences}>
      {frame}
      {diagramSession && diagramServices && diagramSession.scope === diagramServices.scope && (
        <DiagramEditor
          open={diagramSession.open}
          services={diagramServices}
          target={diagramSession.target}
          readOnly={readOnly}
          trigger={diagramSession.trigger}
          onClose={() => setDiagramSession((session) => session && { ...session, open: false })}
          onClosed={() => setDiagramSession(undefined)}
        />
      )}
      {documentView !== undefined && (
        <MarkdownDocumentView
          key={documentView.elementId}
          open={documentView.open}
          blocks={documentBlocks}
          initialBlockId={documentView.elementId}
          panes={documentView.panes}
          readOnly={readOnly}
          fontSize={effectiveMarkdownBoxAppearance.fontSize}
          theme={theme}
          trigger={() =>
            surfaceRef.current?.querySelector<HTMLElement>(
              `[data-canvas-element-id="${CSS.escape(documentView.elementId)}"]`,
            )
          }
          fallbackFocus={() => surfaceRef.current}
          onPanesChange={(panes) => {
            if (!panes.edit) commitDocumentEdits(false);
            setDocumentView((current) => current && { ...current, panes });
          }}
          onSourceChange={(id, source) => {
            documentEditsRef.current.add(id);
            onMarkdownSourceChange(id, source);
          }}
          onClose={closeDocumentView}
          onClosed={() => setDocumentView(undefined)}
        />
      )}
      <ConfirmationDialog
        open={recording.leaveRequest !== undefined}
        title="Discard unfinished ink recording?"
        description="Your drawn ink will stay on the page. Discard the unfinished recording and leave this page?"
        confirmLabel="Discard recording"
        onConfirm={() => recording.finishLeave(true)}
        onCancel={() => recording.finishLeave(false)}
      />
    </TagReferenceContext.Provider>
  );
}

function browserLocalStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

function normalizedBounds(start: Point, end: Point): Bounds {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

/**
 * Clamps a gesture point inside the given page, or the nearest one; scroll pages have no lower
 * edge.
 */
function pointOnPage(
  point: Point,
  layout: CanvasPageLayout | undefined,
  inset: number,
  page?: number,
): Point {
  if (layout === undefined) return point;
  const { size } = layout;
  const top = pageRectangle(layout, page ?? nearestPageIndex(layout, point.y)).y;
  const x = Math.min(inset, size.width / 2);
  const y = Math.min(inset, size.height / 2);
  return {
    x: Math.max(x, Math.min(point.x, size.width - x)),
    y: Math.max(
      top + y,
      layout.flow === "scroll" ? point.y : Math.min(point.y, top + size.height - y),
    ),
  };
}

/** Smallest on-screen gap, in pixels, that still shows an add control between pages. */
const MIN_GAP_PX = 12;
const MIN_GAP_CONTROL_PX = 18;
const PAGE_CONTROL_PX = 32;
/** Narrower sheets on screen have no room for duplicate and delete controls on each of them. */
const MIN_SHEET_CONTROLS_PX = 160;
const MIN_MOVE_SHEET_PX = 240;
const MOVE_CONTROL_PX = 104;

/** Applies the paper's theme to what is drawn on it, leaving other controls on the application theme. */
function ContentTheme({
  theme,
  children,
}: {
  readonly theme: "light" | "dark" | undefined;
  readonly children: ReactNode;
}) {
  if (theme === undefined) return children;
  return (
    <div className="canvas-content-theme" data-theme={theme}>
      {children}
    </div>
  );
}

/** Longer stacks render only the pages near the viewport. */
const FULLY_RENDERED_PAGES = 30;

function stackPageIndexes(
  layout: CanvasPageLayout,
  camera: Camera,
  viewportHeight: number,
): readonly number[] {
  const count = layout.pageCount ?? 1;
  const top = -camera.y / camera.zoom;
  const height = viewportHeight / camera.zoom;
  const [first, last] =
    count <= FULLY_RENDERED_PAGES
      ? [0, count - 1]
      : pageIndexesInSpan(layout, top - height, top + 2 * height);
  return Array.from({ length: last - first + 1 }, (_, offset) => first + offset);
}

/**
 * Hold-to-confirm controls that add a page in each gap and below the stack, or remove an empty
 * page. Sheets of a paper stack can also be moved, deleted and, with paper content, duplicated.
 */
function DiscretePageControls({
  layout,
  elements,
  slots,
  paper,
  camera,
  viewportHeight,
  zIndex,
  onInsert,
  onRemove,
  onDelete,
  onMove,
  onDuplicate,
}: {
  readonly layout: CanvasPageLayout;
  readonly elements: readonly CanvasElement[];
  readonly slots: readonly string[] | undefined;
  readonly paper: CanvasPaper | undefined;
  readonly camera: Camera;
  readonly viewportHeight: number;
  readonly zIndex: number;
  readonly onInsert: (index: number) => void;
  readonly onRemove: (index: number) => void;
  readonly onDelete: (index: number) => void;
  readonly onMove: (from: number, to: number) => void;
  readonly onDuplicate?: (index: number) => void;
}) {
  const count = layout.pageCount ?? 1;
  const { width } = layout.size;
  const pageOptions = useMemo(
    () =>
      Array.from({ length: count }, (_, index) => ({
        value: String(index),
        label: `Page ${index + 1}`,
      })),
    [count],
  );
  const centerX = camera.x + (width / 2) * camera.zoom;
  const gapPixels = PAGE_GAP * camera.zoom;
  const gapSize = Math.max(MIN_GAP_CONTROL_PX, Math.min(PAGE_CONTROL_PX, gapPixels - 4));
  const position = (x: number, y: number, size: number) => ({
    left: x - size / 2,
    top: y - size / 2,
    width: size,
    height: size,
    zIndex,
  });
  const controls: ReactNode[] = [];
  const cornerControls: ReactNode[] = [];
  const indexes = stackPageIndexes(layout, camera, viewportHeight);
  for (const previous of indexes) {
    const index = previous + 1;
    const last = index === count;
    if (!last && gapPixels < MIN_GAP_PX) continue;
    // Below the stack, the control sits inside the camera's 48-pixel margin so it stays reachable.
    const y = last
      ? camera.y + pageStackHeight(layout) * camera.zoom + 24
      : camera.y + (pageRectangle(layout, index).y - PAGE_GAP / 2) * camera.zoom;
    const label = last
      ? "Hold to add a page at the end"
      : `Hold to add a page between pages ${index} and ${index + 1}`;
    controls.push(
      <HoldToConfirmButton
        key={`add-${index}`}
        className="canvas-page-control canvas-page-add"
        label={label}
        style={position(centerX, y, last ? PAGE_CONTROL_PX : gapSize)}
        onConfirm={() => onInsert(index)}
      >
        <svg viewBox="0 0 16 16" focusable="false">
          <path
            d="M8 3.5v9M3.5 8h9"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </svg>
      </HoldToConfirmButton>,
    );
  }
  /** The top right corner of a sheet, or the place left of it. */
  const cornerPosition = (index: number, place: 0 | 1) => {
    const page = pageRectangle(layout, index);
    const inset = 12 + PAGE_CONTROL_PX / 2;
    return position(
      camera.x + (page.x + width) * camera.zoom - inset - place * (PAGE_CONTROL_PX + 8),
      camera.y + page.y * camera.zoom + inset,
      PAGE_CONTROL_PX,
    );
  };
  const sheetPixels = width * camera.zoom;
  const hasPaper = (index: number) => paper?.contentSlots.has(slots?.[index] ?? "") === true;
  const showDuplicate = onDuplicate !== undefined && sheetPixels >= MIN_SHEET_CONTROLS_PX;
  if (showDuplicate) {
    for (const index of indexes) {
      if (!hasPaper(index)) continue;
      cornerControls.push(
        <HoldToConfirmButton
          key={`duplicate-${slots?.[index]}`}
          className="canvas-page-control canvas-page-duplicate"
          label={`Hold to duplicate page ${index + 1} without annotations`}
          style={cornerPosition(index, 0)}
          onConfirm={() => onDuplicate(index)}
        >
          <svg viewBox="0 0 16 16" focusable="false">
            <path
              d="M6 5.5h6.5v8H6zM10 5.5v-3H3.5v8H6"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
          </svg>
        </HoldToConfirmButton>,
      );
    }
  }
  if (count > 1) {
    for (const index of indexes) {
      const empty = pageIsEmpty(elements, layout, index);
      const blank = empty && !hasPaper(index);
      const place = showDuplicate && hasPaper(index) ? 1 : 0;
      if (paper !== undefined && sheetPixels >= MIN_MOVE_SHEET_PX) {
        const { left, top } = cornerPosition(index, place);
        cornerControls.push(
          <div
            key={`move-${slots?.[index] ?? index}`}
            className="canvas-page-move"
            style={{
              left: left - 8 - MOVE_CONTROL_PX,
              top,
              width: MOVE_CONTROL_PX,
              height: PAGE_CONTROL_PX,
              zIndex,
            }}
          >
            <Dropdown
              value={String(index)}
              options={pageOptions}
              ariaLabel={`Move page ${index + 1}`}
              title={`Move page ${index + 1} to another place`}
              onChange={(target) => onMove(index, Number(target))}
            />
          </div>,
        );
      }
      if (!blank && (paper === undefined || sheetPixels < MIN_SHEET_CONTROLS_PX)) continue;
      cornerControls.push(
        <HoldToConfirmButton
          key={`remove-${slots?.[index] ?? index}`}
          className="canvas-page-control canvas-page-remove"
          label={
            blank
              ? `Hold to remove empty page ${index + 1}`
              : `Hold to delete page ${index + 1}${empty ? "" : " and its annotations"}`
          }
          style={cornerPosition(index, place)}
          onConfirm={() => (blank ? onRemove(index) : onDelete(index))}
        >
          <svg viewBox="0 0 16 16" focusable="false">
            <path
              d="M3.5 8h9"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
        </HoldToConfirmButton>,
      );
    }
  }
  return (
    <>
      {controls}
      {/* These sit on the sheets, so they follow the paper instead of the application theme. */}
      <ContentTheme theme={paper?.theme}>{cornerControls}</ContentTheme>
    </>
  );
}

/** The page a gesture starting at `start` stays on. */
function gesturePage(layout: CanvasPageLayout | undefined, start: Point): number | undefined {
  return layout === undefined ? undefined : nearestPageIndex(layout, start.y);
}

/** The zero-based palette slot a shortcut command picks. */
function paletteSlot(command: ShortcutCommandId): number | undefined {
  const match = /^palette\.([1-6])$/.exec(command);
  return match === null ? undefined : Number(match[1]) - 1;
}

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(
      "input, textarea, select, .dropdown, [contenteditable='true'], [data-canvas-editor='active']",
    ) !== null
  );
}

/**
 * Wheel input stays with an editor, except on a Kanban board outside its fields and popovers:
 * cards are editors for presses, but the wheel over them still zooms and pans the canvas.
 */
function isWheelEditorTarget(target: EventTarget | null): boolean {
  if (!isEditableTarget(target) || !(target instanceof Element)) return false;
  return (
    target.closest(".kanban-board") === null ||
    target.closest(
      "input, textarea, select, .kanban-menu__content, .kanban-card-pane, .kanban-link-chooser",
    ) !== null
  );
}

function isCanvasHistoryControl(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement &&
    target.type !== "text" &&
    target.closest(".palette-editor, .markdown-style-editor") !== null
  );
}

/**
 * Reports whether an open modal dialog other than one containing this canvas owns the keyboard.
 * Window-level shortcuts would otherwise act on a canvas that the modal has made inert.
 */
function isBehindModalDialog(surface: HTMLElement | null): boolean {
  if (surface === null || typeof document === "undefined") return false;
  const modals = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].filter(
    (dialog) => {
      try {
        return dialog.matches(":modal");
      } catch {
        return false;
      }
    },
  );
  if (modals.length === 0) return false;
  const active = document.activeElement;
  const focused = modals.find((dialog) => active !== null && dialog.contains(active));
  return focused === undefined
    ? modals.some((dialog) => !dialog.contains(surface))
    : !focused.contains(surface);
}

function surfacePointScale(surface: HTMLDivElement | null, rect: DOMRect | undefined): Point {
  if (surface === null || rect === undefined || rect.width <= 0 || rect.height <= 0) {
    return { x: 1, y: 1 };
  }
  return {
    x: surface.clientWidth > 0 ? surface.clientWidth / rect.width : 1,
    y: surface.clientHeight > 0 ? surface.clientHeight / rect.height : 1,
  };
}

function combinedBounds(elements: readonly CanvasElement[]): Bounds | undefined {
  if (elements.length === 0) return undefined;
  const bounds = elements.map(elementBounds);
  const minX = Math.min(...bounds.map((value) => value.x));
  const minY = Math.min(...bounds.map((value) => value.y));
  const maxX = Math.max(...bounds.map((value) => value.x + value.width));
  const maxY = Math.max(...bounds.map((value) => value.y + value.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** How long a card reached from Home stays highlighted. */
const CARD_REVEAL_MS = 2400;
/** Longest gap and farthest screen distance between two presses that open a source tag editor. */
const SOURCE_TAG_DOUBLE_PRESS_MS = 450;
const SOURCE_TAG_DOUBLE_PRESS_SLOP = 8;

function isAttachableTextBox(element: CanvasElement | undefined): boolean {
  return (
    element?.kind === "markdown" &&
    element.textGroupId === undefined &&
    element.groupId === undefined
  );
}

function textBoxGroupAtPoint(
  groups: readonly { readonly id: string; readonly bounds: CanvasBounds }[],
  point: Point,
): string | undefined {
  return groups.find((group) => boundsContainPoint(group.bounds, point))?.id;
}

function resizeBoundsForHandle(
  bounds: CanvasBounds,
  handle: ResizeHandle,
  delta: Point,
  minimumHeight: number,
  keepAspect = false,
  minimumWidth = 24,
): CanvasBounds {
  if (keepAspect && bounds.width > 0 && bounds.height > 0) {
    return proportionalBoundsForHandle(
      bounds,
      handle,
      delta,
      Math.max(minimumWidth, minimumHeight),
    );
  }
  let x = bounds.x;
  let y = bounds.y;
  let width = bounds.width;
  let height = bounds.height;

  if (handle.includes("w")) {
    const applied = Math.min(delta.x, Math.max(0, bounds.width - minimumWidth));
    x += applied;
    width -= applied;
  } else if (handle.includes("e")) {
    width = Math.max(minimumWidth, bounds.width + delta.x);
  }
  if (handle.includes("n")) {
    const applied = Math.min(delta.y, Math.max(0, bounds.height - minimumHeight));
    y += applied;
    height -= applied;
  } else if (handle.includes("s")) {
    height = Math.max(minimumHeight, bounds.height + delta.y);
  }

  return { x, y, width, height };
}

function diagramScaleAnchor(bounds: CanvasBounds, handle: ResizeHandle): Point {
  return {
    x: handle.includes("w") ? bounds.x + bounds.width : bounds.x,
    y: handle.includes("n") ? bounds.y + bounds.height : bounds.y,
  };
}

/** Scales from the opposite corner, or symmetrically about the far edge's midpoint. */
function proportionalBoundsForHandle(
  bounds: CanvasBounds,
  handle: ResizeHandle,
  delta: Point,
  limits: number | { readonly boardScale: number },
): CanvasBounds {
  const horizontal = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;
  const vertical = handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0;
  let scale: number;
  if (typeof limits !== "number") {
    // Project the pointer movement onto the handle's axis or corner diagonal.
    const x = horizontal * bounds.width;
    const y = vertical * bounds.height;
    const projected = 1 + (delta.x * x + delta.y * y) / (x * x + y * y);
    scale = Math.min(
      BOARD_SCALE_MAX / limits.boardScale,
      Math.max(BOARD_SCALE_MIN / limits.boardScale, projected),
    );
  } else {
    const scaleX = horizontal === 0 ? 0 : (bounds.width + horizontal * delta.x) / bounds.width;
    const scaleY = vertical === 0 ? 0 : (bounds.height + vertical * delta.y) / bounds.height;
    scale = Math.max(
      // Content already below the minimum keeps its size instead of jumping up to it.
      Math.min(1, limits / Math.min(bounds.width, bounds.height)),
      horizontal !== 0 && vertical !== 0 ? Math.max(scaleX, scaleY) : scaleX + scaleY,
    );
  }
  const width = bounds.width * scale;
  const height = bounds.height * scale;
  const x =
    horizontal === 1
      ? bounds.x
      : horizontal === -1
        ? bounds.x + bounds.width - width
        : bounds.x + (bounds.width - width) / 2;
  const y =
    vertical === 1
      ? bounds.y
      : vertical === -1
        ? bounds.y + bounds.height - height
        : bounds.y + (bounds.height - height) / 2;
  return { x, y, width, height };
}

function createElement(
  kind: "markdown",
  id: string,
  position: Point,
  markdownStyleId?: string,
): CanvasElement {
  const shared = {
    id,
    position: [canonicalCoordinate(position.x), canonicalCoordinate(position.y)] as const,
    z: 0,
  };
  return {
    ...shared,
    kind,
    width: 280,
    height: 140,
    source: `markdown/${id}.md`,
    ...(markdownStyleId === undefined ? {} : { markdownStyleId }),
  };
}

function appendDistinctPoints(
  current: readonly Point[],
  additions: readonly Point[],
): readonly Point[] {
  const result = [...current];
  for (const point of additions) {
    const previous = result[result.length - 1];
    if (previous?.x !== point.x || previous.y !== point.y) result.push(point);
  }
  return result;
}

function imageAssetsOf(elements: readonly CanvasElement[]): ReadonlySet<string> {
  const assets = new Set<string>();
  for (const element of elements) if (element.kind === "image") assets.add(element.asset);
  return assets;
}

function appendLaserPoint(current: readonly Point[], point: Point): readonly Point[] {
  const next = [...current, point];
  if (next.length <= MAX_LASER_TRACE_POINTS) return next;
  const compacted = next.filter((_, index) => index % 2 === 0);
  if (compacted[compacted.length - 1] !== point) compacted.push(point);
  return compacted;
}

const TOOLBAR_MENU_GUTTER = 8;
const TOOLBAR_MENU_GAP = 6;

/**
 * Places a fixed toolbar menu under its trigger, or above it when there is more room there,
 * and bounds it to the visual viewport so long menus scroll instead of leaving the screen.
 */
function positionToolbarMenu(details: HTMLDetailsElement): void {
  const bounds = details.getBoundingClientRect();
  const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
  const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
  const menuWidth = Math.min(13 * 16, viewportWidth - TOOLBAR_MENU_GUTTER * 2);
  const left = Math.max(
    TOOLBAR_MENU_GUTTER,
    Math.min(bounds.left, viewportWidth - menuWidth - TOOLBAR_MENU_GUTTER),
  );
  const menu = details.querySelector<HTMLElement>(":scope > [data-animated-menu]");
  const menuHeight = menu?.scrollHeight ?? 0;
  const spaceBelow = viewportHeight - bounds.bottom - TOOLBAR_MENU_GAP - TOOLBAR_MENU_GUTTER;
  const spaceAbove = bounds.top - TOOLBAR_MENU_GAP - TOOLBAR_MENU_GUTTER;
  const openAbove = menuHeight > spaceBelow && spaceAbove > spaceBelow;
  const maxHeight = Math.max(0, openAbove ? spaceAbove : spaceBelow);
  const top = openAbove
    ? bounds.top - TOOLBAR_MENU_GAP - Math.min(menuHeight, maxHeight)
    : bounds.bottom + TOOLBAR_MENU_GAP;
  details.style.setProperty("--canvas-tool-menu-left", `${left}px`);
  details.style.setProperty("--canvas-tool-menu-top", `${top}px`);
  details.style.setProperty("--canvas-tool-menu-max-height", `${maxHeight}px`);
}

/** Shows a selected table's own settings, or the table tool's settings when none is selected. */
function tableControlSettings(
  table: TableShapeRecord | undefined,
  settings: ProfileTablePreferences,
): ProfileTablePreferences {
  if (table === undefined) return settings;
  const { geometry, style } = table;
  return {
    ...style,
    rows: geometry.rows,
    columns: geometry.columns,
    gap: geometry.gap,
    border: geometry.cornerRadius === undefined ? "sharp" : "rounded",
    cornerRadius: Math.round(geometry.cornerRadius ?? settings.cornerRadius),
  };
}

/** A transient pill that returns to where the last tag jump started; fades in and out. */
function TagBackPill({
  back,
  zIndex,
}: {
  readonly back: { readonly title: string; readonly go: () => void } | undefined;
  readonly zIndex: number;
}) {
  const [shown, setShown] = useState(back);
  const closing = back === undefined && shown !== undefined;
  useEffect(() => {
    if (back !== undefined) setShown(back);
    else if (prefersReducedMotion()) setShown(undefined);
  }, [back]);
  if (shown === undefined) return null;
  return (
    <button
      type="button"
      className={`canvas-tag-back${closing ? " is-closing" : ""}`}
      style={{ zIndex }}
      title={shown.title}
      aria-label={shown.title}
      disabled={closing}
      onPointerDown={(event) => event.stopPropagation()}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && closing) setShown(undefined);
      }}
      onClick={(event) => {
        event.stopPropagation();
        shown.go();
      }}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path
          d="M13 8H4M7.5 4.5L4 8l3.5 3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span>Back</span>
    </button>
  );
}
