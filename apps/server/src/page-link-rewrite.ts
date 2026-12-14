import {
  createPageLinkIndex,
  normalizeLinkTitle,
  rewritePageLinks,
  type NotebookHierarchy,
} from "@squillpad/core-model";
import type { ProjectHierarchyService } from "@squillpad/storage";

import type { HostSynchronizationService } from "./host-synchronization.js";

/** Hierarchy commands whose results can change which page a `[[...]]` link resolves to. */
export const PAGE_LINK_REWRITING_ACTIONS: ReadonlySet<string> = new Set([
  "rename-page",
  "rename-section",
  "move-page",
]);

export interface PageLinkRewriteResult {
  readonly livePages: number;
  readonly savedPages: number;
  /** Pages that could not be read or written; their links are left as they were. */
  readonly failedPageIds: readonly string[];
}

/**
 * Keeps `[[...]]` links pointing at the same pages after titles or sections change. Open pages
 * are edited through their live rooms; other pages are rewritten on disk. Run it inside the same
 * serialized hierarchy mutation as the change.
 */
export async function rewritePageLinksAfterChange(
  hierarchy: ProjectHierarchyService,
  synchronization: HostSynchronizationService | undefined,
  before: NotebookHierarchy,
  after: NotebookHierarchy,
): Promise<PageLinkRewriteResult> {
  if (!linkTargetsChanged(before, after)) return { livePages: 0, savedPages: 0, failedPageIds: [] };
  const beforeIndex = createPageLinkIndex(before);
  const afterIndex = createPageLinkIndex(after);
  const rewrite = (source: string) => rewritePageLinks(source, beforeIndex, afterIndex);
  const live = (await synchronization?.rewriteLoadedMarkdown(rewrite)) ?? new Set<string>();
  let savedPages = 0;
  const failedPageIds: string[] = [];
  for (const section of after.sections) {
    for (const page of section.pages) {
      if (live.has(page.id)) continue;
      try {
        const stored = await hierarchy.loadPage(section.manifest.id, page.id);
        let changed = false;
        const markdown: Record<string, string> = { ...stored.markdown };
        for (const [objectId, source] of Object.entries(stored.markdown)) {
          const next = rewrite(source);
          if (next === undefined) continue;
          markdown[objectId] = next;
          changed = true;
        }
        if (!changed) continue;
        await hierarchy.savePageContent(
          section.manifest.id,
          page.id,
          stored.canvas,
          markdown,
          stored.layers,
        );
        savedPages += 1;
      } catch {
        failedPageIds.push(page.id);
      }
    }
  }
  return { livePages: live.size, savedPages, failedPageIds };
}

/** Reports whether any page's title or section title changed, ignoring case and spacing. */
function linkTargetsChanged(before: NotebookHierarchy, after: NotebookHierarchy): boolean {
  const signature = (hierarchy: NotebookHierarchy) =>
    new Map(
      hierarchy.sections.flatMap((section) =>
        section.pages.map(
          (page) =>
            [
              page.id,
              `${normalizeLinkTitle(section.manifest.title)}\u0000${normalizeLinkTitle(page.title)}`,
            ] as const,
        ),
      ),
    );
  const previous = signature(before);
  const next = signature(after);
  if (previous.size !== next.size) return true;
  for (const [pageId, value] of next) if (previous.get(pageId) !== value) return true;
  return false;
}
