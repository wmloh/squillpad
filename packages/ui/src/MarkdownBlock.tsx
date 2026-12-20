import { DEFAULT_MARKDOWN_FONT_SIZE, type MarkdownColorStyle } from "@squillpad/core-model";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";

import { markdownBlockHeightFromContent } from "./markdown-layout";
import { Dropdown } from "./Dropdown";
import { MarkdownPreview } from "./MarkdownPreview";
import {
  useMarkdownEditor,
  type MarkdownCheckStatus,
  type MarkdownEditorPhase,
} from "./useMarkdownEditor";
import { calculateMarkdownEditorKeyboardAdjustment } from "./markdown-keyboard";
import { MOTION_LAYOUT_MS } from "./motion";
import { TemplateIcon } from "./canvas-tool-icons";
import { TableGridEditor } from "./TableGridEditor";
import { useEscapeLayer } from "./escape-stack";
import { ToolIcon } from "./ToolIcon";

const MARKDOWN_EDITOR_ENTER_DURATION_MS = MOTION_LAYOUT_MS;
const MARKDOWN_EDITOR_EXIT_DURATION_MS = MOTION_LAYOUT_MS;
const MARKDOWN_EDITOR_KEYBOARD_OFFSET_PROPERTY = "--markdown-editor-keyboard-offset-y";
const MARKDOWN_EDITOR_KEYBOARD_MAX_HEIGHT_PROPERTY = "--markdown-editor-keyboard-max-height";

const MARKDOWN_EDITOR_LAYOUT_PREFIX = "squillpad:markdown-editor-layout:";

interface MarkdownEditorLayout {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function readMarkdownEditorLayout(key: string): MarkdownEditorLayout | undefined {
  try {
    const raw = window.sessionStorage.getItem(MARKDOWN_EDITOR_LAYOUT_PREFIX + key);
    if (raw === null) return undefined;
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object") return undefined;
    const layout = value as Record<string, unknown>;
    if (
      [layout.left, layout.top, layout.width, layout.height].some(
        (part) => typeof part !== "number" || !Number.isFinite(part),
      )
    )
      return undefined;
    return layout as unknown as MarkdownEditorLayout;
  } catch {
    return undefined;
  }
}

function writeMarkdownEditorLayout(key: string, layout: MarkdownEditorLayout): void {
  try {
    window.sessionStorage.setItem(MARKDOWN_EDITOR_LAYOUT_PREFIX + key, JSON.stringify(layout));
  } catch {
    // Editing stays available when session storage is disabled or full.
  }
}

function clampMarkdownEditorLayout(
  layout: MarkdownEditorLayout,
  surfaceWidth: number,
  surfaceHeight: number,
): MarkdownEditorLayout {
  const width = Math.min(Math.max(layout.width, Math.min(280, surfaceWidth)), surfaceWidth);
  const height = Math.min(Math.max(layout.height, Math.min(180, surfaceHeight)), surfaceHeight);
  return {
    left: Math.min(Math.max(layout.left, 0), Math.max(0, surfaceWidth - width)),
    top: Math.min(Math.max(layout.top, 0), Math.max(0, surfaceHeight - height)),
    width,
    height,
  };
}

function markdownEditorLayoutsDiffer(a: MarkdownEditorLayout, b: MarkdownEditorLayout): boolean {
  return (
    Math.abs(a.left - b.left) > 0.5 ||
    Math.abs(a.top - b.top) > 0.5 ||
    Math.abs(a.width - b.width) > 0.5 ||
    Math.abs(a.height - b.height) > 0.5
  );
}

export interface MarkdownBlockProps {
  readonly editorLayoutKey?: string;
  readonly captureDoubleClickCaret?: boolean;
  readonly activeSearchMatch?: number;
  readonly boxOpacity: number;
  readonly editing: boolean;
  readonly onChange: (source: string) => void;
  readonly onCommit: (source: string) => void;
  readonly onFinishEditing: () => void;
  readonly onHeightChange: (height: number) => void;
  readonly onAddTextGroupBlock?: () => void;
  readonly onCreateTextGroup?: () => void;
  readonly onDetachTextGroupBlock?: () => void;
  readonly editorPortalTarget?: HTMLElement | null;
  readonly searchMatchOffset?: number;
  readonly searchQuery?: string;
  readonly source: string;
  readonly textGroupId?: string;
  readonly fontSize?: number;
  readonly theme?: "light" | "dark";
  readonly colorStyle?: MarkdownColorStyle;
  readonly colorStyles?: readonly MarkdownColorStyle[];
  readonly markdownStyleId?: string;
  readonly onMarkdownStyleChange?: (styleId: string | undefined) => void;
}

/** Source editor and rendered view for one spatial Markdown object. */
export function MarkdownBlock({
  editorLayoutKey,
  captureDoubleClickCaret = false,
  activeSearchMatch,
  boxOpacity,
  editing,
  onChange,
  onCommit,
  onFinishEditing,
  onHeightChange,
  onAddTextGroupBlock,
  onCreateTextGroup,
  onDetachTextGroupBlock,
  editorPortalTarget,
  searchMatchOffset = 0,
  searchQuery = "",
  source,
  textGroupId,
  fontSize = DEFAULT_MARKDOWN_FONT_SIZE,
  theme = "light",
  colorStyle,
  colorStyles = [],
  markdownStyleId,
  onMarkdownStyleChange,
}: MarkdownBlockProps) {
  const blockRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const pendingCaretOffsetRef = useRef<number | undefined>(undefined);
  const onHeightChangeRef = useRef(onHeightChange);
  onHeightChangeRef.current = onHeightChange;
  const [editorLayout, setEditorLayout] = useState<MarkdownEditorLayout | undefined>(() =>
    editing && editorLayoutKey !== undefined
      ? readMarkdownEditorLayout(editorLayoutKey)
      : undefined,
  );
  const editorDragRef = useRef<
    | {
        pointerId: number;
        mode: "move" | "resize";
        startX: number;
        startY: number;
        layout: MarkdownEditorLayout;
        changed: boolean;
      }
    | undefined
  >(undefined);
  const [editorPhase, setEditorPhase] = useState<MarkdownEditorPhase>(
    editing ? "opening" : "closed",
  );

  useLayoutEffect(() => {
    if (editing)
      setEditorLayout(
        editorLayoutKey === undefined ? undefined : readMarkdownEditorLayout(editorLayoutKey),
      );
  }, [editing, editorLayoutKey]);

  useEffect(() => {
    if (!editing) pendingCaretOffsetRef.current = undefined;
  }, [editing]);

  const editorSurface = () => {
    const editor = editorRef.current;
    return (
      editorPortalTarget ??
      (editor?.offsetParent instanceof HTMLElement
        ? editor.offsetParent
        : blockRef.current?.parentElement)
    );
  };
  const editorBounds = (): MarkdownEditorLayout | undefined => {
    const editor = editorRef.current;
    const surface = editorSurface();
    if (editor === null || surface === null || surface === undefined) return undefined;
    const rect = editor.getBoundingClientRect();
    const parent = surface.getBoundingClientRect();
    return {
      left: rect.left - parent.left,
      top: rect.top - parent.top,
      width: rect.width,
      height: rect.height,
    };
  };
  const applyEditorLayout = (layout: MarkdownEditorLayout) => {
    const editor = editorRef.current;
    if (editor === null) return;
    editor.classList.add("is-custom-layout");
    editor.style.left = `${layout.left}px`;
    editor.style.top = `${layout.top}px`;
    editor.style.width = `${layout.width}px`;
    editor.style.height = `${layout.height}px`;
  };
  const saveEditorLayout = (layout: MarkdownEditorLayout) => {
    setEditorLayout(layout);
    if (editorLayoutKey !== undefined) writeMarkdownEditorLayout(editorLayoutKey, layout);
  };
  const startEditorDrag = (event: ReactPointerEvent<HTMLElement>, mode: "move" | "resize") => {
    if (event.button !== 0 || editorPhase !== "open") return;
    const bounds = editorBounds();
    if (bounds === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    editorDragRef.current = {
      pointerId: event.pointerId,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      layout: bounds,
      changed: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveEditorDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = editorDragRef.current;
    const surface = editorSurface();
    if (drag?.pointerId !== event.pointerId || surface === null || surface === undefined) return;
    const next = clampMarkdownEditorLayout(
      {
        ...drag.layout,
        left:
          drag.mode === "move" ? drag.layout.left + event.clientX - drag.startX : drag.layout.left,
        top: drag.mode === "move" ? drag.layout.top + event.clientY - drag.startY : drag.layout.top,
        width:
          drag.mode === "resize"
            ? drag.layout.width + event.clientX - drag.startX
            : drag.layout.width,
        height:
          drag.mode === "resize"
            ? drag.layout.height + event.clientY - drag.startY
            : drag.layout.height,
      },
      surface.clientWidth,
      surface.clientHeight,
    );
    if (!markdownEditorLayoutsDiffer(next, drag.layout)) return;
    drag.changed = true;
    applyEditorLayout(next);
  };
  const finishEditorDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (editorDragRef.current?.pointerId !== event.pointerId) return;
    const changed = editorDragRef.current.changed;
    editorDragRef.current = undefined;
    if (!changed) return;
    const bounds = editorBounds();
    if (bounds !== undefined) saveEditorLayout(bounds);
  };
  useEffect(() => {
    if (editing) {
      setEditorPhase((current) =>
        current === "closed" || current === "closing" ? "opening" : current,
      );
      const timer = window.setTimeout(
        () => setEditorPhase("open"),
        MARKDOWN_EDITOR_ENTER_DURATION_MS,
      );
      return () => window.clearTimeout(timer);
    }
    setEditorPhase((current) => (current === "closed" ? current : "closing"));
    return undefined;
  }, [editing]);

  useEffect(() => {
    if (editorPhase !== "closing") return;
    const timer = window.setTimeout(
      () => setEditorPhase("closed"),
      MARKDOWN_EDITOR_EXIT_DURATION_MS,
    );
    return () => window.clearTimeout(timer);
  }, [editorPhase]);

  useLayoutEffect(() => {
    const block = blockRef.current;
    const content = contentRef.current;
    if (block === null || content === null) return;
    const style = getComputedStyle(block);
    const verticalPadding = cssPixels(style.paddingTop) + cssPixels(style.paddingBottom);
    const verticalBorder = cssPixels(style.borderTopWidth) + cssPixels(style.borderBottomWidth);
    const report = () => {
      const height = markdownBlockHeightFromContent(
        content.scrollHeight,
        verticalPadding,
        verticalBorder,
      );
      if (height !== undefined) onHeightChangeRef.current(height);
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(content);
    return () => observer.disconnect();
  }, [editing, fontSize, source]);

  useLayoutEffect(() => {
    if (editorPhase === "closed") return;
    const block = blockRef.current;
    const editor = editorRef.current;
    if (block === null || editor === null) return;
    const containingBlock =
      editor.offsetParent instanceof HTMLElement
        ? editor.offsetParent
        : (editorPortalTarget ?? block.parentElement);
    if (containingBlock === null || containingBlock === undefined) return;

    // Measure the settled editor so both animation endpoints use painted coordinates.
    const previousAnimation = editor.style.animation;
    const previousTransform = editor.style.transform;
    editor.style.animation = "none";
    editor.style.transform =
      "translate3d(var(--markdown-editor-anchor-x), calc(var(--markdown-editor-anchor-y, -50%) + var(--markdown-editor-keyboard-offset-y)), 0) scale(1)";
    const blockRect = block.getBoundingClientRect();
    const editorRect = editor.getBoundingClientRect();
    editor.style.animation = previousAnimation;
    editor.style.transform = previousTransform;
    if (editorRect.width <= 0 || editorRect.height <= 0) return;
    const editorCenterX = editorRect.left + editorRect.width / 2;
    const editorCenterY = editorRect.top + editorRect.height / 2;
    editor.style.setProperty(
      "--markdown-editor-origin-x",
      `${blockRect.left + blockRect.width / 2 - editorCenterX}px`,
    );
    editor.style.setProperty(
      "--markdown-editor-origin-y",
      `${blockRect.top + blockRect.height / 2 - editorCenterY}px`,
    );
    editor.style.setProperty(
      "--markdown-editor-origin-scale-x",
      String(blockRect.width / editorRect.width),
    );
    editor.style.setProperty(
      "--markdown-editor-origin-scale-y",
      String(blockRect.height / editorRect.height),
    );
  }, [editorPhase, editorPortalTarget, editorLayout]);

  useLayoutEffect(() => {
    if (editorPhase === "closed" || editorLayout === undefined) return;
    const editor = editorRef.current;
    const surface =
      editorPortalTarget ??
      (editor?.offsetParent instanceof HTMLElement
        ? editor.offsetParent
        : blockRef.current?.parentElement);
    if (surface === null || surface === undefined) return;
    const update = () =>
      applyEditorLayout(
        clampMarkdownEditorLayout(editorLayout, surface.clientWidth, surface.clientHeight),
      );
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(surface);
    return () => observer.disconnect();
  }, [editorPhase, editorLayout, editorPortalTarget]);

  useEffect(() => {
    if (editorPhase === "closed") return;
    const block = blockRef.current;
    const editor = editorRef.current;
    if (block === null || editor === null) return;
    const surface =
      editorPortalTarget ??
      (editor.offsetParent instanceof HTMLElement ? editor.offsetParent : block.parentElement);
    if (surface === null || surface === undefined) return;

    const visualViewport = window.visualViewport ?? null;
    const virtualKeyboard = getVirtualKeyboard();
    let frame: number | undefined;

    const update = () => {
      frame = undefined;
      const currentEditor = editorRef.current;
      if (currentEditor === null) return;
      const currentBlock = blockRef.current;
      const currentSurface =
        editorPortalTarget ??
        (currentEditor.offsetParent instanceof HTMLElement
          ? currentEditor.offsetParent
          : currentBlock?.parentElement);
      if (currentBlock === null || currentBlock === undefined) return;
      if (currentSurface === null || currentSurface === undefined) return;

      const viewportRect = visibleViewportRect(visualViewport, virtualKeyboard);
      const surfaceRect = currentSurface.getBoundingClientRect();
      const currentOffsetY = cssPixels(
        currentEditor.style.getPropertyValue(MARKDOWN_EDITOR_KEYBOARD_OFFSET_PROPERTY),
      );
      const sizeAdjustment = calculateMarkdownEditorKeyboardAdjustment(
        currentEditor.getBoundingClientRect(),
        surfaceRect,
        viewportRect,
        currentOffsetY,
      );
      if (sizeAdjustment.maxHeight === undefined) {
        currentEditor.style.removeProperty(MARKDOWN_EDITOR_KEYBOARD_MAX_HEIGHT_PROPERTY);
      } else {
        currentEditor.style.setProperty(
          MARKDOWN_EDITOR_KEYBOARD_MAX_HEIGHT_PROPERTY,
          `${sizeAdjustment.maxHeight}px`,
        );
      }
      const adjustment = calculateMarkdownEditorKeyboardAdjustment(
        currentEditor.getBoundingClientRect(),
        surfaceRect,
        viewportRect,
        currentOffsetY,
      );
      currentEditor.style.setProperty(
        MARKDOWN_EDITOR_KEYBOARD_OFFSET_PROPERTY,
        `${adjustment.offsetY}px`,
      );
    };
    const scheduleUpdate = () => {
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(update);
    };
    const delayedUpdate = window.setTimeout(scheduleUpdate, MARKDOWN_EDITOR_ENTER_DURATION_MS);

    scheduleUpdate();
    editor.addEventListener("focusin", scheduleUpdate);
    visualViewport?.addEventListener("resize", scheduleUpdate);
    visualViewport?.addEventListener("scroll", scheduleUpdate);
    window.addEventListener("resize", scheduleUpdate);
    virtualKeyboard?.addEventListener("geometrychange", scheduleUpdate);

    return () => {
      window.clearTimeout(delayedUpdate);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      editor.removeEventListener("focusin", scheduleUpdate);
      visualViewport?.removeEventListener("resize", scheduleUpdate);
      visualViewport?.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      virtualKeyboard?.removeEventListener("geometrychange", scheduleUpdate);
      editor.style.removeProperty(MARKDOWN_EDITOR_KEYBOARD_OFFSET_PROPERTY);
      editor.style.removeProperty(MARKDOWN_EDITOR_KEYBOARD_MAX_HEIGHT_PROPERTY);
    };
  }, [editorPhase, editorPortalTarget]);

  const editor = (
    <div
      ref={editorRef}
      className={`markdown-editor-popover is-${editorPhase}${editorLayout === undefined ? "" : " is-custom-layout"}`}
      style={
        editorLayout === undefined
          ? undefined
          : {
              left: editorLayout.left,
              top: editorLayout.top,
              width: editorLayout.width,
              height: editorLayout.height,
            }
      }
      role="dialog"
      aria-label="Markdown source editor"
      data-canvas-editor="active"
      onAnimationEnd={(event) => {
        if (
          event.target === event.currentTarget &&
          event.animationName === "markdown-editor-close" &&
          editorPhase === "closing" &&
          !editing
        ) {
          setEditorPhase("closed");
        }
      }}
    >
      <CodeMirrorEditor
        {...(!editing || pendingCaretOffsetRef.current === undefined
          ? {}
          : { initialCaretOffset: pendingCaretOffsetRef.current })}
        editorPhase={editorPhase}
        onMovePointerDown={(event) => startEditorDrag(event, "move")}
        onMovePointerMove={moveEditorDrag}
        onMovePointerUp={finishEditorDrag}
        source={source}
        tableEditorPortalTarget={editorPortalTarget ?? null}
        onChange={onChange}
        onCommit={onCommit}
        onFinishEditing={onFinishEditing}
        {...(onAddTextGroupBlock === undefined ? {} : { onAddTextGroupBlock })}
        {...(onCreateTextGroup === undefined ? {} : { onCreateTextGroup })}
        {...(onDetachTextGroupBlock === undefined ? {} : { onDetachTextGroupBlock })}
        {...(textGroupId === undefined ? {} : { textGroupId })}
        colorStyles={colorStyles}
        {...(markdownStyleId === undefined ? {} : { markdownStyleId })}
        {...(onMarkdownStyleChange === undefined ? {} : { onMarkdownStyleChange })}
      />
      <button
        className="markdown-editor-resize-handle"
        type="button"
        aria-label="Resize Markdown editor"
        title="Drag to resize Markdown editor"
        onPointerDown={(event) => startEditorDrag(event, "resize")}
        onPointerMove={moveEditorDrag}
        onPointerUp={finishEditorDrag}
        onPointerCancel={finishEditorDrag}
      />
    </div>
  );

  return (
    <div
      ref={blockRef}
      className={`markdown-block ${editing ? "is-editing" : ""} ${colorStyle === undefined ? "" : "has-color-style"}`}
      data-canvas-editor={editing ? "active" : undefined}
      style={
        {
          "--markdown-box-opacity": boxOpacity,
          "--markdown-font-size": `${fontSize}px`,
          ...(colorStyle === undefined
            ? {}
            : Object.fromEntries(
                Object.entries(colorStyle.colors).map(([key, value]) => [
                  `--markdown-color-${key}`,
                  value[theme],
                ]),
              )),
        } as CSSProperties
      }
    >
      <div
        className="markdown-preview-layer"
        aria-hidden={editing || undefined}
        onDoubleClickCapture={(event) => {
          if (!captureDoubleClickCaret || editing) return;
          const target = event.target instanceof Element ? event.target : null;
          const marked = target?.closest<HTMLElement>("[data-markdown-source-end]");
          if (marked === undefined || marked === null || !contentRef.current?.contains(marked)) {
            pendingCaretOffsetRef.current = source.length;
            return;
          }
          const rawOffset = Number(marked.dataset.markdownSourceEnd);
          pendingCaretOffsetRef.current = Number.isFinite(rawOffset)
            ? Math.max(0, Math.min(rawOffset, source.length))
            : source.length;
        }}
      >
        <MarkdownPreview
          contentRef={contentRef}
          source={source}
          searchMatchOffset={searchMatchOffset}
          searchQuery={searchQuery}
          {...(activeSearchMatch === undefined ? {} : { activeSearchMatch })}
        />
      </div>
      {editorPhase !== "closed" &&
        (editorPortalTarget === null || editorPortalTarget === undefined
          ? editor
          : createPortal(editor, editorPortalTarget))}
    </div>
  );
}

interface VirtualKeyboardLike extends EventTarget {
  readonly boundingRect?: DOMRectReadOnly;
}

function getVirtualKeyboard(): VirtualKeyboardLike | undefined {
  if (typeof navigator === "undefined") return undefined;
  const candidate = (navigator as Navigator & { virtualKeyboard?: unknown }).virtualKeyboard;
  if (
    candidate === null ||
    typeof candidate !== "object" ||
    typeof (candidate as EventTarget).addEventListener !== "function"
  ) {
    return undefined;
  }
  return candidate as VirtualKeyboardLike;
}

function visibleViewportRect(
  visualViewport: VisualViewport | null,
  virtualKeyboard: VirtualKeyboardLike | undefined,
): { top: number; bottom: number } {
  if (visualViewport !== null) {
    const keyboardRect = virtualKeyboard?.boundingRect;
    const keyboardBottom =
      keyboardRect !== undefined && keyboardRect.height > 0 && keyboardRect.top > 0
        ? keyboardRect.top
        : Number.POSITIVE_INFINITY;
    return {
      top: visualViewport.offsetTop,
      bottom: Math.min(visualViewport.offsetTop + visualViewport.height, keyboardBottom),
    };
  }

  const keyboardRect = virtualKeyboard?.boundingRect;
  return {
    top: 0,
    bottom:
      keyboardRect !== undefined && keyboardRect.height > 0 ? keyboardRect.top : window.innerHeight,
  };
}

function cssPixels(value: string): number {
  const pixels = Number.parseFloat(value);
  return Number.isFinite(pixels) ? pixels : 0;
}

function MarkdownUndoIcon() {
  return (
    <svg className="markdown-editor-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}

function MarkdownRedoIcon() {
  return (
    <svg className="markdown-editor-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="m15 7 5 5-5 5M20 12H10a6 6 0 0 0-6 6"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}

function MarkdownCloseIcon() {
  return (
    <svg
      className="markdown-editor-icon markdown-editor-close-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="m7 7 10 10M17 7 7 17"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}

function MarkdownIssueArrowIcon({ direction }: { readonly direction: "up" | "down" }) {
  return (
    <svg className="markdown-editor-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d={direction === "up" ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"}
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}

function MarkdownCheckIcon() {
  return (
    <ToolIcon>
      <path d="M10 20H5V3h10l4 4v5M15 3v4h4M8 10h7M8 14h3" />
      <path d="m13 17 3 3 5-6" />
    </ToolIcon>
  );
}

function CreateTextGroupIcon() {
  return (
    <ToolIcon>
      <rect x="7" y="3.5" width="14" height="6.5" rx="1" />
      <rect x="7" y="14" width="14" height="6.5" rx="1" />
      <path d="M10 6.75h8M10 17.25h8M5 3.5H3v17h2" />
    </ToolIcon>
  );
}

function markdownCheckLabel(check: MarkdownCheckStatus | undefined): string {
  if (check === undefined) return "";
  if (check.found === 0) return "No issues";
  if (check.remaining === 0) return "Edited; check again";
  return `${check.remaining} ${check.remaining === 1 ? "issue" : "issues"}`;
}

function CodeMirrorEditor({
  initialCaretOffset,
  editorPhase,
  onMovePointerDown,
  onMovePointerMove,
  onMovePointerUp,
  onChange,
  onCommit,
  onFinishEditing,
  onAddTextGroupBlock,
  onCreateTextGroup,
  onDetachTextGroupBlock,
  source,
  tableEditorPortalTarget,
  textGroupId,
  colorStyles,
  markdownStyleId,
  onMarkdownStyleChange,
}: {
  readonly tableEditorPortalTarget: HTMLElement | null;
  readonly initialCaretOffset?: number;
  readonly editorPhase: MarkdownEditorPhase;
  readonly onMovePointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  readonly onMovePointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  readonly onMovePointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  readonly onChange: (source: string) => void;
  readonly onCommit: (source: string) => void;
  readonly onFinishEditing: () => void;
  readonly onAddTextGroupBlock?: () => void;
  readonly onCreateTextGroup?: () => void;
  readonly onDetachTextGroupBlock?: () => void;
  readonly source: string;
  readonly textGroupId?: string;
  readonly colorStyles: readonly MarkdownColorStyle[];
  readonly markdownStyleId?: string;
  readonly onMarkdownStyleChange?: (styleId: string | undefined) => void;
}) {
  const {
    hostRef,
    historyAvailability,
    markdownCheck,
    checkMarkdown,
    previousMarkdownIssue,
    nextMarkdownIssue,
    finishEditing,
    runTextGroupAction,
    keepEditorOpenForFooterInteraction,
    manageMarkdownTemplates,
    tableEditor,
    finishTableEditor,
    closeTableEditor,
    undo,
    redo,
  } = useMarkdownEditor({
    initialCaretOffset,
    editorPhase,
    onChange,
    onCommit,
    onFinishEditing,
    source,
  });

  // The source editor stays locked, and out of the tab order, while the table editor is open.
  const tableEditorOpen = tableEditor !== undefined && !tableEditor.closing;
  // Escape from outside the editor, such as the canvas, commits and closes it like Escape inside.
  useEscapeLayer(editorPhase === "opening" || editorPhase === "open", {
    element: () => hostRef.current?.closest(".markdown-editor-popover") ?? hostRef.current,
    onEscape: finishEditing,
  });
  useEffect(() => {
    const popover = hostRef.current?.closest(".markdown-editor-popover");
    if (!(popover instanceof HTMLElement)) return;
    popover.inert = tableEditorOpen;
    popover.classList.toggle("is-table-editor-open", tableEditorOpen);
    return () => {
      popover.inert = false;
      popover.classList.remove("is-table-editor-open");
    };
  }, [hostRef, tableEditorOpen]);

  return (
    <>
      {tableEditor !== undefined && (
        <TableGridEditor
          key={tableEditor.key}
          initialGrid={tableEditor.request.grid}
          {...(tableEditor.request.columnWidths === undefined
            ? {}
            : { initialColumnWidths: tableEditor.request.columnWidths })}
          mode={tableEditor.request.mode}
          origin={tableEditor.request.origin}
          portalTarget={tableEditorPortalTarget}
          onFinish={finishTableEditor}
          onClosed={closeTableEditor}
          returnFocus={() => hostRef.current?.querySelector<HTMLElement>(".cm-content")}
        />
      )}
      <div className="markdown-editor-heading">
        <button
          className="markdown-editor-move-handle"
          type="button"
          aria-label="Move Markdown editor"
          title="Drag to move Markdown editor"
          onPointerDown={onMovePointerDown}
          onPointerMove={onMovePointerMove}
          onPointerUp={onMovePointerUp}
          onPointerCancel={onMovePointerUp}
        />
        <div className="markdown-editor-actions">
          <button
            className="markdown-editor-history-button"
            type="button"
            aria-keyshortcuts="Control+Z Meta+Z"
            aria-label="Undo Markdown changes"
            title="Undo Markdown changes (Ctrl/Cmd+Z)"
            disabled={!historyAvailability.canUndo}
            onMouseDown={(event) => event.preventDefault()}
            onClick={undo}
          >
            <MarkdownUndoIcon />
          </button>
          <button
            className="markdown-editor-history-button"
            type="button"
            aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y Meta+Y"
            aria-label="Redo Markdown changes"
            title="Redo Markdown changes (Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y)"
            disabled={!historyAvailability.canRedo}
            onMouseDown={(event) => event.preventDefault()}
            onClick={redo}
          >
            <MarkdownRedoIcon />
          </button>
          <button
            className="markdown-editor-close"
            type="button"
            aria-label="Close Markdown editor"
            title="Close Markdown editor"
            onClick={finishEditing}
          >
            <MarkdownCloseIcon />
          </button>
        </div>
      </div>
      <div ref={hostRef} className="markdown-source-editor" data-canvas-editor="active" />
      <div
        className="markdown-editor-group-bar"
        role="group"
        aria-label="Text box group controls"
        onPointerDownCapture={keepEditorOpenForFooterInteraction}
      >
        <label className="markdown-editor-style-select">
          <span>Color style</span>
          <Dropdown
            ariaLabel="Markdown color style"
            value={markdownStyleId ?? ""}
            options={[
              { value: "", label: "Original" },
              ...colorStyles.map((style) => ({ value: style.id, label: style.name })),
            ]}
            onChange={(value) => onMarkdownStyleChange?.(value || undefined)}
          />
        </label>
        <div className="markdown-editor-check" role="group" aria-label="Markdown checks">
          <button
            className="markdown-editor-icon-button"
            type="button"
            aria-label="Check Markdown"
            title="Check Markdown for issues in this text box"
            onMouseDown={(event) => event.preventDefault()}
            onClick={checkMarkdown}
          >
            <MarkdownCheckIcon />
          </button>
          <span
            className={`markdown-editor-check-status${
              (markdownCheck?.remaining ?? 0) > 0 ? " has-issues" : ""
            }`}
            role="status"
          >
            {markdownCheckLabel(markdownCheck)}
          </span>
          <button
            className="markdown-editor-icon-button"
            type="button"
            aria-keyshortcuts="Shift+Alt+F8"
            aria-label="Previous Markdown issue"
            title="Previous issue (Shift+Alt+F8)"
            disabled={(markdownCheck?.remaining ?? 0) === 0}
            onMouseDown={(event) => event.preventDefault()}
            onClick={previousMarkdownIssue}
          >
            <MarkdownIssueArrowIcon direction="up" />
          </button>
          <button
            className="markdown-editor-icon-button"
            type="button"
            aria-keyshortcuts="Alt+F8"
            aria-label="Next Markdown issue"
            title="Next issue (Alt+F8)"
            disabled={(markdownCheck?.remaining ?? 0) === 0}
            onMouseDown={(event) => event.preventDefault()}
            onClick={nextMarkdownIssue}
          >
            <MarkdownIssueArrowIcon direction="down" />
          </button>
        </div>
        {manageMarkdownTemplates !== undefined && (
          <button
            className="markdown-editor-icon-button"
            type="button"
            aria-label="Templates…"
            title="Manage Markdown templates for the / menu"
            onMouseDown={(event) => event.preventDefault()}
            onClick={manageMarkdownTemplates}
          >
            <TemplateIcon />
          </button>
        )}
        {textGroupId === undefined ? (
          <button
            className="markdown-editor-icon-button"
            type="button"
            aria-label="Create text box group"
            title="Create text box group"
            disabled={onCreateTextGroup === undefined}
            onClick={() => runTextGroupAction(onCreateTextGroup)}
          >
            <CreateTextGroupIcon />
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={onAddTextGroupBlock === undefined}
              onClick={() => runTextGroupAction(onAddTextGroupBlock)}
            >
              Add text box below
            </button>
            <button
              type="button"
              disabled={onDetachTextGroupBlock === undefined}
              onClick={() => runTextGroupAction(onDetachTextGroupBlock)}
            >
              Detach
            </button>
          </>
        )}
      </div>
    </>
  );
}
