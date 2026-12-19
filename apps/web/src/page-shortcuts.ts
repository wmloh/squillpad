import {
  FAVORITE_PAGES_MAX,
  readFavoritePageIds,
  type NotebookHierarchy,
  type NotebookSection,
  type PageManifest,
} from "@squillpad/core-model";

/** Most recently visited pages kept per project and profile in this browser. */
export const RECENT_PAGES_MAX = 10;

const FAVORITE_PAGES_KEY = "squillpad:favorite-pages:v1";
const RECENT_PAGES_KEY = "squillpad:recent-pages:v1";
const PAGE_SHORTCUTS_COLLAPSED_KEY = "squillpad:page-shortcuts-collapsed:v1";

/** A page listed under Favorites or Recent, with the section it currently lives in. */
export interface PageShortcut {
  readonly section: NotebookSection;
  readonly page: PageManifest;
}

/** Adds a page to the end of the favorites, or removes it when it is already there. */
export function toggleFavoritePage(
  favorites: readonly string[],
  pageId: string,
): readonly string[] {
  if (favorites.includes(pageId)) return favorites.filter((id) => id !== pageId);
  return favorites.length >= FAVORITE_PAGES_MAX ? favorites : [...favorites, pageId];
}

/** Moves a visited page to the front of the recent list and drops the oldest past the cap. */
export function recordRecentPage(recent: readonly string[], pageId: string): readonly string[] {
  if (recent[0] === pageId) return recent;
  return [pageId, ...recent.filter((id) => id !== pageId)].slice(0, RECENT_PAGES_MAX);
}

/**
 * Keeps IDs of pages that are still in the notebook, archived ones included. Pages in the recycle
 * bin or gone entirely are no longer in the hierarchy. Returns the same array when nothing drops.
 */
export function prunePageIds(
  ids: readonly string[],
  hierarchy: NotebookHierarchy,
): readonly string[] {
  const present = new Set(hierarchy.sections.flatMap((section) => section.manifest.pageIds));
  const kept = ids.filter((id) => present.has(id));
  return kept.length === ids.length ? ids : kept;
}

/** Resolves page IDs to their pages and current sections, in the given order. */
export function resolvePageShortcuts(
  ids: readonly string[],
  hierarchy: NotebookHierarchy,
): readonly PageShortcut[] {
  const pages = new Map<string, PageShortcut>();
  for (const section of hierarchy.sections) {
    for (const page of section.pages) pages.set(page.id, { section, page });
  }
  return ids.flatMap((id) => {
    const shortcut = pages.get(id);
    return shortcut === undefined ? [] : [shortcut];
  });
}

/** Browser-local favorites, used when the host offers no profile settings. */
export function loadLocalFavoritePages(
  storage: Pick<Storage, "getItem"> | undefined,
  projectId: string,
  profileUsername?: string,
): readonly string[] {
  return readFavoritePageIds(
    readJson(storage, scopedKey(FAVORITE_PAGES_KEY, projectId, profileUsername)),
  );
}

export function saveLocalFavoritePages(
  storage: Pick<Storage, "setItem"> | undefined,
  projectId: string,
  profileUsername: string | undefined,
  favorites: readonly string[],
): void {
  writeJson(storage, scopedKey(FAVORITE_PAGES_KEY, projectId, profileUsername), favorites);
}

export function loadRecentPages(
  storage: Pick<Storage, "getItem"> | undefined,
  projectId: string,
  profileUsername?: string,
): readonly string[] {
  const ids = readFavoritePageIds(
    readJson(storage, scopedKey(RECENT_PAGES_KEY, projectId, profileUsername)),
  );
  return ids.slice(0, RECENT_PAGES_MAX);
}

export function saveRecentPages(
  storage: Pick<Storage, "setItem"> | undefined,
  projectId: string,
  profileUsername: string | undefined,
  recent: readonly string[],
): void {
  writeJson(storage, scopedKey(RECENT_PAGES_KEY, projectId, profileUsername), recent);
}

export function loadPageShortcutsCollapsed(storage: Pick<Storage, "getItem"> | undefined): boolean {
  return readJson(storage, PAGE_SHORTCUTS_COLLAPSED_KEY) === true;
}

export function savePageShortcutsCollapsed(
  storage: Pick<Storage, "setItem"> | undefined,
  collapsed: boolean,
): void {
  writeJson(storage, PAGE_SHORTCUTS_COLLAPSED_KEY, collapsed);
}

function scopedKey(base: string, projectId: string, profileUsername: string | undefined): string {
  const profile =
    profileUsername === undefined ? "" : `:profile:${encodeURIComponent(profileUsername)}`;
  return `${base}:${encodeURIComponent(projectId)}${profile}`;
}

function readJson(storage: Pick<Storage, "getItem"> | undefined, key: string): unknown {
  try {
    return JSON.parse(storage?.getItem(key) ?? "null") as unknown;
  } catch {
    return undefined;
  }
}

function writeJson(
  storage: Pick<Storage, "setItem"> | undefined,
  key: string,
  value: unknown,
): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Private browsing and restricted storage must not prevent notebook editing.
  }
}
