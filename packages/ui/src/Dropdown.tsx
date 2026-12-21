import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { MOTION_MENU_EXIT_MS, prefersReducedMotion } from "./motion";

export interface DropdownOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  /** Secondary content shown at the trailing edge, such as a count or badge. */
  readonly detail?: ReactNode;
  readonly disabled?: boolean;
  /** Tooltip for the option. */
  readonly title?: string | undefined;
  /** A color dot shown before the label. */
  readonly swatch?: string | undefined;
  /** Heading of the group this option belongs to; consecutive options share one heading. */
  readonly group?: string | undefined;
}

export interface DropdownProps<T extends string = string> {
  readonly value: T | undefined;
  /** When provided, options toggle independently and the list stays open. */
  readonly selectedValues?: readonly T[];
  readonly options: readonly DropdownOption<T>[];
  readonly onChange: (value: T) => void;
  /** Accessible name for the trigger; omit when a `<label>` names it through `id`. */
  readonly ariaLabel?: string;
  readonly ariaDescribedBy?: string;
  /** The trigger's id, for `<label htmlFor>`. */
  readonly id?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly className?: string;
}

type Phase = "closed" | "open" | "closing";

const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 4;
const LIST_MAX_HEIGHT = 320;

/**
 * Themed single-choice dropdown used instead of the native `<select>`, whose popup cannot be
 * styled consistently across browsers. Follows the WAI-ARIA select-only combobox pattern.
 *
 * The list stays inside the component's DOM (so owning menus and dialogs still see interactions
 * inside it) but is shown in the top layer as a manual popover where supported, so scrolling or
 * clipping panels cannot cut it off. It opens from and closes back toward its trigger.
 */
export function Dropdown<T extends string = string>({
  value,
  selectedValues,
  options,
  onChange,
  ariaLabel,
  ariaDescribedBy,
  id,
  placeholder = "Select…",
  disabled = false,
  title,
  className,
}: DropdownProps<T>) {
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [phase, setPhase] = useState<Phase>("closed");
  const open = phase === "open";
  const selectedIndex = options.findIndex((option) => option.value === value);
  const [activeIndex, setActiveIndex] = useState(selectedIndex);
  const typeahead = useRef({ text: "", time: 0 });
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const multiple = selectedValues !== undefined;

  const close = () => setPhase((current) => (current === "open" ? "closing" : current));

  useEffect(() => {
    if (phase !== "closing") return;
    if (prefersReducedMotion()) {
      setPhase("closed");
      return;
    }
    const timer = window.setTimeout(() => setPhase("closed"), MOTION_MENU_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (phase === "closed") return;
    const list = listRef.current;
    const trigger = triggerRef.current;
    if (list === null || trigger === null) return;
    const topLayer = typeof list.showPopover === "function";
    if (topLayer && !list.matches(":popover-open")) {
      try {
        list.showPopover();
      } catch {
        // A detached or already-shown list keeps its in-flow fallback position.
      }
    }
    let frame = 0;
    let last = "";
    const place = () => {
      // A trigger that stops rendering (its menu or panel closed) takes the top-layer list with it.
      if (topLayer && trigger.getClientRects().length === 0) {
        setPhase("closed");
        return;
      }
      const anchor = trigger.getBoundingClientRect();
      const listWidth = Math.max(list.offsetWidth, anchor.width);
      const below = window.innerHeight - anchor.bottom - TRIGGER_GAP - VIEWPORT_MARGIN;
      const above = anchor.top - TRIGGER_GAP - VIEWPORT_MARGIN;
      const frameSize = list.offsetHeight - list.clientHeight;
      const wanted = Math.min(list.scrollHeight + frameSize, LIST_MAX_HEIGHT);
      const upward = wanted > below && above > below;
      const room = Math.max(0, Math.min(LIST_MAX_HEIGHT, upward ? above : below));
      const height = Math.min(wanted, room);
      const left = Math.min(
        Math.max(VIEWPORT_MARGIN, anchor.left),
        Math.max(VIEWPORT_MARGIN, window.innerWidth - listWidth - VIEWPORT_MARGIN),
      );
      const top = upward ? anchor.top - TRIGGER_GAP - height : anchor.bottom + TRIGGER_GAP;
      const originX = anchor.left + anchor.width / 2 - left;
      const key = [left, top, room, anchor.width, originX, upward].join();
      if (key !== last) {
        last = key;
        list.dataset.placement = upward ? "top" : "bottom";
        list.style.setProperty("--dropdown-origin-x", `${Math.round(originX)}px`);
        if (topLayer) {
          list.style.left = `${left}px`;
          list.style.top = `${top}px`;
          list.style.minWidth = `${anchor.width}px`;
          list.style.maxHeight = `${room}px`;
        }
      }
      frame = window.requestAnimationFrame(place);
    };
    place();
    return () => window.cancelAnimationFrame(frame);
  }, [phase]);

  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open]);

  useEffect(() => {
    if (disabled) close();
  }, [disabled]);

  const openList = (active = selectedIndex >= 0 ? selectedIndex : nextEnabled(options, -1, 1)) => {
    if (disabled) return;
    setActiveIndex(active);
    setPhase("open");
  };
  const choose = (index: number) => {
    const option = options[index];
    if (option === undefined || option.disabled === true) return;
    if (multiple) {
      onChange(option.value);
      triggerRef.current?.focus();
      return;
    }
    close();
    triggerRef.current?.focus();
    if (option.value !== value) onChange(option.value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const key = event.key;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(key)) {
        event.preventDefault();
        openList();
      } else if (key === "Home" || key === "End") {
        event.preventDefault();
        openList(
          key === "Home" ? nextEnabled(options, -1, 1) : nextEnabled(options, options.length, -1),
        );
      }
      return;
    }
    if (key === "Escape") {
      // Keep the surrounding modal dialog or menu open.
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => nextEnabled(options, index, key === "ArrowDown" ? 1 : -1));
    } else if (key === "Home" || key === "End") {
      event.preventDefault();
      setActiveIndex(
        key === "Home" ? nextEnabled(options, -1, 1) : nextEnabled(options, options.length, -1),
      );
    } else if (key === "Enter" || key === " ") {
      event.preventDefault();
      choose(activeIndex);
    } else if (key === "Tab") {
      close();
    } else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Letters pick options here rather than reaching app or canvas shortcuts.
      event.stopPropagation();
      const now = Date.now();
      const state = typeahead.current;
      state.text = now - state.time > 700 ? key.toLowerCase() : state.text + key.toLowerCase();
      state.time = now;
      const match = options.findIndex(
        (option) => option.disabled !== true && option.label.toLowerCase().startsWith(state.text),
      );
      if (match >= 0) setActiveIndex(match);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`dropdown${open ? " is-open" : ""}${className === undefined ? "" : ` ${className}`}`}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className="dropdown__trigger"
        role="combobox"
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
        data-value={value ?? ""}
        title={title}
        disabled={disabled}
        onClick={() => (open ? close() : openList())}
        onKeyDown={onKeyDown}
      >
        {selected?.swatch !== undefined && <Swatch color={selected.swatch} />}
        <span className={`dropdown__value${selected === undefined ? " is-placeholder" : ""}`}>
          {selected?.label ?? placeholder}
        </span>
        {selected?.detail !== undefined && (
          <span className="dropdown__detail">{selected.detail}</span>
        )}
        <svg className="dropdown__chevron" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path
            d="m7 10 5 5 5-5"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.8"
          />
        </svg>
      </button>
      {phase !== "closed" && (
        <ul
          ref={listRef}
          id={listId}
          className={`dropdown__list${phase === "closing" ? " is-closing" : ""}`}
          role="listbox"
          aria-multiselectable={multiple || undefined}
          aria-label={ariaLabel}
          popover="manual"
          // Clicks inside must not reach a wrapping <label>, which would reopen the list.
          onClick={(event) => event.preventDefault()}
          // React passes the popover's toggle events up to ancestors, where a containing
          // <details> menu's onToggle would replay its own opening animation.
          onToggle={(event) => event.stopPropagation()}
          onBeforeToggle={(event) => event.stopPropagation()}
        >
          {options.map((option, index) => {
            const checked = multiple
              ? selectedValues.includes(option.value)
              : option.value === value;
            const heading =
              option.group !== undefined && option.group !== options[index - 1]?.group
                ? option.group
                : undefined;
            return (
              <Fragment key={option.value}>
                {heading !== undefined && (
                  <li className="dropdown__group" role="presentation">
                    {heading}
                  </li>
                )}
                <li
                  id={`${listId}-${index}`}
                  data-index={index}
                  role="option"
                  title={option.title}
                  aria-selected={checked}
                  aria-disabled={option.disabled === true || undefined}
                  className={[
                    "dropdown__option",
                    option.group === undefined ? "" : "is-grouped",
                    index === activeIndex ? "is-active" : "",
                    checked ? "is-selected" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onPointerMove={() => {
                    if (option.disabled !== true) setActiveIndex(index);
                  }}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => choose(index)}
                >
                  {multiple && <span className="dropdown__check" aria-hidden="true" />}
                  {option.swatch !== undefined && <Swatch color={option.swatch} />}
                  <span className="dropdown__label">{option.label}</span>
                  {option.detail !== undefined && (
                    <span className="dropdown__detail">{option.detail}</span>
                  )}
                </li>
              </Fragment>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Swatch({ color }: { readonly color: string }) {
  return (
    <span
      className="dropdown__swatch"
      aria-hidden="true"
      style={{ "--dropdown-swatch": color } as CSSProperties}
    />
  );
}

function nextEnabled(options: readonly DropdownOption[], from: number, step: 1 | -1): number {
  for (let index = from + step; index >= 0 && index < options.length; index += step) {
    if (options[index]?.disabled !== true) return index;
  }
  return from >= 0 && from < options.length ? from : -1;
}
