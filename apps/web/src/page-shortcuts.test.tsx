import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ARCHIVED_METADATA_KEY,
  CANONICAL_SCHEMA_VERSION,
  type NotebookHierarchy,
  type PageManifest,
} from "@squillpad/core-model";

import {
  loadLocalFavoritePages,
  loadRecentPages,
  prunePageIds,
  RECENT_PAGES_MAX,
  recordRecentPage,
  toggleFavoritePage,
} from "./page-shortcuts";
import { mount, unmountAll } from "./test-support/dom";
import { usePageShortcuts, type PageShortcuts } from "./usePageShortcuts";

const PROJECT = "5b0f2c4e-8a1d-4c3b-9e7f-102030405060";
const pageId = (index: number) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
const [A, B, C] = [pageId(1), pageId(2), pageId(3)];

function page(id: string, archived = false): PageManifest {
  return {
    schemaVersion: CANONICAL_SCHEMA_VERSION,
    id,
    title: `Page ${id.slice(-1)}`,
    metadata: archived ? { [ARCHIVED_METADATA_KEY]: true } : {},
  };
}

function hierarchy(pages: readonly PageManifest[]): NotebookHierarchy {
  return {
    notebook: { projectId: PROJECT },
    sections: [
      {
        manifest: {
          schemaVersion: CANONICAL_SCHEMA_VERSION,
          id: pageId(100),
          title: "Section",
          pageIds: pages.map((item) => item.id),
          metadata: {},
        },
        pages,
      },
    ],
  } as unknown as NotebookHierarchy;
}

afterEach(async () => {
  await unmountAll();
  localStorage.clear();
});

describe("page shortcut lists", () => {
  it("toggles favorites in the order they were added", () => {
    expect(toggleFavoritePage([A], B)).toEqual([A, B]);
    expect(toggleFavoritePage([A, B], A)).toEqual([B]);
  });

  it("moves a visit to the front and keeps only the newest recent pages", () => {
    const full = Array.from({ length: RECENT_PAGES_MAX }, (_, index) => pageId(index + 10));
    const next = recordRecentPage(full, full[3]!);
    expect(next[0]).toBe(full[3]);
    expect(new Set(next).size).toBe(RECENT_PAGES_MAX);
    expect(recordRecentPage(full, A)).toEqual([A, ...full.slice(0, -1)]);
  });

  it("keeps archived pages and drops pages that left the notebook", () => {
    const ids = [A, B, C];
    expect(prunePageIds(ids, hierarchy([page(A), page(B, true), page(C)]))).toBe(ids);
    expect(prunePageIds(ids, hierarchy([page(B, true)]))).toEqual([B]);
  });
});

describe("usePageShortcuts", () => {
  type HarnessProps = Partial<Parameters<typeof usePageShortcuts>[0]>;
  let shortcuts!: PageShortcuts;
  function Harness(props: HarnessProps) {
    shortcuts = usePageShortcuts({
      hierarchy: hierarchy([page(A), page(B), page(C)]),
      selectedPageId: undefined,
      profileUsername: "alice",
      profileFavoritesAvailable: false,
      profileFavoritePageIds: [],
      saveProfileFavoritePageIds: () => undefined,
      clientReadOnly: false,
      ...props,
    });
    return null;
  }

  it("keeps favorites and recents in this browser when no profile settings are offered", async () => {
    const view = await mount(<Harness selectedPageId={A} />);
    await view.render(<Harness selectedPageId={B} />);
    await act(async () => shortcuts.toggleFavorite(C));

    expect(shortcuts.recent.map((item) => item.page.id)).toEqual([B, A]);
    expect(shortcuts.favorites.map((item) => item.page.id)).toEqual([C]);
    expect(loadLocalFavoritePages(localStorage, PROJECT, "alice")).toEqual([C]);
    expect(loadLocalFavoritePages(localStorage, PROJECT, "bob")).toEqual([]);

    // Deleting a page moves it to the recycle bin, so it leaves the hierarchy.
    await view.render(<Harness selectedPageId={B} hierarchy={hierarchy([page(B)])} />);
    expect(shortcuts.favorites).toEqual([]);
    expect(loadLocalFavoritePages(localStorage, PROJECT, "alice")).toEqual([]);
    expect(loadRecentPages(localStorage, PROJECT, "alice")).toEqual([B]);
  });

  it("saves favorites to the profile, prunes them there, and leaves them alone when read-only", async () => {
    const save = vi.fn();
    const view = await mount(
      <Harness
        profileFavoritesAvailable
        profileFavoritePageIds={[A]}
        saveProfileFavoritePageIds={save}
      />,
    );
    expect(shortcuts.isFavorite(A)).toBe(true);
    await act(async () => shortcuts.toggleFavorite(B));
    expect(save).toHaveBeenLastCalledWith([A, B]);
    expect(loadLocalFavoritePages(localStorage, PROJECT, "alice")).toEqual([]);

    save.mockClear();
    const remaining = hierarchy([page(B)]);
    await view.render(
      <Harness
        hierarchy={remaining}
        profileFavoritesAvailable
        profileFavoritePageIds={[A, B]}
        saveProfileFavoritePageIds={save}
        clientReadOnly
      />,
    );
    await act(async () => shortcuts.toggleFavorite(B));
    expect(save).not.toHaveBeenCalled();

    await view.render(
      <Harness
        hierarchy={remaining}
        profileFavoritesAvailable
        profileFavoritePageIds={[A, B]}
        saveProfileFavoritePageIds={save}
      />,
    );
    expect(save).toHaveBeenCalledWith([B]);
  });
});
