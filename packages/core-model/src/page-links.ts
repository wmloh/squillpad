import type { PageManifest } from "./canonical-format.js";
import type { NotebookHierarchy } from "./hierarchy.js";
import { NOTEBOOK_ICON_METADATA_KEY, readArchived } from "./notebook-organization.js";
import type { TrashItem } from "./recycle-bin.js";
import { isEscaped, markdownCodeRanges, overlapsRange } from "./markdown-code-ranges.js";

/** Longest `[[...]]` target treated as a page link. */
export const PAGE_LINK_MAX_TARGET_LENGTH = 512;

const PAGE_LINK_PATTERN = /\[\[([^[\]\n]+)\]\]/gu;
const RELATIVE_PAGE_LINK_PATTERN = /\[([^\]\n]*)\]\(\s*\.\.\/([^\s/()]+)\/([^\s/()]+)\.md\s*\)/gu;

/** One `[[target]]` occurrence in Markdown source, outside code. */
export interface PageLinkOccurrence {
  readonly start: number;
  readonly end: number;
  /** The text between the brackets, as written. */
  readonly target: string;
}

/** A live page a link can point at. */
export interface PageLinkTarget {
  readonly sectionId: string;
  readonly sectionTitle: string;
  readonly pageId: string;
  readonly title: string;
  /** The page or its section is archived. */
  readonly archived: boolean;
  /** The page's stored icon value, if any. */
  readonly icon?: string;
}

/** A recycle bin item that would bring a link's target back. */
export interface TrashedPageLinkTarget {
  readonly itemId: string;
  readonly kind: TrashItem["kind"];
  readonly title: string;
  readonly sectionTitle: string;
}

export type PageLinkResolution =
  | { readonly status: "resolved"; readonly target: PageLinkTarget }
  | { readonly status: "ambiguous"; readonly candidates: readonly PageLinkTarget[] }
  | { readonly status: "trashed"; readonly candidates: readonly TrashedPageLinkTarget[] }
  | { readonly status: "missing" };

/** Resolves link targets against one hierarchy and recycle bin listing. */
export interface PageLinkIndex {
  readonly pages: readonly PageLinkTarget[];
  resolve(target: string): PageLinkResolution;
  /**
   * Returns the shortest link target that resolves to the page: its title when unique, otherwise
   * `Section/Page`. Prefers the qualified form when `qualified` is set and it resolves uniquely.
   * Undefined when the page is unknown or its titles cannot be written inside `[[...]]`.
   */
  linkTarget(pageId: string, options?: { readonly qualified?: boolean }): string | undefined;
  /** Finds the one page whose section and page titles have these export slugs. */
  pageForSlugs(sectionSlug: string, pageSlug: string): PageLinkTarget | undefined;
}

/** Lists `[[target]]` links, skipping fenced code blocks, inline code and escaped brackets. */
export function findPageLinks(source: string): readonly PageLinkOccurrence[] {
  if (!source.includes("[[")) return [];
  const code = markdownCodeRanges(source);
  const links: PageLinkOccurrence[] = [];
  for (const match of source.matchAll(PAGE_LINK_PATTERN)) {
    const start = match.index;
    const end = start + match[0].length;
    const target = match[1]?.trim() ?? "";
    if (target.length === 0 || target.length > PAGE_LINK_MAX_TARGET_LENGTH) continue;
    if (isEscaped(source, start) || overlapsRange(code, start, end)) continue;
    links.push({ start, end, target });
  }
  return links;
}

/** Builds a case-insensitive link resolver for the live hierarchy and recycle bin. */
export function createPageLinkIndex(
  hierarchy: NotebookHierarchy,
  trash: readonly TrashItem[] = [],
): PageLinkIndex {
  const pages: PageLinkTarget[] = [];
  const byTitle = new Map<string, PageLinkTarget[]>();
  const bySectionTitle = new Map<string, PageLinkTarget[]>();
  const byId = new Map<string, PageLinkTarget>();
  for (const section of hierarchy.sections) {
    const sectionArchived = readArchived(section.manifest.metadata);
    const sectionKey = normalizeLinkTitle(section.manifest.title);
    for (const page of section.pages) {
      const target = pageTarget(section.manifest.id, section.manifest.title, page, sectionArchived);
      pages.push(target);
      byId.set(target.pageId, target);
      push(byTitle, normalizeLinkTitle(page.title), target);
      push(bySectionTitle, sectionKey, target);
    }
  }

  const resolve = (value: string): PageLinkResolution => {
    const candidates = new Map<string, PageLinkTarget>();
    for (const page of byTitle.get(normalizeLinkTitle(value)) ?? []) {
      candidates.set(page.pageId, page);
    }
    for (const [sectionPart, pagePart] of qualifiedSplits(value)) {
      const pageKey = normalizeLinkTitle(pagePart);
      for (const page of bySectionTitle.get(normalizeLinkTitle(sectionPart)) ?? []) {
        if (normalizeLinkTitle(page.title) === pageKey) candidates.set(page.pageId, page);
      }
    }
    const live = [...candidates.values()];
    if (live.length === 1) return { status: "resolved", target: live[0] as PageLinkTarget };
    if (live.length > 1) return { status: "ambiguous", candidates: live };
    const trashed = trashedCandidates(trash, value);
    return trashed.length > 0 ? { status: "trashed", candidates: trashed } : { status: "missing" };
  };

  const resolvesTo = (value: string, pageId: string) => {
    const resolution = resolve(value);
    return resolution.status === "resolved" && resolution.target.pageId === pageId;
  };

  return {
    pages,
    resolve,
    linkTarget(pageId, options = {}) {
      const page = byId.get(pageId);
      if (page === undefined || !isLinkableTitle(page.title)) return undefined;
      const qualified = isLinkableTitle(page.sectionTitle)
        ? `${page.sectionTitle.trim()}/${page.title.trim()}`
        : undefined;
      if (options.qualified === true && qualified !== undefined && resolvesTo(qualified, pageId)) {
        return qualified;
      }
      if (resolvesTo(page.title.trim(), pageId)) return page.title.trim();
      return qualified ?? page.title.trim();
    },
    pageForSlugs(sectionSlug, pageSlug) {
      const matches = pages.filter(
        (page) =>
          pageLinkSlug(page.sectionTitle) === sectionSlug && pageLinkSlug(page.title) === pageSlug,
      );
      return matches.length === 1 ? matches[0] : undefined;
    },
  };
}

/**
 * Rewrites links whose unique target changes resolution between two hierarchies, such as after
 * a rename or move, so each keeps pointing at the same page. Returns undefined when unchanged.
 */
export function rewritePageLinks(
  source: string,
  before: PageLinkIndex,
  after: PageLinkIndex,
): string | undefined {
  return replacePageLinks(source, (link) => {
    const previous = before.resolve(link.target);
    if (previous.status !== "resolved") return undefined;
    const pageId = previous.target.pageId;
    const next = after.resolve(link.target);
    if (next.status === "resolved" && next.target.pageId === pageId) return undefined;
    const target = after.linkTarget(pageId, {
      qualified: normalizeLinkTitle(link.target) !== normalizeLinkTitle(previous.target.title),
    });
    return target === undefined ? undefined : `[[${target}]]`;
  });
}

/** Replaces resolved `[[...]]` links with `../<section>/<page>.md` relative Markdown links. */
export function exportPageLinks(source: string, index: PageLinkIndex): string {
  return (
    replacePageLinks(source, (link) => {
      const resolution = index.resolve(link.target);
      if (resolution.status !== "resolved") return undefined;
      const { sectionTitle, title } = resolution.target;
      return `[${link.target}](../${pageLinkSlug(sectionTitle)}/${pageLinkSlug(title)}.md)`;
    }) ?? source
  );
}

/** Converts relative `../<section>/<page>.md` links that match one existing page to `[[...]]`. */
export function importPageLinks(source: string, index: PageLinkIndex): string {
  if (!source.includes("../")) return source;
  const code = markdownCodeRanges(source);
  let result = "";
  let cursor = 0;
  for (const match of source.matchAll(RELATIVE_PAGE_LINK_PATTERN)) {
    const start = match.index;
    const end = start + match[0].length;
    if (source[start - 1] === "!" || isEscaped(source, start) || overlapsRange(code, start, end)) {
      continue;
    }
    const page = index.pageForSlugs(
      safeDecode(match[2] ?? "").toLowerCase(),
      safeDecode(match[3] ?? "").toLowerCase(),
    );
    const target = page === undefined ? undefined : index.linkTarget(page.pageId);
    if (target === undefined) continue;
    result += `${source.slice(cursor, start)}[[${target}]]`;
    cursor = end;
  }
  return cursor === 0 ? source : result + source.slice(cursor);
}

/** A lowercase, hyphenated file name stem for a section or page title. */
export function pageLinkSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/gu, "");
  return slug.length > 0 ? slug : "untitled";
}

/** Compares titles ignoring case, surrounding space and repeated inner spaces. */
export function normalizeLinkTitle(title: string): string {
  return title.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
}

/** Reports whether a title can be written inside `[[...]]`. */
export function isLinkableTitle(title: string): boolean {
  const trimmed = title.trim();
  return (
    trimmed.length > 0 && trimmed.length <= PAGE_LINK_MAX_TARGET_LENGTH && !/[[\]\n]/u.test(trimmed)
  );
}

function replacePageLinks(
  source: string,
  replacement: (link: PageLinkOccurrence) => string | undefined,
): string | undefined {
  let result = "";
  let cursor = 0;
  for (const link of findPageLinks(source)) {
    const next = replacement(link);
    if (next === undefined || next === source.slice(link.start, link.end)) continue;
    result += source.slice(cursor, link.start) + next;
    cursor = link.end;
  }
  return cursor === 0 ? undefined : result + source.slice(cursor);
}

function pageTarget(
  sectionId: string,
  sectionTitle: string,
  page: PageManifest,
  sectionArchived: boolean,
): PageLinkTarget {
  const icon = page.metadata[NOTEBOOK_ICON_METADATA_KEY];
  return {
    sectionId,
    sectionTitle,
    pageId: page.id,
    title: page.title,
    archived: sectionArchived || readArchived(page.metadata),
    ...(typeof icon === "string" ? { icon } : {}),
  };
}

function trashedCandidates(
  trash: readonly TrashItem[],
  value: string,
): readonly TrashedPageLinkTarget[] {
  const key = normalizeLinkTitle(value);
  const splits = qualifiedSplits(value).map(
    ([sectionPart, pagePart]) =>
      [normalizeLinkTitle(sectionPart), normalizeLinkTitle(pagePart)] as const,
  );
  const candidates: TrashedPageLinkTarget[] = [];
  for (const item of trash) {
    const sectionKey = normalizeLinkTitle(item.sectionTitle);
    const titleKey = normalizeLinkTitle(item.title);
    // A trashed section's page titles are not listed, so match its qualified links by section.
    const matches =
      item.kind === "page"
        ? titleKey === key || splits.some(([s, p]) => s === sectionKey && p === titleKey)
        : splits.some(([s]) => s === sectionKey);
    if (matches) {
      candidates.push({
        itemId: item.id,
        kind: item.kind,
        title: item.title,
        sectionTitle: item.sectionTitle,
      });
    }
  }
  return candidates;
}

function qualifiedSplits(value: string): readonly (readonly [string, string])[] {
  const splits: (readonly [string, string])[] = [];
  for (let index = value.indexOf("/"); index !== -1; index = value.indexOf("/", index + 1)) {
    const sectionPart = value.slice(0, index);
    const pagePart = value.slice(index + 1);
    if (sectionPart.trim().length > 0 && pagePart.trim().length > 0) {
      splits.push([sectionPart, pagePart]);
    }
  }
  return splits;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}
