import "katex/dist/katex.min.css";
import { memo, type ComponentProps, type RefObject } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import ReactMarkdown from "react-markdown";

import {
  MARKDOWN_PREVIEW_REHYPE_PLUGINS,
  MARKDOWN_PREVIEW_REMARK_PLUGINS,
  TAG_REFERENCE_TARGET_ATTRIBUTE,
  type MarkdownAstNode,
} from "./markdown-preview-pipeline";
import { highlightMarkdownSearchMatches } from "./markdown-search";
import { PAGE_LINK_TARGET_ATTRIBUTE, PageLink } from "./page-links";
import { TagReferenceChip } from "./tag-references";

const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:"]);

/** Renders portable Markdown, GFM, and non-throwing KaTeX math. */
export interface MarkdownPreviewProps {
  readonly activeSearchMatch?: number;
  readonly contentRef?: RefObject<HTMLDivElement | null>;
  readonly searchMatchOffset?: number;
  readonly searchQuery?: string;
  readonly source: string;
  readonly profileMentions?: boolean;
}

export const MarkdownPreview = memo(function MarkdownPreview({
  activeSearchMatch,
  contentRef,
  searchMatchOffset = 0,
  searchQuery = "",
  source,
  profileMentions = false,
}: MarkdownPreviewProps) {
  const searchPlugin =
    searchQuery.trim().length === 0
      ? undefined
      : createMarkdownSearchPlugin(searchQuery, searchMatchOffset, activeSearchMatch);
  return (
    <div ref={contentRef} className="markdown-content">
      {source.length === 0 ? (
        <p className="markdown-empty">Double-click to edit Markdown</p>
      ) : (
        <ReactMarkdown
          remarkPlugins={MARKDOWN_PREVIEW_REMARK_PLUGINS}
          rehypePlugins={[
            ...MARKDOWN_PREVIEW_REHYPE_PLUGINS,
            ...(profileMentions ? [rehypeProfileMentions] : []),
            ...(searchPlugin === undefined ? [] : [searchPlugin]),
          ]}
          skipHtml
          components={{ a: SafeMarkdownLink }}
        >
          {source}
        </ReactMarkdown>
      )}
    </div>
  );
});

/**
 * Renders Markdown through the preview pipeline into detached HTML for export, independent of
 * whether its block is mounted and without search marks or editor decorations. Returns undefined
 * outside a browser document.
 */
export function renderMarkdownPreviewHtml(source: string): string | undefined {
  if (source.length === 0) return "";
  if (typeof document === "undefined") return undefined;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    flushSync(() => root.render(<MarkdownPreview source={source} />));
    return container.querySelector(".markdown-content")?.innerHTML;
  } finally {
    root.unmount();
  }
}

/** Converts the stored @{} token to inline text, outside code, math, and links. */
function rehypeProfileMentions() {
  const visit = (node: MarkdownAstNode): void => {
    if (["a", "code", "pre", "math"].includes(node.tagName ?? "")) return;
    if (node.children === undefined) return;
    node.children = node.children.flatMap((child): MarkdownAstNode[] => {
      if (child.type !== "text" || child.value === undefined) {
        visit(child);
        return [child];
      }
      const parts: MarkdownAstNode[] = [];
      let offset = 0;
      for (const match of child.value.matchAll(/@\{([a-z0-9][a-z0-9._-]{2,31})\}/giu)) {
        parts.push({ type: "text", value: child.value.slice(offset, match.index) });
        parts.push({
          type: "element",
          tagName: "span",
          properties: { className: ["kanban-profile-mention"] },
          children: [{ type: "text", value: `@${match[1]}` }],
        });
        offset = match.index + match[0].length;
      }
      return offset === 0
        ? [child]
        : [...parts, { type: "text", value: child.value.slice(offset) }];
    });
  };
  return visit;
}

function createMarkdownSearchPlugin(
  query: string,
  matchOffset: number,
  activeMatch: number | undefined,
) {
  return () =>
    (tree: MarkdownAstNode): void => {
      highlightMarkdownSearchMatches(tree, query, matchOffset, activeMatch);
    };
}

/** Keeps Markdown links in the unprivileged renderer and rejects active URL schemes. */
function SafeMarkdownLink({
  href,
  children,
  node,
  ...props
}: ComponentProps<"a"> & { node?: unknown }) {
  void node;
  const pageLinkTarget = (props as Record<string, unknown>)[PAGE_LINK_TARGET_ATTRIBUTE];
  if (typeof pageLinkTarget === "string") {
    return <PageLink target={pageLinkTarget}>{children}</PageLink>;
  }
  const tagTarget = (props as Record<string, unknown>)[TAG_REFERENCE_TARGET_ATTRIBUTE];
  if (typeof tagTarget === "string") {
    return <TagReferenceChip target={tagTarget}>{children}</TagReferenceChip>;
  }
  const safeHref = href === undefined ? undefined : sanitizeMarkdownHref(href);
  if (href !== undefined && safeHref === undefined) return <span {...props}>{children}</span>;

  const external = safeHref !== undefined && isExternalHttpUrl(safeHref);
  return (
    <a
      {...props}
      {...(safeHref === undefined ? {} : { href: safeHref })}
      {...(external ? { rel: "noopener noreferrer", target: "_blank" } : {})}
    >
      {children}
    </a>
  );
}

function sanitizeMarkdownHref(value: string): string | undefined {
  try {
    const parsed = new URL(value, "https://squillpad.invalid");
    if (parsed.origin === "https://squillpad.invalid") return value;
    return SAFE_LINK_PROTOCOLS.has(parsed.protocol) ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function isExternalHttpUrl(value: string): boolean {
  return /^https?:\/\//iu.test(value);
}
