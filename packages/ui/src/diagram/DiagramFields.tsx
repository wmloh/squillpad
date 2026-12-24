import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  diagramColorLabel,
  isHexColor,
  type DiagramColorChoice,
  type DiagramColorOption,
} from "@squillpad/core-model";
import {
  closeAnimatedMenu,
  closeAnimatedMenuOnEscape,
  dismissAnimatedMenuFromInteraction,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
} from "../animated-menu";
import { PREDEFINED_COLOR_MATRIX } from "../drawing-preferences";
import { diagramThemeColor } from "../native-shape-rendering";
import { Dropdown } from "../Dropdown";
import { DiagramToolIcon, type DiagramToolIconName } from "./diagram-tool-icons";

/** Whether a key pressed here belongs to a field or list instead of the diagram's shortcuts. */
export function isFieldTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(
      "input, textarea, select, [contenteditable], [role='combobox'], [role='listbox']",
    ) !== null
  );
}

/** Every inspector field takes a `hint`, shown as its tooltip. */
export function NumberField({
  name,
  hint,
  value,
  set,
  min,
  max,
  integer = false,
}: {
  name: string;
  hint: string;
  value: number;
  set: (n: number) => void;
  min?: number;
  max?: number;
  integer?: boolean;
}) {
  const shown = Number(value.toFixed(2));
  return (
    <label title={hint}>
      <span>{name}</span>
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
  hint,
  value,
  set,
  multi = false,
  hideName = false,
  preview,
}: {
  name: string;
  hint: string;
  value: string;
  set: (v: string) => void;
  multi?: boolean;
  hideName?: boolean;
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
  if (hideName) return <input key={value} aria-label={name} title={hint} {...props} />;
  return (
    <label className={multi ? "diagram-field--stacked" : undefined} title={hint}>
      <span>{name}</span>
      {multi ? <textarea key={value} {...props} /> : <input key={value} {...props} />}
    </label>
  );
}

const VIEWPORT_MARGIN = 8;
const POPUP_GAP = 4;

/** Keeps a top-layer popup beside its trigger and inside the viewport. */
function placePopup(popup: HTMLElement, trigger: HTMLElement) {
  const anchor = trigger.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = popup;
  const below = window.innerHeight - anchor.bottom - POPUP_GAP - VIEWPORT_MARGIN;
  const above = anchor.top - POPUP_GAP - VIEWPORT_MARGIN;
  const top =
    height > below && above > below ? anchor.top - POPUP_GAP - height : anchor.bottom + POPUP_GAP;
  const clamp = (value: number, limit: number) =>
    Math.max(VIEWPORT_MARGIN, Math.min(value, limit - VIEWPORT_MARGIN));
  popup.style.left = `${clamp(anchor.right - width, window.innerWidth - width)}px`;
  popup.style.top = `${clamp(top, window.innerHeight - height)}px`;
}

/** A color swatch that opens a floating palette, optionally offering the color variables in scope. */
export function ColorField({
  name,
  hint,
  value,
  variable,
  options = [],
  set,
  allowNone = false,
  hideName = false,
  disabled = false,
}: {
  name: string;
  hint: string;
  value: string | null;
  /** Reference of the variable the color follows. */
  variable?: string | undefined;
  options?: readonly DiagramColorOption[];
  /** Null removes the color; only offered with `allowNone`. */
  set: (choice: DiagramColorChoice | null) => void;
  allowNone?: boolean;
  hideName?: boolean;
  disabled?: boolean;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const baseColor = value ?? "#ffffff";
  // Holds only unfinished typing, so the field otherwise always shows the current color.
  const [draft, setDraft] = useState<string>();
  const hex = draft ?? baseColor;
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) =>
      dismissAnimatedMenuFromInteraction(detailsRef.current, event.target);
    // The inspector can scroll or relayout under the popup, so its position follows the trigger.
    let frame = 0;
    const follow = () => {
      const trigger = detailsRef.current?.querySelector("summary");
      if (trigger && popupRef.current) placePopup(popupRef.current, trigger);
      frame = window.requestAnimationFrame(follow);
    };
    follow();
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("focusin", dismiss);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("focusin", dismiss);
    };
  }, [open]);
  useEffect(() => {
    if (disabled && detailsRef.current) closeAnimatedMenu(detailsRef.current);
  }, [disabled]);

  function close() {
    if (detailsRef.current) {
      detailsRef.current.querySelector("summary")?.focus();
      closeAnimatedMenu(detailsRef.current);
    }
  }

  function toggled(details: HTMLDetailsElement) {
    const popup = popupRef.current;
    setOpen(details.open);
    if (popup && typeof popup.showPopover === "function") {
      if (details.open && !popup.matches(":popover-open")) popup.showPopover();
      else if (!details.open && popup.matches(":popover-open")) popup.hidePopover();
    }
    if (popup && details.open) placePopup(popup, details.querySelector("summary")!);
    if (details.dataset.menuPhase !== "closing") prepareAnimatedMenu(details);
  }

  function chooseColor(color: string) {
    setDraft(undefined);
    set({ color });
  }

  function commitHex(explicit = false) {
    if (isHexColor(hex)) {
      if (
        hex.toLowerCase() !== baseColor.toLowerCase() ||
        (explicit && (value === null || variable !== undefined))
      )
        chooseColor(hex.toLowerCase());
    }
    setDraft(undefined);
  }

  const groups = [
    { title: "Module colors", options: options.filter((option) => option.owner !== null) },
    { title: "Diagram colors", options: options.filter((option) => option.owner === null) },
  ].filter((group) => group.options.length > 0);
  const shown = variable ? diagramColorLabel(variable) : (value ?? "None");

  const field = (
    <details
      className="diagram-color-field"
      ref={detailsRef}
      onToggle={(event) => toggled(event.currentTarget)}
      onAnimationEnd={(event) =>
        finishAnimatedMenu(event.currentTarget, event.animationName, event.target)
      }
      onKeyDown={(event) => closeAnimatedMenuOnEscape(detailsRef.current, event)}
    >
      <summary
        aria-label={name}
        aria-disabled={disabled}
        title={`${name}: ${shown}. ${hint}`}
        tabIndex={disabled ? -1 : undefined}
        onClick={(event) => {
          if (disabled) event.preventDefault();
          else prepareAnimatedMenuFromSummary(event.currentTarget, event);
        }}
      >
        <span className="diagram-color-trigger">
          <span
            className="diagram-color-sample"
            style={{ backgroundColor: value ? diagramThemeColor(value) : undefined }}
            data-no-fill={value === null ? "" : undefined}
          />
          <span className="diagram-color-value" data-variable={variable ? "" : undefined}>
            {shown}
          </span>
        </span>
      </summary>
      <div
        ref={popupRef}
        className="palette-editor diagram-color-palette"
        data-animated-menu
        popover="manual"
        role="group"
        aria-label={name + " palette"}
        // React passes the popover's own toggle events up to the disclosure.
        onToggle={(event) => event.stopPropagation()}
        onBeforeToggle={(event) => event.stopPropagation()}
      >
        <div className="palette-editor__header">
          <strong>{name}</strong>
          <button type="button" onClick={close}>
            Done
          </button>
        </div>
        {groups.map((group) => (
          <div key={group.title} className="diagram-color-options">
            <span>{group.title}</span>
            <div role="group" aria-label={group.title}>
              {group.options.map((option) => (
                <button
                  key={option.reference}
                  type="button"
                  aria-pressed={variable === option.reference}
                  onClick={() => set({ color: option.color, variable: option.reference })}
                >
                  <span
                    className="diagram-color-sample"
                    style={{ backgroundColor: diagramThemeColor(option.color) }}
                  />
                  {diagramColorLabel(option.reference)}
                </button>
              ))}
            </div>
          </div>
        ))}
        <div className="palette-editor__color-grid" aria-label="Common color palette">
          {PREDEFINED_COLOR_MATRIX.flat().map((color, index) => (
            <button
              key={color + index}
              type="button"
              className="palette-color-swatch diagram-color-sample"
              style={{ backgroundColor: diagramThemeColor(color) }}
              aria-label={`Select palette color ${color}`}
              aria-pressed={variable === undefined && value?.toLowerCase() === color}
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
              onChange={(event) => setDraft(event.target.value)}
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
          {allowNone && (
            <button type="button" aria-pressed={value === null} onClick={() => set(null)}>
              No fill
            </button>
          )}
        </div>
      </div>
    </details>
  );
  if (hideName) return field;
  return (
    <div className="diagram-choice">
      <span title={hint}>{name}</span>
      {field}
    </div>
  );
}

const sectionStates = new Map<string, boolean>();

/** A collapsible inspector section. It stays open or closed as the selection changes. */
export function InspectorSection({
  title,
  hint,
  defaultOpen = true,
  children,
}: {
  title: string;
  hint: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => sectionStates.get(title) ?? defaultOpen);
  return (
    <details
      className="diagram-section"
      open={open}
      onToggle={(event) => {
        // Color popups inside the section report their own toggles through React.
        if (event.target !== event.currentTarget) return;
        sectionStates.set(title, event.currentTarget.open);
        setOpen(event.currentTarget.open);
      }}
    >
      <summary title={hint}>
        <DiagramToolIcon name="chevron" />
        {title}
      </summary>
      {open && <div className="diagram-section__body">{children}</div>}
    </details>
  );
}

export function IconButton({
  icon,
  name,
  title = name,
  ...props
}: {
  icon: DiagramToolIconName;
  name: string;
  title?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="diagram-icon-button"
      aria-label={name}
      title={title}
      {...props}
    >
      <DiagramToolIcon name={icon} />
    </button>
  );
}

export function Choice<T extends string>({
  name,
  hint,
  choices,
  value,
  set,
}: {
  name: string;
  hint: string;
  choices: readonly T[];
  value: T;
  set: (v: T) => void;
}) {
  return (
    <div className="diagram-choice">
      <span title={hint}>{name}</span>
      <Dropdown
        ariaLabel={name}
        title={hint}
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
