import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified, type PluggableList } from "unified";
import { findTagTokens } from "@squillpad/core-model";

const KATEX_OPTIONS = {
  errorColor: "#a3203e",
  output: "htmlAndMathml" as const,
  strict: "error" as const,
  throwOnError: false,
  trust: false,
};

export interface MarkdownAstNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  data?: {
    hName?: string;
    hChildren?: MarkdownAstNode[];
    hProperties?: Record<string, unknown>;
  };
  position?: { start?: { offset?: number }; end?: { offset?: number } };
  children?: MarkdownAstNode[];
}

/** Remark plugins shared by the rendered preview and its search text index. */
export const MARKDOWN_PREVIEW_REMARK_PLUGINS: PluggableList = [
  remarkGfm,
  remarkMath,
  remarkPageLinks,
  remarkTagReferences,
  remarkMarkdownCallouts,
  remarkMarkdownHeadingIds,
  remarkSingleLineDisplayMath,
  remarkMarkdownHardBreaks,
  remarkMarkdownEditPositions,
];

/** Rehype plugins shared by the rendered preview and its search text index. */
export const MARKDOWN_PREVIEW_REHYPE_PLUGINS: PluggableList = [
  [rehypeHighlight, { detect: true }],
  rehypeMarkdownHighlights,
  rehypeWrapMarkdownMath,
  [rehypeKatex, KATEX_OPTIONS],
];

const markdownPreviewProcessor = unified()
  .use(remarkParse)
  .use(MARKDOWN_PREVIEW_REMARK_PLUGINS)
  // Matches react-markdown, which keeps raw HTML nodes until its skipHtml step removes them.
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(MARKDOWN_PREVIEW_REHYPE_PLUGINS)
  .freeze();

/** Builds the HTML syntax tree that `MarkdownPreview` renders, before search decoration. */
export function markdownPreviewTree(source: string): MarkdownAstNode {
  const tree = markdownPreviewProcessor.parse(source);
  return markdownPreviewProcessor.runSync(tree, source) as unknown as MarkdownAstNode;
}

function remarkMarkdownHardBreaks() {
  return (tree: MarkdownAstNode, file: { readonly value: unknown }): void => {
    if (typeof file.value !== "string") return;
    normalizeMarkdownHardBreaks(tree, file.value);
  };
}

/** Adds explicit `{#id}` attributes to Markdown headings. */
function remarkMarkdownHeadingIds() {
  return (tree: MarkdownAstNode): void => {
    addMarkdownHeadingIds(tree);
  };
}

function addMarkdownHeadingIds(node: MarkdownAstNode): void {
  if (node.type === "heading" && node.children !== undefined && node.children.length > 0) {
    const lastIndex = node.children.length - 1;
    const last = node.children[lastIndex];
    if (last?.type === "text" && last.value !== undefined) {
      const match = last.value.match(/(?:^|\s)\{#([A-Za-z][A-Za-z0-9._:-]*)\}\s*$/u);
      const id = match?.[1];
      const matchIndex = match?.index;
      if (id !== undefined && matchIndex !== undefined) {
        const label = last.value.slice(0, matchIndex).replace(/\s+$/u, "");
        if (label.length === 0) node.children.splice(lastIndex, 1);
        else node.children[lastIndex] = { ...last, value: label };
        node.data = {
          ...node.data,
          hProperties: { ...node.data?.hProperties, id },
        };
      }
    }
  }
  node.children?.forEach(addMarkdownHeadingIds);
}

const MARKDOWN_CARET_TARGET_TYPES = new Set([
  "heading",
  "paragraph",
  "math",
  "inlineMath",
  "code",
  "inlineCode",
  "listItem",
  "blockquote",
  "tableCell",
]);

/** Keeps edit locations on rendered constructs without changing notebook source. */
function remarkMarkdownEditPositions() {
  return (tree: MarkdownAstNode): void => {
    addMarkdownEditPositions(tree);
  };
}

function addMarkdownEditPositions(node: MarkdownAstNode): void {
  const startOffset = node.position?.start?.offset;
  const endOffset = node.position?.end?.offset;
  if (MARKDOWN_CARET_TARGET_TYPES.has(node.type) && endOffset !== undefined) {
    node.data = {
      ...node.data,
      hProperties: {
        ...node.data?.hProperties,
        ...(startOffset === undefined ? {} : { "data-markdown-source-start": String(startOffset) }),
        "data-markdown-source-end": String(endOffset),
      },
    };
  }
  node.children?.forEach(addMarkdownEditPositions);
}

/** KaTeX replaces math nodes, so retain their source range on a surrounding element. */
function rehypeWrapMarkdownMath() {
  return (tree: MarkdownAstNode): void => {
    wrapMarkdownMath(tree);
  };
}

function wrapMarkdownMath(node: MarkdownAstNode): void {
  if (node.children === undefined) return;
  node.children = node.children.map((child) => {
    let mathCode: MarkdownAstNode | undefined;
    if (child.tagName === "pre") mathCode = child.children?.find(isMarkdownMathCode);
    else if (isMarkdownMathCode(child)) mathCode = child;
    const endOffset =
      child.properties?.["data-markdown-source-end"] ??
      mathCode?.properties?.["data-markdown-source-end"];
    const startOffset =
      child.properties?.["data-markdown-source-start"] ??
      mathCode?.properties?.["data-markdown-source-start"];
    if (mathCode !== undefined && endOffset !== undefined) {
      return {
        type: "element",
        tagName: child.tagName === "pre" ? "div" : "span",
        properties: {
          className: ["markdown-math-source-position"],
          ...(startOffset === undefined ? {} : { "data-markdown-source-start": startOffset }),
          "data-markdown-source-end": endOffset,
        },
        children: [child],
      };
    }
    wrapMarkdownMath(child);
    return child;
  });
}

function isMarkdownMathCode(node: MarkdownAstNode): boolean {
  if (node.tagName !== "code") return false;
  const className = node.properties?.className;
  return Array.isArray(className) && className.includes("language-math");
}

/** Converts `==text==` spans to semantic HTML marks after Markdown parsing. */
function rehypeMarkdownHighlights() {
  return (tree: MarkdownAstNode): void => {
    transformMarkdownHighlights(tree, false);
  };
}

function transformMarkdownHighlights(node: MarkdownAstNode, insideCode: boolean): void {
  if (node.children === undefined) return;
  const skipChildren = insideCode || node.tagName === "code" || node.tagName === "pre";
  const children: MarkdownAstNode[] = [];
  for (const child of node.children) {
    if (!skipChildren && child.type === "text" && child.value !== undefined) {
      children.push(...highlightMarkdownText(child.value));
      continue;
    }
    transformMarkdownHighlights(child, skipChildren);
    children.push(child);
  }
  node.children = children;
}

function highlightMarkdownText(value: string): MarkdownAstNode[] {
  const pattern = /(^|[^\\=])==([^=\n]+)==/gu;
  const highlighted: MarkdownAstNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    const content = match[2];
    const matchIndex = match.index;
    const markerStart = matchIndex + (match[1]?.length ?? 0);
    if (content === undefined || markerStart < cursor) continue;
    if (markerStart > cursor) {
      highlighted.push({ type: "text", value: value.slice(cursor, markerStart) });
    }
    highlighted.push({
      type: "element",
      tagName: "mark",
      properties: { className: ["markdown-highlight"] },
      children: [{ type: "text", value: content }],
    });
    cursor = markerStart + content.length + 4;
  }
  if (highlighted.length === 0) return [{ type: "text", value }];
  if (cursor < value.length) highlighted.push({ type: "text", value: value.slice(cursor) });
  return highlighted;
}

/** Promotes standalone same-line double-dollar math to the display-math AST shape. */
function remarkSingleLineDisplayMath() {
  return (tree: MarkdownAstNode, file: { readonly value: unknown }): void => {
    if (typeof file.value !== "string") return;
    promoteSingleLineDisplayMath(tree, file.value);
  };
}

function promoteSingleLineDisplayMath(node: MarkdownAstNode, source: string): void {
  if (node.children === undefined) return;
  node.children = node.children.map((child) => {
    const displayMath = singleLineDisplayMathNode(child, source);
    if (displayMath !== undefined) return displayMath;
    promoteSingleLineDisplayMath(child, source);
    return child;
  });
}

function singleLineDisplayMathNode(
  node: MarkdownAstNode,
  source: string,
): MarkdownAstNode | undefined {
  if (node.type !== "paragraph" || node.children?.length !== 1) return undefined;
  const child = node.children[0];
  if (child === undefined || child.type !== "inlineMath" || child.value === undefined) {
    return undefined;
  }
  const startOffset = child.position?.start?.offset;
  const endOffset = child.position?.end?.offset;
  if (startOffset === undefined || endOffset === undefined) return undefined;
  const raw = source.slice(startOffset, endOffset);
  if (!raw.startsWith("$$") || !raw.endsWith("$$")) return undefined;
  return {
    type: "math",
    value: child.value,
    data: {
      hName: "pre",
      hChildren: [
        {
          type: "element",
          tagName: "code",
          properties: { className: ["language-math", "math-display"] },
          children: [{ type: "text", value: child.value }],
        },
      ],
    },
    ...(node.position === undefined ? {} : { position: node.position }),
  };
}

function normalizeMarkdownHardBreaks(node: MarkdownAstNode, source: string): void {
  if (node.children === undefined) return;
  const children: MarkdownAstNode[] = [];
  for (const child of node.children) {
    if (isTrailingMarkdownHardBreak(child, source)) {
      const value = child.value ?? "";
      if (value.length > 1) children.push({ ...child, value: value.slice(0, -1) });
      children.push({ type: "break" });
      continue;
    }
    normalizeMarkdownHardBreaks(child, source);
    children.push(child);
  }
  node.children = children;
}

function isTrailingMarkdownHardBreak(node: MarkdownAstNode, source: string): boolean {
  if (node.type !== "text" || node.value === undefined || !node.value.endsWith("\\")) {
    return false;
  }
  const endOffset = node.position?.end?.offset;
  if (endOffset === undefined) return false;
  const slashOffset = endOffset - 1;
  if (source[slashOffset] !== "\\") return false;
  if (source[slashOffset + 1] !== "\n" && source[slashOffset + 1] !== "\r") return false;

  let slashCount = 0;
  for (let offset = slashOffset; offset >= 0 && source[offset] === "\\"; offset -= 1) {
    slashCount += 1;
  }
  return slashCount % 2 === 1;
}

const CALLOUT_MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/iu;
const CALLOUT_ICON_PATHS: Readonly<Record<string, readonly string[]>> = {
  note: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 11v5", "M12 7.5h.01"],
  tip: [
    "M9 18h6M10 21h4",
    "M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z",
  ],
  important: ["M4 4h16v12H9l-5 4z", "M12 7v4", "M12 13.5h.01"],
  warning: ["M12 3.5 2.5 20h19z", "M12 10v4", "M12 17h.01"],
  caution: ["M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3z", "M12 7.5v5", "M12 16h.01"],
};

/**
 * Renders GitHub alerts, blockquotes whose first line is `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`,
 * `[!WARNING]` or `[!CAUTION]`, as titled callouts. The Markdown source is unchanged.
 */
function remarkMarkdownCallouts() {
  return (tree: MarkdownAstNode): void => {
    transformMarkdownCallouts(tree);
  };
}

function transformMarkdownCallouts(node: MarkdownAstNode): void {
  if (node.type === "blockquote") markMarkdownCallout(node);
  node.children?.forEach(transformMarkdownCallouts);
}

function markMarkdownCallout(blockquote: MarkdownAstNode): void {
  const paragraph = blockquote.children?.[0];
  const text = paragraph?.type === "paragraph" ? paragraph.children?.[0] : undefined;
  if (paragraph === undefined || text?.type !== "text" || text.value === undefined) return;
  const match = CALLOUT_MARKER.exec(text.value);
  const kind = match?.[1]?.toLowerCase();
  if (match === null || kind === undefined) return;
  const remainder = text.value.slice(match[0].length);
  const paragraphChildren = paragraph.children ?? [];
  if (remainder.length > 0) paragraphChildren[0] = { ...text, value: remainder };
  else paragraphChildren.shift();
  if (paragraphChildren[0]?.type === "break") paragraphChildren.shift();
  if (paragraphChildren.length === 0) blockquote.children?.shift();
  const label = kind[0]!.toUpperCase() + kind.slice(1);
  blockquote.data = {
    ...blockquote.data,
    hProperties: {
      ...blockquote.data?.hProperties,
      className: ["markdown-callout"],
      "data-markdown-callout": kind,
    },
  };
  blockquote.children?.unshift({
    type: "calloutTitle",
    data: {
      hName: "p",
      hProperties: { className: ["markdown-callout__title"] },
      hChildren: [
        {
          type: "element",
          tagName: "svg",
          properties: {
            className: ["markdown-callout__icon"],
            viewBox: "0 0 24 24",
            width: "1em",
            height: "1em",
            fill: "none",
            stroke: "currentColor",
            strokeWidth: "1.8",
            strokeLinecap: "round",
            strokeLinejoin: "round",
            ariaHidden: "true",
          },
          children: (CALLOUT_ICON_PATHS[kind] ?? []).map((d) => ({
            type: "element",
            tagName: "path",
            properties: { d },
            children: [],
          })),
        },
        { type: "text", value: label },
      ],
    },
  });
}

/** Data attribute carrying a preview link's target from the Markdown tree to its renderer. */
export const PAGE_LINK_TARGET_ATTRIBUTE = "data-page-link";

const PAGE_LINK_TEXT = /\[\[([^[\]\n]+)\]\]/gu;
const PAGE_LINK_SKIPPED_PARENTS = new Set(["link", "linkReference", "inlineCode", "code"]);

/** Turns `[[target]]` text into link nodes that the preview renders with `PageLink`. */
export function remarkPageLinks() {
  return (tree: MarkdownAstNode): void => {
    transformPageLinks(tree);
  };
}

function transformPageLinks(node: MarkdownAstNode): void {
  if (node.children === undefined || PAGE_LINK_SKIPPED_PARENTS.has(node.type)) return;
  const children: MarkdownAstNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && child.value?.includes("[[") === true) {
      children.push(...pageLinkNodes(child.value));
      continue;
    }
    transformPageLinks(child);
    children.push(child);
  }
  node.children = children;
}

function pageLinkNodes(value: string): MarkdownAstNode[] {
  const nodes: MarkdownAstNode[] = [];
  let cursor = 0;
  for (const match of value.matchAll(PAGE_LINK_TEXT)) {
    const target = match[1]?.trim() ?? "";
    if (target.length === 0) continue;
    if (match.index > cursor) nodes.push({ type: "text", value: value.slice(cursor, match.index) });
    nodes.push({
      type: "pageLink",
      data: {
        hName: "a",
        hProperties: { [PAGE_LINK_TARGET_ATTRIBUTE]: target, className: ["page-link"] },
      },
      children: [{ type: "text", value: target }],
    });
    cursor = match.index + match[0].length;
  }
  if (cursor === 0) return [{ type: "text", value }];
  if (cursor < value.length) nodes.push({ type: "text", value: value.slice(cursor) });
  return nodes;
}

/** Data attribute carrying a `{{tag:...}}` token's target from the Markdown tree to its chip. */
export const TAG_REFERENCE_TARGET_ATTRIBUTE = "data-tag-reference";

const TAG_TOKEN_TEXT = /\{\{tag:([^{}\s]*)\}\}/gu;
const TAG_REFERENCE_SKIPPED_PARENTS = new Set([
  "link",
  "linkReference",
  "inlineCode",
  "code",
  "math",
  "inlineMath",
]);

/**
 * Turns valid `{{tag:...}}` tokens into nodes that the preview renders as reference chips.
 * Escaped tokens (`\{{tag:...}}`) and invalid targets stay as text.
 */
export function remarkTagReferences() {
  return (tree: MarkdownAstNode, file: { readonly value: unknown }): void => {
    if (typeof file.value !== "string" || !file.value.includes("{{tag:")) return;
    const source = file.value;
    const valid = new Set(findTagTokens(source).map((token) => token.start));
    transformTagReferences(tree, source, valid);
  };
}

function transformTagReferences(
  node: MarkdownAstNode,
  source: string,
  valid: ReadonlySet<number>,
): void {
  if (node.children === undefined || TAG_REFERENCE_SKIPPED_PARENTS.has(node.type)) return;
  const children: MarkdownAstNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && child.value?.includes("{{tag:") === true) {
      children.push(...tagReferenceNodes(child, source, valid));
      continue;
    }
    transformTagReferences(child, source, valid);
    children.push(child);
  }
  node.children = children;
}

/**
 * Splits a text node at its valid tokens. Escapes change the text from its source, so the k-th
 * occurrence of a token's text maps to the k-th occurrence in the node's source slice, and only
 * tokens starting at an offset that `findTagTokens` accepted become chips.
 */
function tagReferenceNodes(
  node: MarkdownAstNode,
  source: string,
  valid: ReadonlySet<number>,
): MarkdownAstNode[] {
  const value = node.value ?? "";
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (start === undefined || end === undefined) return [node];
  const raw = source.slice(start, end);
  const seen = new Map<string, number>();
  const nodes: MarkdownAstNode[] = [];
  let cursor = 0;
  for (const match of value.matchAll(TAG_TOKEN_TEXT)) {
    const text = match[0];
    const occurrence = seen.get(text) ?? 0;
    seen.set(text, occurrence + 1);
    let rawIndex = -1;
    for (let found = 0; found <= occurrence; found += 1) {
      rawIndex = raw.indexOf(text, rawIndex + 1);
      if (rawIndex === -1) break;
    }
    if (rawIndex === -1 || !valid.has(start + rawIndex)) continue;
    if (match.index > cursor) nodes.push({ type: "text", value: value.slice(cursor, match.index) });
    const target = match[1] ?? "";
    nodes.push({
      type: "tagReference",
      data: {
        hName: "a",
        hProperties: {
          [TAG_REFERENCE_TARGET_ATTRIBUTE]: target,
          className: ["tag-reference-chip"],
        },
      },
      children: [{ type: "text", value: target }],
    });
    cursor = match.index + text.length;
  }
  if (cursor === 0) return [node];
  if (cursor < value.length) nodes.push({ type: "text", value: value.slice(cursor) });
  return nodes;
}
