import {
  DEFAULT_MARKDOWN_FONT_SIZE,
  DEFAULT_SOURCE_TAG_COLOR,
  SOURCE_TAG_COLORS,
  type SourceTagCanvasRecord,
  type SourceTagColor,
  type TagReferenceCanvasRecord,
} from "@squillpad/core-model";
import type { CSSProperties } from "react";

import { useTagRegistry } from "./tag-registry";

/**
 * A source tag as a world-scaled filled pill with an optional header. A tag that
 * lost its ID to another source tag on the page shows a duplicate warning.
 */
export function SourceTagView({
  element,
  pageId,
  arriving = false,
  fontSize = DEFAULT_MARKDOWN_FONT_SIZE,
}: {
  readonly element: SourceTagCanvasRecord;
  /** The containing page, to check for duplicates; omitted in static previews. */
  readonly pageId?: string | undefined;
  readonly arriving?: boolean;
  /** Base rendered Markdown font size, before heading scaling. */
  readonly fontSize?: number;
}) {
  const lookup = useTagRegistry();
  const resolution =
    pageId === undefined ? undefined : lookup?.resolve({ tagId: element.tagId }, pageId);
  const duplicate = resolution?.status === "resolved" && resolution.tag.elementId !== element.id;
  const references =
    pageId === undefined || duplicate ? 0 : (lookup?.referenceCount(pageId, element.tagId) ?? 0);
  const title = duplicate
    ? `Another source tag on this page already uses #${element.tagId}; references go there`
    : `Source tag #${element.tagId}${references > 0 ? ` · ${references} ${references === 1 ? "reference" : "references"}` : ""}`;
  const color = element.color ?? DEFAULT_SOURCE_TAG_COLOR;
  return (
    <div
      className={`canvas-source-tag${element.header === undefined ? " is-compact" : ""}${duplicate ? " is-duplicate" : ""}${arriving ? " is-arriving" : ""}`}
      data-tag-id={element.tagId}
      data-tag-color={color}
      style={{ ...tagColorStyle(color), "--markdown-font-size": `${fontSize}px` } as CSSProperties}
      title={title}
      aria-label={element.header === undefined ? title : `${element.header} · ${title}`}
    >
      {duplicate ? (
        <WarningIcon className="canvas-source-tag__icon" />
      ) : (
        <svg
          className="canvas-source-tag__icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
          focusable="false"
        >
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="12" cy="12" r="1.8" fill="currentColor" />
        </svg>
      )}
      {element.header === undefined ? null : (
        <span className="canvas-source-tag__header">{element.header}</span>
      )}
    </div>
  );
}

/**
 * A reference as an outlined pill showing its target's header, with a go button that follows
 * it. The body selects and drags like other objects; only the go button navigates. Unresolved
 * references are dimmed with a warning and cannot be followed.
 */
export function TagReferenceView({
  element,
  pageId,
  onFollow,
}: {
  readonly element: TagReferenceCanvasRecord;
  readonly pageId?: string | undefined;
  /** Follows the reference; omitted where references cannot be followed. */
  readonly onFollow?: ((target: string) => void) | undefined;
}) {
  const lookup = useTagRegistry();
  const resolution = pageId === undefined ? undefined : lookup?.resolve(element.target, pageId);
  const resolved = resolution?.status === "resolved" ? resolution : undefined;
  const broken = resolution !== undefined && resolved === undefined;
  const label = resolved?.tag.header ?? element.target;
  const title = resolved
    ? `${resolved.tag.header === undefined ? "" : `${resolved.tag.header} · `}${element.target}`
    : broken
      ? resolution.status === "missing-page"
        ? `No page has the ID in ${element.target}`
        : `No source tag matches ${element.target}`
      : element.target;
  return (
    <div
      className={`canvas-tag-reference${broken ? " is-broken" : ""}`}
      data-tag-target={element.target}
      data-tag-status={resolution?.status ?? "loading"}
      data-tag-color={
        resolved === undefined ? undefined : (resolved.tag.color ?? DEFAULT_SOURCE_TAG_COLOR)
      }
      style={resolved === undefined ? undefined : tagColorStyle(resolved.tag.color)}
      title={title}
    >
      {broken ? (
        <WarningIcon className="canvas-tag-reference__icon" />
      ) : (
        <LinkIcon className="canvas-tag-reference__icon" />
      )}
      <span className="canvas-tag-reference__label">{label}</span>
      {onFollow === undefined ? null : (
        <button
          type="button"
          className="canvas-tag-reference__go"
          aria-label={resolved ? `Go to ${label}` : `Cannot go to ${element.target}`}
          title={resolved ? `Go to ${label}` : title}
          disabled={!resolved}
          onPointerDown={(event) => {
            // The go button navigates under any tool, without selecting, dragging or drawing.
            event.preventDefault();
            event.stopPropagation();
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (resolved) onFollow(element.target);
          }}
        >
          <GoIcon />
        </button>
      )}
    </div>
  );
}

/** The shared color used by a source tag, its references, and their theme-aware styles. */
export function tagColorStyle(color: SourceTagColor = DEFAULT_SOURCE_TAG_COLOR): CSSProperties {
  return { "--tag-color": SOURCE_TAG_COLORS[color] } as CSSProperties;
}

export function LinkIcon({ className }: { readonly className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function WarningIcon({ className }: { readonly className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d="M8 2.5l6 11H2zM8 6.5v3.2M8 11.6v.1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function GoIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d="M3 8h9M8.5 4.5L12 8l-3.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
