import {
  checkMarkdownTask,
  dueBoardCards,
  findOpenTasks,
  isBoardDate,
  orderMarkdownBlocks,
  readArchived,
} from "@squillpad/core-model";
import type { ProjectHierarchyService, StoredPageContent } from "@squillpad/storage";

import type { HostSynchronizationService } from "./host-synchronization.js";

/** Most open tasks one listing returns, so a very large notebook stays responsive. */
export const OPEN_TASKS_MAX = 500;

/** One unchecked task item and the Markdown block that holds it. */
export interface NotebookTask {
  readonly sectionId: string;
  readonly pageId: string;
  readonly objectId: string;
  readonly line: number;
  readonly text: string;
}

/**
 * Collects unchecked task items from Markdown blocks on pages that are neither archived nor in an
 * archived section, in notebook order and block reading order. Loaded pages are read from their
 * live rooms so unsaved edits count; trashed pages are no longer in the hierarchy.
 */
export async function collectOpenTasks(
  hierarchy: ProjectHierarchyService,
  synchronization: HostSynchronizationService | undefined,
): Promise<{ readonly tasks: readonly NotebookTask[]; readonly truncated: boolean }> {
  const current = await hierarchy.load();
  const live: ReadonlyMap<string, StoredPageContent> =
    (await synchronization?.loadedPageContent()) ?? new Map();
  const tasks: NotebookTask[] = [];
  for (const section of current.sections) {
    if (readArchived(section.manifest.metadata)) continue;
    for (const page of section.pages) {
      if (readArchived(page.metadata)) continue;
      let content = live.get(page.id);
      if (content === undefined) {
        try {
          content = await hierarchy.loadPage(section.manifest.id, page.id);
        } catch {
          continue;
        }
      }
      for (const block of orderMarkdownBlocks(content.canvas)) {
        for (const task of findOpenTasks(content.markdown[block.id] ?? "")) {
          if (tasks.length === OPEN_TASKS_MAX) return { tasks, truncated: true };
          tasks.push({
            sectionId: section.manifest.id,
            pageId: page.id,
            objectId: block.id,
            ...task,
          });
        }
      }
    }
  }
  return { tasks, truncated: false };
}

/** Most due cards one listing returns. */
export const DUE_CARDS_MAX = 200;

/** A board card that is overdue or due soon, outside its board's Done column. */
export interface NotebookDueCard {
  readonly sectionId: string;
  readonly pageId: string;
  readonly boardId: string;
  readonly cardId: string;
  readonly title: string;
  readonly boardTitle: string;
  readonly columnName: string;
  readonly due: string;
  readonly state: "overdue" | "soon";
}

/**
 * Collects overdue and due-soon cards from boards on pages that are neither archived nor in an
 * archived section, judged against the viewer's local date `today`. Cards are sorted by due date,
 * then notebook order; loaded pages are read from their live rooms.
 */
export async function collectDueCards(
  hierarchy: ProjectHierarchyService,
  synchronization: HostSynchronizationService | undefined,
  today: string,
): Promise<{ readonly cards: readonly NotebookDueCard[]; readonly truncated: boolean }> {
  if (!isBoardDate(today)) throw new Error("today must be a calendar date as YYYY-MM-DD");
  const current = await hierarchy.load();
  const live: ReadonlyMap<string, StoredPageContent> =
    (await synchronization?.loadedPageContent()) ?? new Map();
  const cards: NotebookDueCard[] = [];
  for (const section of current.sections) {
    if (readArchived(section.manifest.metadata)) continue;
    for (const page of section.pages) {
      if (readArchived(page.metadata)) continue;
      let content = live.get(page.id);
      if (content === undefined) {
        try {
          content = await hierarchy.loadPage(section.manifest.id, page.id);
        } catch {
          continue;
        }
      }
      for (const record of content.canvas) {
        if (record.kind !== "board") continue;
        for (const card of dueBoardCards(record, today)) {
          cards.push({
            sectionId: section.manifest.id,
            pageId: page.id,
            boardId: record.id,
            boardTitle: record.title,
            ...card,
          });
        }
      }
    }
  }
  // A stable sort keeps notebook order among cards due the same day.
  cards.sort((left, right) => (left.due < right.due ? -1 : left.due > right.due ? 1 : 0));
  return cards.length > DUE_CARDS_MAX
    ? { cards: cards.slice(0, DUE_CARDS_MAX), truncated: true }
    : { cards, truncated: false };
}

/**
 * Ticks one task through the page's live room or canonical files. Returns false when the item is
 * no longer the same unchecked task, for example after someone edited or ticked it.
 */
export async function checkOpenTask(
  hierarchy: ProjectHierarchyService,
  synchronization: HostSynchronizationService | undefined,
  task: NotebookTask,
  editor: string | null,
): Promise<boolean> {
  const edit = (source: string) => checkMarkdownTask(source, task.line, task.text);
  if (synchronization !== undefined) {
    return synchronization.editPageMarkdown(
      task.sectionId,
      task.pageId,
      task.objectId,
      edit,
      editor,
    );
  }
  const stored = await hierarchy.loadPage(task.sectionId, task.pageId);
  const source = stored.markdown[task.objectId];
  const next = source === undefined ? undefined : edit(source);
  if (next === undefined) return false;
  await hierarchy.savePageContent(
    task.sectionId,
    task.pageId,
    stored.canvas,
    {
      ...stored.markdown,
      [task.objectId]: next,
    },
    stored.layers,
  );
  return true;
}
