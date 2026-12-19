import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import {
  isLinkableTitle,
  normalizeLinkTitle,
  type PageLinkIndex,
  type PageLinkResolution,
  type PageLinkTarget,
} from "@squillpad/core-model";
import { createContext, useContext, type MouseEvent, type ReactNode } from "react";

import { PAGE_LINK_TARGET_ATTRIBUTE } from "./markdown-preview-pipeline";

export { PAGE_LINK_TARGET_ATTRIBUTE };

/** Notebook services for `[[Page]]` links, provided by the application around a canvas. */
export interface PageLinkServices {
  readonly index: PageLinkIndex;
  /** Navigates, offers a choice or a restore; the trigger is the clicked link. */
  readonly onActivate: (
    target: string,
    resolution: PageLinkResolution,
    trigger: HTMLElement,
  ) => void;
  readonly renderIcon?: (page: PageLinkTarget) => ReactNode;
  /**
   * Creates a page titled `title` beside the current page without opening it, resolving to its
   * ID, or undefined when it could not be created. Absent when pages cannot be created.
   */
  readonly createPage?: (title: string) => Promise<string | undefined>;
  readonly hrefFor?: (page: PageLinkTarget) => string;
}

export const PageLinkContext = createContext<PageLinkServices | undefined>(undefined);

/** Reads the page link services, if the application provides them. */
export function usePageLinks(): PageLinkServices | undefined {
  return useContext(PageLinkContext);
}

/** Renders one previewed `[[target]]` link from the current notebook state. */
export function PageLink({ target, children }: { target: string; children: ReactNode }) {
  const links = usePageLinks();
  if (links === undefined) return <span className="page-link">{children}</span>;
  const resolution = links.index.resolve(target);
  if (resolution.status === "missing") {
    return (
      <span
        className="page-link is-missing"
        data-page-link-status="missing"
        title={`No page named “${target}”`}
      >
        {children}
      </span>
    );
  }
  const page = resolution.status === "resolved" ? resolution.target : undefined;
  const activate = (event: MouseEvent<HTMLAnchorElement>) => {
    if (page !== undefined && (event.metaKey || event.ctrlKey || event.shiftKey)) return;
    event.preventDefault();
    links.onActivate(target, resolution, event.currentTarget);
  };
  return (
    <a
      className={`page-link is-${resolution.status}${page?.archived === true ? " is-archived" : ""}`}
      href={(page === undefined ? undefined : links.hrefFor?.(page)) ?? "#"}
      data-page-link-status={resolution.status}
      title={pageLinkTitle(target, resolution)}
      onClick={activate}
    >
      {page === undefined ? null : links.renderIcon?.(page)}
      <span className="page-link__label">{children}</span>
      {page?.archived === true ? <PageLinkArchivedMarker /> : null}
    </a>
  );
}

function PageLinkArchivedMarker() {
  return (
    <svg
      className="page-link__archived"
      viewBox="0 0 24 24"
      role="img"
      aria-label="Archived"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 5h16v4H4zM5.5 9v10h13V9M10 13h4" />
    </svg>
  );
}

function pageLinkTitle(target: string, resolution: PageLinkResolution): string {
  switch (resolution.status) {
    case "resolved":
      return `${resolution.target.sectionTitle} / ${resolution.target.title}${
        resolution.target.archived ? " (archived)" : ""
      }`;
    case "ambiguous":
      return `${resolution.candidates.length} pages are named “${target}”. Choose one.`;
    case "trashed":
      return `“${target}” is in the recycle bin`;
    case "missing":
      return `No page named “${target}”`;
  }
}

const MAX_PAGE_LINK_COMPLETIONS = 50;

/** One page suggested for a `[[` link. */
export interface PageLinkSuggestion {
  /** What goes between the brackets: the title, or `Section/Title` when the title is shared. */
  readonly target: string;
  readonly title: string;
  readonly detail: string;
}

/**
 * Pages matching the text typed after `[[`, best first: title prefixes, then other matches, with
 * archived pages after active ones. Recycle bin items are not suggested.
 */
export function pageLinkSuggestions(
  index: PageLinkIndex,
  text: string,
): readonly PageLinkSuggestion[] {
  const query = normalizeLinkTitle(text);
  const matches: { suggestion: PageLinkSuggestion; boost: number; order: number }[] = [];
  for (const page of index.pages) {
    if (!isLinkableTitle(page.title)) continue;
    const target = index.linkTarget(page.pageId);
    if (target === undefined) continue;
    const title = normalizeLinkTitle(page.title);
    const qualified = normalizeLinkTitle(`${page.sectionTitle}/${page.title}`);
    const rank = title.startsWith(query)
      ? 0
      : title.includes(query) || (query.includes("/") && qualified.includes(query))
        ? 1
        : undefined;
    if (rank === undefined) continue;
    matches.push({
      suggestion: {
        target,
        title: page.title,
        detail: page.sectionTitle + (page.archived ? " · archived" : ""),
      },
      boost: (rank === 0 ? 20 : 0) - (page.archived ? 40 : 0),
      order: matches.length,
    });
  }
  return matches
    .sort((a, b) => b.boost - a.boost || a.order - b.order)
    .slice(0, MAX_PAGE_LINK_COMPLETIONS)
    .map(({ suggestion }) => suggestion);
}

/** Suggests pages after `[[`, inserting `[[Title]]`, or `[[Section/Title]]` when the title is shared. */
export function pageLinkCompletionSource(getIndex: () => PageLinkIndex | undefined) {
  return (context: CompletionContext): CompletionResult | null => {
    const index = getIndex();
    if (index === undefined) return null;
    const before = context.matchBefore(/\[\[[^[\]\n]*/u);
    if (before === null) return null;
    const closing = context.state.sliceDoc(context.pos, context.pos + 2) === "]]";
    const options = pageLinkSuggestions(index, before.text.slice(2)).map(
      (suggestion, order): Completion => ({
        label: suggestion.title,
        detail: suggestion.detail,
        type: "page-link",
        boost: -order,
        apply: (view, _completion, from, to) => {
          const insert = `[[${suggestion.target}]]`;
          view.dispatch({
            changes: { from, to: closing ? to + 2 : to, insert },
            selection: { anchor: from + insert.length },
            userEvent: "input.complete",
          });
        },
      }),
    );
    // Ranking is ours, so CodeMirror keeps this order instead of refiltering the bracketed text.
    return { from: before.from, options, filter: false };
  };
}
