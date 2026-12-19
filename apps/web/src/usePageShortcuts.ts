import { useCallback, useEffect, useMemo, useState } from "react";
import type { NotebookHierarchy } from "@squillpad/core-model";
import {
  loadLocalFavoritePages,
  loadRecentPages,
  prunePageIds,
  recordRecentPage,
  resolvePageShortcuts,
  saveLocalFavoritePages,
  saveRecentPages,
  toggleFavoritePage,
  type PageShortcut,
} from "./page-shortcuts";

const NO_PAGES: readonly string[] = [];

interface LocalPageShortcuts {
  readonly scope: string;
  readonly projectId: string;
  readonly profileUsername: string | undefined;
  readonly favorites: readonly string[];
  readonly recent: readonly string[];
}

export interface PageShortcuts {
  readonly favorites: readonly PageShortcut[];
  readonly recent: readonly PageShortcut[];
  readonly isFavorite: (pageId: string) => boolean;
  readonly toggleFavorite: (pageId: string) => void;
  /** Favorites follow the profile's read-only boundary; recents are only browser history. */
  readonly favoritesDisabled: boolean;
}

/**
 * Favorite and recently visited pages. Favorites live in profile settings when the host offers
 * them and otherwise in this browser; recents always stay in this browser. Both are kept per
 * project and profile, and drop pages that leave the notebook.
 */
export function usePageShortcuts({
  hierarchy,
  selectedPageId,
  profileUsername,
  profileFavoritesAvailable,
  profileFavoritePageIds,
  saveProfileFavoritePageIds,
  clientReadOnly,
}: {
  readonly hierarchy: NotebookHierarchy | undefined;
  readonly selectedPageId: string | undefined;
  readonly profileUsername: string | undefined;
  readonly profileFavoritesAvailable: boolean;
  readonly profileFavoritePageIds: readonly string[];
  readonly saveProfileFavoritePageIds: (ids: readonly string[]) => void;
  readonly clientReadOnly: boolean;
}): PageShortcuts {
  const projectId = hierarchy?.notebook.projectId;
  const scope = projectId === undefined ? undefined : `${projectId}\n${profileUsername ?? ""}`;
  const [stored, setStored] = useState<LocalPageShortcuts>();
  let local = stored;
  if (projectId !== undefined && scope !== undefined && stored?.scope !== scope) {
    const storage = browserStorage();
    local = {
      scope,
      projectId,
      profileUsername,
      favorites: loadLocalFavoritePages(storage, projectId, profileUsername),
      recent: loadRecentPages(storage, projectId, profileUsername),
    };
    setStored(local);
  }
  const favoriteIds = profileFavoritesAvailable
    ? profileFavoritePageIds
    : (local?.favorites ?? NO_PAGES);

  useEffect(() => {
    if (stored === undefined) return;
    const storage = browserStorage();
    saveLocalFavoritePages(storage, stored.projectId, stored.profileUsername, stored.favorites);
    saveRecentPages(storage, stored.projectId, stored.profileUsername, stored.recent);
  }, [stored]);

  useEffect(() => {
    if (hierarchy === undefined) return;
    setStored((current) => {
      if (current === undefined || current.projectId !== hierarchy.notebook.projectId) {
        return current;
      }
      const present =
        selectedPageId !== undefined &&
        hierarchy.sections.some((section) => section.manifest.pageIds.includes(selectedPageId));
      const recent = prunePageIds(
        present ? recordRecentPage(current.recent, selectedPageId) : current.recent,
        hierarchy,
      );
      const favorites = prunePageIds(current.favorites, hierarchy);
      return recent === current.recent && favorites === current.favorites
        ? current
        : { ...current, recent, favorites };
    });
  }, [hierarchy, selectedPageId]);

  useEffect(() => {
    if (hierarchy === undefined || !profileFavoritesAvailable || clientReadOnly) return;
    const pruned = prunePageIds(profileFavoritePageIds, hierarchy);
    if (pruned !== profileFavoritePageIds) saveProfileFavoritePageIds(pruned);
  }, [
    clientReadOnly,
    hierarchy,
    profileFavoritesAvailable,
    profileFavoritePageIds,
    saveProfileFavoritePageIds,
  ]);

  const toggleFavorite = useCallback(
    (pageId: string) => {
      if (clientReadOnly) return;
      if (profileFavoritesAvailable) {
        saveProfileFavoritePageIds(toggleFavoritePage(profileFavoritePageIds, pageId));
        return;
      }
      setStored((current) =>
        current === undefined
          ? current
          : { ...current, favorites: toggleFavoritePage(current.favorites, pageId) },
      );
    },
    [clientReadOnly, profileFavoritePageIds, profileFavoritesAvailable, saveProfileFavoritePageIds],
  );

  const favorites = useMemo(
    () => (hierarchy === undefined ? [] : resolvePageShortcuts(favoriteIds, hierarchy)),
    [favoriteIds, hierarchy],
  );
  const recentIds = local?.recent;
  const recent = useMemo(
    () =>
      hierarchy === undefined || recentIds === undefined
        ? []
        : resolvePageShortcuts(recentIds, hierarchy),
    [hierarchy, recentIds],
  );
  const isFavorite = useCallback((pageId: string) => favoriteIds.includes(pageId), [favoriteIds]);

  return { favorites, recent, isFavorite, toggleFavorite, favoritesDisabled: clientReadOnly };
}

function browserStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
