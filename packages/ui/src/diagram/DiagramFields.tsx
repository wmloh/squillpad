import { useEffect, useRef, useState } from "react";
import { isHexColor } from "@squillpad/core-model";
import {
  closeAnimatedMenu,
  closeAnimatedMenuOnEscape,
  dismissAnimatedMenuFromInteraction,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
  refreshAnimatedMenuOrigin,
} from "../animated-menu";
import { PREDEFINED_COLOR_MATRIX } from "../drawing-preferences";
import { diagramThemeColor } from "../native-shape-rendering";
import { Dropdown } from "../Dropdown";

export function NumberField({
  name,
  value,
  set,
  min,
  max,
  integer = false,
}: {
  name: string;
  value: number;
  set: (n: number) => void;
  min?: number;
  max?: number;
  integer?: boolean;
}) {
  const shown = Number(value.toFixed(5));
  return (
    <label>
      {name}
      <input
        type="number"
        key={shown}
        defaultValue={shown}
        min={min}
        max={max}
        step={integer ? 1 : "any"}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            e.preventDefault();
            e.currentTarget.value = String(shown);
          }
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const input = e.currentTarget;
          if (
            input.validity.valid &&
            Number.isFinite(input.valueAsNumber) &&
            input.valueAsNumber !== shown
          )
            set(input.valueAsNumber);
          input.value = String(shown);
        }}
      />
    </label>
  );
}

export function TextField({
  name,
  value,
  set,
  multi = false,
  preview,
}: {
  name: string;
  value: string;
  set: (v: string) => void;
  multi?: boolean;
  preview?: (value?: string) => void;
}) {
  const props = {
    defaultValue: value,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      preview?.(e.target.value),
    onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      preview?.();
      if (e.target.value !== value) set(e.target.value);
      e.target.value = value;
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.value = value;
        preview?.();
      }
      if (e.key === "Enter" && (!multi || e.ctrlKey || e.metaKey)) e.currentTarget.blur();
    },
  };
  return (
    <label>
      {name}
      {multi ? <textarea key={value} {...props} /> : <input key={value} {...props} />}
    </label>
  );
}

export function ColorField({
  name,
  value,
  set,
  disabled = false,
}: {
  name: string;
  value: string | null;
  set: (v: string) => void;
  disabled?: boolean;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const baseColor = value ?? "#ffffff";
  const [hex, setHex] = useState(baseColor);
  useEffect(() => setHex(baseColor), [baseColor]);
  useEffect(() => {
    const dismiss = (event: Event) =>
      dismissAnimatedMenuFromInteraction(detailsRef.current, event.target);
    const refresh = () => {
      if (detailsRef.current?.open) refreshAnimatedMenuOrigin(detailsRef.current);
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("focusin", dismiss);
    window.addEventListener("resize", refresh);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("focusin", dismiss);
      window.removeEventListener("resize", refresh);
    };
  }, []);
  useEffect(() => {
    if (disabled && detailsRef.current) closeAnimatedMenu(detailsRef.current);
  }, [disabled]);

  function close() {
    if (detailsRef.current) {
      detailsRef.current.querySelector("summary")?.focus();
      closeAnimatedMenu(detailsRef.current);
    }
  }

  function chooseColor(color: string) {
    setHex(color);
    set(color);
  }

  function commitHex(explicit = false) {
    if (isHexColor(hex)) {
      if (hex.toLowerCase() !== baseColor.toLowerCase() || (explicit && value === null))
        chooseColor(hex.toLowerCase());
    } else setHex(baseColor);
  }

  return (
    <details
      className="diagram-color-field"
      ref={detailsRef}
      onToggle={(event) => {
        if (event.currentTarget.dataset.menuPhase !== "closing")
          prepareAnimatedMenu(event.currentTarget);
      }}
      onAnimationEnd={(event) =>
        finishAnimatedMenu(event.currentTarget, event.animationName, event.target)
      }
      onKeyDown={(event) => closeAnimatedMenuOnEscape(detailsRef.current, event)}
    >
      <summary
        aria-label={name}
        aria-disabled={disabled}
        tabIndex={disabled ? -1 : undefined}
        onClick={(event) => {
          if (disabled) event.preventDefault();
          else prepareAnimatedMenuFromSummary(event.currentTarget, event);
        }}
      >
        <span>{name}</span>
        <span className="diagram-color-trigger">
          <span
            className="diagram-color-sample"
            style={{ backgroundColor: value ? diagramThemeColor(value) : undefined }}
            data-no-fill={value === null ? "" : undefined}
          />
        </span>
      </summary>
      <div
        className="palette-editor diagram-color-palette"
        data-animated-menu
        role="group"
        aria-label={name + " palette"}
      >
        <div className="palette-editor__header">
          <strong>{name}</strong>
          <button type="button" onClick={close}>
            Done
          </button>
        </div>
        <div className="palette-editor__color-grid" aria-label="Common color palette">
          {PREDEFINED_COLOR_MATRIX.flat().map((color, index) => (
            <button
              key={color + index}
              type="button"
              className="palette-color-swatch diagram-color-sample"
              style={{ backgroundColor: diagramThemeColor(color) }}
              aria-label={`Select palette color ${color}`}
              aria-pressed={value?.toLowerCase() === color}
              onClick={() => chooseColor(color)}
            />
          ))}
        </div>
        <div className="palette-editor__exact-color">
          <label>
            <span>Light hex</span>
            <input
              type="text"
              aria-label={name + " light hex color"}
              value={hex}
              spellCheck={false}
              onChange={(event) => setHex(event.target.value)}
              onBlur={() => commitHex()}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitHex(true);
                }
              }}
            />
          </label>
          <span className="diagram-custom-color" title="Choose the light-theme color">
            <span
              className="diagram-color-sample"
              style={{ backgroundColor: diagramThemeColor(baseColor) }}
            />
            <input
              type="color"
              value={baseColor}
              aria-label={name + " custom light color picker"}
              onChange={(event) => chooseColor(event.target.value)}
            />
          </span>
        </div>
      </div>
    </details>
  );
}
export function Choice<T extends string>({
  name,
  choices,
  value,
  set,
}: {
  name: string;
  choices: readonly T[];
  value: T;
  set: (v: T) => void;
}) {
  return (
    <div className="diagram-choice">
      <span>{name}</span>
      <Dropdown
        ariaLabel={name}
        value={value}
        options={choices.map((value) => ({
          value,
          label: value[0]!.toUpperCase() + value.slice(1),
        }))}
        onChange={set}
      />
    </div>
  );
}
