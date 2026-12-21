import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { markdownSourceIds, type NotebookHierarchy } from "@squillpad/core-model";
import {
  PageSyncClient,
  createPageDocument,
  isPageDocumentEmpty,
  PageMutationError,
  applyPageMutation,
  observePageProjection,
  recordOperations,
  updateMarkdownSource,
  type PageSaveProgress,
  type SynchronizationStatus,
} from "@squillpad/synchronization";
import {
  parseGeometryPreview,
  type CanvasElementsChange,
  type DiagramEditTarget,
  type DiagramCanvasState,
  type GeometryPreview,
  type LaserPointer,
} from "@squillpad/ui";
import type { LivePage, PageData, SaveSnapshot, Selection } from "./app-types";
import type { PictureInPictureView } from "./PictureInPictureOverlay";
import { accessToken } from "./host-access";
import { errorMessage, requestJson, withRepositoryOperationRetry } from "./host-api";
import { LatestValuePublisher } from "./latest-value-publisher";
import { LivePageRetention, WARM_LIVE_PAGE_LIMIT } from "./live-page-retention";
import { forgetPageImageAssets } from "./page-assets";
import { mutateDiagramCanvas, openDiagramEditingReservation } from "./diagram-reservation-api";
import {
  clearNotebookPageContent,
  PageContentCache,
  setActivePageContentCache,
} from "./page-content-cache";

const LIVE_PREVIEW_INTERVAL_MS = 1_000 / 30;
/** Delay after navigation before inactive live pages are considered for release. */
const LIVE_PAGE_RELEASE_DELAY_MS = 250;

/** Where a resident page projection came from: the host, or this browser's stored copy. */
type PageSource = "host" | "offline";

interface LoadedPage {
  readonly page: PageData;
  readonly source: PageSource;
}

/** The host is unreachable and this browser has no stored copy of the page. */
class PageUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super("This page is unavailable until the host can be reached.", options);
    this.name = "PageUnavailableError";
  }
}

function withoutKeys<Value>(
  record: Readonly<Record<string, Value>>,
  keys: ReadonlySet<string>,
): Readonly<Record<string, Value>> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !keys.has(key)));
}

interface LivePageOptions {
  readonly hierarchy: NotebookHierarchy | undefined;
  readonly selection: Selection;
  readonly synchronizationGeneration: string | undefined;
  /** The profile or access role stored page copies belong to; undefined while unknown. */
  readonly cachePrincipal?: string | undefined;
  readonly persistenceRevision?: number | undefined;
  readonly pictureInPictures: readonly PictureInPictureView[];
  /** Inactive live pages kept connected; defaults to the normal active limit. */
  readonly warmLivePageLimit?: number;
  /**
   * Frees the selected page's live document and projection while this holds, if the page is
   * clean and nothing else needs it. Its view comes back when this no longer holds.
   */
  readonly suspendSelectedPage?: boolean;
  /** Called just before the selected page is suspended, while its canvas is still mounted. */
  readonly onSuspendSelectedPage?: (pageId: string) => void;
  readonly clientReadOnly: boolean;
  readonly clientReadOnlyRef: RefObject<boolean>;
  readonly clientHostingStoppedRef: RefObject<boolean>;
  readonly hostSessionRef: RefObject<boolean>;
  readonly handleRemoteHostStopped: () => void;
  readonly handleRemoteHostDisconnected: () => void;
  readonly handleRemoteHostReconnected: () => void;
  readonly setError: (error: string) => void;
}

/** Owns the live documents and persistence state for one mounted notebook. */
export function useLivePages({
  hierarchy,
  selection,
  synchronizationGeneration,
  cachePrincipal,
  persistenceRevision,
  pictureInPictures,
  warmLivePageLimit = WARM_LIVE_PAGE_LIMIT,
  suspendSelectedPage = false,
  onSuspendSelectedPage,
  clientReadOnly,
  clientReadOnlyRef,
  clientHostingStoppedRef,
  hostSessionRef,
  handleRemoteHostStopped,
  handleRemoteHostDisconnected,
  handleRemoteHostReconnected,
  setError,
}: LivePageOptions) {
  const [pages, setPages] = useState<Readonly<Record<string, PageData>>>({});
  /** Counts live page releases so a page released just as it was selected reconnects. */
  const [livePageReleases, setLivePageReleases] = useState(0);
  const [syncStatuses, setSyncStatuses] = useState<Readonly<Record<string, SynchronizationStatus>>>(
    {},
  );
  const [saveReadRevision, setSaveReadRevision] = useState(0);
  const [saveStatuses, setSaveStatuses] = useState<Readonly<Record<string, SaveSnapshot>>>({});
  /** Save stage confirmations by page ID, kept after release so the last times stay visible. */
  const [saveProgressByPage, setSaveProgressByPage] = useState<
    Readonly<Record<string, PageSaveProgress>>
  >({});
  const [savingPage, setSavingPage] = useState<{ readonly id: string }>();
  const [readyPageIds, setReadyPageIds] = useState<ReadonlySet<string>>(new Set());
  /** Selected or referenced pages that could be read neither from the host nor this browser. */
  const [unavailablePageIds, setUnavailablePageIds] = useState<ReadonlySet<string>>(new Set());
  /** Counts network recoveries so unavailable pages are requested again. */
  const [onlineRevision, setOnlineRevision] = useState(0);
  const [laserPointersByPage, setLaserPointersByPage] = useState<
    Readonly<Record<string, readonly LaserPointer[]>>
  >({});
  const [geometryPreviewsByPage, setGeometryPreviewsByPage] = useState<
    Readonly<Record<string, readonly GeometryPreview[]>>
  >({});
  const hierarchyRef = useRef<NotebookHierarchy | undefined>(undefined);
  const knownPageIdsRef = useRef<ReadonlySet<string>>(new Set());
  const selectionRef = useRef(selection);
  const pagesRef = useRef<Readonly<Record<string, PageData>>>({});
  const pageFetchesRef = useRef(new Map<string, Promise<LoadedPage>>());
  const pageSourcesRef = useRef(new Map<string, PageSource>());
  const contentCacheRef = useRef<PageContentCache | undefined>(undefined);
  const livePagesRef = useRef(new Map<string, LivePage>());
  const livePageRetentionRef = useRef(new LivePageRetention());
  /** Pages with an in-flight operation that needs their live connection, by count. */
  const livePageOperationsRef = useRef(new Map<string, number>());
  const livePageReleaseRef = useRef<Promise<void> | undefined>(undefined);
  const livePageReleaseTimerRef = useRef<number | undefined>(undefined);
  const reconsiderReleaseRef = useRef<() => void>(() => undefined);
  const pictureInPicturesRef = useRef<readonly PictureInPictureView[]>([]);
  const pageEditVersionsRef = useRef(new Map<string, number>());
  const saveStatusEpochRef = useRef(0);
  const savingPageRef = useRef(savingPage);
  const laserPageRef = useRef<string | undefined>(undefined);
  const warmLivePageLimitRef = useRef(warmLivePageLimit);
  warmLivePageLimitRef.current = warmLivePageLimit;
  const suspendSelectedPageRef = useRef(suspendSelectedPage);
  suspendSelectedPageRef.current = suspendSelectedPage;
  const onSuspendSelectedPageRef = useRef(onSuspendSelectedPage);
  onSuspendSelectedPageRef.current = onSuspendSelectedPage;
  /** The selected page while its live document and projection are suspended. */
  const [suspendedPageId, setSuspendedPageId] = useState<string>();
  const suspendedPageIdRef = useRef<string | undefined>(undefined);
  const saveStatusesRef = useRef(saveStatuses);
  saveStatusesRef.current = saveStatuses;
  const pendingMarkdownRef = useRef(new Map<string, Record<string, string>>());
  const pendingSynchronizedMarkdownRef = useRef(new Map<string, Record<string, string>>());
  const markdownPublisherRef = useRef<
    LatestValuePublisher<string, { pageId: string; elementId: string; source: string }> | undefined
  >(undefined);
  const geometryPublisherRef = useRef<LatestValuePublisher<string, GeometryPreview> | undefined>(
    undefined,
  );
  if (markdownPublisherRef.current === undefined) {
    markdownPublisherRef.current = new LatestValuePublisher(
      LIVE_PREVIEW_INTERVAL_MS,
      (_key, value) => {
        if (clientReadOnlyRef.current) return;
        const livePage = livePagesRef.current.get(value.pageId);
        if (livePage !== undefined) {
          const pending = pendingSynchronizedMarkdownRef.current.get(value.pageId);
          if (pending?.[value.elementId] === value.source) {
            const remaining = { ...pending };
            delete remaining[value.elementId];
            if (Object.keys(remaining).length === 0) {
              pendingSynchronizedMarkdownRef.current.delete(value.pageId);
            } else {
              pendingSynchronizedMarkdownRef.current.set(value.pageId, remaining);
            }
          }
          updateMarkdownSource(livePage.document, value.elementId, value.source);
          reconsiderReleaseRef.current();
        }
      },
    );
  }
  if (geometryPublisherRef.current === undefined) {
    geometryPublisherRef.current = new LatestValuePublisher(
      LIVE_PREVIEW_INTERVAL_MS,
      (pageId, preview) => {
        if (clientReadOnlyRef.current) return;
        livePagesRef.current.get(pageId)?.client.setPresenceField("geometry", preview);
      },
    );
  }

  selectionRef.current = selection;
  pictureInPicturesRef.current = pictureInPictures;

  useEffect(() => {
    if (hierarchy === undefined) return;
    const projectId = hierarchy.notebook.projectId;
    const pageIds = new Set(hierarchy.sections.flatMap((section) => section.manifest.pageIds));
    const deleted = new Set([...knownPageIdsRef.current].filter((id) => !pageIds.has(id)));
    knownPageIdsRef.current = pageIds;
    hierarchyRef.current = hierarchy;
    if (deleted.size > 0) {
      markdownPublisherRef.current?.cancelWhere((key) => deleted.has(key.split("\u0000", 1)[0]!));
      for (const pageId of deleted) {
        geometryPublisherRef.current?.cancel(pageId);
        pendingMarkdownRef.current.delete(pageId);
        pendingSynchronizedMarkdownRef.current.delete(pageId);
        pageEditVersionsRef.current.delete(pageId);
        pageFetchesRef.current.delete(pageId);
        pageSourcesRef.current.delete(pageId);
        const livePage = livePagesRef.current.get(pageId);
        livePagesRef.current.delete(pageId);
        livePageRetentionRef.current.forget(pageId);
        forgetPageImageAssets(pageId);
        if (livePage !== undefined) disposeLivePage(livePage);
      }
      if (laserPageRef.current !== undefined && deleted.has(laserPageRef.current)) {
        laserPageRef.current = undefined;
      }
      void contentCacheRef.current?.forgetPages(deleted);
      pagesRef.current = withoutKeys(pagesRef.current, deleted);
      setPages(pagesRef.current);
      setReadyPageIds((current) => new Set([...current].filter((id) => !deleted.has(id))));
      setUnavailablePageIds((current) =>
        [...current].some((id) => deleted.has(id))
          ? new Set([...current].filter((id) => !deleted.has(id)))
          : current,
      );
      setSyncStatuses((current) => withoutKeys(current, deleted));
      setSaveProgressByPage((current) => withoutKeys(current, deleted));
      setLaserPointersByPage((current) => withoutKeys(current, deleted));
      setGeometryPreviewsByPage((current) => withoutKeys(current, deleted));
      const saveKeys = new Set([...deleted].map((id) => pageStatusKey(projectId, id)));
      setSaveStatuses((current) => withoutKeys(current, saveKeys));
    }
  }, [hierarchy]);

  const projectId = hierarchy?.notebook.projectId;
  useEffect(() => {
    if (
      projectId === undefined ||
      synchronizationGeneration === undefined ||
      cachePrincipal === undefined
    )
      return;
    const cache = new PageContentCache({
      projectId,
      generation: synchronizationGeneration,
      principal: cachePrincipal,
    });
    contentCacheRef.current = cache;
    setActivePageContentCache(cache);
    // Copies from a replaced notebook, another profile or since-deleted pages are obsolete.
    void cache.retainOnly(knownPageIdsRef.current);
    return () => {
      if (contentCacheRef.current !== cache) return;
      contentCacheRef.current = undefined;
      setActivePageContentCache(undefined);
    };
  }, [cachePrincipal, projectId, synchronizationGeneration]);

  useEffect(() => {
    const recovered = () => setOnlineRevision((revision) => revision + 1);
    window.addEventListener("online", recovered);
    return () => window.removeEventListener("online", recovered);
  }, []);

  /**
   * Reads one page from the host, storing a copy for offline viewing. Without a network
   * connection the stored copy is used instead. Concurrent requests for a page share one read.
   */
  const loadPage = useCallback((sectionId: string, pageId: string): Promise<LoadedPage> => {
    const pending = pageFetchesRef.current.get(pageId);
    if (pending !== undefined) return pending;
    const cache = contentCacheRef.current;
    const request = fetchPage(sectionId, pageId).then(
      (page): LoadedPage => {
        void cache?.writePage(pageId, page);
        return { page, source: "host" };
      },
      async (reason: unknown): Promise<LoadedPage> => {
        // Fetch rejects with a TypeError only when the host cannot be reached; a refusal such as
        // a deleted page or revoked access must not be masked by an older copy.
        if (!(reason instanceof TypeError)) throw reason;
        const stored = await cache?.readPage(pageId);
        if (stored === undefined) throw new PageUnavailableError({ cause: reason });
        return { page: stored, source: "offline" };
      },
    );
    pageFetchesRef.current.set(pageId, request);
    const clear = () => {
      if (pageFetchesRef.current.get(pageId) === request) pageFetchesRef.current.delete(pageId);
    };
    void request.then(clear, clear);
    return request;
  }, []);

  /** Pages whose projection a view needs: the selected page and reference views. */
  const viewedPageIds = useCallback((): Set<string> => {
    const viewed = new Set<string>(pictureInPicturesRef.current.map((view) => view.pageId));
    const selected = selectionRef.current.pageId;
    if (selected !== undefined && selected !== suspendedPageIdRef.current) viewed.add(selected);
    return viewed;
  }, []);

  const admitPage = useCallback((pageId: string, { page, source }: LoadedPage) => {
    pagesRef.current = { ...pagesRef.current, [pageId]: page };
    pageSourcesRef.current.set(pageId, source);
    setPages(pagesRef.current);
    setUnavailablePageIds((current) => {
      if (!current.has(pageId)) return current;
      const next = new Set(current);
      next.delete(pageId);
      return next;
    });
  }, []);

  const markPageUnavailable = useCallback((pageId: string) => {
    setUnavailablePageIds((current) =>
      current.has(pageId) ? current : new Set(current).add(pageId),
    );
  }, []);

  /**
   * Drops projections no view or live page needs. Their content stays in browser storage, and
   * a page is read again when it is next opened.
   */
  const evictInactiveProjections = useCallback(() => {
    const retained = viewedPageIds();
    for (const pageId of livePagesRef.current.keys()) retained.add(pageId);
    for (const pageId of pendingMarkdownRef.current.keys()) retained.add(pageId);
    const evicted = new Set(Object.keys(pagesRef.current).filter((id) => !retained.has(id)));
    if (evicted.size === 0) return;
    for (const pageId of evicted) {
      pageSourcesRef.current.delete(pageId);
      forgetPageImageAssets(pageId);
    }
    pagesRef.current = withoutKeys(pagesRef.current, evicted);
    setPages(pagesRef.current);
    setReadyPageIds((current) =>
      [...current].some((id) => evicted.has(id))
        ? new Set([...current].filter((id) => !evicted.has(id)))
        : current,
    );
  }, [viewedPageIds]);

  // Read-only views and reference views read page content without a live connection.
  useEffect(() => {
    if (hierarchy === undefined) return;
    let cancelled = false;
    const targets = pictureInPictures.map(({ sectionId, pageId }) => ({ sectionId, pageId }));
    if (selection.sectionId !== undefined && selection.pageId !== undefined)
      targets.push({ sectionId: selection.sectionId, pageId: selection.pageId });
    for (const { sectionId, pageId } of targets) {
      if (pageId === suspendedPageIdRef.current) continue;
      if (pagesRef.current[pageId] !== undefined) {
        if (clientReadOnlyRef.current)
          setReadyPageIds((current) =>
            current.has(pageId) ? current : new Set(current).add(pageId),
          );
        continue;
      }
      // An editable selected page loads through its live connection.
      if (!clientReadOnlyRef.current && pageId === selection.pageId) continue;
      void loadPage(sectionId, pageId).then(
        (loaded) => {
          if (
            cancelled ||
            !knownPageIdsRef.current.has(pageId) ||
            pagesRef.current[pageId] !== undefined ||
            !viewedPageIds().has(pageId)
          )
            return;
          admitPage(pageId, loaded);
          if (clientReadOnlyRef.current) setReadyPageIds((current) => new Set(current).add(pageId));
        },
        (reason: unknown) => {
          if (cancelled || !knownPageIdsRef.current.has(pageId)) return;
          if (reason instanceof PageUnavailableError) markPageUnavailable(pageId);
          else setError(errorMessage(reason));
        },
      );
    }
    return () => {
      cancelled = true;
    };
  }, [
    admitPage,
    clientReadOnly,
    clientReadOnlyRef,
    hierarchy,
    loadPage,
    markPageUnavailable,
    onlineRevision,
    persistenceRevision,
    pictureInPictures,
    selection.pageId,
    selection.sectionId,
    setError,
    suspendedPageId,
    viewedPageIds,
  ]);

  useEffect(() => {
    evictInactiveProjections();
  }, [evictInactiveProjections, pictureInPictures, selection.pageId]);

  // Showing the tab again, or choosing another page, brings a suspended page back.
  useEffect(() => {
    if (suspendedPageId === undefined) return;
    if (suspendSelectedPage && selection.pageId === suspendedPageId) return;
    suspendedPageIdRef.current = undefined;
    setSuspendedPageId(undefined);
  }, [selection.pageId, suspendSelectedPage, suspendedPageId]);

  const markPageDirty = useCallback((pageId: string) => {
    const projectId = hierarchyRef.current?.notebook.projectId;
    if (projectId === undefined) return;
    const versions = pageEditVersionsRef.current;
    versions.set(pageId, (versions.get(pageId) ?? 0) + 1);
    setSaveReadRevision((revision) => revision + 1);
    const key = pageStatusKey(projectId, pageId);
    setSaveStatuses((current) => {
      const previous = current[key];
      if (previous?.dirty) return current;
      return {
        ...current,
        [key]: { status: "saved", ...previous, dirty: true },
      };
    });
  }, []);

  const flushPendingMarkdown = useCallback((pageId: string) => {
    for (const [elementId, source] of Object.entries(
      pendingSynchronizedMarkdownRef.current.get(pageId) ?? {},
    )) {
      markdownPublisherRef.current?.flush(`${pageId}\u0000${elementId}`, {
        pageId,
        elementId,
        source,
      });
    }
  }, []);

  useEffect(() => {
    if (hierarchy === undefined || synchronizationGeneration === undefined) return;
    const projectId = hierarchy.notebook.projectId;
    const sectionId = selection.sectionId;
    const pageId = selection.pageId;
    if (sectionId === undefined || pageId === undefined || livePagesRef.current.has(pageId)) return;
    if (clientReadOnlyRef.current || pageId === suspendedPageIdRef.current) return;
    let cancelled = false;
    const resident = pagesRef.current[pageId];
    // A copy read while the host was unreachable is replaced by current host content if possible.
    const loading =
      resident !== undefined && pageSourcesRef.current.get(pageId) === "host"
        ? Promise.resolve<LoadedPage>({ page: resident, source: "host" })
        : loadPage(sectionId, pageId);
    void loading
      .then((loaded) => {
        if (cancelled || !knownPageIdsRef.current.has(pageId) || livePagesRef.current.has(pageId))
          return;
        const { page } = loaded;
        if (pagesRef.current[pageId] !== page) admitPage(pageId, loaded);
        if (clientReadOnlyRef.current) return;
        // A page shown read-only becomes editable only once its live document is ready.
        setReadyPageIds((current) => {
          if (!current.has(pageId)) return current;
          const next = new Set(current);
          next.delete(pageId);
          return next;
        });
        const document = createPageDocument();
        const recordPageEdit = () => markPageDirty(pageId);
        document.on("update", recordPageEdit);
        const projection = observePageProjection(document, (content) => {
          const current = pagesRef.current[pageId];
          if (current === undefined) return;
          const pending = pendingMarkdownRef.current.get(pageId);
          const synchronized = pendingSynchronizedMarkdownRef.current.get(pageId);
          const markdown =
            pending === undefined && synchronized === undefined
              ? content.markdown
              : { ...content.markdown, ...pending, ...synchronized };
          pagesRef.current = {
            ...pagesRef.current,
            [pageId]: { manifest: current.manifest, ...content, markdown },
          };
          setPages(pagesRef.current);
        });
        const client = new PageSyncClient({
          document,
          pageId,
          projectId,
          serverUrl: synchronizationUrl(),
          synchronizationGeneration,
          ...(accessToken === undefined ? {} : { accessToken }),
        });
        const disposePresenceObserver = client.subscribePresence((presence) => {
          const pointers = presence.flatMap((entry) =>
            parseLaserPointers(entry.state.laser).map((pointer) => ({
              ...pointer,
              id: `${entry.clientId}:${pointer.id}`,
            })),
          );
          const geometryPreviews = presence
            .map((entry) => parseGeometryPreview(entry.state.geometry))
            .filter((preview): preview is GeometryPreview => preview !== undefined);
          setLaserPointersByPage((current) => ({ ...current, [pageId]: pointers }));
          setGeometryPreviewsByPage((current) => ({
            ...current,
            [pageId]: geometryPreviews,
          }));
        });
        const disposeStatusObserver = client.subscribe((status) => {
          setSyncStatuses((current) => ({ ...current, [pageId]: status }));
          if (status === "project-reloaded") window.location.reload();
          // Revoked access also removes this browser's stored copies of the notebook.
          if (status === "session-revoked")
            void clearNotebookPageContent(projectId).finally(() => window.location.reload());
          if (status === "host-stopped" || status === "host-disconnected") {
            if (!hostSessionRef.current) {
              setReadyPageIds((current) => new Set([...current, ...Object.keys(pagesRef.current)]));
            }
            if (status === "host-stopped") handleRemoteHostStopped();
            else handleRemoteHostDisconnected();
          }
          if (status === "synchronized") {
            handleRemoteHostReconnected();
            flushPendingMarkdown(pageId);
            projection.refresh();
            setReadyPageIds((current) => new Set(current).add(pageId));
          }
        });
        const disposeSaveProgressObserver = client.subscribeSaveProgress((progress) =>
          setSaveProgressByPage((current) => ({ ...current, [pageId]: progress })),
        );
        const disposeDiagramObserver = client.subscribeDiagramReservations((notice) => {
          if (notice !== undefined) setError(notice);
        });
        const livePage = {
          client,
          document,
          disposeObserver: () => {
            document.off("update", recordPageEdit);
            projection.dispose();
            disposePresenceObserver();
            disposeStatusObserver();
            disposeSaveProgressObserver();
            disposeDiagramObserver();
          },
        };
        livePagesRef.current.set(pageId, livePage);
        void client.persistence?.whenSynced.then(() => {
          if (livePagesRef.current.get(pageId) !== livePage) return;
          if (
            !isPageDocumentEmpty(document) ||
            (page.canvas.length === 0 && !page.layers && !page.pageSlots?.length)
          ) {
            projection.refresh();
            setReadyPageIds((current) => new Set(current).add(pageId));
          }
        });
      })
      .catch((reason: unknown) => {
        if (cancelled || !knownPageIdsRef.current.has(pageId)) return;
        if (reason instanceof PageUnavailableError) markPageUnavailable(pageId);
        else setError(errorMessage(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [
    admitPage,
    // Reconnecting after a host interruption opens a page selected while it was read-only.
    clientReadOnly,
    clientReadOnlyRef,
    flushPendingMarkdown,
    hostSessionRef,
    setError,
    handleRemoteHostDisconnected,
    handleRemoteHostReconnected,
    handleRemoteHostStopped,
    hierarchy,
    livePageReleases,
    loadPage,
    markPageDirty,
    markPageUnavailable,
    onlineRevision,
    selection.pageId,
    selection.sectionId,
    suspendedPageId,
    synchronizationGeneration,
  ]);

  useEffect(() => {
    let cancelled = false;
    const retryTimers = new Set<number>();
    const refresh = async (pageId: string, livePage: LivePage, attempt = 0) => {
      try {
        const projectId = hierarchyRef.current?.notebook.projectId;
        if (
          livePage.client.status !== "synchronized" ||
          projectId === undefined ||
          savingPageRef.current?.id === pageId ||
          pendingSynchronizedMarkdownRef.current.has(pageId)
        )
          return;
        const editVersion = pageEditVersionsRef.current.get(pageId);
        const saveEpoch = saveStatusEpochRef.current;
        const snapshot = await livePage.client.readPersistence();
        if (
          cancelled ||
          livePagesRef.current.get(pageId) !== livePage ||
          pageEditVersionsRef.current.get(pageId) !== editVersion ||
          saveStatusEpochRef.current !== saveEpoch
        )
          return;
        const key = pageStatusKey(projectId, pageId);
        setSaveStatuses((current) => {
          const previous = current[key];
          if (
            previous?.manualFailure ||
            (previous?.status === snapshot.status &&
              previous.dirty === snapshot.dirty &&
              previous.error === snapshot.error)
          )
            return current;
          return { ...current, [key]: snapshot };
        });
      } catch {
        if (!cancelled && livePage.client.status === "synchronized" && attempt < 2) {
          const retry = window.setTimeout(
            () => {
              retryTimers.delete(retry);
              if (livePagesRef.current.get(pageId) === livePage)
                void refresh(pageId, livePage, attempt + 1);
            },
            500 * (attempt + 1),
          );
          retryTimers.add(retry);
        }
      }
    };
    // Coalesce related dirty and materialization notifications, retaining ordered page requests.
    const timer = window.setTimeout(() => {
      for (const [pageId, livePage] of livePagesRef.current) void refresh(pageId, livePage);
    }, 50);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      for (const retry of retryTimers) window.clearTimeout(retry);
    };
  }, [persistenceRevision, saveReadRevision, savingPage, selection.pageId, syncStatuses]);

  /**
   * Whether the selected page may be suspended now: requested, connected and holding no local or
   * canonical work. A page with unsaved canonical changes, as in manual-save mode, stays live so
   * suspension never forces a save. Other pins (reference views, operations, pending Markdown and
   * unsynchronized connections) are applied separately.
   */
  const selectedPageSuspendable = useCallback(
    (pageId: string): boolean => {
      if (!suspendSelectedPageRef.current || clientReadOnlyRef.current) return false;
      const livePage = livePagesRef.current.get(pageId);
      const projectId = hierarchyRef.current?.notebook.projectId;
      if (livePage === undefined || projectId === undefined) return false;
      if (livePage.client.status !== "synchronized") return false;
      const status = saveStatusesRef.current[pageStatusKey(projectId, pageId)];
      return status !== undefined && !status.dirty && status.status === "saved";
    },
    [clientReadOnlyRef],
  );

  /** Pages whose live connection must stay open: visible, saving, or holding unconfirmed edits. */
  const pinnedLivePageIds = useCallback((): Set<string> => {
    const pinned = new Set<string>(livePageOperationsRef.current.keys());
    const selected = selectionRef.current.pageId;
    if (selected !== undefined && !selectedPageSuspendable(selected)) pinned.add(selected);
    for (const view of pictureInPicturesRef.current) pinned.add(view.pageId);
    if (savingPageRef.current !== undefined) pinned.add(savingPageRef.current.id);
    if (laserPageRef.current !== undefined) pinned.add(laserPageRef.current);
    for (const pageId of pendingMarkdownRef.current.keys()) pinned.add(pageId);
    for (const pageId of pendingSynchronizedMarkdownRef.current.keys()) pinned.add(pageId);
    // Offline or reconnecting pages keep their unsent edits in the live document until delivered.
    for (const [pageId, livePage] of livePagesRef.current) {
      if (livePage.client.status !== "synchronized") pinned.add(pageId);
    }
    return pinned;
  }, [selectedPageSuspendable]);

  const releasableLivePageIds = useCallback(() => {
    const pages = livePagesRef.current;
    const retention = livePageRetentionRef.current;
    const pinned = pinnedLivePageIds();
    const inactive = retention.releasable(pages.keys(), pinned, warmLivePageLimitRef.current);
    if (
      inactive.length === 0 &&
      [...pages.values()].some(({ client }) => client.waitingForSlotAfterRetry)
    ) {
      return retention.releasable(pages.keys(), pinned, 0);
    }
    return inactive;
  }, [pinnedLivePageIds]);

  /**
   * Closes one inactive page's connection after the host confirms receipt of every edit sent on
   * it. The page is reopened from its offline cache and the host when it is selected again.
   */
  const releaseLivePage = useCallback(
    async (pageId: string) => {
      const livePage = livePagesRef.current.get(pageId);
      if (livePage === undefined) return;
      const editVersion = pageEditVersionsRef.current.get(pageId);
      try {
        await livePage.client.readPersistence();
      } catch {
        return;
      }
      if (
        livePagesRef.current.get(pageId) !== livePage ||
        pageEditVersionsRef.current.get(pageId) !== editVersion ||
        !releasableLivePageIds().includes(pageId)
      )
        return;
      if (pageId === selectionRef.current.pageId) {
        onSuspendSelectedPageRef.current?.(pageId);
        suspendedPageIdRef.current = pageId;
        setSuspendedPageId(pageId);
      }
      livePagesRef.current.delete(pageId);
      livePageRetentionRef.current.forget(pageId);
      geometryPublisherRef.current?.cancel(pageId);
      disposeLivePage(livePage);
      forgetPageImageAssets(pageId);
      // Keep the latest content for offline viewing before dropping it from memory.
      const projection = pagesRef.current[pageId];
      if (projection !== undefined) void contentCacheRef.current?.writePage(pageId, projection);
      evictInactiveProjections();
      const released = new Set([pageId]);
      setReadyPageIds((current) =>
        current.has(pageId) ? new Set([...current].filter((id) => id !== pageId)) : current,
      );
      setSyncStatuses((current) => withoutKeys(current, released));
      setLaserPointersByPage((current) => withoutKeys(current, released));
      setGeometryPreviewsByPage((current) => withoutKeys(current, released));
      setLivePageReleases((count) => count + 1);
    },
    [evictInactiveProjections, releasableLivePageIds],
  );

  const releaseInactiveLivePages = useCallback(() => {
    if (livePageReleaseRef.current !== undefined) return;
    const release = (async () => {
      for (const pageId of releasableLivePageIds()) await releaseLivePage(pageId);
    })();
    livePageReleaseRef.current = release;
    void release.finally(() => {
      if (livePageReleaseRef.current === release) {
        livePageReleaseRef.current = undefined;
        // An unsuccessful receipt or newly unpinned page gets a bounded retry.
        if (releasableLivePageIds().length > 0) {
          livePageReleaseTimerRef.current ??= window.setTimeout(() => {
            livePageReleaseTimerRef.current = undefined;
            releaseInactiveLivePages();
          }, 2_000);
        }
      }
    });
  }, [releasableLivePageIds, releaseLivePage]);

  useEffect(() => {
    const retention = livePageRetentionRef.current;
    for (const view of pictureInPictures) retention.touch(view.pageId);
    if (selection.pageId !== undefined) retention.touch(selection.pageId);
  }, [pictureInPictures, selection.pageId]);

  const reconsiderRelease = useCallback(() => {
    if (releasableLivePageIds().length === 0) return;
    // Not reset by later navigation, so rapid page changes cannot postpone release indefinitely.
    livePageReleaseTimerRef.current ??= window.setTimeout(() => {
      livePageReleaseTimerRef.current = undefined;
      releaseInactiveLivePages();
    }, LIVE_PAGE_RELEASE_DELAY_MS);
  }, [releaseInactiveLivePages, releasableLivePageIds]);
  reconsiderReleaseRef.current = reconsiderRelease;

  useEffect(() => {
    if (Object.values(syncStatuses).includes("waiting-for-slot")) releaseInactiveLivePages();
    reconsiderRelease();
  }, [
    pictureInPictures,
    reconsiderRelease,
    releaseInactiveLivePages,
    savingPage,
    saveProgressByPage,
    saveStatuses,
    selection.pageId,
    suspendSelectedPage,
    syncStatuses,
    warmLivePageLimit,
  ]);

  useEffect(() => {
    return () => {
      window.clearTimeout(livePageReleaseTimerRef.current);
      livePageReleaseTimerRef.current = undefined;
    };
  }, [releaseInactiveLivePages]);

  useEffect(
    () => () => {
      for (const [pageId, livePage] of livePagesRef.current) {
        disposeLivePage(livePage);
        forgetPageImageAssets(pageId);
      }
      markdownPublisherRef.current?.destroy();
      geometryPublisherRef.current?.destroy();
      livePagesRef.current.clear();
      pageFetchesRef.current.clear();
      pageSourcesRef.current.clear();
      pendingMarkdownRef.current.clear();
      pendingSynchronizedMarkdownRef.current.clear();
      pageEditVersionsRef.current.clear();
      savingPageRef.current = undefined;
      saveStatusEpochRef.current += 1;
      livePageReleaseRef.current = undefined;
    },
    [],
  );

  /**
   * Applies a page edit. On a live page a described canvas change is written by record ID; the
   * complete page from `update` replaces the shared page when there is no description or the
   * document rejects it, for example after a collaborator removed an edited record.
   */
  const updatePage = useCallback(
    (pageId: string, update: (page: PageData) => PageData, change?: CanvasElementsChange) => {
      if (clientReadOnlyRef.current) return;
      const current = pagesRef.current[pageId];
      if (current === undefined) return;
      const livePage = livePagesRef.current.get(pageId);
      if (livePage === undefined) {
        pagesRef.current = { ...pagesRef.current, [pageId]: update(current) };
        setPages(pagesRef.current);
        return;
      }
      const settlePending = (synchronized: (id: string) => boolean) => {
        const pending = pendingMarkdownRef.current.get(pageId);
        if (pending === undefined) return;
        const remaining = Object.fromEntries(
          Object.entries(pending).filter(([id]) => !synchronized(id)),
        );
        if (Object.keys(remaining).length === 0) {
          pendingMarkdownRef.current.delete(pageId);
          reconsiderReleaseRef.current();
        } else pendingMarkdownRef.current.set(pageId, remaining);
      };
      if (change !== undefined) {
        const operations = recordOperations(change, (id) => current.markdown[id] ?? "");
        try {
          if (operations.length > 0)
            applyPageMutation(livePage.document, { kind: "batch", operations });
          const written = new Set(
            operations.flatMap((operation) =>
              operation.type === "remove" ? [] : Object.keys(operation.sources ?? {}),
            ),
          );
          settlePending((id) => written.has(id));
          return;
        } catch (reason) {
          if (!(reason instanceof PageMutationError)) throw reason;
        }
      }
      const next = update(current);
      const markdownIds = new Set(markdownSourceIds(next.canvas));
      settlePending((id) => markdownIds.has(id));
      applyPageMutation(livePage.document, { kind: "replace", content: next });
    },
    [clientReadOnlyRef],
  );

  const updateMarkdown = useCallback(
    (pageId: string, elementId: string, source: string, commit = false) => {
      if (clientReadOnlyRef.current) return;
      const livePage = livePagesRef.current.get(pageId);
      const current = pagesRef.current[pageId];
      if (current === undefined) return;
      if (livePage !== undefined) {
        if (current.markdown[elementId] !== source) markPageDirty(pageId);
        if (!markdownSourceIds(current.canvas).includes(elementId)) {
          pendingMarkdownRef.current.set(pageId, {
            ...pendingMarkdownRef.current.get(pageId),
            [elementId]: source,
          });
        }
        pendingSynchronizedMarkdownRef.current.set(pageId, {
          ...pendingSynchronizedMarkdownRef.current.get(pageId),
          [elementId]: source,
        });
        const key = `${pageId}\u0000${elementId}`;
        const value = { pageId, elementId, source };
        if (commit) markdownPublisherRef.current?.flush(key, value);
        else markdownPublisherRef.current?.publish(key, value);
      }
      // Flushing can synchronously publish a new projection, including other canvas edits.
      const latest = pagesRef.current[pageId];
      if (latest === undefined || latest.markdown[elementId] === source) return;
      pagesRef.current = {
        ...pagesRef.current,
        [pageId]: { ...latest, markdown: { ...latest.markdown, [elementId]: source } },
      };
      setPages(pagesRef.current);
    },
    [clientReadOnlyRef, markPageDirty],
  );

  const updateLaserPointers = useCallback(
    (pageId: string, pointers: readonly LaserPointer[]) => {
      if (clientHostingStoppedRef.current || !knownPageIdsRef.current.has(pageId)) return;
      const previousPageId = laserPageRef.current;
      if (previousPageId !== undefined && previousPageId !== pageId) {
        livePagesRef.current.get(previousPageId)?.client.setPresenceField("laser", undefined);
      }
      const client = livePagesRef.current.get(pageId)?.client;
      if (pointers.length === 0) {
        client?.setPresenceField("laser", undefined);
        laserPageRef.current = undefined;
        reconsiderReleaseRef.current();
        return;
      }
      client?.setPresenceField("laser", pointers);
      laserPageRef.current = pageId;
    },
    [clientHostingStoppedRef],
  );

  const updateGeometryPreview = useCallback(
    (pageId: string, preview: GeometryPreview | undefined) => {
      if (clientReadOnlyRef.current || !knownPageIdsRef.current.has(pageId)) return;
      if (preview === undefined) {
        geometryPublisherRef.current?.cancel(pageId);
        livePagesRef.current.get(pageId)?.client.setPresenceField("geometry", undefined);
        return;
      }
      geometryPublisherRef.current?.publish(pageId, preview);
    },
    [clientReadOnlyRef],
  );

  const saveCurrentPage = useCallback(
    async (pageId: string) => {
      if (
        !hostSessionRef.current ||
        clientReadOnlyRef.current ||
        savingPageRef.current !== undefined
      ) {
        return;
      }
      const projectId = hierarchyRef.current?.notebook.projectId;
      if (projectId === undefined) return;
      const statusKey = pageStatusKey(projectId, pageId);
      const livePage = livePagesRef.current.get(pageId);
      const operation = { id: pageId };
      savingPageRef.current = operation;
      saveStatusEpochRef.current += 1;
      setSavingPage(operation);
      try {
        if (livePage === undefined) throw new Error("The page is unavailable. Try again.");
        flushPendingMarkdown(pageId);
        const submittedVersion = pageEditVersionsRef.current.get(pageId);
        const persisted = await livePage.client.save();
        if (livePagesRef.current.get(pageId) !== livePage) return;
        const dirty =
          persisted.dirty || pageEditVersionsRef.current.get(pageId) !== submittedVersion;
        setSaveStatuses((current) => ({
          ...current,
          [statusKey]: { ...persisted, dirty },
        }));
      } catch (reason) {
        if (!knownPageIdsRef.current.has(pageId) || livePagesRef.current.get(pageId) !== livePage)
          return;
        setSaveStatuses((current) => ({
          ...current,
          [statusKey]: {
            status: "error",
            dirty: true,
            error: errorMessage(reason),
            manualFailure: true,
          },
        }));
      } finally {
        if (savingPageRef.current === operation) {
          saveStatusEpochRef.current += 1;
          savingPageRef.current = undefined;
          setSavingPage(undefined);
        }
      }
    },
    [clientReadOnlyRef, flushPendingMarkdown, hostSessionRef],
  );

  /**
   * Sends pending Markdown on each live page and returns the host revision observed after it, so a
   * duplicate includes this client's edits without saving the source pages.
   */
  const receiveLiveEdits = async (pageIds: readonly string[]) => {
    const receipts: Record<string, number> = {};
    const operations = livePageOperationsRef.current;
    await Promise.all(
      pageIds.map(async (pageId) => {
        const livePage = livePagesRef.current.get(pageId);
        if (livePage === undefined) return;
        operations.set(pageId, (operations.get(pageId) ?? 0) + 1);
        try {
          flushPendingMarkdown(pageId);
          receipts[pageId] = (await livePage.client.readPersistence()).revision;
        } finally {
          const count = (operations.get(pageId) ?? 1) - 1;
          if (count > 0) operations.set(pageId, count);
          else operations.delete(pageId);
          reconsiderReleaseRef.current();
        }
      }),
    );
    return receipts;
  };

  const openPageDiagramReservation = useCallback(
    (pageId: string, target: DiagramEditTarget, onStatus: (status: string) => void) =>
      openDiagramEditingReservation(
        target,
        () => livePagesRef.current.get(pageId)?.client,
        () => pagesRef.current[pageId]?.canvas ?? [],
        onStatus,
      ),
    [],
  );

  const mutatePageDiagrams = useCallback(
    (pageId: string, before: DiagramCanvasState, after: DiagramCanvasState) =>
      mutateDiagramCanvas(livePagesRef.current.get(pageId)?.client, before, after),
    [],
  );

  return {
    mutatePageDiagrams,
    pages,
    readyPageIds,
    unavailablePageIds,
    syncStatuses,
    saveStatuses,
    saveProgressByPage,
    savingPageId: savingPage?.id,
    saveCurrentPage,
    laserPointersByPage,
    geometryPreviewsByPage,
    updatePage,
    updateMarkdown,
    updateLaserPointers,
    updateGeometryPreview,
    receiveLiveEdits,
    openPageDiagramReservation,
  };
}

function disposeLivePage(livePage: LivePage): void {
  livePage.disposeObserver();
  livePage.client.destroy();
  livePage.document.destroy();
}

async function fetchPage(sectionId: string, pageId: string): Promise<PageData> {
  return withRepositoryOperationRetry(() =>
    requestJson<PageData>(`/api/pages/${sectionId}/${pageId}`, { method: "GET" }),
  );
}
function synchronizationUrl(): string {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}/sync`;
}
export function pageStatusKey(projectId: string, pageId: string): string {
  return `${projectId}:${pageId}`;
}
const MAX_LASER_TRACE_POINTS = 4096;
const MAX_LASER_POINTERS = 32;

export function parseLaserPointers(value: unknown): readonly LaserPointer[] {
  const values = Array.isArray(value) ? value : [value];
  if (values.length > MAX_LASER_POINTERS) return [];
  return values
    .map((candidate) => parseLaserPointer(candidate))
    .filter((pointer): pointer is LaserPointer => pointer !== undefined);
}

function parseLaserPointer(value: unknown): LaserPointer | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.active !== "boolean" ||
    typeof record.color !== "string" ||
    !/^#[0-9a-f]{6}$/iu.test(record.color) ||
    typeof record.id !== "string" ||
    record.id.length === 0 ||
    record.id.length > 100 ||
    !Array.isArray(record.points) ||
    record.points.length > MAX_LASER_TRACE_POINTS
  ) {
    return undefined;
  }
  const points = record.points.filter((point): point is { x: number; y: number } => {
    if (typeof point !== "object" || point === null) return false;
    const candidate = point as Record<string, unknown>;
    const x = candidate.x;
    const y = candidate.y;
    return (
      typeof x === "number" &&
      Number.isFinite(x) &&
      Math.abs(x) <= 10_000_000 &&
      typeof y === "number" &&
      Number.isFinite(y) &&
      Math.abs(y) <= 10_000_000
    );
  });
  if (points.length === 0 || points.length !== record.points.length) return undefined;
  return { active: record.active, color: record.color, id: record.id, points };
}
