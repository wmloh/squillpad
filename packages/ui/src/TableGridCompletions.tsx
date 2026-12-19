import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";

import { MOTION_MENU_ENTER_MS, MOTION_MENU_EXIT_MS, prefersReducedMotion } from "./motion";
import type { CellSuggestion } from "./table-grid-completion";
import { markdownLink } from "./table-grid-completion";
import type { FormulaFunction } from "./table-grid-formula";
import { useTagReferences } from "./tag-references";
import { tagTargetCompletions, useTagRegistry, type TagTargetCompletion } from "./tag-registry";

/** A rectangle in the table editor's own coordinates. */
export interface EditorRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

type Phase = "opening" | "open" | "closing";

/** Opening, open and closing phases for a surface shown while `shown` holds. */
function usePresence(shown: boolean): Phase | undefined {
  const [phase, setPhase] = useState<Phase | undefined>(shown ? "opening" : undefined);
  useEffect(() => {
    if (shown) {
      setPhase((current) => (current === "open" ? current : "opening"));
      const timer = window.setTimeout(
        () => setPhase("open"),
        prefersReducedMotion() ? 0 : MOTION_MENU_ENTER_MS,
      );
      return () => window.clearTimeout(timer);
    }
    setPhase((current) => (current === undefined ? current : "closing"));
    const timer = window.setTimeout(
      () => setPhase(undefined),
      prefersReducedMotion() ? 0 : MOTION_MENU_EXIT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [shown]);
  return phase;
}

/** Remembers the last value while a surface closes, so it does not empty as it fades. */
function useLatest<T>(value: T | undefined): T | undefined {
  const ref = useRef(value);
  if (value !== undefined) ref.current = value;
  return value ?? ref.current;
}

/** The rendered size of an element shown while `present` holds. */
function useElementSize(
  ref: RefObject<HTMLElement | null>,
  present: boolean,
  fallback: { readonly width: number; readonly height: number },
) {
  const [size, setSize] = useState(fallback);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!present || element === null) return;
    const update = () =>
      setSize((current) =>
        current.width === element.offsetWidth && current.height === element.offsetHeight
          ? current
          : { width: element.offsetWidth, height: element.offsetHeight },
      );
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, present]);
  return size;
}

/** Places a floating surface below an anchor, or above it when there is no room below. */
function placement(
  anchor: EditorRect,
  bounds: { readonly width: number; readonly height: number },
  size: { readonly width: number; readonly height: number },
): CSSProperties {
  const below = anchor.top + anchor.height + 4;
  const fitsBelow = below + size.height <= bounds.height - 8;
  const top = fitsBelow ? below : Math.max(8, anchor.top - size.height - 4);
  const left = Math.max(8, Math.min(anchor.left, bounds.width - size.width - 8));
  return {
    left,
    top,
    "--table-grid-pop-origin-x": `${anchor.left + Math.min(anchor.width, 24) / 2 - left}px`,
    "--table-grid-pop-origin-y": fitsBelow ? "0px" : "100%",
  } as CSSProperties;
}

// ---------------------------------------------------------------------------------------------
// Suggestions under the cell being edited

export function CellSuggestionList({
  id,
  items,
  signature,
  activeIndex,
  anchor,
  bounds,
  onChoose,
}: {
  readonly id: string;
  readonly items: readonly CellSuggestion[];
  readonly signature: FormulaFunction | undefined;
  readonly activeIndex: number;
  /** The edited input; undefined hides the list. */
  readonly anchor: EditorRect | undefined;
  readonly bounds: { readonly width: number; readonly height: number };
  readonly onChoose: (suggestion: CellSuggestion) => void;
}) {
  const shown = anchor !== undefined && (items.length > 0 || signature !== undefined);
  const phase = usePresence(shown);
  const content = useLatest(shown ? { items, signature, anchor } : undefined);
  const listRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(listRef, phase !== undefined, { width: 280, height: 0 });
  useLayoutEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);
  if (phase === undefined || content === undefined) return null;
  const hint = content.items.length === 0 ? content.signature : undefined;
  return (
    <div
      ref={listRef}
      className={`table-grid-editor__suggestions is-${phase}`}
      style={placement(content.anchor, bounds, size)}
      onPointerDown={(event) => event.preventDefault()}
    >
      {hint === undefined ? (
        <ul id={id} role="listbox" aria-label="Suggestions">
          {content.items.map((item, index) => (
            <li
              key={item.key}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              className={`table-grid-editor__suggestion is-${item.kind}${index === activeIndex ? " is-active" : ""}`}
              onClick={() => onChoose(item)}
            >
              <span className="table-grid-editor__suggestion-label">{item.label}</span>
              {item.detail === undefined ? null : (
                <span className="table-grid-editor__suggestion-detail">{item.detail}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="table-grid-editor__signature" role="note">
          <code>{hint.signature}</code>
          <span>{hint.description}</span>
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Insert popovers for tag references and links

export type ReferencePopoverKind = "tag" | "link";

const MAX_TAG_SUGGESTIONS = 8;

export function ReferencePopover({
  kind,
  open,
  anchor,
  bounds,
  initialText,
  onInsert,
  onDismiss,
  onClosed,
}: {
  readonly kind: ReferencePopoverKind;
  readonly open: boolean;
  /** The toolbar button that opened it, which it grows from and returns to. */
  readonly anchor: EditorRect;
  readonly bounds: { readonly width: number; readonly height: number };
  /** Link text to start from, such as the selected text of the cell. */
  readonly initialText: string;
  readonly onInsert: (token: string) => void;
  /** Closes without inserting; `returnFocus` is false when focus already moved elsewhere. */
  readonly onDismiss: (returnFocus: boolean) => void;
  readonly onClosed: () => void;
}) {
  const titleId = useId();
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const phase = usePresence(open);
  const [target, setTarget] = useState("");
  const [text, setText] = useState(initialText);
  const [url, setUrl] = useState("");
  const [active, setActive] = useState(0);
  const [listOpen, setListOpen] = useState(true);
  const lookup = useTagRegistry();
  const contextPageId = useTagReferences()?.contextPageId;
  const closedRef = useRef(onClosed);
  closedRef.current = onClosed;

  const size = useElementSize(rootRef, phase !== undefined, { width: 320, height: 0 });
  useEffect(() => {
    firstFieldRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (phase === undefined && !open) closedRef.current();
  }, [open, phase]);
  // Outside pointer or focus interaction dismisses it.
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const root = rootRef.current;
      if (!(event.target instanceof Node) || root === null || root.contains(event.target)) return;
      // Its toolbar button toggles it on click instead.
      if (
        event.target instanceof Element &&
        event.target.closest("[data-table-popover-trigger]") !== null
      ) {
        return;
      }
      onDismiss(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open, onDismiss]);

  const suggestions: readonly TagTargetCompletion[] =
    kind === "tag" && listOpen && lookup !== undefined
      ? tagTargetCompletions(
          lookup,
          target.trim(),
          contextPageId === undefined ? {} : { contextPageId },
        ).slice(0, MAX_TAG_SUGGESTIONS)
      : [];
  const activeIndex = Math.max(0, Math.min(active, suggestions.length - 1));
  const resolution =
    kind === "tag" && target.trim().length > 0 && !target.endsWith("/")
      ? lookup?.resolve(target.trim(), contextPageId)
      : undefined;

  const chooseTag = (suggestion: TagTargetCompletion) => {
    setActive(0);
    if (suggestion.kind === "page") {
      setTarget(suggestion.target);
      setListOpen(true);
      firstFieldRef.current?.focus({ preventScroll: true });
      return;
    }
    onInsert(`{{tag:${suggestion.target}}}`);
  };
  const canInsert =
    kind === "tag" ? /^[a-z0-9-]+(?:\/[a-z0-9-]+)?$/u.test(target.trim()) : url.trim().length > 0;
  const submit = () => {
    if (!canInsert) return;
    onInsert(kind === "tag" ? `{{tag:${target.trim()}}}` : markdownLink(text, url));
  };

  const keyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (kind === "tag" && suggestions.length > 0 && event.target === firstFieldRef.current) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((activeIndex + step + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Tab" && !event.shiftKey) {
        event.preventDefault();
        chooseTag(suggestions[activeIndex]!);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const typed = target.trim();
        const exact = suggestions.find((item) => item.kind === "tag" && item.target === typed);
        if (exact !== undefined || !canInsert) chooseTag(exact ?? suggestions[activeIndex]!);
        else submit();
        return;
      }
    }
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (kind === "tag" && suggestions.length > 0) setListOpen(false);
      else onDismiss(true);
    }
  };

  if (phase === undefined) return null;
  return (
    <div
      ref={rootRef}
      className={`table-grid-editor__popover is-${phase}`}
      role="dialog"
      aria-labelledby={titleId}
      style={placement(anchor, bounds, size)}
      inert={phase === "closing"}
      onKeyDown={keyDown}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <h3 id={titleId} className="table-grid-editor__popover-title">
        {kind === "tag" ? "Insert tag reference" : "Insert link"}
      </h3>
      {kind === "tag" ? (
        <>
          <label className="table-grid-editor__popover-field">
            <span>Tag</span>
            <input
              ref={firstFieldRef}
              type="text"
              value={target}
              placeholder="tag-id or page-id/tag-id"
              spellCheck={false}
              autoComplete="off"
              aria-autocomplete="list"
              aria-controls={suggestions.length > 0 ? listId : undefined}
              aria-activedescendant={
                suggestions.length > 0 ? `${listId}-${activeIndex}` : undefined
              }
              onChange={(event) => {
                setTarget(event.target.value.toLowerCase());
                setActive(0);
                setListOpen(true);
              }}
            />
          </label>
          {suggestions.length > 0 ? (
            <ul
              id={listId}
              className="table-grid-editor__popover-list"
              role="listbox"
              aria-label="Matching pages and tags"
            >
              {suggestions.map((suggestion, index) => (
                <li
                  key={suggestion.target}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  className={`table-grid-editor__suggestion is-${suggestion.kind}${index === activeIndex ? " is-active" : ""}`}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => chooseTag(suggestion)}
                >
                  <span className="table-grid-editor__suggestion-label">{suggestion.target}</span>
                  {suggestion.detail === undefined ? null : (
                    <span className="table-grid-editor__suggestion-detail">
                      {suggestion.detail}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="table-grid-editor__popover-note" role="status">
              {lookup === undefined
                ? "Loading tags…"
                : resolution === undefined
                  ? "Type to find a page or tag."
                  : resolution.status === "resolved"
                    ? (resolution.tag.header ?? "Tag found.")
                    : "No tag with that ID."}
            </p>
          )}
        </>
      ) : (
        <>
          <label className="table-grid-editor__popover-field">
            <span>Text</span>
            <input
              ref={firstFieldRef}
              type="text"
              value={text}
              placeholder="Shown in the cell"
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <label className="table-grid-editor__popover-field">
            <span>URL</span>
            <input
              type="url"
              value={url}
              placeholder="https://"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
        </>
      )}
      <div className="table-grid-editor__popover-actions">
        <button type="button" className="table-grid-editor__cancel" onClick={() => onDismiss(true)}>
          Cancel
        </button>
        <button
          type="button"
          className="table-grid-editor__insert"
          disabled={!canInsert}
          onClick={submit}
        >
          Insert
        </button>
      </div>
    </div>
  );
}
