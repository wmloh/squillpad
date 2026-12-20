import { ConfirmationDialog } from "./ConfirmationDialog";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  layerIdOf,
  orderedLayers,
  type CanvasElement,
  type CanvasLayer,
} from "@squillpad/core-model";
import { updateAnimatedMenuOrigin } from "./animated-menu";
import { deleteLayer, mergeLayerDown, moveLayer, withLayerOpacity } from "./canvas-layers";
import { Dropdown } from "./Dropdown";
import {
  dropLayersPanel,
  readLayersPanelLayout,
  resolveLayersPanelDock,
  writeLayersPanelLayout,
  type CanvasControlSide,
  type LayersPanelLayout,
} from "./layers-panel-layout";
import { prefersReducedMotion } from "./motion";
import { randomId } from "./random-id";
import { clampTablePanelPosition } from "./table-panel-layout";
import { LockIcon, ToolIcon } from "./ToolIcon";

interface Props {
  open: boolean;
  /** The edge holding the minimap and touch release; the panel's default side. */
  controlSide: CanvasControlSide;
  /** The minimap and touch release shown on the control side, which an edge panel stays above. */
  controlStack: { readonly minimap: boolean; readonly touchRelease: boolean };
  layers: readonly CanvasLayer[];
  active: string;
  readOnly: boolean;
  elements: readonly CanvasElement[];
  selected: readonly CanvasElement[];
  editableIds: ReadonlySet<string>;
  /** The layer an object drag on the canvas would move its objects to on release. */
  dropTarget?: string | undefined;
  onActivate: (id: string) => void;
  onSelect: (id: string) => void;
  onChange: (
    layers: readonly CanvasLayer[],
    elements: readonly CanvasElement[],
    group?: string,
  ) => void;
  onDuplicate: (id: string) => void;
  onMove: (id: string) => void;
  onClose: () => void;
  replay: {
    readonly ready: boolean;
    readonly recording: boolean;
    readonly playing: boolean;
    readonly canPlay: (takeId: string) => boolean;
    readonly start: () => void;
    readonly stop: () => void;
    readonly play: (takeId: string) => void;
    readonly stopPlayback: () => void;
  };
}

interface Reorder {
  readonly id: string;
  readonly pointerId: number;
  /** Insertion point in top-to-bottom display order, once the pointer has moved. */
  readonly slot?: number;
}

interface PanelDrag {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly left: number;
  readonly top: number;
}

function browserStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

function initials(name: string) {
  const words = name.trim().split(/\s+/);
  const letters =
    words.length > 1 ? words[0]!.charAt(0) + words[1]!.charAt(0) : name.trim().slice(0, 2);
  return letters.toUpperCase();
}

const GRIP = (
  <ToolIcon>
    <circle cx="9" cy="6" r="1.2" />
    <circle cx="15" cy="6" r="1.2" />
    <circle cx="9" cy="12" r="1.2" />
    <circle cx="15" cy="12" r="1.2" />
    <circle cx="9" cy="18" r="1.2" />
    <circle cx="15" cy="18" r="1.2" />
  </ToolIcon>
);
/** Overlay properties describing the open panel's box, read by the default floating palette. */
const PANEL_BOX_PROPERTIES = [
  "--layers-panel-box-top",
  "--layers-panel-box-end",
  "--layers-panel-box-start",
] as const;

const LAYER_TABS = [
  ["layers", "Layers"],
  ["replay", "Ink replay"],
] as const;
type LayerTab = (typeof LAYER_TABS)[number][0];

/**
 * The page's layers in a panel that stays open while drawing with any tool. Rows are compact:
 * actions that are not needed while drawing live in each layer's options. The panel docks to
 * either top corner, floats where it is dropped, and collapses to a strip of layer buttons.
 */
export function LayersPanel({
  open,
  controlSide,
  controlStack,
  layers,
  active,
  readOnly,
  elements,
  selected,
  editableIds,
  dropTarget,
  onActivate,
  onSelect,
  onChange,
  onDuplicate,
  onMove,
  onClose,
  replay,
}: Props) {
  const panel = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const tabsId = useId();
  const [tab, setTab] = useState<LayerTab>("layers");
  const [phase, setPhase] = useState<"closed" | "opening" | "open" | "closing">("closed");
  const [rename, setRename] = useState<string>();
  const [remove, setRemove] = useState<string>();
  const [menu, setMenu] = useState<string>();
  const [reorder, setReorder] = useState<Reorder>();
  const [chosenTake, setChosenTake] = useState<{ layerId: string; id: string }>();
  const [layout, setLayout] = useState<LayersPanelLayout>(() =>
    readLayersPanelLayout(browserStorage()),
  );
  const [dragPosition, setDragPosition] = useState<{ left: number; top: number }>();
  const panelDrag = useRef<PanelDrag>(undefined);
  const side = resolveLayersPanelDock(layout.dock, controlSide);
  const ordered = orderedLayers(layers);
  const shown = [...ordered].reverse();
  const removedLayerIndex = ordered.findIndex((layer) => layer.id === remove);
  const removalLayer = ordered[removedLayerIndex];
  const removalDestination = ordered[removedLayerIndex - 1];
  const activeLayer = layers.find((layer) => layer.id === active);
  const takes = Object.entries(activeLayer?.inkReplayTakes ?? {}).sort(
    ([leftId, left], [rightId, right]) =>
      right.createdAt - left.createdAt || leftId.localeCompare(rightId),
  );
  const takeId =
    chosenTake?.layerId === active && activeLayer?.inkReplayTakes?.[chosenTake.id]
      ? chosenTake.id
      : takes[0]?.[0];
  useLayoutEffect(() => {
    if (!layers.some((layer) => layer.id === remove)) setRemove(undefined);
    if (!layers.some((layer) => layer.id === menu)) setMenu(undefined);
  }, [layers, remove, menu]);

  const updateLayout = (next: LayersPanelLayout) => {
    setLayout(next);
    writeLayersPanelLayout(next, browserStorage());
  };
  const trigger = () =>
    panel.current
      ?.closest(".spatial-canvas-frame")
      ?.querySelector<HTMLElement>("[data-layer-trigger]");

  useLayoutEffect(() => {
    const menuElement = panel.current;
    const frame = menuElement?.closest(".spatial-canvas-frame");
    const summary = frame?.querySelector<HTMLElement>("[data-layer-trigger]");
    if (!menuElement || !frame || !summary) return;
    if (!open) {
      setRename(undefined);
      setRemove(undefined);
      setMenu(undefined);
    }
    if (!open && menuElement.hidden) return;
    menuElement.hidden = false;
    const measure = () => updateAnimatedMenuOrigin({ menu: menuElement, summary });
    measure();
    const settle = () => setPhase(open ? "open" : "closed");
    if (prefersReducedMotion()) settle();
    else setPhase(open ? "opening" : "closing");
    const timer = setTimeout(settle, 250);
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => {
            if (!menuElement.getAnimations().length) measure();
          });
    observer?.observe(frame);
    observer?.observe(summary);
    observer?.observe(menuElement);
    return () => {
      clearTimeout(timer);
      observer?.disconnect();
    };
  }, [open]);

  // A panel docked on the right reserves its width so the table settings sit beside it, a
  // floating panel stays inside the canvas as the viewport resizes, and the open panel's box is
  // published so the default floating palette sits beside it, on the side nearer the center.
  const floating = layout.dock === "float" ? layout.position : undefined;
  const { minimap, touchRelease } = controlStack;
  useLayoutEffect(() => {
    const element = panel.current;
    const overlay = element?.parentElement;
    if (!element || !overlay) return;
    const clear = () => {
      overlay.style.removeProperty("--layers-panel-right-inset");
      for (const name of PANEL_BOX_PROPERTIES) overlay.style.removeProperty(name);
      delete overlay.dataset.layersPanelInner;
    };
    const update = () => {
      if (phase === "closed") return clear();
      if (side !== "right") overlay.style.removeProperty("--layers-panel-right-inset");
      else overlay.style.setProperty("--layers-panel-right-inset", `${element.offsetWidth + 12}px`);
      if (floating !== undefined && panelDrag.current === undefined) {
        const next = clampTablePanelPosition(
          floating,
          { width: element.offsetWidth, height: element.offsetHeight },
          { width: overlay.clientWidth, height: overlay.clientHeight },
        );
        element.style.left = `${next.left}px`;
        element.style.top = `${next.top}px`;
      }
      const left = element.offsetLeft;
      const width = element.offsetWidth;
      overlay.dataset.layersPanelInner =
        left + width / 2 <= overlay.clientWidth / 2 ? "right" : "left";
      overlay.style.setProperty("--layers-panel-box-top", `${element.offsetTop}px`);
      overlay.style.setProperty("--layers-panel-box-end", `${left + width}px`);
      overlay.style.setProperty("--layers-panel-box-start", `${overlay.clientWidth - left}px`);
    };
    update();
    if (typeof ResizeObserver === "undefined") return clear;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    observer.observe(overlay);
    return () => {
      observer.disconnect();
      clear();
    };
  }, [phase, side, layout.collapsed, layout.top, floating, dragPosition, minimap, touchRelease]);

  // An open options menu closes when the pointer goes down anywhere outside its layer.
  useEffect(() => {
    if (menu === undefined) return;
    const dismiss = (event: PointerEvent) => {
      const owner = panel.current?.querySelector(`[data-layer-menu-owner="${CSS.escape(menu)}"]`);
      if (event.target instanceof Node && !owner?.contains(event.target)) setMenu(undefined);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menu]);

  function update(id: string, patch: Partial<CanvasLayer>) {
    onChange(
      ordered.map((layer) => (layer.id === id ? { ...layer, ...patch } : layer)),
      elements,
    );
  }
  function setOpacity(id: string, percent: number) {
    onChange(
      ordered.map((layer) => (layer.id === id ? withLayerOpacity(layer, percent / 100) : layer)),
      elements,
      "layer-opacity:" + id,
    );
  }
  function create() {
    const id = randomId();
    const layer = {
      id,
      name: "Layer " + ordered.length,
      order: ordered.length,
      visible: true,
      locked: false,
    };
    onChange([...ordered.map((item, order) => ({ ...item, order })), layer], elements);
    onActivate(id);
    if (layout.collapsed) updateLayout({ ...layout, collapsed: false });
    setRename(id);
  }
  function confirm(id: string, move: boolean) {
    const below = ordered[ordered.findIndex((layer) => layer.id === id) - 1];
    const next = deleteLayer(ordered, elements, id, move);
    onChange(next.layers, next.elements);
    if (id === active && below) onActivate(below.id);
    setRemove(undefined);
  }
  function merge(id: string) {
    const below = ordered[ordered.findIndex((layer) => layer.id === id) - 1];
    const next = mergeLayerDown(ordered, elements, id);
    onChange(next.layers, next.elements);
    if (id === active && below) onActivate(below.id);
    setMenu(undefined);
  }

  // Reordering by dragging a row's grip, or with the arrow keys while the grip has focus.
  const reorderSlot = (clientY: number) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-layer-row]") ?? [])];
    return rows.filter((row) => {
      const box = row.getBoundingClientRect();
      return box.top + box.height / 2 < clientY;
    }).length;
  };
  const finalIndex = (id: string, slot: number) => {
    const from = shown.findIndex((layer) => layer.id === id);
    const place = slot > from ? slot - 1 : slot;
    return ordered.length - 1 - place;
  };
  const startReorder = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    if (readOnly || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setReorder({ id, pointerId: event.pointerId });
  };
  const moveReorder = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (reorder?.pointerId !== event.pointerId) return;
    const slot = reorderSlot(event.clientY);
    if (slot !== reorder.slot) setReorder({ ...reorder, slot });
  };
  const finishReorder = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (reorder?.pointerId !== event.pointerId) return;
    setReorder(undefined);
    if (reorder.slot === undefined) return;
    const next = moveLayer(ordered, reorder.id, finalIndex(reorder.id, reorder.slot));
    if (next.some((layer, i) => layer.id !== ordered[i]?.id)) onChange(next, elements);
  };
  const nudgeLayer = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number, id: string) => {
    const delta = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
    if (delta === 0 || readOnly) return;
    event.preventDefault();
    const next = moveLayer(ordered, id, index + delta);
    if (next.some((layer, i) => layer.id !== ordered[i]?.id)) onChange(next, elements);
  };
  // Where the insertion line shows: never below the default layer, never where nothing moves.
  const dropSlot = (() => {
    if (reorder?.slot === undefined) return undefined;
    const slot = Math.min(reorder.slot, shown.length - 1);
    const from = shown.findIndex((layer) => layer.id === reorder.id);
    return slot === from || slot === from + 1 ? undefined : slot;
  })();

  // Moving the panel by its header: near a side edge it docks there, elsewhere it floats.
  const startPanelDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const element = panel.current;
    if (event.button !== 0 || !element) return;
    if (
      event.target instanceof Element &&
      event.target.closest("button, input") !== null &&
      event.target.closest(".layers-panel__grip") === null
    )
      return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    panelDrag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: element.offsetLeft,
      top: element.offsetTop,
    };
  };
  const panelSizes = () => {
    const element = panel.current;
    const overlay = element?.parentElement;
    if (!element || !overlay) return undefined;
    return {
      panel: { width: element.offsetWidth, height: element.offsetHeight },
      viewport: { width: overlay.clientWidth, height: overlay.clientHeight },
    };
  };
  const movePanelDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = panelDrag.current;
    const sizes = panelSizes();
    if (drag?.pointerId !== event.pointerId || !sizes) return;
    setDragPosition(
      clampTablePanelPosition(
        {
          left: drag.left + event.clientX - drag.startX,
          top: drag.top + event.clientY - drag.startY,
        },
        sizes.panel,
        sizes.viewport,
      ),
    );
  };
  const finishPanelDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = panelDrag.current;
    if (drag?.pointerId !== event.pointerId) return;
    panelDrag.current = undefined;
    const sizes = panelSizes();
    if (dragPosition && sizes)
      updateLayout(dropLayersPanel(layout, dragPosition, sizes.panel, sizes.viewport));
    setDragPosition(undefined);
  };
  const nudgePanel = (event: ReactKeyboardEvent<HTMLElement>) => {
    const step = event.shiftKey ? 32 : 8;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    const element = panel.current;
    const sizes = panelSizes();
    if ((dx === 0 && dy === 0) || !element || !sizes) return;
    event.preventDefault();
    updateLayout(
      dropLayersPanel(
        layout,
        { left: element.offsetLeft + dx, top: element.offsetTop + dy },
        sizes.panel,
        sizes.viewport,
      ),
    );
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    if (menu !== undefined) {
      const owner = menu;
      setMenu(undefined);
      panel.current
        ?.querySelector<HTMLElement>(`[data-layer-menu-trigger="${CSS.escape(owner)}"]`)
        ?.focus();
      return;
    }
    if (!replay.recording) {
      onClose();
      trigger()?.focus();
    }
  };

  const selectTab = (next: LayerTab) => {
    if (next === tab || replay.recording) return;
    if (next === "layers" && replay.playing) replay.stopPlayback();
    setMenu(undefined);
    setRemove(undefined);
    setRename(undefined);
    setTab(next);
  };

  const position = dragPosition ?? floating;
  const edgeTop = position === undefined && side !== "float" ? layout.top : undefined;
  const grip = (
    <button
      type="button"
      className="layers-panel__grip"
      aria-label="Move layers panel"
      title="Drag to move; drop near a side to dock it there"
      onKeyDown={nudgePanel}
    >
      {GRIP}
    </button>
  );
  const panelContent = (
    <aside
      ref={panel}
      aria-label="Page layers"
      hidden={phase === "closed"}
      inert={phase !== "open"}
      className={`layers-panel${position === undefined ? "" : " has-custom-position"}`}
      data-phase={phase}
      data-dock={side}
      data-control-dock={side === controlSide || undefined}
      data-collapsed={layout.collapsed}
      data-dragging={dragPosition !== undefined || undefined}
      style={
        position !== undefined
          ? { left: position.left, top: position.top }
          : edgeTop !== undefined
            ? ({ "--layers-panel-top": `${edgeTop}px` } as CSSProperties)
            : undefined
      }
      onKeyDown={handleKeyDown}
      data-escape-local
      onAnimationEnd={(event) => {
        if (event.target === panel.current) setPhase(open ? "open" : "closed");
      }}
    >
      <header
        onPointerDown={startPanelDrag}
        onPointerMove={movePanelDrag}
        onPointerUp={finishPanelDrag}
        onPointerCancel={finishPanelDrag}
      >
        {grip}
        {!layout.collapsed && <strong>Layers</strong>}
        {!layout.collapsed && tab === "layers" && (
          <button
            type="button"
            disabled={readOnly || replay.recording}
            aria-label="New layer"
            title="New layer"
            onClick={create}
          >
            <ToolIcon>
              <path d="M12 5v14M5 12h14" />
            </ToolIcon>
          </button>
        )}
        <button
          type="button"
          aria-label={layout.collapsed ? "Expand layers panel" : "Collapse layers panel"}
          title={layout.collapsed ? "Expand layers panel" : "Collapse layers panel"}
          aria-expanded={!layout.collapsed}
          disabled={replay.recording}
          onClick={() => updateLayout({ ...layout, collapsed: !layout.collapsed })}
        >
          <ToolIcon>
            {layout.collapsed ? (
              <path d={side === "left" ? "m9 6 6 6-6 6" : "m15 6-6 6 6 6"} />
            ) : (
              <path d={side === "left" ? "m15 6-6 6 6 6" : "m9 6 6 6-6 6"} />
            )}
          </ToolIcon>
        </button>
        {!layout.collapsed && (
          <button
            type="button"
            title="Close layers"
            aria-label="Close layers"
            disabled={replay.recording}
            onClick={() => {
              trigger()?.focus();
              onClose();
            }}
          >
            ×
          </button>
        )}
      </header>
      {!layout.collapsed && (
        <div className="layers-tabs" role="tablist" aria-label="Layer views">
          {LAYER_TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`${tabsId}-${id}`}
              aria-controls={`${tabsId}-${id}-panel`}
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              disabled={replay.recording && tab !== id}
              onClick={() => selectTab(id)}
              onKeyDown={(event) => {
                const { key } = event;
                if (replay.recording || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(key))
                  return;
                event.preventDefault();
                const next =
                  key === "Home"
                    ? "layers"
                    : key === "End"
                      ? "replay"
                      : id === "layers"
                        ? "replay"
                        : "layers";
                selectTab(next);
                event.currentTarget.ownerDocument.getElementById(`${tabsId}-${next}`)?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div
        ref={list}
        className="layers-list"
        id={`${tabsId}-layers-panel`}
        role={layout.collapsed ? undefined : "tabpanel"}
        aria-labelledby={layout.collapsed ? undefined : `${tabsId}-layers`}
        hidden={!layout.collapsed && tab !== "layers"}
      >
        {shown.map((layer, i) => {
          const { id, name, visible, locked } = layer;
          const recordingHere = replay.recording && id === active;
          const index = ordered.length - 1 - i;
          const below = ordered[index - 1];
          const opacity = Math.round((layer.opacity ?? 1) * 100);
          const selectedCount = selected.filter((element) => layerIdOf(element) === id).length;
          const canMove = selected.some(
            (element) => editableIds.has(element.id) && layerIdOf(element) !== id,
          );
          const drop =
            dropSlot === i
              ? "before"
              : dropSlot === i + 1 && i === shown.length - 1
                ? "after"
                : undefined;
          if (layout.collapsed)
            return (
              <button
                key={id}
                type="button"
                className="layer-chip"
                data-layer-drop={id}
                data-active={id === active}
                data-selected={selectedCount > 0}
                data-hidden={!visible}
                data-locked={locked}
                data-drop-target={dropTarget === id || undefined}
                aria-pressed={id === active}
                aria-label={`${name}${visible ? "" : ", hidden"}${locked ? ", locked" : ""}`}
                title={name}
                onClick={() => onSelect(id)}
              >
                {initials(name)}
              </button>
            );
          return (
            <section
              key={id}
              aria-label={name}
              data-layer-row=""
              data-layer-drop={id}
              data-layer-menu-owner={id}
              data-selected={selectedCount > 0}
              data-active={id === active}
              data-hidden={!visible}
              data-locked={locked}
              data-drop={drop}
              data-dragging={reorder?.id === id || undefined}
              data-drop-target={dropTarget === id || undefined}
              onContextMenu={(event) => {
                event.preventDefault();
                if (!readOnly && !replay.recording) setMenu(id);
              }}
            >
              <div className="layer-line">
                <button
                  type="button"
                  className="layer-grip"
                  aria-label={`Reorder ${name}`}
                  title={
                    index === 0
                      ? "The default layer stays at the bottom"
                      : "Drag to reorder, or use the arrow keys"
                  }
                  disabled={readOnly || index === 0}
                  onPointerDown={(event) => startReorder(event, id)}
                  onPointerMove={moveReorder}
                  onPointerUp={finishReorder}
                  onPointerCancel={() => setReorder(undefined)}
                  onKeyDown={(event) => nudgeLayer(event, index, id)}
                >
                  {GRIP}
                </button>
                <button
                  type="button"
                  disabled={readOnly || recordingHere}
                  title={visible ? "Hide layer" : "Show layer"}
                  aria-label={visible ? "Hide layer" : "Show layer"}
                  onClick={() => update(id, { visible: !visible })}
                >
                  <ToolIcon>
                    <path d="M2 12Q12 -2 22 12Q12 26 2 12Z" />
                    <circle cx="12" cy="12" r="3" />
                    {!visible && <path d="M3 3l18 18" />}
                  </ToolIcon>
                </button>
                <button
                  type="button"
                  disabled={readOnly || recordingHere}
                  title={locked ? "Unlock layer" : "Lock layer"}
                  aria-label={locked ? "Unlock layer" : "Lock layer"}
                  onClick={() => update(id, { locked: !locked })}
                >
                  <LockIcon open={!locked} />
                </button>
                {rename === id && !readOnly ? (
                  <input
                    autoFocus
                    aria-label="Layer name"
                    defaultValue={name}
                    onFocus={(e) => e.target.select()}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.currentTarget.value = name;
                        e.currentTarget.blur();
                      }
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    onBlur={(e) => {
                      const value = e.currentTarget.value.trim();
                      if (value && value !== name) update(id, { name: value });
                      setRename(undefined);
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="layer-name"
                    aria-pressed={id === active}
                    disabled={replay.recording && !recordingHere}
                    title={`${name} — double-click to rename`}
                    onClick={() => onSelect(id)}
                    onDoubleClick={() => {
                      if (!readOnly) setRename(id);
                    }}
                  >
                    {name}
                  </button>
                )}
                {opacity < 100 && (
                  <span className="layer-badge" title={`Layer opacity ${opacity}%`}>
                    {opacity}%
                  </span>
                )}
                {selectedCount > 0 && (
                  <span
                    className="layer-badge is-selection"
                    title={`${selectedCount} selected on this layer`}
                    aria-label={`${selectedCount} selected`}
                  >
                    {selectedCount}
                  </span>
                )}
                {canMove && (
                  <button
                    type="button"
                    disabled={readOnly || !visible || locked}
                    title="Move selected objects here"
                    aria-label="Move selected objects here"
                    onClick={() => onMove(id)}
                  >
                    <ToolIcon>
                      <path d="M12 4v11m-5-5 5 5 5-5M5 20h14" />
                    </ToolIcon>
                  </button>
                )}
                <button
                  type="button"
                  data-layer-menu-trigger={id}
                  disabled={readOnly || replay.recording}
                  title="Layer options"
                  aria-label={`${name} options`}
                  aria-expanded={menu === id}
                  onClick={() => setMenu(menu === id ? undefined : id)}
                >
                  <ToolIcon>
                    <circle cx="5" cy="12" r="1.4" />
                    <circle cx="12" cy="12" r="1.4" />
                    <circle cx="19" cy="12" r="1.4" />
                  </ToolIcon>
                </button>
              </div>
              {menu === id && !readOnly && !replay.recording && (
                <div className="layer-menu" role="group" aria-label={`${name} options`}>
                  <label className="layer-opacity">
                    <span>Opacity</span>
                    <input
                      type="range"
                      min={5}
                      max={100}
                      step={5}
                      value={opacity}
                      aria-label="Layer opacity"
                      onChange={(event) => setOpacity(id, Number(event.currentTarget.value))}
                    />
                    <output>{opacity}%</output>
                  </label>
                  <div className="layer-menu-actions">
                    <button
                      type="button"
                      onClick={() => {
                        setMenu(undefined);
                        setRename(id);
                      }}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenu(undefined);
                        onDuplicate(id);
                      }}
                    >
                      Duplicate
                    </button>
                    <button
                      type="button"
                      disabled={!below || locked || below.locked}
                      title={
                        !below
                          ? "Nothing below to merge into"
                          : locked || below.locked
                            ? "Unlock both layers to merge them"
                            : `Merge into ${below.name}`
                      }
                      onClick={() => merge(id)}
                    >
                      Merge down
                    </button>
                    <button
                      type="button"
                      disabled={!below}
                      onClick={() => {
                        panel.current
                          ?.querySelector<HTMLButtonElement>(
                            `[data-layer-menu-trigger="${CSS.escape(id)}"]`,
                          )
                          ?.focus({ preventScroll: true });
                        setMenu(undefined);
                        setRemove(id);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              )}
            </section>
          );
        })}
      </div>
      {!layout.collapsed && (
        <div
          className="layer-replay"
          id={`${tabsId}-replay-panel`}
          role="tabpanel"
          aria-labelledby={`${tabsId}-replay`}
          hidden={tab !== "replay"}
        >
          <div className="layer-replay-line">
            <strong title={activeLayer?.name}>{activeLayer?.name}</strong>
            {(!readOnly || replay.recording) && (
              <button
                type="button"
                className={replay.recording ? "is-recording" : undefined}
                aria-label={replay.recording ? "Stop recording" : "Start recording"}
                disabled={readOnly || (!replay.recording && !replay.ready)}
                onClick={replay.recording ? replay.stop : replay.start}
              >
                {replay.recording ? "Stop" : "Start"}
              </button>
            )}
          </div>
          {!readOnly && !replay.recording && !replay.playing && !replay.ready && (
            <span>Select a visible, unlocked layer in the Layers tab.</span>
          )}
          {replay.recording && (
            <span role="status">
              {readOnly ? "Recording paused" : `Recording ${activeLayer?.name}`}
            </span>
          )}
          {!replay.recording && takes.length > 0 && (
            <div className="layer-replay-line">
              <Dropdown
                ariaLabel="Ink replay take"
                value={takeId}
                disabled={replay.playing}
                onChange={(id) => setChosenTake({ layerId: active, id })}
                options={takes.map(([id, take], index) => ({
                  value: id,
                  label: `Take ${takes.length - index} · ${new Date(take.createdAt).toLocaleString(
                    [],
                    {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    },
                  )}`,
                }))}
              />
              <button
                type="button"
                disabled={!replay.playing && (takeId === undefined || !replay.canPlay(takeId))}
                onClick={replay.playing ? replay.stopPlayback : () => takeId && replay.play(takeId)}
              >
                {replay.playing ? "End replay" : "Replay"}
              </button>
            </div>
          )}
          {readOnly && !replay.recording && takes.length === 0 && (
            <span>No saved takes for this layer.</span>
          )}
        </div>
      )}
    </aside>
  );
  return (
    <>
      {panelContent}
      <ConfirmationDialog
        open={
          removalLayer !== undefined &&
          removalDestination !== undefined &&
          !readOnly &&
          !replay.recording &&
          open
        }
        title={`Delete “${removalLayer?.name ?? ""}”?`}
        description="Choose whether to move the objects to the layer below or delete them with this layer."
        confirmLabel="Delete layer and objects"
        {...(removalDestination === undefined
          ? {}
          : {
              alternative: {
                label: `Move objects to ${removalDestination.name}`,
                onSelect: () => {
                  if (remove !== undefined) confirm(remove, true);
                },
              },
            })}
        onConfirm={() => {
          if (remove !== undefined) confirm(remove, false);
        }}
        onCancel={() => setRemove(undefined)}
        fallbackFocus={() =>
          panel.current?.querySelector<HTMLButtonElement>("[aria-label='New layer']")
        }
      />
    </>
  );
}
