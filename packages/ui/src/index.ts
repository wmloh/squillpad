export { ScrollFrame, type ScrollFrameProps } from "./ScrollFrame";
export type {
  DiagramDraft,
  DiagramDraftStore,
  DiagramEditorServices,
  DiagramCanvasState,
  DiagramEditTarget,
  DiagramEditingReservation,
  DiagramModuleLibrary,
  DiagramLibraryPreferences,
} from "./diagram/diagram-editor-services";
export { AppShell } from "./AppShell";
export { Dropdown, type DropdownOption, type DropdownProps } from "./Dropdown";
export {
  CanvasFileMenu,
  type CanvasExportRegionMode,
  type CanvasFileMenuProps,
} from "./CanvasFileMenu";
export {
  SpatialCanvas,
  clampCanvasToolbarHeight,
  CANVAS_TOOLBAR_HEIGHT_MAX,
  CANVAS_TOOLBAR_HEIGHT_MIN,
  DEFAULT_CANVAS_TOOLBAR_HEIGHT,
  type CanvasBackground,
  type CanvasView,
  type CanvasPaper,
  type CanvasPaperView,
  type LaserPointer,
  type PictureInPictureCapture,
  type RestorableImageAsset,
  type SpatialCanvasHandle,
  type SpatialCanvasProps,
} from "./SpatialCanvas";
export { MarkdownSearchControl, type MarkdownSearchControlProps } from "./MarkdownSearchControl";
export {
  CanvasOperationError,
  describeCanvasOperationFailure,
  type CanvasFailureKind,
  type CanvasOperation,
  type CanvasOperationFailure,
} from "./canvas-operation-failure";
export {
  ANIMATED_MENU_CLOSE,
  ANIMATED_MENU_OPEN,
  closeAnimatedMenu,
  closeAnimatedMenuOnEscape,
  dismissAnimatedMenuFromInteraction,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
  refreshAnimatedMenuOrigin,
} from "./animated-menu";
export {
  dispatchEscape,
  hasEscapeLayer,
  pushEscapeLayer,
  registerEscapeInterceptor,
  useEscapeLayer,
  type EscapeLayer,
} from "./escape-stack";
export {
  MOTION_FEEDBACK_MS,
  MOTION_LAYOUT_MS,
  MOTION_MENU_ENTER_MS,
  MOTION_MENU_EXIT_MS,
  captureMotionProgress,
  prefersReducedMotion,
  resumeReversedMotion,
} from "./motion";
export { MarkdownBlock, type MarkdownBlockProps } from "./MarkdownBlock";
export { PageLinkContext, type PageLinkServices } from "./page-links";
export {
  TagRegistryContext,
  tagTargetCompletions,
  useTagRegistry,
  useTagResolution,
  type TagRegistryServices,
  type TagTargetCompletion,
} from "./tag-registry";
export {
  TagReferenceChip,
  TagReferenceContext,
  TagTokenText,
  TagTokenTextarea,
  type TagReferenceServices,
} from "./tag-references";
export {
  MarkdownTemplateContext,
  type MarkdownTemplateServices,
} from "./markdown-template-context";
export {
  BOARD_COLOR_PALETTE,
  KanbanBoardContext,
  type KanbanBoardServices,
  type KanbanCardTemplateRequest,
  type KanbanCardTemplateResult,
} from "./KanbanCardDetails";
export {
  MarkdownPreview,
  renderMarkdownPreviewHtml,
  type MarkdownPreviewProps,
} from "./MarkdownPreview";
export {
  acceptsDrawingPointer,
  createShapeRecord,
  eraseElements,
  eraseInk,
  insertSpace,
  lassoSelectElements,
  lassoSelectInk,
  updateSelectedInkStyle,
  updateSelectedShapeStyle,
  type EraserMode,
  type ShapeTool,
} from "./drawing-tools";
export {
  DEFAULT_DRAWING_PREFERENCES,
  DEFAULT_PROFILE_DRAWING_PALETTES,
  cloneProfileDrawingPalettes,
  defaultProfilePaletteSlot,
  DRAWING_PREFERENCES_KEY,
  normalizeProfileDrawingPalettes,
  INK_PALETTE,
  HIGHLIGHTER_WIDTH_MAX,
  HIGHLIGHTER_WIDTH_MIN,
  HIGHLIGHTER_WIDTH_STEP,
  INK_WIDTH_MAX,
  INK_WIDTH_MIN,
  loadDrawingPreferences,
  loadProfileDrawingPreferences,
  PEN_WIDTH_MIN,
  PEN_WIDTH_MAX,
  saveDrawingPreferences,
  SHAPE_WIDTH_MAX,
  type DrawingPreferences,
  type DrawingPaletteKind,
  type DrawingTool,
} from "./drawing-preferences";
export {
  countMarkdownMatches,
  searchMarkdown,
  type MarkdownSearchBlock,
  type MarkdownSearchMatch,
  type MarkdownSearchResult,
} from "./markdown-search";
export {
  DEFAULT_INK_STYLE,
  createInkRecord,
  decimateInkPoints,
  outlineToSvgPath,
  pointerSampleToWorld,
  renderInkPath,
  strokeOutline,
  type InkPointerSample,
} from "./ink-engine";
export {
  DEFAULT_CAMERA,
  MAX_ZOOM,
  MIN_ZOOM,
  clampZoom,
  clientToWorld,
  fitCamera,
  panCamera,
  viewportWorldBounds,
  viewportToWorld,
  worldToViewport,
  zoomCameraAt,
  type Bounds,
  type Camera,
  type Point,
} from "./canvas-camera";

export {
  createSyntheticStressPage,
  type SyntheticStressPage,
  type SyntheticStressPageOptions,
} from "./performance-fixture";
export {
  CanvasPerformanceInstrumentation,
  type CanvasPerformanceSnapshot,
  type PerformanceInstrumentationOptions,
  type PerformanceMetricSummary,
} from "./performance-instrumentation";

export {
  describeElementChanges,
  type CanvasElementUpdate,
  type CanvasElementsChange,
} from "./canvas-element-changes";
export { CanvasHistory, CanvasSession, type CanvasHistorySnapshot } from "./canvas-history";
export {
  applyGeometryPreviews,
  parseGeometryPreview,
  type GeometryPreview,
} from "./geometry-preview";
export {
  assertPngExportSize,
  diagramExportElements,
  downloadExport,
  embedExportTypography,
  exportDiagramToSvg,
  exportImageAssets,
  exportPageToSvg,
  exportSceneElements,
  MAX_PNG_EXPORT_EDGE,
  MAX_PNG_EXPORT_PIXELS,
  readMarkdownFile,
  rasterizeSvgToPng,
  type DiagramExportOptions,
  type MarkdownFileLike,
  type PngExportResult,
  type SvgExportOptions,
  type SvgExportResult,
} from "./visual-export";
export {
  captureTemplateSelection,
  type CanvasTemplateContent,
  type CanvasTemplateInsertion,
  type CanvasTemplateServices,
} from "./canvas-templates";
export {
  KeyboardShortcutsContext,
  isApplePlatform,
  shortcutHint,
  useShortcutBindings,
} from "./keyboard-shortcut-context";
export { randomId } from "./random-id";

export { KanbanFilterFields } from "./KanbanBoardFilter";
export {
  CanvasTagContext,
  planTagTravel,
  type CanvasTagServices,
  type SourceTagDraft,
  type TagArrival,
  type TagJumpOrigin,
} from "./canvas-tag-navigation";

export { ConfirmationDialog, type ConfirmationDialogProps } from "./ConfirmationDialog";
export {
  HoldToConfirmButton,
  HOLD_TO_CONFIRM_MS,
  type HoldToConfirmButtonProps,
} from "./HoldToConfirmButton";

export {
  useModalDialog,
  type ModalDialogOptions,
  type ModalDialogController,
  type ModalDialogPhase,
} from "./useModalDialog";

export {
  useMotionSettle,
  type MotionSettleOptions,
  type MotionTransitionPhase,
} from "./useMotionSettle";

export type { CanvasStampServices } from "./CanvasStampsPanel";
