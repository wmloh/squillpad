import {
  readArchived,
  type NotebookHierarchy,
  type NotebookSection,
  type PageManifest,
} from "@squillpad/core-model";

/** Normal navigation hides archived items; the Archived filter lists only them. */
export type HierarchyFilter = "active" | "archived";

export function isSectionArchived(section: NotebookSection): boolean {
  return readArchived(section.manifest.metadata);
}

export function isPageArchived(page: PageManifest): boolean {
  return readArchived(page.metadata);
}

/**
 * Whether a section is listed under a filter. The Archived filter also lists an active section
 * that holds archived pages, so those pages can be reached.
 */
export function isSectionListed(section: NotebookSection, filter: HierarchyFilter): boolean {
  if (filter === "active") return !isSectionArchived(section);
  return isSectionArchived(section) || section.pages.some(isPageArchived);
}

/** Pages listed for a section; every page of an archived section counts as archived. */
export function listedPages(
  section: NotebookSection,
  filter: HierarchyFilter,
): readonly PageManifest[] {
  const sectionArchived = isSectionArchived(section);
  if (filter === "active") {
    return sectionArchived ? [] : section.pages.filter((page) => !isPageArchived(page));
  }
  return sectionArchived ? section.pages : section.pages.filter(isPageArchived);
}

export function listedSections(
  hierarchy: NotebookHierarchy,
  filter: HierarchyFilter,
): readonly NotebookSection[] {
  return hierarchy.sections.filter((section) => isSectionListed(section, filter));
}

/** Whether a page is hidden from normal navigation, by its own flag or its section's. */
export function isPageHidden(section: NotebookSection, page: PageManifest): boolean {
  return isSectionArchived(section) || isPageArchived(page);
}

/**
 * Converts a move within a filtered list into indexes for the full order. `slot` counts listed
 * items with the moved item removed, as drag and keyboard reordering report it; the result's
 * `to` is likewise an index into the full order with the moved item removed.
 */
export function fullOrderMove(
  allIds: readonly string[],
  listedIds: readonly string[],
  movedId: string,
  slot: number,
): { readonly from: number; readonly to: number } | undefined {
  const from = allIds.indexOf(movedId);
  if (from < 0 || !listedIds.includes(movedId)) return undefined;
  const remainingListed = listedIds.filter((id) => id !== movedId);
  const remainingAll = allIds.filter((id) => id !== movedId);
  if (slot < 0 || slot > remainingListed.length) return undefined;
  if (listedIds.indexOf(movedId) === slot) return { from, to: from };
  // Land directly after the preceding listed item, so hidden items keep their own neighbors.
  const after = remainingListed[slot - 1];
  if (after !== undefined) return { from, to: remainingAll.indexOf(after) + 1 };
  const first = remainingListed[0];
  return { from, to: first === undefined ? from : remainingAll.indexOf(first) };
}
