import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import {
  localDateString,
  type CanvasPagePreset,
  type CanvasFlow,
  type NotebookHierarchy,
  type SourceTagColor,
} from "@squillpad/core-model";
import type { SpatialCanvasHandle } from "@squillpad/ui";
import type {
  HierarchyCommand,
  HierarchyCommandResult,
  Selection,
  TagRewriteFailures,
} from "./app-types";
import {
  containsRoute,
  navigateToPage,
  pageRoute,
  parsePageRoute,
  resolveSelection,
  selectionKey,
} from "./page-routing";
import { HierarchyRequestOrder } from "./hierarchy-request-order";
import {
  errorMessage,
  requestJson,
  withRepositoryOperationRetry,
  type RepositoryRetryNotice,
} from "./host-api";
import type { PdfPageRequest } from "./PdfPageDialog";

const API_PATH = "/api/hierarchy";

type ReceiveLiveEdits = (pageIds: readonly string[]) => Promise<Record<string, number>>;

export function useNotebookHierarchy({
  canvasRef,
  markdownEditingRef,
  clientReadOnlyRef,
  busy,
  refreshRevision,
  setError,
  setBusy,
}: {
  readonly canvasRef: RefObject<SpatialCanvasHandle | null>;
  readonly markdownEditingRef: RefObject<boolean>;
  readonly clientReadOnlyRef: RefObject<boolean>;
  readonly setError: (error: string | undefined) => void;
  readonly busy: boolean;
  readonly refreshRevision?: number | undefined;
  readonly setBusy: (busy: boolean) => void;
}) {
  const [hierarchy, setHierarchy] = useState<NotebookHierarchy>();
  const [selection, setSelectionState] = useState<Selection>({});
  const hierarchyRef = useRef<NotebookHierarchy | undefined>(undefined);
  const hierarchyRequestOrderRef = useRef(new HierarchyRequestOrder());
  /** Title to focus once the item a hierarchy command created is selected and rendered. */
  const pendingTitleFocusRef = useRef<{ readonly kind: "section" | "page"; readonly id: string }>(
    undefined,
  );
  const selectionRef = useRef(selection);

  selectionRef.current = selection;
  const setSelection = useCallback(
    (next: Selection, onSelected?: () => void) => {
      const select = () => {
        setSelectionState(next);
        onSelected?.();
      };
      if (
        selectionRef.current.pageId !== next.pageId &&
        canvasRef.current?.confirmLeaveInkRecording(select) === false
      )
        return false;
      select();
      return true;
    },
    [canvasRef],
  );
  const hasHierarchy = hierarchy !== undefined;
  const applyHierarchy = useCallback(
    (result: NotebookHierarchy) => {
      const next = { notebook: result.notebook, sections: result.sections };
      setError(undefined);
      if (JSON.stringify(hierarchyRef.current) === JSON.stringify(next)) return;
      hierarchyRef.current = next;
      setHierarchy(next);
      setSelectionState((current) => resolveSelection(next, current));
    },
    [setError],
  );

  useEffect(
    () => () => {
      hierarchyRequestOrderRef.current = new HierarchyRequestOrder();
    },
    [],
  );

  useEffect(() => {
    const pending = pendingTitleFocusRef.current;
    if (pending === undefined) return;
    pendingTitleFocusRef.current = undefined;
    const selected = pending.kind === "page" ? selection.pageId : selection.sectionId;
    if (selected !== pending.id || (pending.kind === "section" && selection.pageId !== undefined)) {
      return;
    }
    const label = pending.kind === "page" ? "Page title" : "Section title";
    const timer = window.setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      input?.focus();
      input?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [selection]);

  useEffect(() => {
    if (!hasHierarchy || busy || refreshRevision === undefined) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const ticket = hierarchyRequestOrderRef.current.beginRefresh();
        const next = await fetchHierarchy();
        if (cancelled || !hierarchyRequestOrderRef.current.acceptRefresh(ticket)) return;
        const current = hierarchyRef.current;
        if (current === undefined || JSON.stringify(current) === JSON.stringify(next)) return;
        applyHierarchy(next);
      } catch {
        // A hierarchy refresh failure must not interrupt local notebook editing.
      }
    };
    void refresh();
    return () => {
      cancelled = true;
    };
  }, [applyHierarchy, busy, hasHierarchy, refreshRevision]);

  useEffect(() => {
    const navigate = () => {
      const current = hierarchyRef.current;
      if (current === undefined) return;
      if (markdownEditingRef.current) {
        const route = pageRoute(current.notebook.projectId, selectionRef.current);
        if (route !== location.hash) history.replaceState(null, "", route);
        return;
      }
      const route = parsePageRoute(location.hash);
      if (
        route.projectId === current.notebook.projectId &&
        route.home !== true &&
        route.todo !== true &&
        !containsRoute(current, route)
      ) {
        return;
      }
      const next = resolveSelection(current, route);
      if (
        !setSelection(next, () =>
          history.replaceState(null, "", pageRoute(current.notebook.projectId, next)),
        )
      ) {
        history.replaceState(null, "", pageRoute(current.notebook.projectId, selectionRef.current));
      }
    };
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, [markdownEditingRef, setSelection]);

  useEffect(() => {
    if (hierarchy === undefined) return;
    const resolved = resolveSelection(hierarchy, selection);
    try {
      sessionStorage.setItem(selectionKey(hierarchy.notebook.projectId), JSON.stringify(resolved));
    } catch {
      // Restricted tab storage must not interrupt notebook navigation.
    }
    const route = pageRoute(hierarchy.notebook.projectId, resolved);
    if (route !== location.hash) history.replaceState(null, "", route);
  }, [hierarchy, selection]);

  const mutateHierarchy = useCallback(
    async <Result extends NotebookHierarchy>(
      request: (isCurrent: () => boolean) => Promise<Result | undefined>,
      after?: (next: Result) => void,
    ) => {
      const order = hierarchyRequestOrderRef.current;
      const isCurrent = () => order === hierarchyRequestOrderRef.current;
      const ticket = order.beginMutation();
      try {
        const next = await request(isCurrent);
        if (next === undefined || !isCurrent() || !order.acceptMutation(ticket)) return;
        applyHierarchy(next);
        after?.(next);
      } finally {
        order.endMutation();
      }
    },
    [applyHierarchy],
  );

  const command = useCallback(
    async (
      value: HierarchyCommand | (() => Promise<HierarchyCommand>),
      after?: (next: HierarchyCommandResult) => void,
    ) => {
      if (clientReadOnlyRef.current) return;
      const order = hierarchyRequestOrderRef.current;
      setBusy(true);
      try {
        await mutateHierarchy(async (isCurrent) => {
          const prepared = typeof value === "function" ? await value() : value;
          if (!isCurrent() || clientReadOnlyRef.current) return;
          return withRepositoryOperationRetry(() => {
            if (!isCurrent() || clientReadOnlyRef.current) return Promise.resolve(undefined);
            return requestJson<HierarchyCommandResult>(`${API_PATH}/commands`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(prepared),
            });
          });
        }, after);
      } catch (reason) {
        if (order === hierarchyRequestOrderRef.current) setError(errorMessage(reason));
      } finally {
        if (order === hierarchyRequestOrderRef.current) setBusy(false);
      }
    },
    [clientReadOnlyRef, mutateHierarchy, setBusy, setError],
  );

  const selectRoute = (projectId: string, next: Selection, onSelected?: () => void) =>
    setSelection(next, () => {
      history.replaceState(null, "", pageRoute(projectId, next));
      onSelected?.();
    });

  /** Selects the section or page a hierarchy command created and focuses its title. */
  const selectCreatedItem = (
    next: HierarchyCommandResult,
    kind: "section" | "page",
    focusTitle = true,
  ) => {
    const createdId = next.createdId;
    if (createdId === undefined) return;
    const section =
      kind === "section"
        ? next.sections.find((candidate) => candidate.manifest.id === createdId)
        : next.sections.find((candidate) => candidate.manifest.pageIds.includes(createdId));
    if (section === undefined) return;
    const pageId = kind === "page" ? createdId : section.pages[0]?.id;
    const nextSelection = {
      sectionId: section.manifest.id,
      ...(pageId === undefined ? {} : { pageId }),
    };
    selectRoute(next.notebook.projectId, nextSelection, () => {
      if (!focusTitle) return;
      pendingTitleFocusRef.current =
        pageId === undefined
          ? { kind: "section", id: section.manifest.id }
          : kind === "page"
            ? { kind: "page", id: pageId }
            : undefined;
    });
  };

  const selectedSection = hierarchy?.sections.find(
    (section) => section.manifest.id === selection.sectionId,
  );
  const selectedPage = selectedSection?.pages.find((page) => page.id === selection.pageId);

  const navigationBlocked = () => busy || clientReadOnlyRef.current || markdownEditingRef.current;

  const createSection = (targetIndex?: number) => {
    if (navigationBlocked()) return;
    flushSync(() => setBusy(true));
    void command(
      {
        action: "create-section",
        ...(targetIndex === undefined ? {} : { targetIndex }),
      },
      (next) => selectCreatedItem(next, "section"),
    );
  };

  const createPage = (
    targetIndex?: number,
    canvasPreset?: CanvasPagePreset,
    canvasFlow?: CanvasFlow,
  ) => {
    if (selectedSection === undefined || navigationBlocked()) return;
    flushSync(() => setBusy(true));
    void command(
      {
        action: "create-page",
        sectionId: selectedSection.manifest.id,
        ...(canvasPreset === undefined ? {} : { canvasPreset }),
        ...(canvasFlow === undefined ? {} : { canvasFlow }),
        ...(targetIndex === undefined ? {} : { targetIndex }),
      },
      (next) => selectCreatedItem(next, "page"),
    );
  };

  /**
   * Creates a page in the open section from a shared template, named after it, and opens it.
   * `{{date}}` in the template uses this viewer's local date.
   */
  const createPageFromTemplate = (templateId: string, targetIndex?: number): Promise<void> => {
    if (selectedSection === undefined || navigationBlocked()) return Promise.resolve();
    flushSync(() => setBusy(true));
    return command(
      {
        action: "create-page",
        sectionId: selectedSection.manifest.id,
        templateId,
        date: localDateString(),
        ...(targetIndex === undefined ? {} : { targetIndex }),
      },
      (next) => selectCreatedItem(next, "page"),
    );
  };

  /** Uploads a PDF as a new page in the open section and opens it; rejects with the reason. */
  const createPdfPage = async ({ file, ...layout }: PdfPageRequest): Promise<void> => {
    if (selectedSection === undefined || navigationBlocked()) {
      throw new Error("Pages cannot be created right now.");
    }
    const query = new URLSearchParams({ sectionId: selectedSection.manifest.id });
    for (const [key, value] of Object.entries(layout)) query.set(key, String(value));
    await mutateHierarchy(
      (isCurrent) =>
        withRepositoryOperationRetry(() => {
          if (!isCurrent()) return Promise.resolve(undefined);
          return requestJson<HierarchyCommandResult>(`${API_PATH}/pdf-pages?${query}`, {
            method: "POST",
            headers: { "content-type": "application/pdf" },
            body: file,
          });
        }),
      (next) => selectCreatedItem(next, "page", false),
    );
  };

  /** Creates a titled page at the end of the open section without opening it. */
  const createPageInBackground = async (title: string): Promise<string | undefined> => {
    const sectionId = selectedSection?.manifest.id;
    if (sectionId === undefined || clientReadOnlyRef.current) return undefined;
    let createdId: string | undefined;
    await command({ action: "create-page", sectionId, title }, (next) => {
      createdId = next.createdId;
    });
    return createdId;
  };

  const duplicateSection = (
    sectionId: string,
    targetIndex: number,
    receiveLiveEdits: ReceiveLiveEdits,
  ) => {
    if (navigationBlocked()) return;
    flushSync(() => setBusy(true));
    const pageIds =
      hierarchy?.sections
        .find((section) => section.manifest.id === sectionId)
        ?.pages.map((page) => page.id) ?? [];
    void command(
      async () => ({
        action: "duplicate-section",
        sourceSectionId: sectionId,
        targetIndex,
        receipts: await receiveLiveEdits(pageIds),
      }),
      (next) => selectCreatedItem(next, "section"),
    );
  };

  /** Lets a new page slot show another slot's PDF page; resolves to whether the host accepted it. */
  const duplicatePdfSheet = async (
    sectionId: string,
    pageId: string,
    slotId: string,
    newSlotId: string,
  ): Promise<boolean> => {
    let accepted = false;
    await command({ action: "duplicate-pdf-sheet", sectionId, pageId, slotId, newSlotId }, () => {
      accepted = true;
    });
    return accepted;
  };

  const duplicatePage = (
    sourceSectionId: string,
    sourcePageId: string,
    targetSectionId: string,
    targetIndex: number,
    receiveLiveEdits: ReceiveLiveEdits,
  ) => {
    if (navigationBlocked()) return;
    if (!hierarchy?.sections.some((section) => section.manifest.id === targetSectionId)) return;
    flushSync(() => setBusy(true));
    void command(
      async () => ({
        action: "duplicate-page",
        sourceSectionId,
        sourcePageId,
        targetSectionId,
        targetIndex,
        receipts: await receiveLiveEdits([sourcePageId]),
      }),
      (next) => selectCreatedItem(next, "page"),
    );
  };

  const updateSectionColor = (sectionId: string, color: string | undefined) => {
    if (navigationBlocked()) return;
    void command({
      action: "update-section-color",
      sectionId,
      ...(color === undefined ? {} : { color }),
    });
  };

  /** Assigns or clears a section icon, or a page icon when `pageId` is given. */
  const setIcon = (sectionId: string, pageId: string | undefined, icon: string | undefined) => {
    if (navigationBlocked()) return;
    void command({
      action: "set-icon",
      sectionId,
      ...(pageId === undefined ? {} : { pageId }),
      ...(icon === undefined ? {} : { icon }),
    });
  };

  /**
   * Sends a command that rejects with the host's message, such as a taken ID, so the dialog that
   * asked can show it. Resolves what a tag reference rewrite could not update, if anything.
   */
  const strictCommand = useCallback(
    async (body: HierarchyCommand): Promise<TagRewriteFailures | undefined> => {
      if (clientReadOnlyRef.current) throw new Error("This notebook is read-only");
      let failures: TagRewriteFailures | undefined;
      await mutateHierarchy(
        (isCurrent) =>
          withRepositoryOperationRetry(() => {
            if (!isCurrent()) return Promise.resolve(undefined);
            return requestJson<HierarchyCommandResult>(`${API_PATH}/commands`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            });
          }),
        (next) => {
          failures = next.tagRewriteFailures;
        },
      );
      return failures;
    },
    [clientReadOnlyRef, mutateHierarchy],
  );

  /** Assigns or clears a page ID; references to a changed page ID follow it. */
  const setPageKey = useCallback(
    (sectionId: string, pageId: string, pageKey: string | undefined) =>
      strictCommand({
        action: "set-page-key",
        sectionId,
        pageId,
        ...(pageKey === undefined ? {} : { pageKey }),
      }),
    [strictCommand],
  );

  /** Changes a source tag's ID and header on the host, which rewrites references to it. */
  const renameSourceTag = useCallback(
    (
      sectionId: string,
      pageId: string,
      elementId: string,
      tagId: string,
      header: string | undefined,
      color?: SourceTagColor,
    ) =>
      strictCommand({
        action: "rename-source-tag",
        sectionId,
        pageId,
        elementId,
        tagId,
        ...(header === undefined ? {} : { header }),
        ...(color === undefined ? {} : { color }),
      }),
    [strictCommand],
  );

  /** Archives or unarchives a section, or a page when `pageId` is given. */
  const setArchived = (sectionId: string, pageId: string | undefined, archived: boolean) => {
    if (navigationBlocked()) return;
    void command({
      action: "set-archived",
      sectionId,
      ...(pageId === undefined ? {} : { pageId }),
      archived,
    });
  };

  const reorderSection = (fromIndex: number, toIndex: number) => {
    if (hierarchy === undefined || navigationBlocked() || fromIndex === toIndex) return;
    void command({
      action: "reorder-sections",
      sectionIds: moveItem(hierarchy.notebook.sectionIds, fromIndex, toIndex),
    });
  };

  const navigateToSelectedSectionPage = (pageId: string) => {
    if (hierarchy !== undefined && selectedSection !== undefined) {
      navigateToPage(hierarchy.notebook.projectId, selectedSection.manifest.id, pageId);
    }
  };

  const reorderPage = (fromIndex: number, toIndex: number) => {
    if (selectedSection === undefined || navigationBlocked() || fromIndex === toIndex) return;
    void command({
      action: "reorder-pages",
      sectionId: selectedSection.manifest.id,
      pageIds: moveItem(selectedSection.manifest.pageIds, fromIndex, toIndex),
    });
  };

  const movePage = (sourceSectionId: string, pageId: string, targetSectionId: string) => {
    if (navigationBlocked() || sourceSectionId === targetSectionId) return;
    const sourceSection = hierarchy?.sections.find(
      (section) => section.manifest.id === sourceSectionId,
    );
    if (sourceSection?.pages.some((page) => page.id === pageId) !== true) return;
    void command({ action: "move-page", sourceSectionId, targetSectionId, pageId }, (next) => {
      const targetSection = next.sections.find(
        (section) => section.manifest.id === targetSectionId,
      );
      if (targetSection?.pages.some((page) => page.id === pageId) === true) {
        selectRoute(next.notebook.projectId, { sectionId: targetSectionId, pageId });
      }
    });
  };

  return {
    hierarchy,
    selection,
    setSelection,
    selectedSection,
    selectedPage,
    applyHierarchy,
    command,
    mutateHierarchy,
    createSection,
    createPage,
    createPageFromTemplate,
    createPageInBackground,
    createPdfPage,
    duplicateSection,
    duplicatePage,
    duplicatePdfSheet,
    updateSectionColor,
    setIcon,
    setPageKey,
    renameSourceTag,
    setArchived,
    reorderSection,
    navigateToSelectedSectionPage,
    reorderPage,
    movePage,
  };
}

export async function fetchHierarchy(onRetry?: RepositoryRetryNotice): Promise<NotebookHierarchy> {
  return withRepositoryOperationRetry(
    () => requestJson<NotebookHierarchy>(API_PATH, { method: "GET" }),
    onRetry,
  );
}

export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length)
    return [...items];
  const result = [...items];
  const [item] = result.splice(from, 1);
  if (item !== undefined) result.splice(to, 0, item);
  return result;
}
