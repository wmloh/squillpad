import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type AnimationEvent,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";

import {
  DEFAULT_MARKDOWN_CODE_BACKGROUND_COLORS,
  DRAWING_PALETTE_MAX_SLOTS,
  MARKDOWN_COLOR_KEYS,
  type DrawingPalettePreferences,
  type DrawingPaletteSlot,
  type InkCanvasRecord,
  type MarkdownColorKey,
  type MarkdownColors,
  type MarkdownColorStyle,
  type MarkdownColorStyleLibrary,
  type ShapeCanvasRecord,
  type ShapeStyle,
} from "@squillpad/core-model";

import { LockIcon, ToolIcon } from "./ToolIcon";
import { DiagramMenu } from "./diagram/DiagramMenu";
import type { DiagramEditorServices, DiagramEditTarget } from "./diagram/diagram-editor-services";
import {
  BoardToolIcon,
  EraserToolIcon,
  HighlighterToolIcon,
  LaserToolIcon,
  PenToolIcon,
  TableToolIcon,
  TemplateIcon,
  TextToolIcon,
} from "./canvas-tool-icons";
import { DockIcon, FLOATING_PALETTE_TRIGGER_ATTRIBUTE, FloatIcon } from "./CanvasFloatingPalette";
import { usePaletteInteractionGroup } from "./palette-interaction-group";
import { MarkdownSearchControl } from "./MarkdownSearchControl";
import { Dropdown, type DropdownOption } from "./Dropdown";
import {
  ANIMATED_MENU_CLOSE,
  closeAnimatedMenu,
  closeAnimatedMenuOnEscape,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
  refreshAnimatedMenuOrigin,
} from "./animated-menu";
import { clampInkWidth, DRAWING_WIDTH_MIN } from "./drawing-limits";
import {
  HIGHLIGHTER_WIDTH_MAX,
  HIGHLIGHTER_WIDTH_MIN,
  HIGHLIGHTER_WIDTH_STEP,
  INK_WIDTH_MAX,
  INK_WIDTH_MIN,
  SHAPE_WIDTH_MAX,
  canAddPaletteSlot,
  canRemovePaletteSlot,
  defaultProfilePaletteSlot,
  type DrawingPaletteKind,
  type DrawingPreferences,
  type DrawingTool,
} from "./drawing-preferences";
let nextPaletteInteractionId = 0;
let nextMarkdownColorInteractionId = 0;

type ShapeToolName = "line" | "arrow" | "curved-arrow" | "rectangle" | "ellipse";

const ERASER_MODE_OPTIONS: readonly DropdownOption<DrawingPreferences["eraserMode"]>[] = [
  { value: "stroke", label: "Whole stroke" },
  { value: "segment", label: "Segment" },
];

const SHAPE_TOOL_LABELS: Readonly<Record<ShapeToolName, string>> = {
  line: "Line",
  arrow: "Arrow",
  "curved-arrow": "Curved arrow",
  rectangle: "Rectangle",
  ellipse: "Ellipse",
};

import { canvasToolAction, type CanvasTool } from "./canvas-tool-actions";
import { StampIcon } from "./CanvasStampsPanel";
import {
  paletteSwatchShortcutProps,
  shortcutAria,
  shortcutHint,
  titleWithShortcut,
  useShortcutBindings,
} from "./keyboard-shortcut-context";

type CanvasToolAction = ReturnType<typeof canvasToolAction>;

/** Tools kept one step away in the More tools menu; the summary names whichever is active. */
const MORE_TOOLS = [
  {
    tool: "table",
    label: "Table",
    title: "Table: drag to draw a grid of cells; Shift makes square cells",
    icon: <TableToolIcon />,
  },
  { tool: "laser", label: "Laser", title: "Laser pointer", icon: <LaserToolIcon /> },
  {
    tool: "insert-space",
    label: "Insert space",
    title: "Insert space: drag in any direction to push content away; Alt removes space",
    icon: <InsertSpaceIcon />,
  },
  {
    tool: "picture-in-picture",
    label: "Picture in picture",
    title: "Picture in picture: draw a region to keep a live, read-only reference view",
    icon: <PictureInPictureIcon />,
  },
] as const;

/** Roomiest first: buttons tighten, then Undo and Redo move into the Edit menu. */
const TOOLBAR_DENSITIES = ["full", "compact", "minimal"] as const;

export interface CanvasToolbarProps {
  readonly diagrams?: DiagramEditorServices | undefined;
  readonly onOpenDiagram: (
    target: DiagramEditTarget | undefined,
    trigger: () => HTMLElement | null,
  ) => void;
  readonly fullscreen: boolean;
  readonly readOnly: boolean;
  readonly allowLaserPointer: boolean;
  readonly toolbarHeight: number;
  readonly tool: DrawingTool | "picture-in-picture";
  readonly preferences: DrawingPreferences;
  readonly selectedInk: readonly InkCanvasRecord[];
  readonly selectedShapes: readonly ShapeCanvasRecord[];
  readonly activeShapeStyle: ShapeStyle;
  readonly inkPaletteKind: DrawingPaletteKind;
  readonly inkPaletteForControls: DrawingPalettePreferences;
  readonly shapePaletteForControls: DrawingPalettePreferences;
  /** Whether selected ink and shapes share the shape style controls. */
  readonly combinedStyleSelection: boolean;
  /** Whether fullscreen colors live in the floating palette instead of the toolbar. */
  readonly paletteFloating: boolean;
  readonly shapeStyleForControls: ShapeStyle;
  readonly shapeStrokeWidthForControls: number;
  readonly inkWidthMin: number;
  readonly inkWidthMax: number;
  readonly inkWidthStep: number;
  readonly inkWidthForControls: number;
  readonly inkDimensionLabel: string;
  readonly inkDimensionAriaLabel: string;
  readonly eraserWidthForControls: number;
  /** Whether insert-space drags remove space; Alt flips it for one drag. */
  readonly spaceRemove: boolean;
  readonly onSetSpaceRemove: (remove: boolean) => void;
  readonly hasGroupedSelection: boolean;
  /** Selected objects that are not locked, which edit commands change. */
  readonly editableSelectedCount: number;
  readonly layersOpen: boolean;
  readonly stampsOpen?: boolean;
  readonly onStamps?: (() => void) | undefined;
  readonly layersToggleDisabled?: boolean;
  readonly onLayers: () => void;
  /** Places a new Kanban board at the center of the view. */
  readonly onInsertBoard: () => void;
  /** Opens the template picker; the menu entry is hidden when omitted. */
  readonly onInsertTemplate?: (() => void) | undefined;
  /** Saves the selection as a template; the menu entry is hidden when omitted. */
  readonly onSaveSelectionAsTemplate?: (() => void) | undefined;
  readonly canUnlock: boolean;
  readonly lockedSelectedCount: number;
  readonly markdownColorStyles: MarkdownColorStyleLibrary;
  readonly markdownSearchControlled: boolean;
  readonly markdownSearchInputRef: RefObject<HTMLInputElement | null>;
  readonly markdownSearchQuery: string;
  readonly markdownSearchMatchCount: number;
  readonly markdownSearchActiveIndex: number;
  readonly history: {
    readonly canUndo: boolean;
    readonly canRedo: boolean;
  };
  readonly hasClipboard: boolean;
  readonly selectedCount: number;
  readonly shapeMenuRef: RefObject<HTMLDetailsElement | null>;
  readonly shapeOpacityMenuRef: RefObject<HTMLDetailsElement | null>;
  readonly miscellaneousMenuRef: RefObject<HTMLDetailsElement | null>;
  readonly editMenuRef: RefObject<HTMLDetailsElement | null>;
  readonly markdownStyleMenuRef: RefObject<HTMLDetailsElement | null>;
  readonly paletteEditorMenuRefs: MutableRefObject<
    Partial<Record<DrawingPaletteKind, HTMLDetailsElement | null>>
  >;
  readonly onToolChange: (tool: DrawingTool | "picture-in-picture") => void;
  readonly onMarkdownColorStylesChange: (
    library: MarkdownColorStyleLibrary,
    group?: string,
  ) => void;
  readonly onDeleteMarkdownStyle: (styleId: string) => void;
  readonly onMarkdownSearchQueryChange: (query: string) => void;
  readonly onMoveMarkdownSearch: (direction: number) => void;
  readonly onUpdatePreferences: (
    update: (current: DrawingPreferences) => DrawingPreferences,
  ) => void;
  readonly onSelectPaletteSlot: (
    kind: DrawingPaletteKind,
    index: number,
    openEditor: boolean,
  ) => void;
  readonly onAddPaletteColor: (kind: DrawingPaletteKind) => void;
  readonly onDeletePaletteColor: (kind: DrawingPaletteKind, index: number) => void;
  readonly onTogglePaletteFloating: () => void;
  readonly onSetShapePreference: (
    patch: Partial<Pick<ShapeStyle, "strokeColor" | "strokeWidth" | "fillColor" | "opacity">>,
  ) => void;
  readonly onUpdatePaletteSlot: (
    kind: DrawingPaletteKind,
    index: number,
    patch: Partial<DrawingPaletteSlot>,
    group?: string,
  ) => DrawingPaletteSlot;
  readonly onClosePaletteEditorMenu: (kind: DrawingPaletteKind) => void;
  readonly onPositionPaletteEditor: (details: HTMLDetailsElement) => void;
  readonly onPositionShapeMenu: (details: HTMLDetailsElement) => void;
  readonly onPositionMiscellaneousMenu: (details: HTMLDetailsElement) => void;
  readonly onPositionMarkdownStyleMenu: (details: HTMLDetailsElement) => void;
  readonly onSendToBack: () => void;
  readonly onSendBackward: () => void;
  readonly onBringForward: () => void;
  readonly onBringToFront: () => void;
  readonly onGroupSelection: () => void;
  readonly onUngroupSelection: () => void;
  readonly onLockSelection: () => void;
  readonly onUnlockSelection: () => void;
  readonly onCopySelection: () => void | Promise<unknown>;
  readonly onPasteSelection: () => void | Promise<unknown>;
  readonly onDeleteSelection: () => void;
  readonly onTravelHistory: (redo: boolean) => void;
  readonly onFullscreenChange: (fullscreen: boolean) => void;
}

export function CanvasToolbar({
  diagrams,
  onOpenDiagram,
  fullscreen,
  readOnly,
  allowLaserPointer,
  toolbarHeight,
  tool,
  preferences,
  selectedInk,
  selectedShapes,
  activeShapeStyle,
  inkPaletteKind,
  inkPaletteForControls,
  shapePaletteForControls,
  combinedStyleSelection,
  paletteFloating,
  shapeStyleForControls,
  shapeStrokeWidthForControls,
  inkWidthMin,
  inkWidthMax,
  inkWidthStep,
  inkWidthForControls,
  inkDimensionLabel,
  inkDimensionAriaLabel,
  eraserWidthForControls,
  spaceRemove,
  onSetSpaceRemove,
  hasGroupedSelection,
  editableSelectedCount,
  layersOpen,
  stampsOpen,
  onStamps,
  layersToggleDisabled,
  onLayers,
  onInsertBoard,
  onInsertTemplate,
  onSaveSelectionAsTemplate,
  canUnlock,
  lockedSelectedCount,
  markdownColorStyles,
  markdownSearchControlled,
  markdownSearchInputRef,
  markdownSearchQuery,
  markdownSearchMatchCount,
  markdownSearchActiveIndex,
  history,
  hasClipboard,
  selectedCount,
  shapeMenuRef,
  shapeOpacityMenuRef,
  miscellaneousMenuRef,
  editMenuRef,
  markdownStyleMenuRef,
  paletteEditorMenuRefs,
  onToolChange,
  onMarkdownColorStylesChange,
  onDeleteMarkdownStyle,
  onMarkdownSearchQueryChange,
  onMoveMarkdownSearch,
  onUpdatePreferences,
  onSelectPaletteSlot,
  onAddPaletteColor,
  onDeletePaletteColor,
  onTogglePaletteFloating,
  onSetShapePreference,
  onUpdatePaletteSlot,
  onClosePaletteEditorMenu,
  onPositionPaletteEditor,
  onPositionShapeMenu,
  onPositionMiscellaneousMenu,
  onPositionMarkdownStyleMenu,
  onSendToBack,
  onSendBackward,
  onBringForward,
  onBringToFront,
  onGroupSelection,
  onUngroupSelection,
  onLockSelection,
  onUnlockSelection,
  onCopySelection,
  onPasteSelection,
  onDeleteSelection,
  onTravelHistory,
  onFullscreenChange,
}: CanvasToolbarProps) {
  useEffect(() => {
    const details = shapeOpacityMenuRef.current;
    if (details !== null) closeAnimatedMenu(details);
  }, [tool, readOnly, shapeOpacityMenuRef]);
  useEffect(() => {
    const details = shapeOpacityMenuRef.current;
    if (details === null) return;
    const reposition = () => {
      if (!details.open) return;
      onPositionShapeMenu(details);
      refreshAnimatedMenuOrigin(details);
    };
    reposition();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(reposition);
    observer?.observe(details);
    if (details.parentElement !== null) observer?.observe(details.parentElement);
    // Toolbar density settles a frame after a resize and can move the trigger back.
    let settleFrame: number | undefined;
    const repositionAfterResize = () => {
      reposition();
      if (settleFrame !== undefined) window.cancelAnimationFrame(settleFrame);
      settleFrame = window.requestAnimationFrame(() => {
        settleFrame = window.requestAnimationFrame(() => {
          settleFrame = undefined;
          reposition();
        });
      });
    };
    window.addEventListener("resize", repositionAfterResize);
    window.addEventListener("scroll", reposition, true);
    window.visualViewport?.addEventListener("resize", repositionAfterResize);
    return () => {
      observer?.disconnect();
      if (settleFrame !== undefined) window.cancelAnimationFrame(settleFrame);
      window.removeEventListener("resize", repositionAfterResize);
      window.removeEventListener("scroll", reposition, true);
      window.visualViewport?.removeEventListener("resize", repositionAfterResize);
    };
  }, [fullscreen, toolbarHeight, shapeOpacityMenuRef, onPositionShapeMenu]);
  const fillableShapes = selectedShapes.filter(
    (shape) =>
      shape.geometry.kind !== "line" &&
      shape.geometry.kind !== "arrow" &&
      shape.geometry.kind !== "label" &&
      !(shape.geometry.kind === "path" && !shape.geometry.closed),
  );
  const showFill =
    selectedShapes.length > 0
      ? fillableShapes.length > 0
      : tool === "rectangle" || tool === "ellipse";
  const fillStyle = fillableShapes[0]?.style ?? activeShapeStyle;
  const toolbarRef = useRef<HTMLDivElement>(null);
  useToolbarDensity(toolbarRef, `${fullscreen}|${readOnly}|${allowLaserPointer}|${toolbarHeight}`);
  const shortcuts = useShortcutBindings();
  const getToolAction = (candidate: CanvasTool) =>
    canvasToolAction(candidate, tool, readOnly, allowLaserPointer, onToolChange, shortcuts);
  const activeShapeTool = isShapeTool(tool) ? tool : undefined;
  const shapeToolButtons = (["line", "arrow", "curved-arrow", "rectangle", "ellipse"] as const).map(
    (shapeTool) => {
      const action = getToolAction(shapeTool);
      const title =
        shapeTool === "curved-arrow"
          ? titleWithShortcut(
              "Curved arrow tool: click start, end, then bend",
              shortcuts,
              "tool.curvedArrow",
            )
          : `${SHAPE_TOOL_LABELS[shapeTool]} tool`;
      return (
        <button
          key={shapeTool}
          disabled={action.disabled}
          className={action.active ? "is-active" : ""}
          aria-pressed={action.active}
          aria-keyshortcuts={action.shortcut}
          title={title}
          onClick={action.select}
        >
          <ShapeToolIcon shapeTool={shapeTool} />
          <span>{SHAPE_TOOL_LABELS[shapeTool]}</span>
        </button>
      );
    },
  );
  const moreTools = MORE_TOOLS.map((entry) => ({ ...entry, action: getToolAction(entry.tool) }));
  const activeMoreTool = moreTools.find((entry) => entry.action.active);
  const undo = {
    disabled: readOnly || !history.canUndo,
    onClick: () => onTravelHistory(false),
  };
  const redo = {
    disabled: readOnly || !history.canRedo,
    onClick: () => onTravelHistory(true),
  };
  const selectionDisabled = readOnly || editableSelectedCount === 0;

  return (
    <div
      ref={toolbarRef}
      className={`canvas-toolbar ${fullscreen ? "is-fullscreen" : ""} ${readOnly ? "is-read-only" : ""} ${readOnly && allowLaserPointer ? "is-read-only-laser" : ""}`}
      aria-label="Canvas controls"
      style={{ "--canvas-toolbar-height": `${toolbarHeight}px` } as CSSProperties}
    >
      <div
        className="tool-group canvas-toolbar-group"
        role="group"
        aria-label="Navigation tools"
        data-toolbar-primary
      >
        <ToolButton
          action={{ ...getToolAction("select"), active: tool === "select" }}
          label="Select"
          shortcut={shortcutHint(shortcuts, "tool.select")}
          icon={<SelectToolIcon />}
        />
        <ToolButton
          action={{ ...getToolAction("pan"), active: tool === "pan" }}
          label="Hand"
          shortcut={shortcutHint(shortcuts, "tool.pan")}
          icon={<HandToolIcon />}
        />
      </div>
      <div
        className="tool-group canvas-toolbar-group"
        role="group"
        aria-label="Layer and stamp tools"
        data-toolbar-primary
      >
        <button
          type="button"
          data-layer-trigger=""
          className={layersOpen ? "canvas-toolbar-button is-active" : "canvas-toolbar-button"}
          aria-label="Layers"
          aria-pressed={layersOpen}
          disabled={layersToggleDisabled}
          onClick={onLayers}
        >
          <ToolIcon>
            <path d="m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5" />
          </ToolIcon>
          <span className="canvas-toolbar-label">Layers</span>
          <ToolbarTooltip label="Layers" />
        </button>
        {onStamps !== undefined && !readOnly && (
          <button
            type="button"
            data-stamp-trigger=""
            className={stampsOpen ? "canvas-toolbar-button is-active" : "canvas-toolbar-button"}
            aria-label="Stamps"
            aria-pressed={stampsOpen === true}
            onClick={onStamps}
          >
            <StampIcon />
            <span className="canvas-toolbar-label">Stamps</span>
            <ToolbarTooltip label="Stamps" />
          </button>
        )}
      </div>
      <div
        className="tool-group canvas-toolbar-group"
        role="group"
        aria-label="Writing and drawing tools"
        data-toolbar-primary
      >
        <ToolButton
          action={getToolAction("pen")}
          label="Pen"
          shortcut={shortcutHint(shortcuts, "tool.pen")}
          icon={<PenToolIcon />}
        />
        <ToolButton
          action={getToolAction("text")}
          label="Text"
          shortcut={shortcutHint(shortcuts, "tool.text")}
          icon={<TextToolIcon />}
        />
        <ToolButton
          action={getToolAction("eraser")}
          label="Erase"
          shortcut={shortcutHint(shortcuts, "tool.eraser")}
          icon={<EraserToolIcon />}
        />
        <ToolButton
          action={getToolAction("highlighter")}
          label="Highlighter"
          shortcut={shortcutHint(shortcuts, "tool.highlighter")}
          icon={<HighlighterToolIcon />}
        />
      </div>
      <div
        className="tool-group canvas-toolbar-group canvas-toolbar-menus"
        role="group"
        aria-label="Tool and edit menus"
        data-toolbar-primary
      >
        <details
          className="tool-group canvas-tool-menu canvas-shape-menu"
          ref={shapeMenuRef}
          onToggle={(event) => {
            const details = event.currentTarget;
            if (details.open) {
              onPositionShapeMenu(details);
              refreshAnimatedMenuOrigin(details);
            }
            prepareAnimatedMenu(details);
          }}
          onAnimationEnd={clearToolbarMenuPosition}
          onClick={closeToolbarMenuAfterCommand}
          onKeyDown={closeToolbarMenuOnEscape}
        >
          <summary
            className={activeShapeTool !== undefined ? "is-active" : ""}
            aria-disabled={readOnly}
            onClick={(event) => {
              if (readOnly) {
                event.preventDefault();
                return;
              }
              const details = event.currentTarget.parentElement;
              if (details instanceof HTMLDetailsElement) onPositionShapeMenu(details);
              prepareAnimatedMenuFromSummary(event.currentTarget, event);
            }}
          >
            <ShapeToolIcon shapeTool={activeShapeTool ?? "rectangle"} />
            <span className="canvas-toolbar-label">Shapes</span>
            <ToolbarTooltip
              label={
                activeShapeTool === undefined
                  ? "Shapes"
                  : `Shapes: ${SHAPE_TOOL_LABELS[activeShapeTool]}`
              }
            />
          </summary>
          <div
            className="canvas-tool-menu__content"
            data-animated-menu
            role="group"
            aria-label="Shape tool options"
          >
            {shapeToolButtons}
          </div>
        </details>
        <details
          className="canvas-tool-menu canvas-more-tools-menu"
          ref={miscellaneousMenuRef}
          onToggle={(event) => {
            const details = event.currentTarget;
            if (details.open) {
              onPositionMiscellaneousMenu(details);
              refreshAnimatedMenuOrigin(details);
            }
            prepareAnimatedMenu(details);
          }}
          onAnimationEnd={clearToolbarMenuPosition}
          onClick={closeToolbarMenuAfterCommand}
          onKeyDown={closeToolbarMenuOnEscape}
        >
          <summary
            className={activeMoreTool !== undefined ? "is-active" : ""}
            aria-label={
              activeMoreTool === undefined ? "More tools" : `More tools: ${activeMoreTool.label}`
            }
            onClick={(event) => {
              const details = event.currentTarget.parentElement;
              if (details instanceof HTMLDetailsElement) onPositionMiscellaneousMenu(details);
              prepareAnimatedMenuFromSummary(event.currentTarget, event);
            }}
          >
            {activeMoreTool?.icon ?? <MoreToolsIcon />}
            <span className="canvas-toolbar-label">{activeMoreTool?.label ?? "More tools"}</span>
            <ToolbarTooltip
              label={activeMoreTool?.label ?? "More tools"}
              shortcut={
                activeMoreTool?.tool === "laser" ? shortcutHint(shortcuts, "tool.laser") : undefined
              }
            />
          </summary>
          <div
            className="canvas-tool-menu__content"
            data-animated-menu
            role="group"
            aria-label="More canvas tools"
          >
            {moreTools.map(({ tool: moreTool, label, title, icon, action }) => (
              <button
                key={moreTool}
                className={action.active ? "is-active" : ""}
                disabled={action.disabled}
                aria-pressed={action.active}
                aria-keyshortcuts={action.shortcut}
                title={
                  moreTool === "laser" ? titleWithShortcut(title, shortcuts, "tool.laser") : title
                }
                onClick={action.select}
              >
                {icon}
                <span>{label}</span>
              </button>
            ))}
            <button
              type="button"
              disabled={readOnly}
              title="Board: add a Kanban board at the center of the view"
              onClick={onInsertBoard}
            >
              <BoardToolIcon />
              <span>Board</span>
            </button>
            {onInsertTemplate !== undefined && (
              <button
                type="button"
                disabled={readOnly}
                title="Template: insert a saved template at the pointer or the center of the view"
                onClick={onInsertTemplate}
              >
                <TemplateIcon />
                <span>Template…</span>
              </button>
            )}
          </div>
        </details>
        {diagrams && (
          <DiagramMenu
            key={diagrams.scope}
            services={diagrams}
            onOpen={onOpenDiagram}
            readOnly={readOnly}
            fullscreen={fullscreen}
            position={onPositionMiscellaneousMenu}
          />
        )}
        <details
          className="canvas-tool-menu canvas-edit-menu"
          ref={editMenuRef}
          onToggle={(event) => {
            const details = event.currentTarget;
            if (details.open) {
              onPositionMiscellaneousMenu(details);
              refreshAnimatedMenuOrigin(details);
            }
            prepareAnimatedMenu(details);
          }}
          onAnimationEnd={clearToolbarMenuPosition}
          onClick={closeToolbarMenuAfterCommand}
          onKeyDown={closeToolbarMenuOnEscape}
        >
          <summary
            aria-label="Edit"
            onClick={(event) => {
              const details = event.currentTarget.parentElement;
              if (details instanceof HTMLDetailsElement) onPositionMiscellaneousMenu(details);
              prepareAnimatedMenuFromSummary(event.currentTarget, event);
            }}
          >
            <EditMenuIcon />
            <span className="canvas-toolbar-label">Edit</span>
            <ToolbarTooltip label="Edit" />
          </summary>
          <div
            className="canvas-tool-menu__content"
            data-animated-menu
            role="group"
            aria-label="Edit commands"
          >
            <button
              className="canvas-edit-history"
              aria-keyshortcuts={shortcutAria(shortcuts, "edit.undo")}
              disabled={undo.disabled}
              title={titleWithShortcut("Undo", shortcuts, "edit.undo")}
              onClick={undo.onClick}
            >
              <UndoIcon />
              <span>Undo</span>
            </button>
            <button
              className="canvas-edit-history"
              aria-keyshortcuts={shortcutAria(shortcuts, "edit.redo")}
              disabled={redo.disabled}
              title={titleWithShortcut("Redo", shortcuts, "edit.redo")}
              onClick={redo.onClick}
            >
              <RedoIcon />
              <span>Redo</span>
            </button>
            <button
              disabled={selectedCount === 0}
              aria-label="Copy selected objects"
              aria-keyshortcuts="Control+C Meta+C"
              title="Copy selected objects (Ctrl/Cmd+C)"
              onClick={() => void onCopySelection()}
            >
              <CopyIcon />
              <span>Copy</span>
            </button>
            <button
              disabled={readOnly || !hasClipboard}
              aria-label="Paste objects"
              aria-keyshortcuts="Control+V Meta+V"
              title="Paste objects (Ctrl/Cmd+V)"
              onClick={() => void onPasteSelection()}
            >
              <PasteIcon />
              <span>Paste</span>
            </button>
            <button
              disabled={selectionDisabled}
              aria-label="Delete selected objects"
              aria-keyshortcuts={shortcutAria(shortcuts, "edit.delete")}
              title={titleWithShortcut("Delete selected objects", shortcuts, "edit.delete")}
              onClick={onDeleteSelection}
            >
              <DeleteIcon />
              <span>Delete</span>
            </button>
            <hr className="canvas-tool-menu__separator" />
            <button disabled={selectionDisabled} title="Send to back" onClick={onSendToBack}>
              <ArrangeIcon direction="left" toEdge />
              <span>Send to back</span>
            </button>
            <button disabled={selectionDisabled} title="Send backward" onClick={onSendBackward}>
              <ArrangeIcon direction="left" />
              <span>Send backward</span>
            </button>
            <button disabled={selectionDisabled} title="Bring forward" onClick={onBringForward}>
              <ArrangeIcon direction="right" />
              <span>Bring forward</span>
            </button>
            <button disabled={selectionDisabled} title="Bring to front" onClick={onBringToFront}>
              <ArrangeIcon direction="right" toEdge />
              <span>Bring to front</span>
            </button>
            <button
              disabled={
                readOnly ||
                (diagrams?.detach === undefined &&
                  !hasGroupedSelection &&
                  (editableSelectedCount < 2 || diagrams?.hasNativeDiagramSelection === true))
              }
              title={
                diagrams?.detach
                  ? "Detach diagram"
                  : hasGroupedSelection
                    ? "Ungroup selection"
                    : "Group selection"
              }
              onClick={
                diagrams?.detach ?? (hasGroupedSelection ? onUngroupSelection : onGroupSelection)
              }
            >
              {diagrams?.detach || hasGroupedSelection ? <BrokenChainIcon /> : <ChainIcon />}
              <span>
                {diagrams?.detach
                  ? "Detach diagram"
                  : hasGroupedSelection
                    ? "Ungroup selection"
                    : "Group selection"}
              </span>
            </button>
            {onSaveSelectionAsTemplate !== undefined && (
              <button
                disabled={readOnly || selectedCount === 0}
                title="Save the selected objects as a shared template"
                onClick={onSaveSelectionAsTemplate}
              >
                <TemplateIcon />
                <span>Save as template…</span>
              </button>
            )}
            <hr className="canvas-tool-menu__separator" />
            <button
              disabled={readOnly || selectedCount === lockedSelectedCount}
              aria-label="Lock selected objects"
              title="Lock selected objects against changes"
              onClick={onLockSelection}
            >
              <LockIcon />
              <span>Lock</span>
            </button>
            <button
              disabled={readOnly || !canUnlock}
              aria-label="Unlock selected objects"
              title="Unlock selected objects"
              onClick={onUnlockSelection}
            >
              <LockIcon open />
              <span>Unlock</span>
            </button>
          </div>
        </details>
      </div>
      <div
        className="tool-group canvas-toolbar-group canvas-history-group"
        role="group"
        aria-label="History"
        data-toolbar-primary
      >
        <button
          className="canvas-toolbar-button"
          aria-keyshortcuts={shortcutAria(shortcuts, "edit.undo")}
          disabled={undo.disabled}
          onClick={undo.onClick}
        >
          <UndoIcon />
          <span className="canvas-toolbar-label">Undo</span>
          <ToolbarTooltip label="Undo" shortcut={shortcutHint(shortcuts, "edit.undo")} />
        </button>
        <button
          className="canvas-toolbar-button"
          aria-keyshortcuts={shortcutAria(shortcuts, "edit.redo")}
          disabled={redo.disabled}
          onClick={redo.onClick}
        >
          <RedoIcon />
          <span className="canvas-toolbar-label">Redo</span>
          <ToolbarTooltip label="Redo" shortcut={shortcutHint(shortcuts, "edit.redo")} />
        </button>
      </div>
      {fullscreen && (
        <label className="canvas-toolbar-toggle canvas-minimap-toggle">
          <span>Minimap</span>
          <input
            className="toggle-switch__input"
            type="checkbox"
            checked={preferences.minimapEnabled === true}
            aria-label="Show canvas minimap"
            onChange={(event) =>
              onUpdatePreferences((current) => ({
                ...current,
                minimapEnabled: event.target.checked,
              }))
            }
          />
          <span className="toggle-switch__track" aria-hidden="true">
            <span className="toggle-switch__thumb" />
          </span>
        </label>
      )}
      {tool === "text" && (
        <details
          className="markdown-style-menu"
          ref={markdownStyleMenuRef}
          onToggle={(event) => {
            const details = event.currentTarget;
            if (details.open) onPositionMarkdownStyleMenu(details);
            prepareAnimatedMenu(details);
          }}
          onAnimationEnd={(event) => {
            finishAnimatedMenu(event.currentTarget, event.animationName, event.target);
            if (event.animationName === ANIMATED_MENU_CLOSE && !event.currentTarget.open) {
              event.currentTarget.style.removeProperty("--markdown-style-editor-left");
              event.currentTarget.style.removeProperty("--markdown-style-editor-top");
            }
          }}
        >
          <summary
            onClick={(event) => {
              const details = event.currentTarget.parentElement;
              if (details instanceof HTMLDetailsElement && !details.open) {
                onPositionMarkdownStyleMenu(details);
              }
              prepareAnimatedMenuFromSummary(event.currentTarget, event);
            }}
          >
            Edit styles
          </summary>
          <MarkdownColorStyleEditor
            library={markdownColorStyles}
            disabled={readOnly}
            onChange={onMarkdownColorStylesChange}
            onDelete={onDeleteMarkdownStyle}
          />
        </details>
      )}
      {!markdownSearchControlled && (
        <MarkdownSearchControl
          className="tool-group"
          inputRef={markdownSearchInputRef}
          query={markdownSearchQuery}
          matchCount={markdownSearchMatchCount}
          activeMatchIndex={markdownSearchActiveIndex}
          onQueryChange={onMarkdownSearchQueryChange}
          onMove={onMoveMarkdownSearch}
        />
      )}
      {(tool === "pen" ||
        tool === "highlighter" ||
        (selectedInk.length > 0 && !combinedStyleSelection)) && (
        <div className="tool-group tool-style" role="group" aria-label="Ink style">
          <PaletteControls
            kind={inkPaletteKind}
            palette={inkPaletteForControls}
            fullscreen={fullscreen}
            floating={paletteFloating}
            readOnly={readOnly}
            menuRefs={paletteEditorMenuRefs}
            onSelect={(index) => onSelectPaletteSlot(inkPaletteKind, index, true)}
            onAdd={() => onAddPaletteColor(inkPaletteKind)}
            onDelete={(index) => onDeletePaletteColor(inkPaletteKind, index)}
            onToggleFloating={onTogglePaletteFloating}
            onUpdateSlot={(index, patch, group) =>
              onUpdatePaletteSlot(inkPaletteKind, index, patch, group)
            }
            onCloseEditor={() => onClosePaletteEditorMenu(inkPaletteKind)}
            onPositionEditor={onPositionPaletteEditor}
          />
          {!(fullscreen && paletteFloating) && (
            <PaletteWidthRange
              label={inkDimensionLabel}
              ariaLabel={inkDimensionAriaLabel}
              min={inkWidthMin}
              max={inkWidthMax}
              step={inkWidthStep}
              value={inkWidthForControls}
              disabled={readOnly}
              onChange={(width, group) =>
                onUpdatePaletteSlot(
                  inkPaletteKind,
                  inkPaletteForControls.selectedIndex,
                  { width },
                  group,
                )
              }
            />
          )}
        </div>
      )}
      {tool === "eraser" && (
        <div className="tool-group" role="group" aria-label="Eraser style">
          <label className="range-control">
            <span>Thickness</span>
            <input
              aria-label="Eraser thickness"
              title="Eraser thickness"
              type="range"
              min={INK_WIDTH_MIN}
              max={INK_WIDTH_MAX}
              step="1"
              value={eraserWidthForControls}
              disabled={readOnly}
              onChange={(event) =>
                onUpdatePreferences((current) => ({
                  ...current,
                  eraserWidth: clampInkWidth(Number(event.target.value), false),
                }))
              }
            />
            <output>{eraserWidthForControls}px</output>
          </label>
          <Dropdown
            ariaLabel="Eraser mode"
            title="Eraser mode"
            value={preferences.eraserMode}
            disabled={readOnly}
            options={ERASER_MODE_OPTIONS}
            onChange={(eraserMode) =>
              onUpdatePreferences((current) => ({ ...current, eraserMode }))
            }
          />
        </div>
      )}
      {tool === "insert-space" && (
        <div
          className="tool-group"
          role="group"
          aria-label="Insert space mode"
          title="Insert pushes content away along the drag; Remove closes the gap you drag across. Alt flips for one drag."
        >
          <ToolbarToggle
            label={spaceRemove ? "Remove" : "Insert"}
            ariaLabel="Remove space instead of inserting it"
            checked={spaceRemove}
            disabled={readOnly}
            onChange={onSetSpaceRemove}
          />
        </div>
      )}
      {(isShapeTool(tool) || selectedShapes.length > 0) && (
        <div
          className="tool-group tool-style"
          role="group"
          aria-label={combinedStyleSelection ? "Selection style" : "Shape style"}
        >
          <PaletteControls
            kind="shape"
            palette={shapePaletteForControls}
            fullscreen={fullscreen}
            floating={paletteFloating}
            readOnly={readOnly}
            menuRefs={paletteEditorMenuRefs}
            onSelect={(index) => onSelectPaletteSlot("shape", index, true)}
            onAdd={() => onAddPaletteColor("shape")}
            onDelete={(index) => onDeletePaletteColor("shape", index)}
            onToggleFloating={onTogglePaletteFloating}
            onUpdateSlot={(index, patch, group) =>
              onUpdatePaletteSlot("shape", index, patch, group)
            }
            onCloseEditor={() => onClosePaletteEditorMenu("shape")}
            onPositionEditor={onPositionPaletteEditor}
          />
          {!(fullscreen && paletteFloating) && (
            <PaletteWidthRange
              label="Thickness"
              ariaLabel="Shape thickness"
              min={INK_WIDTH_MIN}
              max={INK_WIDTH_MAX}
              step={1}
              value={shapeStrokeWidthForControls}
              disabled={readOnly}
              onChange={(strokeWidth, group) =>
                onUpdatePaletteSlot(
                  "shape",
                  shapePaletteForControls.selectedIndex,
                  { width: strokeWidth },
                  group,
                )
              }
            />
          )}
          <details
            className="canvas-tool-menu canvas-opacity-menu"
            ref={shapeOpacityMenuRef}
            onToggle={(event) => {
              const details = event.currentTarget;
              if (details.open) onPositionShapeMenu(details);
              prepareAnimatedMenu(details);
            }}
            onAnimationEnd={(event) =>
              finishAnimatedMenu(event.currentTarget, event.animationName, event.target)
            }
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              closeAnimatedMenu(event.currentTarget);
              event.currentTarget.querySelector("summary")?.focus();
            }}
          >
            <summary
              aria-label="Shape opacity"
              aria-disabled={readOnly}
              title="Shape opacity"
              onClick={(event) => {
                if (readOnly) {
                  event.preventDefault();
                  return;
                }
                const details = event.currentTarget.parentElement;
                if (details instanceof HTMLDetailsElement) onPositionShapeMenu(details);
                prepareAnimatedMenuFromSummary(event.currentTarget, event);
              }}
            >
              Opacity {Math.round(shapeStyleForControls.opacity * 100)}%
            </summary>
            <div
              className="canvas-tool-menu__content"
              data-animated-menu
              role="group"
              aria-label="Shape opacity options"
            >
              {[0.1, 0.25, 0.5, 0.75, 1].map((opacity) => (
                <button
                  key={opacity}
                  className={shapeStyleForControls.opacity === opacity ? "is-active" : ""}
                  aria-pressed={shapeStyleForControls.opacity === opacity}
                  disabled={readOnly}
                  onClick={() => {
                    onUpdatePaletteSlot("shape", shapePaletteForControls.selectedIndex, {
                      opacity,
                    });
                    const details = shapeOpacityMenuRef.current;
                    if (details !== null) {
                      closeAnimatedMenu(details);
                      details.querySelector("summary")?.focus();
                    }
                  }}
                >
                  {Math.round(opacity * 100)}%
                </button>
              ))}
            </div>
          </details>
          {showFill && (
            <ToolbarToggle
              label="Fill"
              checked={fillStyle.fillColor !== null}
              disabled={readOnly}
              onChange={(checked) =>
                onSetShapePreference({ fillColor: checked ? fillStyle.strokeColor : null })
              }
            />
          )}
        </div>
      )}
      <button
        className="canvas-icon-button canvas-fullscreen-button"
        data-toolbar-primary
        aria-pressed={fullscreen}
        aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
        onClick={() => onFullscreenChange(!fullscreen)}
      >
        {fullscreen ? <FullscreenExitIcon /> : <FullscreenEnterIcon />}
        <ToolbarTooltip
          label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          shortcut={fullscreen ? "Escape" : undefined}
        />
      </button>
    </div>
  );
}

/**
 * Picks the roomiest density at which the docked command groups and fullscreen button share one
 * row. Tool options may still wrap below them. Density is set on the element directly so a
 * measurement never triggers a React render.
 */
function useToolbarDensity(toolbarRef: RefObject<HTMLDivElement | null>, layoutKey: string) {
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (toolbar === null || typeof ResizeObserver === "undefined") return;
    let measured = "";
    const fit = (force: boolean) => {
      const style = getComputedStyle(toolbar);
      const available =
        toolbar.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      // A font size change alters label widths without resizing the toolbar, so key on it too.
      const key = `${available}|${style.fontSize}`;
      if (!force && key === measured) return;
      measured = key;
      const gap = Number.parseFloat(style.columnGap) || 0;
      for (const density of TOOLBAR_DENSITIES) {
        toolbar.dataset.density = density;
        const items = [
          ...toolbar.querySelectorAll<HTMLElement>(":scope > [data-toolbar-primary]"),
        ].filter((item) => item.getClientRects().length > 0);
        const width =
          items.reduce((total, item) => total + item.getBoundingClientRect().width, 0) +
          gap * Math.max(0, items.length - 1);
        if (width <= available + 0.5) return;
      }
    };
    fit(true);
    const observer = new ResizeObserver(() => fit(false));
    observer.observe(toolbar);
    const firstGroup = toolbar.querySelector<HTMLElement>(":scope > [data-toolbar-primary]");
    if (firstGroup !== null) observer.observe(firstGroup);
    return () => observer.disconnect();
  }, [toolbarRef, layoutKey]);
}

function clearToolbarMenuPosition(event: AnimationEvent<HTMLDetailsElement>) {
  finishAnimatedMenu(event.currentTarget, event.animationName, event.target);
  if (event.animationName === ANIMATED_MENU_CLOSE && !event.currentTarget.open) {
    event.currentTarget.style.removeProperty("--canvas-tool-menu-left");
    event.currentTarget.style.removeProperty("--canvas-tool-menu-top");
    event.currentTarget.style.removeProperty("--canvas-tool-menu-max-height");
  }
}

function closeToolbarMenuAfterCommand(event: MouseEvent<HTMLDetailsElement>) {
  if (event.target instanceof Element && event.target.closest("button") !== null) {
    closeAnimatedMenu(event.currentTarget);
  }
}

function closeToolbarMenuOnEscape(event: KeyboardEvent<HTMLDetailsElement>) {
  closeAnimatedMenuOnEscape(event.currentTarget, event);
}

function ToolButton({
  action,
  label,
  shortcut,
  icon,
}: {
  readonly action: CanvasToolAction;
  readonly label: string;
  readonly shortcut: string | undefined;
  readonly icon: ReactNode;
}) {
  return (
    <button
      className={`canvas-toolbar-button ${action.active ? "is-active" : ""}`}
      disabled={action.disabled}
      aria-pressed={action.active}
      aria-keyshortcuts={action.shortcut}
      onClick={action.select}
    >
      {icon}
      <span className="canvas-toolbar-label">{label}</span>
      <ToolbarTooltip label={label} shortcut={shortcut} />
    </button>
  );
}

/**
 * The hover and focus tooltip under an icon-only toolbar control. It repeats the control's
 * accessible name, so assistive technology skips it.
 */
function ToolbarTooltip({
  label,
  shortcut,
}: {
  readonly label: string;
  readonly shortcut?: string | undefined;
}) {
  return (
    <span className="canvas-toolbar-tooltip" aria-hidden="true">
      {label}
      {shortcut !== undefined && <kbd className="canvas-toolbar-tooltip__shortcut">{shortcut}</kbd>}
    </span>
  );
}

/**
 * A palette's toolbar controls: a bounded, scrollable strip of colors with an add button, the
 * fullscreen float toggle, and the editor for the selected color. While the palette floats in
 * fullscreen, only the toggle and the editor stay here.
 */
function PaletteControls({
  kind,
  palette,
  fullscreen,
  floating,
  readOnly,
  menuRefs,
  onSelect,
  onAdd,
  onDelete,
  onToggleFloating,
  onUpdateSlot,
  onCloseEditor,
  onPositionEditor,
}: {
  readonly kind: DrawingPaletteKind;
  readonly palette: DrawingPalettePreferences;
  readonly fullscreen: boolean;
  readonly floating: boolean;
  readonly readOnly: boolean;
  readonly menuRefs: MutableRefObject<
    Partial<Record<DrawingPaletteKind, HTMLDetailsElement | null>>
  >;
  readonly onSelect: (index: number) => void;
  readonly onAdd: () => void;
  readonly onDelete: (index: number) => void;
  readonly onToggleFloating: () => void;
  readonly onUpdateSlot: (
    index: number,
    patch: Partial<DrawingPaletteSlot>,
    group?: string,
  ) => DrawingPaletteSlot;
  readonly onCloseEditor: () => void;
  readonly onPositionEditor: (details: HTMLDetailsElement) => void;
}) {
  const shortcuts = useShortcutBindings();
  const colorLabel = kind === "shape" ? "shape" : kind === "highlighter" ? "highlight" : "ink";
  const floatingHere = fullscreen && floating;
  const selectedIndex = palette.selectedIndex;
  const slot = palette.slots[selectedIndex] ?? palette.slots[0]!;
  return (
    <>
      {fullscreen && (
        <button
          type="button"
          className="canvas-icon-button palette-float-toggle"
          {...{ [FLOATING_PALETTE_TRIGGER_ATTRIBUTE]: "" }}
          aria-pressed={floatingHere}
          aria-label={floatingHere ? "Dock palette in the toolbar" : "Float palette"}
          title={floatingHere ? "Dock palette in toolbar" : "Float palette near your pen"}
          disabled={readOnly}
          onClick={onToggleFloating}
        >
          {floatingHere ? <DockIcon /> : <FloatIcon />}
        </button>
      )}
      {!floatingHere && (
        <>
          <div
            className="palette-strip"
            role="group"
            aria-label={`${colorLabel[0]!.toUpperCase()}${colorLabel.slice(1)} colors`}
            onWheel={(event) => {
              // A mouse wheel scrolls the strip sideways once it holds more colors than fit.
              const strip = event.currentTarget;
              if (strip.scrollWidth <= strip.clientWidth || event.deltaX !== 0) return;
              strip.scrollLeft += event.deltaY;
            }}
          >
            {palette.slots.map(({ color }, index) => (
              <button
                key={`${color}-${index}`}
                className="color-swatch"
                style={{ backgroundColor: color }}
                aria-label={`Use ${colorLabel} color ${color}`}
                {...paletteSwatchShortcutProps(
                  selectedIndex === index
                    ? `Edit ${colorLabel} color ${color}`
                    : `Use ${colorLabel} color ${color}`,
                  shortcuts,
                  index,
                )}
                aria-pressed={selectedIndex === index}
                disabled={readOnly}
                onClick={() => onSelect(index)}
              />
            ))}
          </div>
          <button
            type="button"
            className="canvas-icon-button palette-add-button"
            aria-label={`Add ${colorLabel} color`}
            title={
              canAddPaletteSlot(palette)
                ? "Add a color (copies the current one)"
                : `A palette holds at most ${DRAWING_PALETTE_MAX_SLOTS} colors`
            }
            disabled={readOnly || !canAddPaletteSlot(palette)}
            onClick={onAdd}
          >
            <ToolIcon>
              <path d="M12 6v12M6 12h12" />
            </ToolIcon>
          </button>
        </>
      )}
      <details
        className="palette-editor-menu"
        ref={(details) => {
          menuRefs.current[kind] = details;
        }}
        onToggle={(event) => {
          const details = event.currentTarget;
          if (details.open) onPositionEditor(details);
          prepareAnimatedMenu(details);
        }}
        onAnimationEnd={(event) => {
          finishAnimatedMenu(event.currentTarget, event.animationName, event.target);
          if (event.animationName === ANIMATED_MENU_CLOSE && !event.currentTarget.open) {
            event.currentTarget.style.removeProperty("--palette-editor-left");
            event.currentTarget.style.removeProperty("--palette-editor-top");
          }
        }}
      >
        <summary className="palette-editor-menu__anchor" aria-hidden="true" tabIndex={-1} />
        <PaletteEditor
          kind={kind}
          slot={slot}
          defaultSlot={defaultProfilePaletteSlot(kind, selectedIndex)}
          canDelete={canRemovePaletteSlot(palette)}
          onChange={(patch, group) => onUpdateSlot(selectedIndex, patch, group)}
          onResetSlot={(defaultSlot) => onUpdateSlot(selectedIndex, defaultSlot)}
          onDelete={() => onDelete(selectedIndex)}
          onClose={onCloseEditor}
          disabled={readOnly}
        />
      </details>
    </>
  );
}

/** A thickness slider whose drag or key hold is one undo step. */
function PaletteWidthRange({
  label,
  ariaLabel,
  min,
  max,
  step,
  value,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly ariaLabel: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
  readonly disabled: boolean;
  readonly onChange: (width: number, group: string) => void;
}) {
  const interaction = usePaletteInteractionGroup("palette-width");
  return (
    <label className="range-control">
      <span>{label}</span>
      <input
        aria-label={ariaLabel}
        title={ariaLabel}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onPointerDown={() => interaction.begin()}
        onPointerUp={() => window.setTimeout(interaction.end)}
        onKeyDown={() => interaction.begin()}
        onKeyUp={interaction.end}
        onBlur={interaction.end}
        onChange={(event) => onChange(Number(event.target.value), interaction.group())}
      />
      <output>{value}px</output>
    </label>
  );
}

function ToolbarToggle({
  label,
  ariaLabel = label,
  checked,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly ariaLabel?: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <label className="canvas-toolbar-toggle">
      <span>
        <strong>{label}</strong>
      </span>
      <input
        className="toggle-switch__input"
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="toggle-switch__track" aria-hidden="true">
        <span className="toggle-switch__thumb" />
      </span>
    </label>
  );
}

function PaletteEditor({
  kind,
  slot,
  defaultSlot,
  canDelete,
  onChange,
  onResetSlot,
  onDelete,
  onClose,
  disabled,
}: {
  readonly kind: DrawingPaletteKind;
  readonly slot: DrawingPaletteSlot;
  /** The built-in style at this position; added colors past the built-in ones have none. */
  readonly defaultSlot: DrawingPaletteSlot | undefined;
  readonly canDelete: boolean;
  readonly onChange: (patch: Partial<DrawingPaletteSlot>, group?: string) => void;
  readonly onResetSlot: (defaultSlot: DrawingPaletteSlot) => void;
  readonly onDelete: () => void;
  readonly onClose: () => void;
  readonly disabled: boolean;
}) {
  const [hexValue, setHexValue] = useState(slot.color);
  const [dragging, setDragging] = useState(false);
  const activeInteractionRef = useRef<string | undefined>(undefined);
  const highlighter = kind === "highlighter";
  const validHex = /^#[0-9a-fA-F]{6}$/u.test(hexValue);
  const widthMin =
    kind === "shape" ? DRAWING_WIDTH_MIN : highlighter ? HIGHLIGHTER_WIDTH_MIN : INK_WIDTH_MIN;
  const widthMax =
    kind === "shape" ? SHAPE_WIDTH_MAX : highlighter ? HIGHLIGHTER_WIDTH_MAX : INK_WIDTH_MAX;
  const widthStep = highlighter ? HIGHLIGHTER_WIDTH_STEP : 1;
  useEffect(() => setHexValue(slot.color), [slot.color]);
  useEffect(() => {
    const stopInteraction = () => {
      setDragging(false);
      window.setTimeout(() => {
        activeInteractionRef.current = undefined;
      });
    };
    window.addEventListener("pointerup", stopInteraction);
    window.addEventListener("pointercancel", stopInteraction);
    return () => {
      window.removeEventListener("pointerup", stopInteraction);
      window.removeEventListener("pointercancel", stopInteraction);
    };
  }, []);

  const beginInteraction = () => {
    const existing = activeInteractionRef.current;
    if (existing !== undefined) return existing;
    const next = `${kind}-palette-edit-${++nextPaletteInteractionId}`;
    activeInteractionRef.current = next;
    return next;
  };
  const endInteraction = () => {
    activeInteractionRef.current = undefined;
    setDragging(false);
  };
  const updateForInteraction = (patch: Partial<DrawingPaletteSlot>, finish = false) => {
    const started = activeInteractionRef.current === undefined;
    const group = beginInteraction();
    onChange(patch, group);
    if (finish || started) endInteraction();
  };

  const commitHex = () => {
    if (!validHex) {
      setHexValue(slot.color);
      endInteraction();
      return;
    }
    updateForInteraction({ color: hexValue }, true);
  };

  return (
    <div
      className="palette-editor"
      data-animated-menu
      role="dialog"
      aria-label={`${kind} palette color editor`}
    >
      <div className="palette-editor__header">
        <strong>Edit palette color</strong>
        <button type="button" aria-label="Close palette editor" onClick={onClose}>
          Done
        </button>
      </div>
      <div className="palette-editor__color-grid" aria-label="Common color palette">
        {PREDEFINED_COLOR_MATRIX.flat().map((color, index) => (
          <button
            key={`${color}-${index}`}
            type="button"
            className="palette-color-swatch"
            style={{ backgroundColor: color }}
            aria-label={`Select palette color ${color}`}
            aria-pressed={slot.color.toLowerCase() === color}
            disabled={disabled}
            onPointerDown={(event) => {
              event.preventDefault();
              setDragging(true);
              onChange({ color }, beginInteraction());
            }}
            onPointerEnter={() => {
              if (dragging) onChange({ color }, beginInteraction());
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              updateForInteraction({ color }, true);
            }}
          />
        ))}
      </div>
      <div className="palette-editor__exact-color">
        <label>
          <span>Hex</span>
          <input
            type="text"
            value={hexValue}
            aria-label="Exact hex color"
            disabled={disabled}
            inputMode="text"
            spellCheck={false}
            onChange={(event) => setHexValue(event.target.value)}
            onBlur={commitHex}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              commitHex();
            }}
          />
        </label>
        <input
          type="color"
          value={slot.color}
          aria-label="Use color picker"
          disabled={disabled}
          onPointerDown={() => beginInteraction()}
          onPointerUp={() => window.setTimeout(endInteraction)}
          onChange={(event) => {
            setHexValue(event.target.value);
            const started = activeInteractionRef.current === undefined;
            onChange({ color: event.target.value }, beginInteraction());
            if (started) endInteraction();
          }}
        />
      </div>
      <label className="palette-editor__range">
        <span>{highlighter ? "Height" : "Thickness"}</span>
        <input
          type="range"
          min={widthMin}
          max={widthMax}
          step={widthStep}
          value={slot.width}
          aria-label={`Palette ${highlighter ? "height" : "thickness"}`}
          disabled={disabled}
          onPointerDown={() => beginInteraction()}
          onPointerUp={() => window.setTimeout(endInteraction)}
          onKeyDown={() => beginInteraction()}
          onKeyUp={endInteraction}
          onBlur={endInteraction}
          onChange={(event) => updateForInteraction({ width: Number(event.target.value) })}
        />
        <output>{slot.width}</output>
      </label>
      <label className="palette-editor__range">
        <span>Opacity</span>
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={slot.opacity}
          aria-label="Palette opacity"
          disabled={disabled}
          onPointerDown={() => beginInteraction()}
          onPointerUp={() => window.setTimeout(endInteraction)}
          onKeyDown={() => beginInteraction()}
          onKeyUp={endInteraction}
          onBlur={endInteraction}
          onChange={(event) => updateForInteraction({ opacity: Number(event.target.value) })}
        />
        <output>{Math.round(slot.opacity * 100)}%</output>
      </label>
      <div className="palette-editor__actions">
        {defaultSlot !== undefined && (
          <button
            type="button"
            disabled={
              disabled ||
              (slot.color === defaultSlot.color &&
                slot.width === defaultSlot.width &&
                slot.opacity === defaultSlot.opacity)
            }
            onClick={() => onResetSlot(defaultSlot)}
          >
            Reset color
          </button>
        )}
        <button
          type="button"
          className="palette-editor__delete"
          title={
            canDelete ? "Remove this color from the palette" : "A palette keeps at least one color"
          }
          disabled={disabled || !canDelete}
          onClick={onDelete}
        >
          Delete color
        </button>
      </div>
    </div>
  );
}

// Seven 12-swatch rows; columns of the hue rows share a hue family.
const PREDEFINED_COLOR_MATRIX = [
  // Grayscale ramp.
  [
    "#000000",
    "#1f1f1f",
    "#333333",
    "#4a4a4a",
    "#616161",
    "#7a7a7a",
    "#949494",
    "#adadad",
    "#c7c7c7",
    "#dedede",
    "#f0f0f0",
    "#ffffff",
  ],
  // Deep hues: red, orange, amber, yellow, lime, green, teal, cyan, blue, indigo, violet, pink.
  [
    "#7f1d1d",
    "#7c2d12",
    "#78350f",
    "#713f12",
    "#365314",
    "#14532d",
    "#134e4a",
    "#164e63",
    "#1e3a8a",
    "#312e81",
    "#4c1d95",
    "#831843",
  ],
  // Strong hues.
  [
    "#dc2626",
    "#ea580c",
    "#d97706",
    "#ca8a04",
    "#65a30d",
    "#16a34a",
    "#0d9488",
    "#0891b2",
    "#2563eb",
    "#4f46e5",
    "#7c3aed",
    "#db2777",
  ],
  // Bright hues.
  [
    "#f87171",
    "#fb923c",
    "#fbbf24",
    "#facc15",
    "#a3e635",
    "#4ade80",
    "#2dd4bf",
    "#22d3ee",
    "#60a5fa",
    "#818cf8",
    "#a78bfa",
    "#f472b6",
  ],
  // Soft hues.
  [
    "#fca5a5",
    "#fdba74",
    "#fcd34d",
    "#fde047",
    "#bef264",
    "#86efac",
    "#5eead4",
    "#67e8f9",
    "#93c5fd",
    "#a5b4fc",
    "#c4b5fd",
    "#f9a8d4",
  ],
  // Earth and skin tones, dark to light.
  [
    "#3b2314",
    "#5c3a21",
    "#7b4b2a",
    "#8b5a2b",
    "#a0522d",
    "#b5651d",
    "#c68642",
    "#d2a679",
    "#e0ac69",
    "#f1c27d",
    "#ffdbac",
    "#eac8a8",
  ],
  // Muted tones: burgundy, terracotta, ochre, mustard, olive, sage, slate, muted teal, navy, slate blue, plum, dusty rose.
  [
    "#800020",
    "#e2725b",
    "#cc7722",
    "#c9a227",
    "#6b8e23",
    "#8a9a5b",
    "#2f4f4f",
    "#5f8a8b",
    "#1f2a44",
    "#4b5d8a",
    "#6e4a7e",
    "#b4838a",
  ],
] as const;

const MARKDOWN_COLOR_LABELS: Readonly<Record<MarkdownColorKey, string>> = {
  text: "Body text",
  heading1: "Heading 1",
  heading2: "Heading 2",
  heading3: "Heading 3",
  heading4: "Heading 4",
  heading5: "Heading 5",
  heading6: "Heading 6",
  bold: "Bold",
  italic: "Italic",
  link: "Links",
  inlineCode: "Inline code",
  codeBlock: "Code blocks",
  codeBackground: "Code background",
  blockquote: "Block quotes",
  math: "Math",
  footnote: "Footnotes",
  highlightBackground: "Highlight background",
};

const DEFAULT_NAMED_MARKDOWN_COLORS: MarkdownColors = {
  text: { light: "#27252b", dark: "#eceeea" },
  heading1: { light: "#27252b", dark: "#eceeea" },
  heading2: { light: "#27252b", dark: "#eceeea" },
  heading3: { light: "#27252b", dark: "#eceeea" },
  heading4: { light: "#27252b", dark: "#eceeea" },
  heading5: { light: "#27252b", dark: "#eceeea" },
  heading6: { light: "#27252b", dark: "#eceeea" },
  bold: { light: "#27252b", dark: "#eceeea" },
  italic: { light: "#27252b", dark: "#eceeea" },
  link: { light: "#2a6247", dark: "#afd0bb" },
  inlineCode: { light: "#27252b", dark: "#eceeea" },
  codeBlock: { light: "#27252b", dark: "#eceeea" },
  codeBackground: DEFAULT_MARKDOWN_CODE_BACKGROUND_COLORS,
  blockquote: { light: "#59645c", dark: "#a4a7a1" },
  math: { light: "#27252b", dark: "#eceeea" },
  footnote: { light: "#27252b", dark: "#eceeea" },
  highlightBackground: { light: "#fff1a8", dark: "#75651f" },
};

const MARKDOWN_COLOR_MODES = ["light", "dark"] as const;
type MarkdownColorMode = (typeof MARKDOWN_COLOR_MODES)[number];
const MARKDOWN_COLOR_MODE_LABELS: Readonly<Record<MarkdownColorMode, string>> = {
  light: "Light mode",
  dark: "Dark mode",
};

function MarkdownColorStyleEditor({
  library,
  disabled,
  onChange,
  onDelete,
}: {
  readonly library: MarkdownColorStyleLibrary;
  readonly disabled: boolean;
  readonly onChange: (library: MarkdownColorStyleLibrary, group?: string) => void;
  readonly onDelete: (styleId: string) => void;
}) {
  const [selectedId, setSelectedId] = useState("");
  const selected = library.styles.find((style) => style.id === selectedId);
  const [nameDraft, setNameDraft] = useState("");
  const activeColorInteractionRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (selectedId !== "" && selected === undefined) setSelectedId("");
  }, [selected, selectedId]);
  useEffect(() => setNameDraft(selected?.name ?? ""), [selected?.name]);
  useEffect(() => {
    const stopInteraction = () => {
      window.setTimeout(() => {
        activeColorInteractionRef.current = undefined;
      });
    };
    window.addEventListener("pointerup", stopInteraction);
    window.addEventListener("pointercancel", stopInteraction);
    return () => {
      window.removeEventListener("pointerup", stopInteraction);
      window.removeEventListener("pointercancel", stopInteraction);
    };
  }, []);

  const beginColorInteraction = () => {
    const existing = activeColorInteractionRef.current;
    if (existing !== undefined) return existing;
    const next = `markdown-style-color-edit-${++nextMarkdownColorInteractionId}`;
    activeColorInteractionRef.current = next;
    return next;
  };
  const endColorInteraction = () => {
    activeColorInteractionRef.current = undefined;
  };
  const colorInteractionGroup = () => {
    const started = activeColorInteractionRef.current === undefined;
    const group = beginColorInteraction();
    if (started) endColorInteraction();
    return group;
  };

  const updateSelected = (patch: Partial<MarkdownColorStyle>, group?: string) => {
    if (selected === undefined) return;
    onChange(
      {
        ...library,
        styles: library.styles.map((style) =>
          style.id === selected.id ? { ...style, ...patch } : style,
        ),
      },
      group,
    );
  };
  const createStyle = () => {
    const id = crypto.randomUUID();
    const taken = new Set(library.styles.map((style) => style.name.toLowerCase()));
    let suffix = 1;
    let name = "New style";
    while (taken.has(name.toLocaleLowerCase())) name = `New style ${++suffix}`;
    onChange({
      ...library,
      styles: [...library.styles, { id, name, colors: DEFAULT_NAMED_MARKDOWN_COLORS }],
    });
    setSelectedId(id);
  };
  const commitName = () => {
    if (selected === undefined) return;
    const name = nameDraft.trim();
    const duplicate = library.styles.some(
      (style) => style.id !== selected.id && style.name.toLowerCase() === name.toLowerCase(),
    );
    if (name.length === 0 || name.length > 80 || duplicate) {
      setNameDraft(selected.name);
      return;
    }
    if (name !== selected.name) updateSelected({ name });
  };
  const displayColors = selected?.colors ?? DEFAULT_NAMED_MARKDOWN_COLORS;

  return (
    <div
      className="markdown-style-editor"
      data-animated-menu
      role="dialog"
      aria-label="Markdown color styles"
    >
      <div className="markdown-style-editor__sidebar">
        <strong>Markdown styles</strong>
        <button
          type="button"
          className={selectedId === "" ? "is-selected" : ""}
          onClick={() => setSelectedId("")}
        >
          Original
        </button>
        {library.styles.map((style) => (
          <button
            key={style.id}
            type="button"
            className={style.id === selectedId ? "is-selected" : ""}
            onClick={() => setSelectedId(style.id)}
          >
            {style.name}
          </button>
        ))}
        <button type="button" disabled={disabled} onClick={createStyle}>
          + New style
        </button>
      </div>
      <div className="markdown-style-editor__main">
        <div className="markdown-style-editor__header">
          {selected === undefined ? (
            <strong>Original</strong>
          ) : (
            <input
              aria-label="Style name"
              value={nameDraft}
              disabled={disabled}
              onChange={(event) => setNameDraft(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                commitName();
                event.currentTarget.blur();
              }}
            />
          )}
          <label className="toggle-switch settings-toggle markdown-style-editor__default-toggle">
            <input
              className="toggle-switch__input"
              type="checkbox"
              aria-label="Default for new text boxes"
              checked={(library.defaultStyleId ?? "") === selectedId}
              disabled={disabled || selectedId === ""}
              onChange={(event) => {
                if (event.target.checked) onChange({ ...library, defaultStyleId: selectedId });
                else onChange({ styles: library.styles });
              }}
            />
            <span className="toggle-switch__track" aria-hidden="true">
              <span className="toggle-switch__thumb" />
            </span>
            <span className="toggle-switch__label">Default for new text boxes</span>
          </label>
          {selected !== undefined && (
            <button type="button" disabled={disabled} onClick={() => onDelete(selected.id)}>
              Delete
            </button>
          )}
        </div>
        {selected === undefined && <p>Original follows the active application theme.</p>}
        <div className="markdown-style-editor__colors">
          {[0, 1].map((column) => (
            <div className="markdown-style-editor__color-head" key={column} aria-hidden="true">
              <span />
              <span>Light</span>
              <span>Dark</span>
            </div>
          ))}
          {MARKDOWN_COLOR_KEYS.map((key) => (
            <div className="markdown-style-editor__color-row" key={key}>
              <span>{MARKDOWN_COLOR_LABELS[key]}</span>
              <div className="markdown-style-editor__color-pair">
                {MARKDOWN_COLOR_MODES.map((mode) => (
                  <input
                    key={mode}
                    type="color"
                    aria-label={`${MARKDOWN_COLOR_LABELS[key]} ${MARKDOWN_COLOR_MODE_LABELS[mode]} color`}
                    title={`${MARKDOWN_COLOR_LABELS[key]} ${MARKDOWN_COLOR_MODE_LABELS[mode]} color`}
                    value={displayColors[key][mode]}
                    disabled={disabled || selected === undefined}
                    onPointerDown={() => beginColorInteraction()}
                    onPointerUp={() => window.setTimeout(endColorInteraction)}
                    onKeyDown={() => beginColorInteraction()}
                    onKeyUp={endColorInteraction}
                    onBlur={endColorInteraction}
                    onChange={(event) => {
                      updateSelected(
                        {
                          colors: {
                            ...displayColors,
                            [key]: { ...displayColors[key], [mode]: event.target.value },
                          },
                        },
                        colorInteractionGroup(),
                      );
                    }}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function isShapeTool(value: DrawingTool | "picture-in-picture"): value is ShapeToolName {
  return (
    value === "line" ||
    value === "arrow" ||
    value === "curved-arrow" ||
    value === "rectangle" ||
    value === "ellipse"
  );
}

function ShapeToolIcon({ shapeTool }: { readonly shapeTool: ShapeToolName }) {
  switch (shapeTool) {
    case "line":
      return <LineToolIcon />;
    case "arrow":
      return <ArrowToolIcon />;
    case "curved-arrow":
      return <CurvedArrowToolIcon />;
    case "rectangle":
      return <RectangleToolIcon />;
    case "ellipse":
      return <EllipseToolIcon />;
  }
}

function LineToolIcon() {
  return (
    <ToolIcon>
      <path d="m5 19 14-14" />
    </ToolIcon>
  );
}

function ArrowToolIcon() {
  return (
    <ToolIcon>
      <path d="m5 19 14-14m-8.5 0H19v8.5" />
    </ToolIcon>
  );
}

function CurvedArrowToolIcon() {
  return (
    <ToolIcon>
      <path d="M5 19c0-8 4-12 13-12m-4-4 4 4-4 4" />
    </ToolIcon>
  );
}

function RectangleToolIcon() {
  return (
    <ToolIcon>
      <rect x="4.5" y="5.5" width="15" height="13" rx="1.25" />
    </ToolIcon>
  );
}

function EllipseToolIcon() {
  return (
    <ToolIcon>
      <ellipse cx="12" cy="12" rx="7.5" ry="5.5" />
    </ToolIcon>
  );
}

function InsertSpaceIcon() {
  return (
    <ToolIcon>
      <path d="M7 20V4M3 8l4-4 4 4M17 4v16m-4-4 4 4 4-4" />
    </ToolIcon>
  );
}

function PictureInPictureIcon() {
  return (
    <ToolIcon>
      <rect x="3.5" y="4.5" width="13" height="13" rx="1.25" />
      <rect x="10.5" y="10.5" width="10" height="9" rx="1.25" fill="var(--app-surface)" />
    </ToolIcon>
  );
}

function SelectToolIcon() {
  return (
    <ToolIcon>
      {/* A tailless arrowhead: a cursor tail is too thin to read cleanly at toolbar size. */}
      <path d="M4.5 4.5 19.8 10.7l-6.6 2.5-2.5 6.6Z" />
    </ToolIcon>
  );
}

function HandToolIcon() {
  return (
    <ToolIcon>
      <path d="M7.2 11V6.3a1.3 1.3 0 1 1 2.6 0V11m0 0V4.8a1.3 1.3 0 1 1 2.6 0V11m0 0V6.1a1.3 1.3 0 1 1 2.6 0V12m0 0V8.2a1.3 1.3 0 1 1 2.6 0v6.4c0 3.5-2.8 6.3-6.3 6.3H10c-1.6 0-2.8-.7-3.7-1.9L4.4 16a1.5 1.5 0 0 1 2.3-1.9l.5.6V11Z" />
    </ToolIcon>
  );
}

function MoreToolsIcon() {
  return (
    <ToolIcon>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
      <path d="M16.75 13.5v6.5M13.5 16.75H20" />
    </ToolIcon>
  );
}

function EditMenuIcon() {
  return (
    <ToolIcon>
      <rect x="4" y="7" width="10" height="13" rx="1.6" />
      <path d="M8 4h10.4A1.6 1.6 0 0 1 20 5.6V16" />
    </ToolIcon>
  );
}

function ArrangeIcon({
  direction,
  toEdge,
}: {
  readonly direction: "left" | "right";
  readonly toEdge?: boolean;
}) {
  return (
    <ToolIcon>
      <g transform={direction === "right" ? "translate(24 0) scale(-1 1)" : undefined}>
        <path d="M20 12H6m6-6-6 6 6 6" />
        {toEdge && <path d="M3 5v14" />}
      </g>
    </ToolIcon>
  );
}

function UndoIcon() {
  return (
    <ToolIcon>
      <path d="M9 7 4 12l5 5" />
      <path d="M4.5 12H14a5.5 5.5 0 0 1 5.5 5.5" />
    </ToolIcon>
  );
}

function RedoIcon() {
  return (
    <ToolIcon>
      <path d="m15 7 5 5-5 5" />
      <path d="M19.5 12H10a5.5 5.5 0 0 0-5.5 5.5" />
    </ToolIcon>
  );
}

function ChainIcon() {
  return (
    <ToolIcon>
      <path d="m9.5 14.5 5-5M7.2 17.5l-1.1 1.1a3.3 3.3 0 0 1-4.7-4.7l3.2-3.2a3.3 3.3 0 0 1 4.7 0" />
      <path d="m16.8 6.5 1.1-1.1a3.3 3.3 0 0 1 4.7 4.7l-3.2 3.2a3.3 3.3 0 0 1-4.7 0" />
    </ToolIcon>
  );
}

function BrokenChainIcon() {
  return (
    <ToolIcon>
      <path d="m8.5 15.5-2.4 2.4a3.3 3.3 0 0 1-4.7-4.7l3.2-3.2a3.3 3.3 0 0 1 4.7 0M15.5 8.5l2.4-2.4a3.3 3.3 0 0 1 4.7 4.7l-3.2 3.2a3.3 3.3 0 0 1-4.7 0M9.5 14.5l5-5" />
      <path d="m9 9 6 6" strokeDasharray="1.5 2" />
    </ToolIcon>
  );
}

function CopyIcon() {
  return (
    <ToolIcon>
      <rect x="8" y="8" width="11" height="11" rx="1.5" />
      <path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" />
    </ToolIcon>
  );
}

function PasteIcon() {
  return (
    <ToolIcon>
      <path d="M8 7h8v12H8z" />
      <path d="M10 7V5h4v2M10 12h4M10 15h4" />
    </ToolIcon>
  );
}

function DeleteIcon() {
  return (
    <ToolIcon>
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7" />
    </ToolIcon>
  );
}

function FullscreenEnterIcon() {
  return (
    <ToolIcon>
      <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />
    </ToolIcon>
  );
}

function FullscreenExitIcon() {
  return (
    <ToolIcon>
      <path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" />
    </ToolIcon>
  );
}
