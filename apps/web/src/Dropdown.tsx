import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export interface DropdownOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  /** Secondary content shown at the trailing edge, such as a count or badge. */
  readonly detail?: ReactNode;
  readonly disabled?: boolean;
}

export interface DropdownProps<T extends string = string> {
  readonly value: T | undefined;
  readonly options: readonly DropdownOption<T>[];
  readonly onChange: (value: T) => void;
  /** Accessible name for the trigger. */
  readonly ariaLabel: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly className?: string;
}

/**
 * Themed single-choice dropdown used instead of the native `<select>`, whose popup cannot be
 * styled consistently across browsers. Follows the WAI-ARIA select-only combobox pattern.
 */
export function Dropdown<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = "Select…",
  disabled = false,
  title,
  className,
}: DropdownProps<T>) {
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const [activeIndex, setActiveIndex] = useState(selectedIndex);
  const typeahead = useRef({ text: "", time: 0 });
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const openList = () => {
    if (disabled) return;
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : nextEnabled(options, -1, 1));
    setOpen(true);
  };
  const choose = (index: number) => {
    const option = options[index];
    if (option === undefined || option.disabled === true) return;
    setOpen(false);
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
      }
      return;
    }
    if (key === "Escape") {
      // Keep the surrounding modal dialog open.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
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
      setOpen(false);
    } else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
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
        type="button"
        className="dropdown__trigger"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
        data-value={value ?? ""}
        title={title}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
      >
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
      {open && (
        <ul
          ref={listRef}
          id={listId}
          className="dropdown__list"
          role="listbox"
          aria-label={ariaLabel}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={`${listId}-${index}`}
              data-index={index}
              role="option"
              aria-selected={option.value === value}
              aria-disabled={option.disabled === true || undefined}
              className={[
                "dropdown__option",
                index === activeIndex ? "is-active" : "",
                option.value === value ? "is-selected" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onPointerMove={() => {
                if (option.disabled !== true) setActiveIndex(index);
              }}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              <span className="dropdown__label">{option.label}</span>
              {option.detail !== undefined && (
                <span className="dropdown__detail">{option.detail}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function nextEnabled(options: readonly DropdownOption[], from: number, step: 1 | -1): number {
  for (let index = from + step; index >= 0 && index < options.length; index += step) {
    if (options[index]?.disabled !== true) return index;
  }
  return from >= 0 && from < options.length ? from : -1;
}
