import type { CanonicalMetadata, CanonicalPoint, CanvasRecord } from "./canonical-format.js";
import { isEscaped, markdownCodeRanges, overlapsRange } from "./markdown-code-ranges.js";

/** Page manifest metadata key of the optional, project-unique, user-facing page ID. */
export const PAGE_KEY_METADATA_KEY = "squillpad:page-key";
/** Longest page ID or tag ID. */
export const TAG_ID_MAX_LENGTH = 64;
/** Longest optional source tag header. */
export const SOURCE_TAG_HEADER_MAX_LENGTH = 120;
/** Compact source tag width, enough for the target icon and padding. */
export const SOURCE_TAG_MIN_WIDTH = 76;

/** Fixed source-tag palette. Missing colors in older records use blue. */
export const SOURCE_TAG_COLORS = {
  blue: "#2563eb",
  teal: "#087e8b",
  green: "#16803d",
  amber: "#a15c08",
  orange: "#c2410c",
  red: "#c72935",
  pink: "#be367d",
  purple: "#7c3aed",
} as const;
export type SourceTagColor = keyof typeof SOURCE_TAG_COLORS;
export const DEFAULT_SOURCE_TAG_COLOR: SourceTagColor = "blue";

export function isSourceTagColor(value: unknown): value is SourceTagColor {
  return typeof value === "string" && Object.hasOwn(SOURCE_TAG_COLORS, value);
}

const TAG_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const TAG_TOKEN_PATTERN = /\{\{tag:([^{}\s]*)\}\}/gu;

/** Reports whether a value is a kebab-case tag ID: lowercase letters and digits joined by `-`. */
export function isTagId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= TAG_ID_MAX_LENGTH && TAG_ID_PATTERN.test(value)
  );
}

/** Page IDs follow the same kebab-case rule as tag IDs. */
export const isPageKey = isTagId;

/** Reports whether a value can be stored as a source tag header. */
export function isSourceTagHeader(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value === value.trim() &&
    value.length <= SOURCE_TAG_HEADER_MAX_LENGTH &&
    !/[\n\r]/u.test(value)
  );
}

/** Suggests a kebab-case ID from free text, such as a page title; undefined when none fits. */
export function suggestTagId(text: string): string | undefined {
  const slug = text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+/u, "")
    .slice(0, TAG_ID_MAX_LENGTH)
    .replace(/-+$/u, "");
  return isTagId(slug) ? slug : undefined;
}

/** Returns `base`, or `base-2`, `base-3` … when taken, within the ID length limit. */
export function uniqueTagId(base: string, taken: (id: string) => boolean): string {
  if (!taken(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const ending = `-${suffix}`;
    const stem = base.slice(0, TAG_ID_MAX_LENGTH - ending.length).replace(/-+$/u, "");
    const candidate = `${stem}${ending}`;
    if (!taken(candidate)) return candidate;
  }
}

/** Reads a valid page ID from page metadata. */
export function readPageKey(metadata: CanonicalMetadata): string | undefined {
  const value = metadata[PAGE_KEY_METADATA_KEY];
  return isPageKey(value) ? value : undefined;
}

/** Returns page metadata with its page ID assigned, or removed when undefined. */
export function withPageKey(
  metadata: CanonicalMetadata,
  pageKey: string | undefined,
): CanonicalMetadata {
  if (pageKey === undefined) {
    const { [PAGE_KEY_METADATA_KEY]: _removed, ...remaining } = metadata;
    return remaining;
  }
  if (!isPageKey(pageKey)) {
    throw new Error(
      `Page ID must use lowercase letters, digits and single hyphens, at most ${TAG_ID_MAX_LENGTH} characters`,
    );
  }
  return { ...metadata, [PAGE_KEY_METADATA_KEY]: pageKey };
}

/** A reference target: a tag on the page with `pageKey`, or on the containing page when bare. */
export interface TagTarget {
  readonly pageKey?: string;
  readonly tagId: string;
}

/** Parses `page-id/tag-id` or a bare `tag-id`. */
export function parseTagTarget(text: string): TagTarget | undefined {
  const parts = text.split("/");
  if (parts.length === 1 && isTagId(parts[0])) return { tagId: parts[0] };
  if (parts.length === 2 && isPageKey(parts[0]) && isTagId(parts[1])) {
    return { pageKey: parts[0], tagId: parts[1] };
  }
  return undefined;
}

export function formatTagTarget(target: TagTarget): string {
  return target.pageKey === undefined ? target.tagId : `${target.pageKey}/${target.tagId}`;
}

export function formatTagToken(target: TagTarget): string {
  return `{{tag:${formatTagTarget(target)}}}`;
}

/** One valid `{{tag:...}}` token in Markdown source, outside code. */
export interface TagTokenOccurrence {
  readonly start: number;
  readonly end: number;
  readonly target: TagTarget;
}

/** Lists valid `{{tag:...}}` tokens, skipping fenced code, inline code and escaped braces. */
export function findTagTokens(source: string): readonly TagTokenOccurrence[] {
  if (!source.includes("{{tag:")) return [];
  const code = markdownCodeRanges(source);
  const tokens: TagTokenOccurrence[] = [];
  for (const match of source.matchAll(TAG_TOKEN_PATTERN)) {
    const start = match.index;
    const end = start + match[0].length;
    const target = parseTagTarget(match[1] ?? "");
    if (target === undefined || isEscaped(source, start) || overlapsRange(code, start, end)) {
      continue;
    }
    tokens.push({ start, end, target });
  }
  return tokens;
}

/** A source tag as the registry lists it. */
export interface TagRegistrySourceTag {
  readonly tagId: string;
  readonly elementId: string;
  readonly header?: string;
  readonly color?: SourceTagColor;
  readonly position: CanonicalPoint;
  /** Another source tag on the same page won this tag ID; references never resolve here. */
  readonly duplicate?: true;
}

/** Source tags and outgoing references found in one page's content. */
export interface PageTagSummary {
  readonly sourceTags: readonly Omit<TagRegistrySourceTag, "duplicate">[];
  /** Reference counts keyed by their written target, `page-id/tag-id` or a bare `tag-id`. */
  readonly references: Readonly<Record<string, number>>;
}

/**
 * Collects a page's source tags and its references from Markdown sources (blocks and card notes),
 * Kanban card comments and canvas reference elements.
 */
export function summarizePageTags(
  canvas: readonly CanvasRecord[],
  markdown: Readonly<Record<string, string>>,
): PageTagSummary {
  const sourceTags: Omit<TagRegistrySourceTag, "duplicate">[] = [];
  const references: Record<string, number> = {};
  const count = (target: TagTarget) => {
    const key = formatTagTarget(target);
    references[key] = (references[key] ?? 0) + 1;
  };
  const countTokens = (source: string) => {
    for (const token of findTagTokens(source)) count(token.target);
  };
  for (const record of canvas) {
    if (record.kind === "source-tag") {
      sourceTags.push({
        tagId: record.tagId,
        elementId: record.id,
        ...(record.header === undefined ? {} : { header: record.header }),
        ...(record.color === undefined ? {} : { color: record.color }),
        position: record.position,
      });
    } else if (record.kind === "tag-reference") {
      const target = parseTagTarget(record.target);
      if (target !== undefined) count(target);
    } else if (record.kind === "board") {
      for (const card of Object.values(record.cards)) {
        for (const comment of Object.values(card.comments ?? {})) countTokens(comment.source);
      }
    }
  }
  for (const source of Object.values(markdown)) countTokens(source);
  sourceTags.sort(
    (left, right) =>
      compareCodeUnits(left.tagId, right.tagId) ||
      compareCodeUnits(left.elementId, right.elementId),
  );
  return { sourceTags, references };
}

/** One page in the tag registry. */
export interface TagRegistryPage {
  readonly pageId: string;
  readonly pageKey?: string;
  /** Another page won this page ID; references by page ID do not reach this page. */
  readonly duplicateKey?: true;
  readonly tags: readonly TagRegistrySourceTag[];
}

/** The project's page IDs, source tags and reference counts, as the host publishes them. */
export interface TagRegistrySnapshot {
  readonly revision: number;
  /** Pages with a page ID or source tags. */
  readonly pages: readonly TagRegistryPage[];
  /** Resolved reference counts keyed by internal page ID, then tag ID. */
  readonly references: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

/** One page's inputs to {@link buildTagRegistry}. */
export interface TagRegistryInput {
  readonly pageId: string;
  readonly pageKey: string | undefined;
  readonly summary: PageTagSummary;
}

/**
 * Builds the registry from per-page summaries. Concurrent duplicates resolve deterministically:
 * the lowest internal page ID keeps a page ID and the lowest element ID keeps a tag ID; the
 * others are marked. References count only when they resolve to a winning source tag.
 */
export function buildTagRegistry(
  inputs: Iterable<TagRegistryInput>,
  revision: number,
): TagRegistrySnapshot {
  const ordered = [...inputs].sort((left, right) => compareCodeUnits(left.pageId, right.pageId));
  const pageByKey = new Map<string, string>();
  for (const input of ordered) {
    if (input.pageKey !== undefined && !pageByKey.has(input.pageKey)) {
      pageByKey.set(input.pageKey, input.pageId);
    }
  }
  const winners = new Map<string, Set<string>>();
  const pages: TagRegistryPage[] = [];
  for (const input of ordered) {
    const seen = new Set<string>();
    const tags = [...input.summary.sourceTags]
      .sort(
        (left, right) =>
          compareCodeUnits(left.tagId, right.tagId) ||
          compareCodeUnits(left.elementId, right.elementId),
      )
      .map((tag): TagRegistrySourceTag => {
        if (seen.has(tag.tagId)) return { ...tag, duplicate: true };
        seen.add(tag.tagId);
        return tag;
      });
    winners.set(input.pageId, seen);
    if (input.pageKey === undefined && tags.length === 0) continue;
    pages.push({
      pageId: input.pageId,
      ...(input.pageKey === undefined ? {} : { pageKey: input.pageKey }),
      ...(input.pageKey !== undefined && pageByKey.get(input.pageKey) !== input.pageId
        ? { duplicateKey: true as const }
        : {}),
      tags,
    });
  }
  const references: Record<string, Record<string, number>> = {};
  for (const input of ordered) {
    for (const [written, count] of Object.entries(input.summary.references)) {
      const target = parseTagTarget(written);
      if (target === undefined) continue;
      const pageId = target.pageKey === undefined ? input.pageId : pageByKey.get(target.pageKey);
      if (pageId === undefined || winners.get(pageId)?.has(target.tagId) !== true) continue;
      const counts = (references[pageId] ??= {});
      counts[target.tagId] = (counts[target.tagId] ?? 0) + count;
    }
  }
  return { revision, pages, references };
}

export type TagResolution =
  | {
      readonly status: "resolved";
      readonly pageId: string;
      readonly pageKey?: string;
      readonly tag: TagRegistrySourceTag;
    }
  /** No page has the target's page ID, or a bare target has no containing page. */
  | { readonly status: "missing-page" }
  | { readonly status: "missing-tag"; readonly pageId: string };

/** Registry queries for resolving references and offering autocomplete. */
export interface TagLookup {
  readonly revision: number;
  pageIdForKey(pageKey: string): string | undefined;
  pageKeyOf(pageId: string): string | undefined;
  /** The page's winning source tags in tag ID order. */
  tagsOf(pageId: string): readonly TagRegistrySourceTag[];
  /** Resolves a target; bare targets resolve on `contextPageId`, the containing page. */
  resolve(target: TagTarget | string, contextPageId?: string): TagResolution;
  referenceCount(pageId: string, tagId: string): number;
  /** Page IDs starting with `prefix` (or containing it, after those), in ID order. */
  pageKeyCompletions(
    prefix: string,
  ): readonly { readonly pageKey: string; readonly pageId: string }[];
  /** The page's winning tags whose ID or header starts with or contains `prefix`. */
  tagCompletions(pageId: string, prefix: string): readonly TagRegistrySourceTag[];
}

const EMPTY_TAGS: readonly TagRegistrySourceTag[] = [];

/** Indexes a registry snapshot for lookups. */
export function createTagLookup(snapshot: TagRegistrySnapshot): TagLookup {
  const pageByKey = new Map<string, string>();
  const keyByPage = new Map<string, string>();
  const tagsByPage = new Map<string, readonly TagRegistrySourceTag[]>();
  for (const page of snapshot.pages) {
    if (page.pageKey !== undefined && page.duplicateKey !== true) {
      pageByKey.set(page.pageKey, page.pageId);
      keyByPage.set(page.pageId, page.pageKey);
    }
    tagsByPage.set(
      page.pageId,
      page.tags.filter((tag) => tag.duplicate !== true),
    );
  }
  const keys = [...pageByKey.keys()].sort(compareCodeUnits);
  const tagsOf = (pageId: string) => tagsByPage.get(pageId) ?? EMPTY_TAGS;
  return {
    revision: snapshot.revision,
    pageIdForKey: (pageKey) => pageByKey.get(pageKey),
    pageKeyOf: (pageId) => keyByPage.get(pageId),
    tagsOf,
    resolve(value, contextPageId) {
      const target = typeof value === "string" ? parseTagTarget(value) : value;
      if (target === undefined) return { status: "missing-page" };
      const pageId = target.pageKey === undefined ? contextPageId : pageByKey.get(target.pageKey);
      if (pageId === undefined) return { status: "missing-page" };
      const tag = tagsOf(pageId).find((candidate) => candidate.tagId === target.tagId);
      if (tag === undefined) return { status: "missing-tag", pageId };
      const pageKey = keyByPage.get(pageId);
      return { status: "resolved", pageId, ...(pageKey === undefined ? {} : { pageKey }), tag };
    },
    referenceCount: (pageId, tagId) => snapshot.references[pageId]?.[tagId] ?? 0,
    pageKeyCompletions(prefix) {
      const query = prefix.toLowerCase();
      return rankByPrefix(keys, (key) => key, query).map((pageKey) => ({
        pageKey,
        pageId: pageByKey.get(pageKey) as string,
      }));
    },
    tagCompletions(pageId, prefix) {
      const query = prefix.toLowerCase();
      const starts = tagsOf(pageId).filter(
        (tag) => tag.tagId.startsWith(query) || tag.header?.toLowerCase().startsWith(query),
      );
      const contains = tagsOf(pageId).filter(
        (tag) =>
          !starts.includes(tag) &&
          (tag.tagId.includes(query) || tag.header?.toLowerCase().includes(query) === true),
      );
      return [...starts, ...contains];
    },
  };
}

/**
 * Gives pasted or inserted source tags IDs unused on the target page and among each other,
 * suffixing `-2`, `-3` … on collisions. Returns the same array when nothing changes.
 */
export function withUniqueSourceTagIds<T extends CanvasRecord>(
  existing: readonly CanvasRecord[],
  additions: readonly T[],
): readonly T[] {
  if (!additions.some((record) => record.kind === "source-tag")) return additions;
  const taken = new Set(
    existing.flatMap((record) => (record.kind === "source-tag" ? [record.tagId] : [])),
  );
  let changed = false;
  const result = additions.map((record) => {
    if (record.kind !== "source-tag") return record;
    const tagId = uniqueTagId(record.tagId, (id) => taken.has(id));
    taken.add(tagId);
    if (tagId === record.tagId) return record;
    changed = true;
    return { ...record, tagId } as T;
  });
  return changed ? result : additions;
}

/**
 * A change that moves where references must point: a page ID renamed, or a source tag's ID
 * renamed on the page with internal ID `pageId` (whose page ID is `pageKey`, if any).
 */
export type TagRename =
  | { readonly kind: "page-key"; readonly from: string; readonly to: string }
  | {
      readonly kind: "tag";
      readonly pageId: string;
      readonly pageKey: string | undefined;
      readonly from: string;
      readonly to: string;
    };

/**
 * Rewrites one reference target written on `contextPageId` (undefined for page-less text such as
 * To-Do tasks); undefined when the target is unaffected. Bare targets follow a tag rename only on
 * the renamed tag's own page.
 */
export type TagTargetRewrite = (
  target: TagTarget,
  contextPageId: string | undefined,
) => TagTarget | undefined;

export function tagTargetRewriter(rename: TagRename): TagTargetRewrite {
  if (rename.kind === "page-key") {
    return (target) =>
      target.pageKey === rename.from ? { pageKey: rename.to, tagId: target.tagId } : undefined;
  }
  return (target, contextPageId) => {
    if (target.tagId !== rename.from) return undefined;
    const here =
      target.pageKey === undefined
        ? contextPageId === rename.pageId
        : rename.pageKey !== undefined && target.pageKey === rename.pageKey;
    return here ? { ...target, tagId: rename.to } : undefined;
  };
}

/** Rewrites `{{tag:...}}` tokens outside code in Markdown; undefined when nothing changes. */
export function rewriteTagTokens(
  source: string,
  rewrite: TagTargetRewrite,
  contextPageId: string | undefined,
): string | undefined {
  let result = source;
  let changed = false;
  const tokens = findTagTokens(source);
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index]!;
    const next = rewrite(token.target, contextPageId);
    if (next === undefined) continue;
    result = `${result.slice(0, token.start)}${formatTagToken(next)}${result.slice(token.end)}`;
    changed = true;
  }
  return changed ? result : undefined;
}

/** Top-level fields to replace on one canvas record. */
export interface CanvasRecordFieldUpdate {
  readonly id: string;
  readonly set: Readonly<Record<string, unknown>>;
}

/**
 * Rewrites reference targets held by canvas records of the page `contextPageId`: reference
 * elements and Kanban card comments. Markdown sources, including card descriptions, are
 * rewritten separately with {@link rewriteTagTokens}.
 */
export function rewriteCanvasTagTargets(
  canvas: readonly CanvasRecord[],
  rewrite: TagTargetRewrite,
  contextPageId: string,
): readonly CanvasRecordFieldUpdate[] {
  const updates: CanvasRecordFieldUpdate[] = [];
  for (const record of canvas) {
    if (record.kind === "tag-reference") {
      const target = parseTagTarget(record.target);
      const next = target === undefined ? undefined : rewrite(target, contextPageId);
      if (next !== undefined)
        updates.push({ id: record.id, set: { target: formatTagTarget(next) } });
    } else if (record.kind === "board") {
      let cards: Record<string, (typeof record.cards)[string]> | undefined;
      for (const [cardId, card] of Object.entries(record.cards)) {
        let comments: Record<string, NonNullable<typeof card.comments>[string]> | undefined;
        for (const [commentId, comment] of Object.entries(card.comments ?? {})) {
          const source = rewriteTagTokens(comment.source, rewrite, contextPageId);
          if (source === undefined) continue;
          comments ??= { ...card.comments };
          comments[commentId] = { ...comment, source };
        }
        if (comments === undefined) continue;
        cards ??= { ...record.cards };
        cards[cardId] = { ...card, comments };
      }
      if (cards !== undefined) updates.push({ id: record.id, set: { cards } });
    }
  }
  return updates;
}

/**
 * The internal page ID that references by `pageKey` reach: the lowest among pages sharing it,
 * as in {@link buildTagRegistry}.
 */
export function pageKeyWinner(
  pages: Iterable<{ readonly pageId: string; readonly pageKey: string | undefined }>,
  pageKey: string,
): string | undefined {
  let winner: string | undefined;
  for (const page of pages) {
    if (page.pageKey !== pageKey) continue;
    if (winner === undefined || compareCodeUnits(page.pageId, winner) < 0) winner = page.pageId;
  }
  return winner;
}

/** The element ID of the source tag that references to `tagId` reach on a page, if any. */
export function sourceTagWinner(
  canvas: readonly CanvasRecord[],
  tagId: string,
): string | undefined {
  let winner: string | undefined;
  for (const record of canvas) {
    if (record.kind !== "source-tag" || record.tagId !== tagId) continue;
    if (winner === undefined || compareCodeUnits(record.id, winner) < 0) winner = record.id;
  }
  return winner;
}

function rankByPrefix<T>(items: readonly T[], text: (item: T) => string, query: string): T[] {
  const starts = items.filter((item) => text(item).startsWith(query));
  const contains = items.filter(
    (item) => !text(item).startsWith(query) && text(item).includes(query),
  );
  return [...starts, ...contains];
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
