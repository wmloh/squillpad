import { useLayoutEffect, useRef, useState } from "react";
import {
  layerIdOf,
  orderedLayers,
  type CanvasElement,
  type CanvasLayer,
} from "@squillpad/core-model";
import { updateAnimatedMenuOrigin } from "./animated-menu";
import { deleteLayer } from "./canvas-layers";
import { prefersReducedMotion } from "./motion";
import { randomId } from "./random-id";
import { LockIcon, ToolIcon } from "./ToolIcon";

interface Props {
  open: boolean;
  layers: readonly CanvasLayer[];
  active: string;
  readOnly: boolean;
  elements: readonly CanvasElement[];
  selected: readonly CanvasElement[];
  editableIds: ReadonlySet<string>;
  onActivate: (id: string) => void;
  onChange: (layers: readonly CanvasLayer[], elements: readonly CanvasElement[]) => void;
  onMove: (id: string) => void;
  onClose: () => void;
}

export function LayersPanel({
  open,
  layers,
  active,
  readOnly,
  elements,
  selected,
  editableIds,
  onActivate,
  onChange,
  onMove,
  onClose,
}: Props) {
  const panel = useRef<HTMLElement>(null);
  const [phase, setPhase] = useState<"closed" | "opening" | "open" | "closing">("closed");
  const [rename, setRename] = useState<string>();
  const [remove, setRemove] = useState<string>();
  const ordered = orderedLayers(layers);
  useLayoutEffect(() => {
    if (!layers.some((layer) => layer.id === remove)) setRemove(undefined);
  }, [layers, remove]);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useLayoutEffect(() => {
    const menu = panel.current;
    const frame = menu?.closest(".spatial-canvas-frame");
    const summary = frame?.querySelector<HTMLElement>("[data-layer-trigger]");
    if (!menu || !frame || !summary) return;
    if (!open) {
      setRename(undefined);
      setRemove(undefined);
    }
    if (!open && menu.hidden) return;
    menu.hidden = false;
    const measure = () => updateAnimatedMenuOrigin({ menu, summary });
    measure();
    const settle = () => setPhase(open ? "open" : "closed");
    if (prefersReducedMotion()) settle();
    else setPhase(open ? "opening" : "closing");
    const timer = setTimeout(settle, 250);
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => {
            if (!menu.getAnimations().length) measure();
          });
    observer?.observe(frame);
    observer?.observe(summary);
    observer?.observe(menu);
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !frame.contains(event.target)) closeRef.current();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        closeRef.current();
        summary.focus();
      }
    };
    if (open) {
      document.addEventListener("pointerdown", dismiss);
      document.addEventListener("focusin", dismiss);
      document.addEventListener("keydown", escape);
    }
    return () => {
      clearTimeout(timer);
      observer?.disconnect();
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  function update(id: string, patch: Partial<CanvasLayer>) {
    onChange(
      ordered.map((layer) => (layer.id === id ? { ...layer, ...patch } : layer)),
      elements,
    );
  }
  function shift(index: number, delta: number) {
    const next = [...ordered];
    next.splice(index + delta, 0, ...next.splice(index, 1));
    onChange(
      next.map((layer, order) => ({ ...layer, order })),
      elements,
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
    setRename(id);
  }
  function confirm(id: string, move: boolean) {
    const next = deleteLayer(ordered, elements, id, move);
    onChange(next.layers, next.elements);
    setRemove(undefined);
  }
  return (
    <aside
      ref={panel}
      aria-label="Page layers"
      hidden={phase === "closed"}
      inert={phase !== "open"}
      className="layers-panel"
      data-phase={phase}
      onAnimationEnd={(event) => {
        if (event.target === panel.current) setPhase(open ? "open" : "closed");
      }}
    >
      <header>
        <strong>Layers</strong>
        <button disabled={readOnly} onClick={create}>
          + New layer
        </button>
        <button
          title="Close layers"
          aria-label="Close layers"
          onClick={() => {
            panel.current
              ?.closest(".spatial-canvas-frame")
              ?.querySelector<HTMLElement>("[data-layer-trigger]")
              ?.focus();
            onClose();
          }}
        >
          ×
        </button>
      </header>
      {[...ordered].reverse().map((layer, i) => {
        const { id, name, visible, locked } = layer;
        const index = ordered.length - 1 - i;
        const below = ordered[index - 1];
        const selectedCount = selected.filter((element) => layerIdOf(element) === id).length;
        const canMove = selected.some(
          (element) => editableIds.has(element.id) && layerIdOf(element) !== id,
        );
        return (
          <section
            key={id}
            aria-label={name}
            data-selected={selectedCount > 0}
            data-active={id === active}
          >
            <div className="layer-line">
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
                  className="layer-name"
                  aria-pressed={id === active}
                  title={name}
                  onClick={() => onActivate(id)}
                >
                  {name}
                </button>
              )}
              {selectedCount > 0 && <span>{selectedCount} selected</span>}
              <button
                disabled={readOnly}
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
                disabled={readOnly}
                title={locked ? "Unlock layer" : "Lock layer"}
                aria-label={locked ? "Unlock layer" : "Lock layer"}
                onClick={() => update(id, { locked: !locked })}
              >
                <LockIcon open={!locked} />
              </button>
            </div>
            <div className="layer-line">
              <button disabled={readOnly} onClick={() => setRename(id)}>
                Rename
              </button>
              <button
                disabled={readOnly || !visible || locked || !canMove}
                onClick={() => onMove(id)}
              >
                Move here
              </button>
              <button
                aria-label="Move layer up"
                title="Move layer up"
                disabled={readOnly || index === 0 || i === 0}
                onClick={() => shift(index, 1)}
              >
                ↑
              </button>
              <button
                aria-label="Move layer down"
                title="Move layer down"
                disabled={readOnly || index < 2}
                onClick={() => shift(index, -1)}
              >
                ↓
              </button>
              <button disabled={readOnly || !below} onClick={() => setRemove(id)}>
                Delete
              </button>
            </div>
            {remove === id && below && !readOnly && (
              <div className="layer-confirm" role="group" aria-label="Confirm layer deletion">
                <strong>Delete “{name}”?</strong>
                <button onClick={() => confirm(id, true)}>Move objects to {below.name}</button>
                <button onClick={() => confirm(id, false)}>Delete layer and objects</button>
                <button onClick={() => setRemove(undefined)}>Cancel</button>
              </div>
            )}
          </section>
        );
      })}
    </aside>
  );
}
