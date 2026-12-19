import { readArchived, type BoardCanvasRecord } from "@squillpad/core-model";
import type { ProjectHierarchyService } from "@squillpad/storage";

import type { HostSynchronizationService } from "./host-synchronization.js";

/** Only requested boards on visible pages are read, including edits in loaded rooms. */
export async function collectPinnedBoards(
  hierarchy: ProjectHierarchyService,
  synchronization: HostSynchronizationService | undefined,
  pins: ReadonlySet<string>,
) {
  const current = await (synchronization === undefined ? hierarchy.load() : hierarchy.loadCached());
  const pageIds = new Set([...pins].map((pin) => pin.split(":")[0]!));
  const live = await synchronization?.loadedPageContent(pageIds);
  const boards: {
    sectionId: string;
    pageId: string;
    board: BoardCanvasRecord;
    notes: Record<string, string>;
  }[] = [];
  for (const section of current.sections) {
    if (readArchived(section.manifest.metadata)) continue;
    for (const page of section.pages) {
      if (!pageIds.has(page.id) || readArchived(page.metadata)) continue;
      let content = live?.get(page.id);
      if (content === undefined) {
        try {
          content = await hierarchy.loadPage(section.manifest.id, page.id);
        } catch {
          continue;
        }
      }
      for (const board of content.canvas) {
        if (board.kind !== "board" || !pins.has(`${page.id}:${board.id}`)) continue;
        const notes: Record<string, string> = {};
        for (const id of Object.keys(board.cards)) {
          if (content.markdown[id] !== undefined) notes[id] = content.markdown[id];
        }
        boards.push({ sectionId: section.manifest.id, pageId: page.id, board, notes });
      }
    }
  }
  return { boards };
}
