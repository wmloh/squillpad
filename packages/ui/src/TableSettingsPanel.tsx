import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import {
  clampInteger,
  TABLE_CORNER_RADIUS_MAX,
  TABLE_CORNER_RADIUS_MIN,
  TABLE_DIMENSION_MAX,
  TABLE_DIMENSION_MIN,
  TABLE_GAP_MAX,
  TABLE_GAP_MIN,
  type ProfileTablePreferences,
} from "@squillpad/core-model";

import { clampShapeWidth, DRAWING_WIDTH_MIN, SHAPE_WIDTH_MAX } from "./drawing-limits";
import {
  clampTablePanelPosition,
  readTablePanelLayout,
  writeTablePanelLayout,
  type TablePanelLayout,
} from "./table-panel-layout";

type PanelPhase = "closed" | "opening" | "open" | "closing";

export interface TableSettingsPanelProps {
  /** Whether the panel should be showing; closing animates before it unmounts. */
  readonly open: boolean;
  readonly heading: string;
  readonly settings: ProfileTablePreferences;
  readonly colors: readonly string[];
  readonly onChange: (patch: Partial<ProfileTablePreferences>) => void;
  /** Returns keyboard focus to the canvas after Escape collapses the panel. */
  readonly onReturnFocus: () => void;
}

function browserStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * A compact, draggable settings panel floating over the canvas for the table tool and selected
 * tables. It has no title row: the heading names the grip for assistive technology only. Its
 * position and collapsed state are remembered per browser.
 */
export function TableSettingsPanel({
  open,
  heading,
  settings,
  colors,
  onChange,
  onReturnFocus,
}: TableSettingsPanelProps) {
  const [phase, setPhase] = useState<PanelPhase>(open ? "opening" : "closed");
  const [layout, setLayout] = useState<TablePanelLayout>(() =>
    readTablePanelLayout(browserStorage()),
  );
  const panelRef = useRef<HTMLDivElement>(null);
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
  // Keep showing the last settings while the panel animates closed.
  const shownRef = useRef({ heading, settings });
  if (open) shownRef.current = { heading, settings };
  const shown = shownRef.current;
  const bodyId = useId();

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

  const updateLayout = (next: TablePanelLayout) => {
    setLayout(next);
    writeTablePanelLayout(next, browserStorage());
  };

  const viewportSize = () => {
    const parent = panelRef.current?.offsetParent;
    return parent instanceof HTMLElement
      ? { width: parent.clientWidth, height: parent.clientHeight }
      : undefined;
  };

  // Keep a remembered position on screen as the canvas viewport resizes or the panel expands.
  const savedPosition = layout.position;
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const parent = panel?.offsetParent;
    if (phase === "closed" || panel === null || !(parent instanceof HTMLElement)) return;
    if (savedPosition === undefined) return;
    const reclamp = () => {
      if (dragRef.current !== undefined) return;
      const next = clampTablePanelPosition(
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
  }, [phase, savedPosition, layout.collapsed]);

  if (phase === "closed") return null;

  // The panel drags from its grip or any background area; controls keep their own pointer input.
  const startDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const panel = panelRef.current;
    if (event.button !== 0 || panel === null) return;
    if (
      event.target instanceof Element &&
      event.target.closest("button, input, select, textarea, a") !== null &&
      event.target.closest(".table-settings-panel__handle") === null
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
    const next = clampTablePanelPosition(
      {
        left: drag.left + event.clientX - drag.startX,
        top: drag.top + event.clientY - drag.startY,
      },
      { width: panel.offsetWidth, height: panel.offsetHeight },
      viewport,
    );
    drag.moved = next;
    // Move the panel directly while dragging; React state follows once on release.
    panel.classList.add("has-custom-position");
    panel.style.left = `${next.left}px`;
    panel.style.top = `${next.top}px`;
  };
  const finishDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    dragRef.current = undefined;
    if (drag.moved !== undefined) updateLayout({ ...layout, position: drag.moved });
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
    updateLayout({
      ...layout,
      position: clampTablePanelPosition(
        { left: panel.offsetLeft + delta.x, top: panel.offsetTop + delta.y },
        { width: panel.offsetWidth, height: panel.offsetHeight },
        viewport,
      ),
    });
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (!layout.collapsed) updateLayout({ ...layout, collapsed: true });
    onReturnFocus();
  };

  const strokeWidth = clampShapeWidth(shown.settings.strokeWidth);
  const roundedAllowed = shown.settings.gap > 0;
  const rounded = roundedAllowed && shown.settings.border === "rounded";
  const disabled = !open;

  return (
    <div
      ref={panelRef}
      className={`table-settings-panel is-${phase}${layout.position === undefined ? "" : " has-custom-position"}${layout.collapsed ? " is-collapsed" : ""}`}
      style={
        layout.position === undefined
          ? undefined
          : { left: layout.position.left, top: layout.position.top }
      }
      role="dialog"
      aria-label="Table settings"
      data-canvas-editor="active"
      onKeyDown={handleKeyDown}
      data-escape-local
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.animationName === "table-settings-panel-in") {
          setPhase((current) => (current === "opening" ? "open" : current));
        } else if (event.animationName === "table-settings-panel-out") {
          setPhase((current) => (current === "closing" ? "closed" : current));
        }
      }}
    >
      <div className="table-settings-panel__top">
        <button
          type="button"
          className="table-settings-panel__handle"
          aria-label={`Move table settings: ${shown.heading}`}
          title={`${shown.heading}: drag the panel to move; arrow keys nudge`}
          onKeyDown={nudge}
        >
          <TableGripIcon />
        </button>
        {!layout.collapsed && (
          <div className="table-settings-panel__swatches" role="group" aria-label="Table color">
            {colors.map((color, index) => (
              <button
                key={`${color}-${index}`}
                type="button"
                className="table-settings-panel__swatch"
                style={{ backgroundColor: color }}
                aria-label={`Use table color ${color}`}
                aria-keyshortcuts={String(index + 1)}
                title={`Use table color ${color} (${index + 1})`}
                aria-pressed={shown.settings.strokeColor.toLowerCase() === color.toLowerCase()}
                disabled={disabled}
                onClick={() => onChange({ strokeColor: color })}
              />
            ))}
          </div>
        )}
        <button
          type="button"
          className="table-settings-panel__collapse"
          aria-expanded={!layout.collapsed}
          aria-controls={bodyId}
          aria-label={layout.collapsed ? "Expand table settings" : "Collapse table settings"}
          title={layout.collapsed ? "Expand" : "Collapse (Escape)"}
          onClick={() => updateLayout({ ...layout, collapsed: !layout.collapsed })}
        >
          <ChevronIcon collapsed={layout.collapsed} />
        </button>
      </div>
      <div id={bodyId} className="table-settings-panel__body" hidden={layout.collapsed}>
        <TableRangeRow
          label="Thickness"
          ariaLabel="Table border thickness"
          min={DRAWING_WIDTH_MIN}
          max={SHAPE_WIDTH_MAX}
          value={strokeWidth}
          unit="px"
          disabled={disabled}
          onChange={(value) => onChange({ strokeWidth: value })}
        />
        <TableCountRow
          label="Rows"
          value={shown.settings.rows}
          disabled={disabled}
          onChange={(rows) => onChange({ rows })}
        />
        <TableCountRow
          label="Columns"
          value={shown.settings.columns}
          disabled={disabled}
          onChange={(columns) => onChange({ columns })}
        />
        <TableRangeRow
          label="Gap"
          ariaLabel="Gap between cells"
          title="Gap between cells; above zero, each cell is a separate box"
          min={TABLE_GAP_MIN}
          max={TABLE_GAP_MAX}
          value={shown.settings.gap}
          unit="px"
          disabled={disabled}
          onChange={(gap) => onChange({ gap })}
        />
        <div className="table-settings-panel__row">
          <span className="table-settings-panel__label">Corners</span>
          <div
            className="table-settings-panel__segments"
            role="group"
            aria-label="Cell corners"
            title={roundedAllowed ? "Cell corners" : "Rounded corners need a gap above zero"}
          >
            <button
              type="button"
              aria-pressed={!rounded}
              disabled={disabled}
              onClick={() => onChange({ border: "sharp" })}
            >
              Sharp
            </button>
            <button
              type="button"
              aria-pressed={rounded}
              disabled={disabled || !roundedAllowed}
              onClick={() => onChange({ border: "rounded" })}
            >
              Rounded
            </button>
          </div>
        </div>
        {rounded && (
          <TableRangeRow
            label="Radius"
            ariaLabel="Cell corner radius"
            min={TABLE_CORNER_RADIUS_MIN}
            max={TABLE_CORNER_RADIUS_MAX}
            value={shown.settings.cornerRadius}
            unit="px"
            disabled={disabled}
            onChange={(cornerRadius) => onChange({ cornerRadius })}
          />
        )}
        <div className="table-settings-panel__row">
          <span className="table-settings-panel__label">Fill</span>
          <label className="toggle-switch table-settings-panel__switch">
            <input
              className="toggle-switch__input"
              type="checkbox"
              checked={shown.settings.fillColor !== null}
              disabled={disabled}
              aria-label="Fill table cells"
              onChange={(event) =>
                onChange({ fillColor: event.target.checked ? shown.settings.strokeColor : null })
              }
            />
            <span className="toggle-switch__track" aria-hidden="true">
              <span className="toggle-switch__thumb" />
            </span>
          </label>
        </div>
      </div>
    </div>
  );
}

function TableRangeRow({
  label,
  ariaLabel,
  title = ariaLabel,
  min,
  max,
  value,
  unit,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly ariaLabel: string;
  readonly title?: string;
  readonly min: number;
  readonly max: number;
  readonly value: number;
  readonly unit: string;
  readonly disabled: boolean;
  readonly onChange: (value: number) => void;
}) {
  return (
    <label className="table-settings-panel__row">
      <span className="table-settings-panel__label">{label}</span>
      <input
        type="range"
        aria-label={ariaLabel}
        title={title}
        min={min}
        max={max}
        step="1"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <output className="table-settings-panel__value">
        {value}
        {unit}
      </output>
    </label>
  );
}

/** A 1–20 slider paired with a number box that accepts typed counts on Enter or blur. */
function TableCountRow({
  label,
  value,
  disabled,
  onChange,
}: {
  readonly label: "Rows" | "Columns";
  readonly value: number;
  readonly disabled: boolean;
  readonly onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const next =
      draft.trim() === ""
        ? value
        : clampInteger(Number(draft), TABLE_DIMENSION_MIN, TABLE_DIMENSION_MAX, value);
    setDraft(String(next));
    if (next !== value) onChange(next);
  };
  return (
    <div className="table-settings-panel__row">
      <span className="table-settings-panel__label">{label}</span>
      <input
        type="range"
        aria-label={label}
        title={label}
        min={TABLE_DIMENSION_MIN}
        max={TABLE_DIMENSION_MAX}
        step="1"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <input
        type="number"
        className="table-settings-panel__number"
        aria-label={`${label} count`}
        title={`Type a number from ${TABLE_DIMENSION_MIN} to ${TABLE_DIMENSION_MAX}`}
        min={TABLE_DIMENSION_MIN}
        max={TABLE_DIMENSION_MAX}
        step="1"
        inputMode="numeric"
        value={draft}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
      />
    </div>
  );
}

function TableGripIcon() {
  return (
    <svg className="table-settings-panel__grip" viewBox="0 0 12 16" aria-hidden="true">
      {[3, 8, 13].flatMap((y) =>
        [3, 9].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" />),
      )}
    </svg>
  );
}

function ChevronIcon({ collapsed }: { readonly collapsed: boolean }) {
  return (
    <svg
      className="table-settings-panel__chevron"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={collapsed ? { transform: "rotate(180deg)" } : undefined}
    >
      <path d="m6 15 6-6 6 6" />
    </svg>
  );
}
