import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import type { DrawingPalettePreferences } from "@squillpad/core-model";

import { canAddPaletteSlot, type DrawingPaletteKind } from "./drawing-preferences";
import {
  clampFloatingPalettePosition,
  FLOATING_PALETTE_LINE_LENGTH,
  type FloatingPaletteLayout,
} from "./floating-palette-layout";
import { paletteSwatchShortcutProps, useShortcutBindings } from "./keyboard-shortcut-context";
import { usePaletteInteractionGroup } from "./palette-interaction-group";
import { ToolIcon } from "./ToolIcon";

type PanelPhase = "closed" | "opening" | "open" | "closing";

/** Marks the toolbar control that floats and docks the palette; the panel grows from it. */
export const FLOATING_PALETTE_TRIGGER_ATTRIBUTE = "data-floating-palette-trigger";

export interface CanvasFloatingPaletteProps {
  /** Whether the panel should be showing; closing animates before it unmounts. */
  readonly open: boolean;
  readonly kind: DrawingPaletteKind;
  readonly palette: DrawingPalettePreferences;
  readonly width: number;
  readonly widthMin: number;
  readonly widthMax: number;
  readonly widthStep: number;
  readonly layout: FloatingPaletteLayout;
  readonly onLayoutChange: (layout: FloatingPaletteLayout) => void;
  /** Chooses a color; choosing the selected one again toggles its editor beside `anchor`. */
  readonly onSelect: (index: number, anchor: HTMLElement) => void;
  /** Adds a color; `anchor` finds the new swatch once it has rendered. */
  readonly onAdd: (anchor: () => HTMLElement | undefined) => void;
  readonly onWidthChange: (width: number, group: string) => void;
  readonly onDock: () => void;
  readonly onReturnFocus: () => void;
}

/**
 * Fullscreen colors in a small glass panel the user can drag next to their stylus. It holds the
 * current palette, an add button and the thickness slider, wraps into extra columns or rows past
 * twelve colors, and flips between vertical and horizontal.
 */
export function CanvasFloatingPalette({
  open,
  kind,
  palette,
  width,
  widthMin,
  widthMax,
  widthStep,
  layout,
  onLayoutChange,
  onSelect,
  onAdd,
  onWidthChange,
  onDock,
  onReturnFocus,
}: CanvasFloatingPaletteProps) {
  const shortcuts = useShortcutBindings();
  const [phase, setPhase] = useState<PanelPhase>(open ? "opening" : "closed");
  const panelRef = useRef<HTMLDivElement>(null);
  const swatchesRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<
    | {
        readonly pointerId: number;
        readonly startX: number;
        readonly startY: number;
        readonly left: number;
        readonly top: number;
        moved: { left: number; top: number } | undefined;
      }
    | undefined
  >(undefined);
  const widthGroup = usePaletteInteractionGroup("floating-palette-width");
  // Keep showing the last palette while the panel animates closed.
  const shownRef = useRef({ kind, palette, width });
  if (open) shownRef.current = { kind, palette, width };
  const shown = shownRef.current;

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

  // Grow from, and shrink back into, the toolbar control that floats and docks the palette.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (panel === null || (phase !== "opening" && phase !== "closing")) return;
    const trigger = document.querySelector(`[${FLOATING_PALETTE_TRIGGER_ATTRIBUTE}]`);
    const panelBounds = panel.getBoundingClientRect();
    if (!(trigger instanceof HTMLElement) || panelBounds.width === 0) {
      panel.style.removeProperty("--floating-palette-origin-x");
      panel.style.removeProperty("--floating-palette-origin-y");
      return;
    }
    const triggerBounds = trigger.getBoundingClientRect();
    panel.style.setProperty(
      "--floating-palette-origin-x",
      `${triggerBounds.left + triggerBounds.width / 2 - (panelBounds.left + panelBounds.width / 2)}px`,
    );
    panel.style.setProperty(
      "--floating-palette-origin-y",
      `${triggerBounds.top + triggerBounds.height / 2 - (panelBounds.top + panelBounds.height / 2)}px`,
    );
  }, [phase]);

  // Keep a remembered position on screen as the viewport resizes or the palette grows. Without
  // one, publish the height so the stylesheet keeps the default place beside the layers panel on
  // screen.
  const savedPosition = layout.position;
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const parent = panel?.offsetParent;
    if (phase === "closed" || panel === null || !(parent instanceof HTMLElement)) return;
    if (savedPosition === undefined) {
      const publish = () =>
        panel.style.setProperty("--floating-palette-height", `${panel.offsetHeight}px`);
      publish();
      const observer = new ResizeObserver(publish);
      observer.observe(panel);
      return () => observer.disconnect();
    }
    const reclamp = () => {
      if (dragRef.current !== undefined) return;
      const next = clampFloatingPalettePosition(
        savedPosition,
        { width: panel.offsetWidth, height: panel.offsetHeight },
        { width: parent.clientWidth, height: parent.clientHeight },
      );
      panel.style.left = `${next.left}px`;
      panel.style.top = `${next.top}px`;
    };
    reclamp();
    const observer = new ResizeObserver(reclamp);
    observer.observe(parent);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [phase, savedPosition, layout.orientation]);

  if (phase === "closed") return null;

  const viewportSize = () => {
    const parent = panelRef.current?.offsetParent;
    return parent instanceof HTMLElement
      ? { width: parent.clientWidth, height: parent.clientHeight }
      : undefined;
  };

  // The panel drags from its grip or any background area; controls keep their own pointer input.
  const startDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const panel = panelRef.current;
    if (event.button !== 0 || panel === null) return;
    if (
      event.target instanceof Element &&
      event.target.closest("button, input") !== null &&
      event.target.closest(".canvas-floating-palette__handle") === null
    ) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: panel.offsetLeft,
      top: panel.offsetTop,
      moved: undefined,
    };
  };
  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    const panel = panelRef.current;
    const viewport = viewportSize();
    if (drag?.pointerId !== event.pointerId || panel === null || viewport === undefined) return;
    const next = clampFloatingPalettePosition(
      {
        left: drag.left + event.clientX - drag.startX,
        top: drag.top + event.clientY - drag.startY,
      },
      { width: panel.offsetWidth, height: panel.offsetHeight },
      viewport,
    );
    drag.moved = next;
    // Move the panel directly while dragging; the layout follows once on release.
    panel.classList.add("has-custom-position");
    panel.style.left = `${next.left}px`;
    panel.style.top = `${next.top}px`;
  };
  const finishDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    dragRef.current = undefined;
    if (drag.moved !== undefined) onLayoutChange({ ...layout, position: drag.moved });
  };
  const nudge = (event: ReactKeyboardEvent<HTMLElement>) => {
    const step = event.shiftKey ? 32 : 8;
    const delta =
      event.key === "ArrowLeft"
        ? { x: -step, y: 0 }
        : event.key === "ArrowRight"
          ? { x: step, y: 0 }
          : event.key === "ArrowUp"
            ? { x: 0, y: -step }
            : event.key === "ArrowDown"
              ? { x: 0, y: step }
              : undefined;
    const panel = panelRef.current;
    const viewport = viewportSize();
    if (delta === undefined || panel === null || viewport === undefined) return;
    event.preventDefault();
    onLayoutChange({
      ...layout,
      position: clampFloatingPalettePosition(
        { left: panel.offsetLeft + delta.x, top: panel.offsetTop + delta.y },
        { width: panel.offsetWidth, height: panel.offsetHeight },
        viewport,
      ),
    });
  };

  const disabled = !open;
  const vertical = layout.orientation === "vertical";
  const colorLabel =
    shown.kind === "shape" ? "shape" : shown.kind === "highlighter" ? "highlight" : "ink";
  const widthLabel = shown.kind === "highlighter" ? "Height" : "Thickness";
  const slotCount = shown.palette.slots.length;
  const canAdd = canAddPaletteSlot(shown.palette);
  const gridStyle = {
    "--floating-palette-lines": Math.min(
      slotCount + (canAdd ? 1 : 0),
      FLOATING_PALETTE_LINE_LENGTH,
    ),
  } as CSSProperties;
  const swatchAt = (index: number) =>
    swatchesRef.current?.querySelector<HTMLElement>(`[data-palette-index="${index}"]`) ?? undefined;

  return (
    <div
      ref={panelRef}
      className={`canvas-floating-palette is-${phase} is-${layout.orientation}${layout.position === undefined ? "" : " has-custom-position"}`}
      style={
        layout.position === undefined
          ? undefined
          : { left: layout.position.left, top: layout.position.top }
      }
      role="dialog"
      aria-label="Floating color palette"
      data-escape-local
      data-canvas-editor="active"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onReturnFocus();
      }}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.animationName === "canvas-floating-palette-in") {
          setPhase((current) => (current === "opening" ? "open" : current));
        } else if (event.animationName === "canvas-floating-palette-out") {
          setPhase((current) => (current === "closing" ? "closed" : current));
        }
      }}
    >
      <button
        type="button"
        className="canvas-floating-palette__handle"
        aria-label="Move floating palette"
        title="Drag to move; arrow keys nudge"
        onKeyDown={nudge}
      >
        <GripIcon />
      </button>
      <div
        ref={swatchesRef}
        className="canvas-floating-palette__swatches"
        role="group"
        aria-label={`Floating ${colorLabel} colors`}
        style={gridStyle}
      >
        {shown.palette.slots.map((slot, index) => {
          const selected = shown.palette.selectedIndex === index;
          return (
            <button
              key={`${slot.color}-${index}`}
              type="button"
              className="canvas-floating-palette__swatch"
              style={{ backgroundColor: slot.color }}
              data-palette-index={index}
              aria-label={`Use ${colorLabel} color ${slot.color}`}
              aria-pressed={selected}
              {...paletteSwatchShortcutProps(
                selected
                  ? `Edit ${colorLabel} color ${slot.color}`
                  : `Use ${colorLabel} color ${slot.color}`,
                shortcuts,
                index,
              )}
              disabled={disabled}
              onClick={(event) => onSelect(index, event.currentTarget)}
            />
          );
        })}
        {canAdd && (
          <button
            type="button"
            className="canvas-floating-palette__add"
            aria-label={`Add ${colorLabel} color`}
            title="Add a color (copies the current one)"
            disabled={disabled}
            onClick={() => onAdd(() => swatchAt(slotCount))}
          >
            <ToolIcon>
              <path d="M12 6v12M6 12h12" />
            </ToolIcon>
          </button>
        )}
      </div>
      <label
        className="canvas-floating-palette__width"
        title={`${widthLabel} of the current color`}
      >
        <input
          type="range"
          aria-label={`Floating palette ${widthLabel.toLowerCase()}`}
          min={widthMin}
          max={widthMax}
          step={widthStep}
          value={shown.width}
          disabled={disabled}
          onPointerDown={() => widthGroup.begin()}
          onPointerUp={() => window.setTimeout(widthGroup.end)}
          onKeyDown={() => widthGroup.begin()}
          onKeyUp={widthGroup.end}
          onBlur={widthGroup.end}
          onChange={(event) => onWidthChange(Number(event.target.value), widthGroup.group())}
        />
        <output>{shown.width}px</output>
      </label>
      <div className="canvas-floating-palette__actions">
        <button
          type="button"
          aria-label={vertical ? "Lay out palette horizontally" : "Lay out palette vertically"}
          title={vertical ? "Horizontal layout" : "Vertical layout"}
          disabled={disabled}
          onClick={() =>
            onLayoutChange({ ...layout, orientation: vertical ? "horizontal" : "vertical" })
          }
        >
          <ToolIcon>
            {vertical ? (
              <path d="M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4" />
            ) : (
              <path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4" />
            )}
          </ToolIcon>
        </button>
        <button
          type="button"
          aria-label="Dock palette in the toolbar"
          title="Dock in toolbar"
          disabled={disabled}
          onClick={onDock}
        >
          <DockIcon />
        </button>
      </div>
    </div>
  );
}

function GripIcon() {
  return (
    <svg className="canvas-floating-palette__grip" viewBox="0 0 16 12" aria-hidden="true">
      {[3, 8, 13].flatMap((x) =>
        [3, 9].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" />),
      )}
    </svg>
  );
}

/** A window with a bar dropping into the top edge, for docking into the toolbar. */
export function DockIcon() {
  return (
    <ToolIcon>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M4 9h16M12 12v5M9.5 14.5 12 12l2.5 2.5" />
    </ToolIcon>
  );
}

/** A small window dropping away from the toolbar edge, for floating the palette. */
export function FloatIcon() {
  return (
    <ToolIcon>
      <path d="M4 4h16" />
      <rect x="7" y="12" width="10" height="8" rx="2" />
      <path d="M12 6.5v3.5M10 8.5l2 2 2-2" />
    </ToolIcon>
  );
}
