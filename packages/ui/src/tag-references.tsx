import {
  DEFAULT_SOURCE_TAG_COLOR,
  findTagTokens,
  parseTagTarget,
  type TagResolution,
} from "@squillpad/core-model";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";

import { LinkIcon, tagColorStyle, WarningIcon } from "./CanvasTagViews";
import {
  completeTagToken,
  TagRegistryContext,
  tagTargetCompletions,
  tagTokenQuery,
  useTagRegistry,
  type TagTargetCompletion,
} from "./tag-registry";

/** Where `{{tag:...}}` tokens are shown: the page bare targets resolve on, and how to follow. */
export interface TagReferenceServices {
  /** The page holding the text; undefined where references must name their page (To-Do). */
  readonly contextPageId: string | undefined;
  /** Follows a resolved target; absent where references cannot be followed. */
  readonly follow?: (target: string) => void;
}

export const TagReferenceContext = createContext<TagReferenceServices | undefined>(undefined);

export function useTagReferences(): TagReferenceServices | undefined {
  return useContext(TagReferenceContext);
}

/**
 * A `{{tag:...}}` token as an inline chip labelled with its source tag's header, which follows
 * the tag when clicked. Unresolved targets show a broken chip that cannot be followed.
 * `children` is the label while the registry is unavailable or the tag has no header.
 */
export function TagReferenceChip({
  target,
  children,
}: {
  readonly target: string;
  readonly children?: ReactNode;
}) {
  const services = useTagReferences();
  const lookup = useTagRegistry();
  const contextPageId = services?.contextPageId;
  const resolution = lookup?.resolve(target, contextPageId);
  const resolved = resolution?.status === "resolved" ? resolution : undefined;
  const broken = resolution !== undefined && resolved === undefined;
  const follow = services?.follow;
  const status = resolution?.status ?? "loading";
  const content = (
    <>
      {broken ? (
        <WarningIcon className="tag-reference-chip__icon" />
      ) : (
        <LinkIcon className="tag-reference-chip__icon" />
      )}
      <span className="tag-reference-chip__label">
        {resolved?.tag.header ?? children ?? target}
      </span>
    </>
  );
  const common = {
    className: `tag-reference-chip is-${status}`,
    "data-tag-target": target,
    "data-tag-status": status,
    "data-tag-color":
      resolved === undefined ? undefined : (resolved.tag.color ?? DEFAULT_SOURCE_TAG_COLOR),
    style: resolved === undefined ? undefined : tagColorStyle(resolved.tag.color),
    title: tagReferenceTitle(target, resolution, contextPageId),
  };
  if (resolved === undefined || follow === undefined) return <span {...common}>{content}</span>;
  return (
    <a
      {...common}
      href="#"
      onClick={(event) => {
        event.preventDefault();
        follow(target);
      }}
    >
      {content}
    </a>
  );
}

function tagReferenceTitle(
  target: string,
  resolution: TagResolution | undefined,
  contextPageId: string | undefined,
): string {
  switch (resolution?.status) {
    case undefined:
      return target;
    case "resolved":
      return `Go to ${resolution.tag.header === undefined ? "" : `${resolution.tag.header} · `}${target}`;
    case "missing-tag":
      return `No source tag matches ${target}`;
    case "missing-page": {
      const pageKey = parseTagTarget(target)?.pageKey;
      if (pageKey !== undefined) return `No page has the ID ${pageKey}`;
      return contextPageId === undefined
        ? `Name the page here, as page-id/${target}`
        : `No source tag matches ${target}`;
    }
  }
}

/** Plain text with its `{{tag:...}}` tokens shown as reference chips. */
export function TagTokenText({ text }: { readonly text: string }) {
  const tokens = findTagTokens(text);
  if (tokens.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const token of tokens) {
    if (token.start > cursor) parts.push(text.slice(cursor, token.start));
    const target = text.slice(token.start + "{{tag:".length, token.end - 2);
    parts.push(<TagReferenceChip key={token.start} target={target} />);
    cursor = token.end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

const MAX_TOKEN_SUGGESTIONS = 8;

type TagTokenTextareaProps = Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  "value" | "onChange" | "defaultValue"
> & {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  /** Suggest only `page-id/tag-id` targets, for text that belongs to no page. */
  readonly requirePageKey?: boolean;
};

/**
 * A textarea that suggests page IDs, then tag IDs, while the caret is in a `{{tag:...` token.
 * Arrow keys move through the suggestions and Enter or Tab inserts one; Escape closes them.
 */
export function TagTokenTextarea({
  value,
  onValueChange,
  requirePageKey = false,
  onKeyDown,
  onBlur,
  onSelect,
  ...props
}: TagTokenTextareaProps) {
  const contextPageId = useTagReferences()?.contextPageId;
  const registry = useContext(TagRegistryContext);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [caret, setCaret] = useState<number>();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const pendingCaretRef = useRef<number | undefined>(undefined);
  const query = open && caret !== undefined ? tagTokenQuery(value.slice(0, caret)) : undefined;
  const querying = query !== undefined;
  // The registry loads once a token is typed, then stays loaded while the field is shown.
  const [requested, setRequested] = useState(false);
  useEffect(() => {
    if (querying) setRequested(true);
  }, [querying]);
  const retain = registry?.retain;
  useEffect(() => (requested ? retain?.() : undefined), [requested, retain]);
  // A completion moves the caret before the browser reports the replaced value's caret.
  useLayoutEffect(() => {
    const pending = pendingCaretRef.current;
    const input = inputRef.current;
    if (pending === undefined || input === null) return;
    pendingCaretRef.current = undefined;
    input.focus();
    input.setSelectionRange(pending, pending);
  }, [value]);
  const lookup = registry?.lookup;
  const suggestions =
    query === undefined || lookup === undefined
      ? []
      : tagTargetCompletions(lookup, query.text, {
          ...(contextPageId === undefined ? {} : { contextPageId }),
          requirePageKey,
        }).slice(0, MAX_TOKEN_SUGGESTIONS);
  const activeIndex = Math.max(0, Math.min(active, suggestions.length - 1));

  const choose = (suggestion: TagTargetCompletion) => {
    if (query === undefined || caret === undefined) return;
    const change = completeTagToken(value, query.from, caret, suggestion);
    const next = value.slice(0, change.from) + change.insert + value.slice(change.to);
    if (props.maxLength !== undefined && next.length > props.maxLength) return;
    pendingCaretRef.current = change.caret;
    onValueChange(next);
    setCaret(change.caret);
    setActive(0);
    setOpen(suggestion.kind === "page");
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length > 0 && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((activeIndex + step + suggestions.length) % suggestions.length);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        event.preventDefault();
        choose(suggestions[activeIndex]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        return;
      }
    }
    onKeyDown?.(event);
  };

  return (
    <div className="tag-token-field">
      <textarea
        {...props}
        ref={inputRef}
        value={value}
        aria-autocomplete="list"
        aria-controls={suggestions.length > 0 ? listId : undefined}
        aria-activedescendant={suggestions.length > 0 ? `${listId}-${activeIndex}` : undefined}
        onChange={(event) => {
          onValueChange(event.currentTarget.value);
          setCaret(event.currentTarget.selectionStart);
          setOpen(true);
          setActive(0);
        }}
        onSelect={(event) => {
          setCaret(event.currentTarget.selectionStart);
          onSelect?.(event);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.parentElement?.contains(event.relatedTarget)) setOpen(false);
          onBlur?.(event);
        }}
        onKeyDown={keyDown}
      />
      {suggestions.length > 0 && (
        <ul
          id={listId}
          className="tag-token-suggestions"
          role="listbox"
          aria-label="Matching pages and tags"
        >
          {suggestions.map((suggestion, index) => (
            <li
              key={suggestion.target}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              className={`tag-token-suggestions__option is-${suggestion.kind}${index === activeIndex ? " is-active" : ""}`}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => choose(suggestion)}
            >
              <span className="tag-token-suggestions__target">{suggestion.target}</span>
              {suggestion.detail === undefined ? null : (
                <span className="tag-token-suggestions__detail">{suggestion.detail}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
