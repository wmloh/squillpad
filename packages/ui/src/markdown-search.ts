import { elementsByZ, type CanvasElement } from "@squillpad/core-model";

import { markdownPreviewTree, type MarkdownAstNode } from "./markdown-preview-pipeline";

export interface MarkdownSearchBlock {
  readonly elementId: string;
  readonly matchOffset: number;
  readonly matchCount: number;
}

export interface MarkdownSearchMatch {
  readonly elementId: string;
  readonly occurrence: number;
  readonly index: number;
}

export interface MarkdownSearchResult {
  readonly blocks: readonly MarkdownSearchBlock[];
  readonly matches: readonly MarkdownSearchMatch[];
}

/**
 * One run of visible preview text that a match may span, such as a paragraph or table cell.
 * Each folded code unit records the text node and source code-unit range it came from.
 */
interface PreviewTextSegment {
  readonly text: string;
  readonly nodeIndex: readonly number[];
  readonly start: readonly number[];
  readonly end: readonly number[];
}

/** The searchable projection of one rendered Markdown block. */
interface PreviewTextIndex {
  readonly nodeLengths: readonly number[];
  readonly segments: readonly PreviewTextSegment[];
}

/** Part of one logical match inside a single preview text node. */
interface PreviewMatchPiece {
  readonly nodeIndex: number;
  readonly start: number;
  readonly end: number;
}

const EMPTY_RESULT: MarkdownSearchResult = { blocks: [], matches: [] };
const PREVIEW_INDEX_CACHE_LIMIT = 256;
const previewIndexCache = new Map<string, PreviewTextIndex>();
// Callers on one page pass the same inputs during a render, so they share one result object.
let lastSearch:
  | {
      readonly elements: readonly CanvasElement[];
      readonly sources: Readonly<Record<string, string>>;
      readonly needle: string;
      readonly result: MarkdownSearchResult;
    }
  | undefined;

// Inline elements join their text with neighbours; any other element starts a new segment.
const INLINE_ELEMENTS = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "cite",
  "code",
  "data",
  "del",
  "dfn",
  "em",
  "i",
  "ins",
  "kbd",
  "mark",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
]);
// KaTeX's MathML copy duplicates the visible formula for assistive technology only.
const HIDDEN_CLASS_NAMES = ["katex-mathml", "sr-only"];
const WHITESPACE = /\s/u;

/** Finds case-insensitive matches in the visible preview text of each block, in visual order. */
export function searchMarkdown(
  elements: readonly CanvasElement[],
  sources: Readonly<Record<string, string>>,
  query: string,
): MarkdownSearchResult {
  const needle = normalizeMarkdownSearchQuery(query);
  if (needle.length === 0) return EMPTY_RESULT;
  const previous = lastSearch;
  if (
    previous?.elements === elements &&
    previous.sources === sources &&
    previous.needle === needle
  ) {
    return previous.result;
  }

  const blocks: MarkdownSearchBlock[] = [];
  const matches: MarkdownSearchMatch[] = [];
  let matchOffset = 0;
  for (const element of elementsByZ(elements)) {
    if (element.kind !== "markdown") continue;
    const matchCount = findPreviewMatches(
      cachedPreviewIndex(sources[element.id] ?? ""),
      needle,
    ).length;
    blocks.push({ elementId: element.id, matchOffset, matchCount });
    for (let occurrence = 0; occurrence < matchCount; occurrence += 1) {
      matches.push({ elementId: element.id, occurrence, index: matchOffset + occurrence });
    }
    matchOffset += matchCount;
  }
  const result = { blocks, matches };
  lastSearch = { elements, sources, needle, result };
  return result;
}

/** Counts non-overlapping, case-insensitive matches in the visible preview text of one block. */
export function countMarkdownMatches(source: string, query: string): number {
  const needle = normalizeMarkdownSearchQuery(query);
  if (needle.length === 0) return 0;
  return findPreviewMatches(cachedPreviewIndex(source), needle).length;
}

/**
 * Wraps each match in a rendered preview tree with `mark` elements numbered from `matchOffset`.
 * A match spanning formatting gets one mark per text node, all sharing the match number.
 */
export function highlightMarkdownSearchMatches(
  tree: MarkdownAstNode,
  query: string,
  matchOffset: number,
  activeMatch: number | undefined,
): void {
  const needle = normalizeMarkdownSearchQuery(query);
  if (needle.length === 0) return;
  const textNodes: TextNodeLocation[] = [];
  const matches = findPreviewMatches(buildPreviewTextIndex(tree, textNodes), needle);
  if (matches.length === 0) return;

  const piecesByNode = new Map<
    number,
    { readonly match: number; readonly piece: PreviewMatchPiece }[]
  >();
  matches.forEach((pieces, matchIndex) => {
    for (const piece of pieces) {
      const list = piecesByNode.get(piece.nodeIndex) ?? [];
      list.push({ match: matchOffset + matchIndex, piece });
      piecesByNode.set(piece.nodeIndex, list);
    }
  });

  const replacementsByParent = new Map<MarkdownAstNode, Map<MarkdownAstNode, MarkdownAstNode[]>>();
  for (const [nodeIndex, pieces] of piecesByNode) {
    const { node, parent } = textNodes[nodeIndex]!;
    const value = node.value ?? "";
    const replacement: MarkdownAstNode[] = [];
    let cursor = 0;
    for (const { match, piece } of pieces) {
      if (piece.start > cursor) {
        replacement.push({ type: "text", value: value.slice(cursor, piece.start) });
      }
      replacement.push({
        type: "element",
        tagName: "mark",
        properties: {
          "data-markdown-search-match": String(match),
          className: ["markdown-search-match", ...(match === activeMatch ? ["is-active"] : [])],
        },
        children: [{ type: "text", value: value.slice(piece.start, piece.end) }],
      });
      cursor = piece.end;
    }
    if (cursor < value.length) replacement.push({ type: "text", value: value.slice(cursor) });
    const replacements =
      replacementsByParent.get(parent) ?? new Map<MarkdownAstNode, MarkdownAstNode[]>();
    replacements.set(node, replacement);
    replacementsByParent.set(parent, replacements);
  }
  for (const [parent, replacements] of replacementsByParent) {
    parent.children = (parent.children ?? []).flatMap(
      (child) => replacements.get(child) ?? [child],
    );
  }
}

/** Trims, collapses whitespace and case-folds a query the same way as preview text. */
export function normalizeMarkdownSearchQuery(query: string): string {
  let folded = "";
  for (const character of query.trim()) {
    if (WHITESPACE.test(character)) {
      if (!folded.endsWith(" ")) folded += " ";
    } else {
      folded += foldCharacter(character);
    }
  }
  return folded;
}

function foldCharacter(character: string): string {
  const lower = character.toLocaleLowerCase();
  // Treat Greek final sigma like the medial form, as whole-word lowercasing would choose either.
  return lower === "ς" ? "σ" : lower;
}

function cachedPreviewIndex(source: string): PreviewTextIndex {
  const cached = previewIndexCache.get(source);
  if (cached !== undefined) {
    // Refresh recency so frequently searched blocks stay cached.
    previewIndexCache.delete(source);
    previewIndexCache.set(source, cached);
    return cached;
  }
  const index =
    source.length === 0
      ? { nodeLengths: [], segments: [] }
      : buildPreviewTextIndex(markdownPreviewTree(source));
  previewIndexCache.set(source, index);
  if (previewIndexCache.size > PREVIEW_INDEX_CACHE_LIMIT) {
    const oldest = previewIndexCache.keys().next().value;
    if (oldest !== undefined) previewIndexCache.delete(oldest);
  }
  return index;
}

interface TextNodeLocation {
  readonly node: MarkdownAstNode;
  readonly parent: MarkdownAstNode;
}

interface SegmentBuilder {
  text: string;
  nodeIndex: number[];
  start: number[];
  end: number[];
}

function buildPreviewTextIndex(
  tree: MarkdownAstNode,
  textNodes: TextNodeLocation[] = [],
): PreviewTextIndex {
  const nodeLengths: number[] = [];
  const segments: PreviewTextSegment[] = [];
  let segment = emptySegment();

  const flush = () => {
    if (segment.text.trim().length > 0) segments.push(segment);
    segment = emptySegment();
  };
  const appendSpace = () => {
    const last = segment.nodeIndex.length - 1;
    if (last < 0 || segment.text.endsWith(" ")) return;
    // Spaces are never at a match boundary because queries are trimmed, so reuse the last range.
    segment.text += " ";
    segment.nodeIndex.push(segment.nodeIndex[last]!);
    segment.start.push(segment.start[last]!);
    segment.end.push(segment.end[last]!);
  };
  const appendText = (node: MarkdownAstNode, parent: MarkdownAstNode) => {
    const value = node.value ?? "";
    const nodeIndex = textNodes.length;
    textNodes.push({ node, parent });
    nodeLengths.push(value.length);
    let offset = 0;
    for (const character of value) {
      const start = offset;
      offset += character.length;
      if (WHITESPACE.test(character)) {
        if (segment.text.endsWith(" ")) continue;
        segment.text += " ";
        segment.nodeIndex.push(nodeIndex);
        segment.start.push(start);
        segment.end.push(offset);
        continue;
      }
      for (const unit of foldCharacter(character).split("")) {
        segment.text += unit;
        segment.nodeIndex.push(nodeIndex);
        segment.start.push(start);
        segment.end.push(offset);
      }
    }
  };
  const visit = (node: MarkdownAstNode) => {
    for (const child of node.children ?? []) {
      if (child.type === "text") {
        appendText(child, node);
      } else if (child.type === "element" && !isHiddenElement(child)) {
        if (child.tagName === "br") {
          appendSpace();
          continue;
        }
        const inline = INLINE_ELEMENTS.has(child.tagName ?? "");
        if (!inline) flush();
        visit(child);
        if (!inline) flush();
      } else if (child.type === "root") {
        visit(child);
      }
    }
  };
  visit(tree);
  flush();
  return { nodeLengths, segments };
}

function emptySegment(): SegmentBuilder {
  return { text: "", nodeIndex: [], start: [], end: [] };
}

function isHiddenElement(node: MarkdownAstNode): boolean {
  if (node.tagName === "script" || node.tagName === "style" || node.tagName === "template") {
    return true;
  }
  const properties = node.properties ?? {};
  if (properties.hidden === true) return true;
  const className = properties.className;
  return Array.isArray(className) && HIDDEN_CLASS_NAMES.some((name) => className.includes(name));
}

/** Returns each non-overlapping match as its pieces within preview text nodes, in order. */
function findPreviewMatches(
  index: PreviewTextIndex,
  needle: string,
): readonly (readonly PreviewMatchPiece[])[] {
  const matches: PreviewMatchPiece[][] = [];
  let previousNode = -1;
  let previousEnd = 0;
  for (const segment of index.segments) {
    let cursor = 0;
    while (cursor <= segment.text.length - needle.length) {
      const found = segment.text.indexOf(needle, cursor);
      if (found < 0) break;
      cursor = found + needle.length;
      const last = cursor - 1;
      const firstNode = segment.nodeIndex[found]!;
      const firstStart = segment.start[found]!;
      // Folding can expand one character into several units; never reuse a highlighted character.
      if (firstNode < previousNode || (firstNode === previousNode && firstStart < previousEnd)) {
        continue;
      }
      const lastNode = segment.nodeIndex[last]!;
      const lastEnd = segment.end[last]!;
      const pieces: PreviewMatchPiece[] = [];
      for (let nodeIndex = firstNode; nodeIndex <= lastNode; nodeIndex += 1) {
        const start = nodeIndex === firstNode ? firstStart : 0;
        const end = nodeIndex === lastNode ? lastEnd : index.nodeLengths[nodeIndex]!;
        if (end > start) pieces.push({ nodeIndex, start, end });
      }
      matches.push(pieces);
      previousNode = lastNode;
      previousEnd = lastEnd;
    }
  }
  return matches;
}
