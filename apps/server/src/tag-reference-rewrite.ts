import {
  isSourceTagColor,
  isSourceTagHeader,
  isTagId,
  pageKeyWinner,
  readPageKey,
  rewriteCanvasTagTargets,
  rewriteTagTokens,
  sourceTagWinner,
  tagTargetRewriter,
  TAG_ID_MAX_LENGTH,
  type CanvasRecord,
  type NotebookHierarchy,
  type SourceTagColor,
  type TagRename,
} from "@squillpad/core-model";
import { HierarchyError, type ProjectHierarchyService } from "@squillpad/storage";

import type { HostSynchronizationService, LoadedPageRewrite } from "./host-synchronization.js";

/** Origin of host edits that keep `{{tag:...}}` references pointing at renamed IDs. */
const TAG_REFERENCE_REWRITE_ORIGIN = "tag-reference-rewrite";

/** Rewrites every profile's To-Do task descriptions; returns usernames that failed. */
export type TodoDescriptionRewriter = (
  rewrite: (description: string) => string | undefined,
) => Promise<readonly string[]>;

export interface TagReferenceRewriteResult {
  readonly livePages: number;
  readonly savedPages: number;
  /** Pages that could not be read or written; their references are left as they were. */
  readonly failedPageIds: readonly string[];
  /** Profiles whose To-Do tasks could not be saved. */
  readonly failedProfiles: readonly string[];
}

/**
 * Keeps tag references reaching the same source tags after a page ID or tag ID changes: page
 * Markdown (blocks and card descriptions), Kanban card comments and canvas reference elements in
 * every page, then every profile's To-Do descriptions. Open pages are edited through their live
 * rooms; other pages are rewritten on disk. Run it inside the same serialized hierarchy mutation
 * as the change.
 */
export async function rewriteTagReferences(
  hierarchy: ProjectHierarchyService,
  synchronization: HostSynchronizationService | undefined,
  rewriteTodos: TodoDescriptionRewriter | undefined,
  after: NotebookHierarchy,
  rename: TagRename,
): Promise<TagReferenceRewriteResult> {
  const target = tagTargetRewriter(rename);
  const rewritePage = (
    pageId: string,
    content: {
      readonly canvas: readonly CanvasRecord[];
      readonly markdown: Readonly<Record<string, string>>;
    },
  ) => {
    const markdown: Record<string, string> = {};
    for (const [objectId, source] of Object.entries(content.markdown)) {
      const next = rewriteTagTokens(source, target, pageId);
      if (next !== undefined) markdown[objectId] = next;
    }
    const records = rewriteCanvasTagTargets(content.canvas, target, pageId);
    return Object.keys(markdown).length === 0 && records.length === 0
      ? undefined
      : { markdown, records };
  };
  const failed = new Set<string>();
  const live =
    (await synchronization?.rewriteLoadedContent(
      rewritePage,
      TAG_REFERENCE_REWRITE_ORIGIN,
      failed,
    )) ?? new Set<string>();
  let savedPages = 0;
  for (const section of after.sections) {
    for (const page of section.pages) {
      if (live.has(page.id)) continue;
      try {
        const stored = await hierarchy.loadPage(section.manifest.id, page.id);
        const rewrite = rewritePage(page.id, stored);
        if (rewrite === undefined) continue;
        const updates = new Map(rewrite.records.map((update) => [update.id, update.set]));
        await hierarchy.savePageContent(
          section.manifest.id,
          page.id,
          stored.canvas.map((record) => {
            const set = updates.get(record.id);
            return set === undefined ? record : ({ ...record, ...set } as CanvasRecord);
          }),
          { ...stored.markdown, ...rewrite.markdown },
          stored.layers,
        );
        savedPages += 1;
      } catch {
        failed.add(page.id);
      }
    }
  }
  const failedProfiles =
    (await rewriteTodos?.((description) => rewriteTagTokens(description, target, undefined))) ?? [];
  return {
    livePages: live.size - [...failed].filter((pageId) => live.has(pageId)).length,
    savedPages,
    failedPageIds: [...failed],
    failedProfiles,
  };
}

/**
 * The page ID rename to apply to references after `set-page-key`: only when the page held its
 * previous page ID for references and both IDs are set. Clearing a page ID leaves references as
 * they are, since a page with source tags cannot be cleared.
 */
export function pageKeyRename(
  before: NotebookHierarchy,
  after: NotebookHierarchy,
  pageId: string,
): TagRename | undefined {
  const keys = (hierarchy: NotebookHierarchy) =>
    hierarchy.sections.flatMap((section) =>
      section.pages.map((page) => ({ pageId: page.id, pageKey: readPageKey(page.metadata) })),
    );
  const previous = keys(before);
  const from = previous.find((page) => page.pageId === pageId)?.pageKey;
  const to = keys(after).find((page) => page.pageId === pageId)?.pageKey;
  if (from === undefined || to === undefined || from === to) return undefined;
  if (pageKeyWinner(previous, from) !== pageId) return undefined;
  return { kind: "page-key", from, to };
}

export interface SourceTagEdit {
  readonly sectionId: string;
  readonly pageId: string;
  readonly elementId: string;
  readonly tagId: string;
  /** The new header; undefined removes it. */
  readonly header: string | undefined;
  readonly color?: SourceTagColor;
}

/**
 * Changes a source tag's ID and header, in its live room when the page is open and on disk
 * otherwise. Returns the tag rename references should follow: undefined when the ID is unchanged
 * or the tag had lost its ID to another source tag, so references never reached it.
 */
export async function editSourceTag(
  hierarchy: ProjectHierarchyService,
  synchronization: HostSynchronizationService | undefined,
  edit: SourceTagEdit,
): Promise<TagRename | undefined> {
  if (!isTagId(edit.tagId)) {
    throw new Error(
      `Tag ID must use lowercase letters, digits and single hyphens, at most ${TAG_ID_MAX_LENGTH} characters`,
    );
  }
  if (edit.header !== undefined && !isSourceTagHeader(edit.header)) {
    throw new Error("The header must be one line of up to 120 characters");
  }
  if (edit.color !== undefined && !isSourceTagColor(edit.color)) {
    throw new Error("Unknown source tag color");
  }
  let previous: string | undefined;
  let reached = false;
  const plan = (canvas: readonly CanvasRecord[]): LoadedPageRewrite => {
    const record = canvas.find((candidate) => candidate.id === edit.elementId);
    if (record?.kind !== "source-tag") {
      throw new HierarchyError("not-found", "The source tag no longer exists");
    }
    if (
      record.tagId !== edit.tagId &&
      canvas.some(
        (other) =>
          other.kind === "source-tag" && other.id !== record.id && other.tagId === edit.tagId,
      )
    ) {
      throw new HierarchyError(
        "conflict",
        "Another source tag on this page already uses this tag ID",
      );
    }
    previous = record.tagId;
    reached = sourceTagWinner(canvas, record.tagId) === record.id;
    return {
      records: [
        {
          id: record.id,
          set: {
            tagId: edit.tagId,
            ...(edit.header === undefined ? {} : { header: edit.header }),
            ...(edit.color === undefined ? {} : { color: edit.color }),
          },
          ...(edit.header === undefined ? { unset: ["header"] } : {}),
        },
      ],
    };
  };
  const live =
    (await synchronization?.rewriteLoadedPage(
      edit.pageId,
      (content) => plan(content.canvas),
      TAG_REFERENCE_REWRITE_ORIGIN,
    )) ?? false;
  if (!live) {
    const stored = await hierarchy.loadPage(edit.sectionId, edit.pageId);
    const [update] = plan(stored.canvas).records ?? [];
    await hierarchy.savePageContent(
      edit.sectionId,
      edit.pageId,
      stored.canvas.map((record) => {
        if (record.id !== update?.id || record.kind !== "source-tag") return record;
        const { header: _header, ...rest } = record;
        return { ...rest, ...update.set } as CanvasRecord;
      }),
      stored.markdown,
      stored.layers,
    );
  }
  if (previous === undefined || previous === edit.tagId || !reached) return undefined;
  const page = (await hierarchy.load()).sections
    .flatMap((section) => section.pages)
    .find((candidate) => candidate.id === edit.pageId);
  return {
    kind: "tag",
    pageId: edit.pageId,
    pageKey: page === undefined ? undefined : readPageKey(page.metadata),
    from: previous,
    to: edit.tagId,
  };
}
