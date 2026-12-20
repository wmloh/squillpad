import type { KeyboardEvent, RefObject } from "react";

import { ToolIcon } from "./ToolIcon";

export interface MarkdownSearchControlProps {
  readonly activeMatchIndex: number;
  readonly className?: string;
  readonly matchCount: number;
  readonly onMove: (direction: number) => void;
  readonly onQueryChange: (query: string) => void;
  readonly query: string;
  readonly inputRef?: RefObject<HTMLInputElement | null>;
}

/** Renders the compact Markdown search input and match navigation controls. */
export function MarkdownSearchControl({
  activeMatchIndex,
  className,
  matchCount,
  onMove,
  onQueryChange,
  query,
  inputRef,
}: MarkdownSearchControlProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      onMove(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape" && query.length > 0) {
      // An empty search lets Escape close the surface beneath it.
      event.preventDefault();
      onQueryChange("");
    }
  };
  const status =
    query.trim().length === 0
      ? ""
      : matchCount === 0
        ? "No matches"
        : `${Math.min(activeMatchIndex, matchCount - 1) + 1} / ${matchCount}`;

  return (
    <div
      className={`markdown-search${className === undefined ? "" : ` ${className}`}`}
      role="search"
      aria-label="Markdown search"
    >
      <input
        ref={inputRef}
        type="search"
        aria-label="Search Markdown text"
        aria-keyshortcuts="Control+F Meta+F"
        title="Search Markdown; Enter for next match, Shift+Enter for previous, Escape to clear (Ctrl/Cmd+F)"
        placeholder="Search Markdown"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <button
        type="button"
        aria-label="Previous Markdown match"
        title="Previous Markdown match (Shift+Enter)"
        disabled={matchCount === 0}
        onClick={() => onMove(-1)}
      >
        <ToolIcon>
          <path d="M12 20V4M6 10l6-6 6 6" />
        </ToolIcon>
      </button>
      <button
        type="button"
        aria-label="Next Markdown match"
        title="Next Markdown match (Enter)"
        disabled={matchCount === 0}
        onClick={() => onMove(1)}
      >
        <ToolIcon>
          <path d="M12 4v16m-6-6 6 6 6-6" />
        </ToolIcon>
      </button>
      <output aria-live="polite">{status}</output>
    </div>
  );
}
