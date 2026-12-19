import { useEffect, useRef, useState } from "react";
import { orderedLayers, type CanvasLayer } from "@squillpad/core-model";
import { LockIcon, ToolIcon } from "./ToolIcon";

interface Props {
  readonly layers: readonly CanvasLayer[];
  readonly active: CanvasLayer;
  readonly onActivate: (id: string) => void;
  readonly onShowPanel: () => void;
}

/**
 * Names the layer new drawing goes to while the layers panel is closed, and switches it from a
 * short list without opening the panel.
 */
export function ActiveLayerPicker({ layers, active, onActivate, onShowPanel }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);
  const choose = (id: string) => {
    onActivate(id);
    setOpen(false);
    button.current?.focus();
  };
  const blocked = !active.visible || active.locked;
  return (
    <div
      ref={root}
      className="active-layer-picker"
      data-open={open || undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      {open && (
        <div className="active-layer-picker__list" role="listbox" aria-label="Choose drawing layer">
          {[...orderedLayers(layers)].reverse().map((layer) => (
            <button
              key={layer.id}
              type="button"
              role="option"
              aria-selected={layer.id === active.id}
              data-hidden={!layer.visible}
              onClick={() => choose(layer.id)}
            >
              <span>{layer.name}</span>
              {!layer.visible && (
                <span title="Hidden" aria-label="hidden">
                  <ToolIcon>
                    <path d="M2 12Q12 -2 22 12Q12 26 2 12Z" />
                    <path d="M3 3l18 18" />
                  </ToolIcon>
                </span>
              )}
              {layer.locked && (
                <span title="Locked" aria-label="locked">
                  <LockIcon open={false} />
                </span>
              )}
            </button>
          ))}
          <button
            type="button"
            className="active-layer-picker__panel"
            onClick={() => {
              setOpen(false);
              onShowPanel();
            }}
          >
            Show layers panel
          </button>
        </div>
      )}
      <button
        ref={button}
        type="button"
        className="active-layer-picker__button"
        data-blocked={blocked || undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={
          blocked
            ? `${active.name} is ${active.visible ? "locked" : "hidden"}; choose another layer to draw`
            : "Choose the layer to draw on"
        }
        onClick={() => setOpen(!open)}
      >
        <ToolIcon>
          <path d="m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5" />
        </ToolIcon>
        <span className="active-layer-picker__label">Drawing on</span>
        <strong>{active.name}</strong>
        {!active.visible && <span className="active-layer-picker__state">hidden</span>}
        {active.locked && <span className="active-layer-picker__state">locked</span>}
      </button>
    </div>
  );
}
