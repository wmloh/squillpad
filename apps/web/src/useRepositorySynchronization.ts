import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  elementBounds,
  serializeCanonicalJson,
  type CanvasElement,
  type NotebookHierarchy,
} from "@squillpad/core-model";
import type { Bounds, Camera } from "@squillpad/ui";

import { accessHeaders } from "./host-access";
import type {
  RepositoryCheck,
  RepositoryCommitSummary,
  RepositoryConfirmation,
  RepositoryLineChanges,
  RepositoryPreviewPage,
  RepositorySnapshotReview as RepositorySnapshotReviewState,
  RepositorySynchronizationResult,
} from "./repository-sync-types";

export interface RepositoryStatus {
  readonly available: true;
  readonly configured: boolean;
  readonly remoteUrl?: string;
  readonly branch?: string;
}

export type CommitSummary = RepositoryCommitSummary;
export type Confirmation = RepositoryConfirmation;
export type PreviewPage = RepositoryPreviewPage;
export type SynchronizationResult = RepositorySynchronizationResult;

export interface HistoricalSnapshot {
  readonly commit: string;
  readonly hierarchy: NotebookHierarchy;
  readonly changes: RepositoryLineChanges;
  readonly pageChanges?: Readonly<Record<string, RepositoryLineChanges>>;
}

export const CURRENT_SNAPSHOT_ID = "current";
const PRUNE_PATH = "/api/repository-sync/history/prune";

export interface SnapshotOption {
  readonly id: string;
  readonly commit?: CommitSummary;
}

export interface LoadedSnapshot {
  readonly option: SnapshotOption;
  readonly hierarchy: NotebookHierarchy;
  readonly changes?: RepositoryLineChanges;
  readonly pageChanges?: Readonly<Record<string, RepositoryLineChanges>>;
}

export interface ComparisonSection {
  readonly id: string;
  readonly title: string;
  readonly pages: readonly { readonly id: string; readonly title: string }[];
}

export type PendingConfirmation =
  | {
      readonly kind: "request";
      readonly path: string;
      readonly body: Readonly<Record<string, unknown>>;
    }
  | { readonly kind: "restore"; readonly commit: string; readonly head: string };

interface RepositorySynchronizationOptions {
  readonly onProjectReload?: () => void;
}

export interface RepositorySynchronizationState {
  readonly status: RepositoryStatus | undefined;
  readonly open: boolean;
  readonly historyOpen: boolean;
  readonly url: string;
  readonly note: string;
  readonly busy: boolean;
  readonly error: string | undefined;
  /** The GitHub commit that failed current validation while the local project passed it. */
  readonly invalidRemoteCommit: string | undefined;
  /** Whether a snapshot selected in history failed current validation. */
  readonly invalidSnapshotSeen: boolean;
  readonly message: string | undefined;
  readonly review: RepositorySnapshotReviewState | undefined;
  readonly confirmation: Confirmation | undefined;
  readonly confirmationTrigger: () => HTMLElement | null;
  readonly history: readonly CommitSummary[] | undefined;
  readonly olderSnapshotId: string | undefined;
  readonly newerSnapshotId: string | undefined;
  readonly olderSnapshot: LoadedSnapshot | undefined;
  readonly newerSnapshot: LoadedSnapshot | undefined;
  readonly selectedSectionId: string | undefined;
  readonly selectedPageId: string | undefined;
  readonly olderPage: PreviewPage | undefined;
  readonly newerPage: PreviewPage | undefined;
  readonly previewMode: "older" | "newer";
  readonly compareSnapshots: boolean;
  readonly synchronizeNavigation: boolean;
  readonly dimCommonElements: boolean;
  readonly olderCamera: Camera | undefined;
  readonly newerCamera: Camera | undefined;
  readonly linkedCamera: Camera | undefined;
  readonly orderSwapFlash: boolean;
  readonly reloadRequested: boolean;
  readonly comparisonRefreshToken: number;
  readonly snapshotOptions: readonly SnapshotOption[];
  readonly olderSelection: SnapshotOption | undefined;
  readonly newerSelection: SnapshotOption | undefined;
  readonly comparisonSections: readonly ComparisonSection[];
  readonly selectedSection: ComparisonSection | undefined;
  readonly comparisonChanges: RepositoryLineChanges | undefined;
  readonly comparisonPageChanges: Readonly<Record<string, RepositoryLineChanges>> | undefined;
  readonly previewPage: PreviewPage | undefined;
  readonly previewCamerasLinked: boolean;
  readonly comparisonContentBounds: Bounds | undefined;
  readonly dimmedPreviewElementIds: ReadonlySet<string> | undefined;
  readonly comparisonCamera: Camera | undefined;
  readonly setOpen: (open: boolean) => void;
  readonly setHistoryOpen: (open: boolean) => void;
  readonly setUrl: (url: string) => void;
  readonly setNote: (note: string) => void;
  readonly setSelectedSectionId: (id: string | undefined) => void;
  readonly setSelectedPageId: (id: string | undefined) => void;
  readonly setLinkedCamera: (camera: Camera | undefined) => void;
  readonly setPreviewMode: (mode: "older" | "newer") => void;
  readonly setCompareSnapshots: (compare: boolean) => void;
  readonly setSynchronizeNavigation: (synchronize: boolean) => void;
  readonly setDimCommonElements: (dim: boolean) => void;
  readonly beginOperation: () => () => void;
  readonly run: (path: string, body: Readonly<Record<string, unknown>>) => Promise<void>;
  readonly openHistory: () => void;
  readonly forcePushInvalidRemote: () => void;
  readonly pruneInvalidSnapshots: () => void;
  readonly selectSnapshot: (side: "older" | "newer", id: string) => void;
  readonly requestRestore: (commit: CommitSummary) => Promise<void>;
  readonly confirmPending: () => void;
  readonly cancelPending: () => void;
  readonly closeSynchronization: () => void;
  readonly handleResult: (result: SynchronizationResult) => void;
  readonly handleComparisonReview: (review: RepositorySnapshotReviewState) => void;
  readonly handleOlderCameraChange: (camera: Camera) => void;
  readonly handleNewerCameraChange: (camera: Camera) => void;
  readonly syncNow: () => void;
}

export function useRepositorySynchronization(
  options: RepositorySynchronizationOptions = {},
): RepositorySynchronizationState {
  const { onProjectReload } = options;
  const [status, setStatus] = useState<RepositoryStatus>();
  const [open, setOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [note, setNote] = useState("");
  const [operationCount, setOperationCount] = useState(0);
  const [error, setError] = useState<string>();
  const [invalidRemoteCommit, setInvalidRemoteCommit] = useState<string>();
  const [invalidSnapshotSeen, setInvalidSnapshotSeen] = useState(false);
  const [message, setMessage] = useState<string>();
  const [review, setReview] = useState<RepositorySnapshotReviewState>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const confirmationTriggerRef = useRef<HTMLElement | null>(null);
  const confirmationTrigger = useCallback(() => confirmationTriggerRef.current, []);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation>();
  const [history, setHistory] = useState<readonly CommitSummary[]>();
  const [olderSnapshotId, setOlderSnapshotId] = useState<string>();
  const [newerSnapshotId, setNewerSnapshotId] = useState<string>();
  const [olderSnapshot, setOlderSnapshot] = useState<LoadedSnapshot>();
  const [newerSnapshot, setNewerSnapshot] = useState<LoadedSnapshot>();
  const [selectedSectionId, setSelectedSectionId] = useState<string>();
  const [selectedPageId, setSelectedPageId] = useState<string>();
  const [olderPage, setOlderPage] = useState<PreviewPage>();
  const [newerPage, setNewerPage] = useState<PreviewPage>();
  const [previewMode, setPreviewMode] = useState<"older" | "newer">("older");
  const [compareSnapshots, setCompareSnapshots] = useState(true);
  const [synchronizeNavigation, setSynchronizeNavigation] = useState(true);
  const [dimCommonElements, setDimCommonElements] = useState(false);
  const [olderCamera, setOlderCamera] = useState<Camera>();
  const [newerCamera, setNewerCamera] = useState<Camera>();
  const [linkedCamera, setLinkedCamera] = useState<Camera>();
  const [orderSwapFlash, setOrderSwapFlash] = useState(false);
  const [comparisonRefreshToken, setComparisonRefreshToken] = useState(0);
  const [reloadRequested, setReloadRequested] = useState(false);
  const orderSwapTimer = useRef<number | undefined>(undefined);
  const busy = operationCount > 0;

  const beginOperation = useCallback(() => {
    let released = false;
    setOperationCount((count) => count + 1);
    return () => {
      if (released) return;
      released = true;
      setOperationCount((count) => Math.max(0, count - 1));
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchJson<RepositoryStatus>("/api/repository-sync/status", { method: "GET" })
      .then(async (next) => {
        if (cancelled) return;
        setStatus(next);
        setUrl(next.remoteUrl ?? "");
        if (!next.configured) return;
        const release = beginOperation();
        try {
          const check = await fetchJson<RepositoryCheck>("/api/repository-sync/check", {
            method: "GET",
          });
          if (cancelled) return;
          setMessage(check.message);
          if (check.review !== undefined) setReview(check.review);
          if (check.remoteUpdateAvailable) setOpen(true);
        } finally {
          release();
        }
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(errorMessage(reason));
        setInvalidRemoteCommit(invalidRemoteCommitOf(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [beginOperation]);

  const snapshotOptions = useMemo<readonly SnapshotOption[]>(
    () => [
      { id: CURRENT_SNAPSHOT_ID },
      ...(history ?? []).map((commit) => ({ id: commit.commit, commit })),
    ],
    [history],
  );
  const olderSelection = useMemo(
    () => snapshotOptions.find((option) => option.id === olderSnapshotId),
    [olderSnapshotId, snapshotOptions],
  );
  const newerSelection = useMemo(
    () => snapshotOptions.find((option) => option.id === newerSnapshotId),
    [newerSnapshotId, snapshotOptions],
  );

  const selectSnapshot = useCallback(
    (side: "older" | "newer", id: string) => {
      const requestedOlderId = side === "older" ? id : (olderSnapshotId ?? id);
      const requestedNewerId = side === "newer" ? id : (newerSnapshotId ?? id);
      const normalized = normalizeSnapshotPair(requestedOlderId, requestedNewerId, history ?? []);
      setOlderSnapshotId(normalized.olderId);
      setNewerSnapshotId(normalized.newerId);
      if (normalized.swapped) {
        setOrderSwapFlash(false);
        if (orderSwapTimer.current !== undefined) window.clearTimeout(orderSwapTimer.current);
        orderSwapTimer.current = window.setTimeout(() => {
          setOrderSwapFlash(true);
          orderSwapTimer.current = window.setTimeout(() => setOrderSwapFlash(false), 850);
        }, 0);
      }
    },
    [history, newerSnapshotId, olderSnapshotId],
  );

  useEffect(
    () => () => {
      if (orderSwapTimer.current !== undefined) window.clearTimeout(orderSwapTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (olderSelection === undefined || newerSelection === undefined) {
      setOlderSnapshot(undefined);
      setNewerSnapshot(undefined);
      return;
    }
    let cancelled = false;
    setOlderSnapshot(undefined);
    setNewerSnapshot(undefined);
    setOlderPage(undefined);
    setNewerPage(undefined);
    setOlderCamera(undefined);
    setNewerCamera(undefined);
    setLinkedCamera(undefined);
    const release = beginOperation();
    const compareTo =
      olderSelection.commit !== undefined && newerSelection.commit !== undefined
        ? olderSelection.commit.commit
        : undefined;
    void Promise.all([loadSnapshot(olderSelection), loadSnapshot(newerSelection, compareTo)])
      .then(([older, newer]) => {
        if (cancelled) return;
        setOlderSnapshot(older);
        setNewerSnapshot(newer);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(errorMessage(reason));
        if (isInvalidSnapshotError(reason)) setInvalidSnapshotSeen(true);
      })
      .finally(release);
    return () => {
      cancelled = true;
    };
  }, [beginOperation, newerSelection, olderSelection]);

  const comparisonSections = useMemo(
    () => unionComparisonSections(olderSnapshot?.hierarchy, newerSnapshot?.hierarchy),
    [newerSnapshot?.hierarchy, olderSnapshot?.hierarchy],
  );
  const selectedSection = comparisonSections.find((section) => section.id === selectedSectionId);
  // The newer side carries changes measured against the older commit; when the newer side is the
  // live project, the older commit carries changes measured against the working tree.
  const comparisonSource =
    newerSnapshot?.changes !== undefined
      ? newerSnapshot
      : newerSelection?.id === CURRENT_SNAPSHOT_ID
        ? olderSnapshot
        : undefined;
  const comparisonChanges = comparisonSource?.changes;
  const comparisonPageChanges = comparisonSource?.pageChanges;
  const previewPage = previewMode === "older" ? olderPage : newerPage;
  const previewCamerasLinked =
    compareSnapshots && synchronizeNavigation && olderPage !== undefined && newerPage !== undefined;
  const comparisonContentBounds = useMemo(
    () =>
      compareSnapshots && olderPage !== undefined && newerPage !== undefined
        ? combinedPreviewBounds([...olderPage.canvas, ...newerPage.canvas])
        : undefined,
    [compareSnapshots, newerPage, olderPage],
  );
  const unchangedPreviewElementIds = useMemo(
    () =>
      compareSnapshots && olderPage !== undefined && newerPage !== undefined
        ? findUnchangedPreviewElementIds(newerPage, olderPage)
        : undefined,
    [compareSnapshots, newerPage, olderPage],
  );
  const dimmedPreviewElementIds = dimCommonElements ? unchangedPreviewElementIds : undefined;
  const comparisonCamera = linkedCamera ?? olderCamera ?? newerCamera;

  useEffect(() => {
    if (comparisonSections.length === 0) {
      setSelectedSectionId(undefined);
      setSelectedPageId(undefined);
      return;
    }
    const section = comparisonSections.find((candidate) => candidate.id === selectedSectionId);
    const resolvedSection = section ?? comparisonSections[0];
    const page = resolvedSection?.pages.find((candidate) => candidate.id === selectedPageId);
    setSelectedSectionId(resolvedSection?.id);
    setSelectedPageId(page?.id ?? resolvedSection?.pages[0]?.id);
  }, [comparisonSections, selectedPageId, selectedSectionId]);

  useEffect(() => {
    if (
      olderSnapshot === undefined ||
      newerSnapshot === undefined ||
      selectedSectionId === undefined ||
      selectedPageId === undefined
    ) {
      setOlderPage(undefined);
      setNewerPage(undefined);
      return;
    }
    let cancelled = false;
    setOlderPage(undefined);
    setNewerPage(undefined);
    setOlderCamera(undefined);
    setNewerCamera(undefined);
    setLinkedCamera(undefined);
    const release = beginOperation();
    void Promise.all([
      loadPreviewPage(olderSnapshot, selectedSectionId, selectedPageId),
      loadPreviewPage(newerSnapshot, selectedSectionId, selectedPageId),
    ])
      .then(([older, newer]) => {
        if (cancelled) return;
        setOlderPage(older);
        setNewerPage(newer);
        if (older === undefined) setPreviewMode("newer");
        if (newer === undefined) setPreviewMode("older");
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(errorMessage(reason));
        if (isInvalidSnapshotError(reason)) setInvalidSnapshotSeen(true);
      })
      .finally(release);
    return () => {
      cancelled = true;
    };
  }, [beginOperation, newerSnapshot, olderSnapshot, selectedPageId, selectedSectionId]);

  const handleOlderCameraChange = useCallback(
    (next: Camera) => {
      setOlderCamera(next);
      if (previewCamerasLinked) {
        setNewerCamera(next);
        setLinkedCamera(next);
      }
    },
    [previewCamerasLinked],
  );
  const handleNewerCameraChange = useCallback(
    (next: Camera) => {
      setNewerCamera(next);
      if (previewCamerasLinked) {
        setOlderCamera(next);
        setLinkedCamera(next);
      }
    },
    [previewCamerasLinked],
  );

  const handleResult = useCallback((result: SynchronizationResult) => {
    setMessage(result.message);
    if (result.outcome !== "confirmation-required") {
      setConfirmation(undefined);
      setPendingConfirmation(undefined);
    }
    if (result.conflict !== undefined) {
      setReview({ kind: "conflict", ...result.conflict });
    } else if (result.review !== undefined) {
      setReview(result.review);
    } else if (result.outcome !== "confirmation-required") {
      setReview(undefined);
    }
    if (result.projectReloaded) setReloadRequested(true);
    else setComparisonRefreshToken((value) => value + 1);
  }, []);

  const handleComparisonReview = useCallback((next: RepositorySnapshotReviewState) => {
    setReview(next);
    setOpen(true);
  }, []);

  useEffect(() => {
    if (!reloadRequested || busy) return;
    if (onProjectReload === undefined) window.location.reload();
    else onProjectReload();
  }, [busy, onProjectReload, reloadRequested]);

  const run = useCallback(
    async (path: string, body: Readonly<Record<string, unknown>>) => {
      const trigger = document.activeElement;
      const release = beginOperation();
      setError(undefined);
      try {
        const result = await fetchJson<SynchronizationResult>(path, {
          method: "POST",
          body: JSON.stringify(body),
        });
        if (result.outcome === "confirmation-required" && result.confirmation !== undefined) {
          confirmationTriggerRef.current = trigger instanceof HTMLElement ? trigger : null;
          setConfirmation(result.confirmation);
          setPendingConfirmation({ kind: "request", path, body });
          setMessage(undefined);
        } else handleResult(result);
        if (result.outcome !== "confirmation-required") {
          setInvalidRemoteCommit(undefined);
          if (path === PRUNE_PATH) setInvalidSnapshotSeen(false);
        }
        if (path.endsWith("/configure")) {
          const nextStatus = await fetchJson<RepositoryStatus>("/api/repository-sync/status", {
            method: "GET",
          });
          setStatus(nextStatus);
          setUrl(nextStatus.remoteUrl ?? url);
        }
      } catch (reason) {
        setError(errorMessage(reason));
        // A failed force push keeps its button available; other failures report their own state.
        if (!path.endsWith("/force-push")) setInvalidRemoteCommit(invalidRemoteCommitOf(reason));
      } finally {
        release();
      }
    },
    [beginOperation, handleResult, url],
  );

  const pruneInvalidSnapshots = useCallback(() => {
    if (busy || reloadRequested) return;
    void run(PRUNE_PATH, {});
  }, [busy, reloadRequested, run]);

  const forcePushInvalidRemote = useCallback(() => {
    if (busy || reloadRequested || invalidRemoteCommit === undefined) return;
    void run("/api/repository-sync/force-push", { remoteCommit: invalidRemoteCommit });
  }, [busy, invalidRemoteCommit, reloadRequested, run]);

  const loadHistory = useCallback(async () => {
    const release = beginOperation();
    setError(undefined);
    setHistory(undefined);
    setOlderSnapshotId(undefined);
    setNewerSnapshotId(undefined);
    setOlderSnapshot(undefined);
    setNewerSnapshot(undefined);
    setOlderPage(undefined);
    setNewerPage(undefined);
    setOlderCamera(undefined);
    setNewerCamera(undefined);
    setLinkedCamera(undefined);
    setOrderSwapFlash(false);
    try {
      const response = await fetchJson<{ readonly commits: readonly CommitSummary[] }>(
        "/api/repository-sync/history",
        { method: "GET" },
      );
      setHistory(response.commits);
      // Without a previous snapshot there is nothing to compare, so load no snapshots at all.
      const latest = response.commits[0]?.commit;
      if (latest !== undefined) {
        setOlderSnapshotId(latest);
        setNewerSnapshotId(CURRENT_SNAPSHOT_ID);
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      release();
    }
  }, [beginOperation]);

  const openHistory = useCallback(() => {
    if (busy || review !== undefined || reloadRequested) return;
    setHistoryOpen(true);
    setCompareSnapshots(true);
    setSynchronizeNavigation(true);
    setDimCommonElements(false);
    void loadHistory();
  }, [busy, loadHistory, reloadRequested, review]);

  const requestRestore = useCallback(
    async (commit: CommitSummary) => {
      const trigger = document.activeElement;
      const head = history?.[0]?.commit;
      if (head === undefined) return;
      const release = beginOperation();
      setError(undefined);
      try {
        const result = await fetchJson<SynchronizationResult>(
          "/api/repository-sync/history/restore",
          {
            method: "POST",
            body: JSON.stringify({
              commit: commit.commit,
              head,
            }),
          },
        );
        if (result.outcome === "confirmation-required" && result.confirmation !== undefined) {
          confirmationTriggerRef.current = trigger instanceof HTMLElement ? trigger : null;
          setConfirmation(result.confirmation);
          setPendingConfirmation({ kind: "restore", commit: commit.commit, head });
          setMessage(undefined);
        } else handleResult(result);
      } catch (reason) {
        setError(errorMessage(reason));
      } finally {
        release();
      }
    },
    [beginOperation, handleResult, history],
  );

  const cancelPending = useCallback(() => {
    setConfirmation(undefined);
    setPendingConfirmation(undefined);
  }, []);

  const confirmPending = useCallback(() => {
    if (busy || confirmation === undefined || pendingConfirmation === undefined) return;
    cancelPending();
    if (pendingConfirmation.kind === "request") {
      if (pendingConfirmation.path === PRUNE_PATH) setHistoryOpen(false);
      void run(pendingConfirmation.path, {
        ...pendingConfirmation.body,
        confirmation: confirmation.phrase,
      });
    } else {
      setHistoryOpen(false);
      void run("/api/repository-sync/history/restore", {
        commit: pendingConfirmation.commit,
        head: pendingConfirmation.head,
        confirmation: confirmation.phrase,
      });
    }
  }, [busy, cancelPending, confirmation, pendingConfirmation, run]);

  const closeSynchronization = useCallback(() => {
    if (busy || reloadRequested) return;
    setOpen(false);
    setHistoryOpen(false);
  }, [busy, reloadRequested]);

  const syncNow = useCallback(() => {
    if (busy || review !== undefined || reloadRequested) return;
    setOpen(true);
    if (status?.configured === true) void run("/api/repository-sync/run", { note });
  }, [busy, note, reloadRequested, review, run, status]);

  return {
    status,
    open,
    historyOpen,
    url,
    note,
    busy,
    error,
    invalidRemoteCommit,
    invalidSnapshotSeen,
    message,
    review,
    confirmation,
    confirmationTrigger,
    history,
    olderSnapshotId,
    newerSnapshotId,
    olderSnapshot,
    newerSnapshot,
    selectedSectionId,
    selectedPageId,
    olderPage,
    newerPage,
    previewMode,
    compareSnapshots,
    synchronizeNavigation,
    dimCommonElements,
    olderCamera,
    newerCamera,
    linkedCamera,
    orderSwapFlash,
    reloadRequested,
    comparisonRefreshToken,
    snapshotOptions,
    olderSelection,
    newerSelection,
    comparisonSections,
    selectedSection,
    comparisonChanges,
    comparisonPageChanges,
    previewPage,
    previewCamerasLinked,
    comparisonContentBounds,
    dimmedPreviewElementIds,
    comparisonCamera,
    setOpen,
    setHistoryOpen,
    setUrl,
    setNote,
    setSelectedSectionId,
    setSelectedPageId,
    setLinkedCamera,
    setPreviewMode,
    setCompareSnapshots,
    setSynchronizeNavigation,
    setDimCommonElements,
    beginOperation,
    run,
    openHistory,
    forcePushInvalidRemote,
    pruneInvalidSnapshots,
    selectSnapshot,
    requestRestore,
    confirmPending,
    cancelPending,
    closeSynchronization,
    handleResult,
    handleComparisonReview,
    handleOlderCameraChange,
    handleNewerCameraChange,
    syncNow,
  };
}

async function loadSnapshot(option: SnapshotOption, compareTo?: string): Promise<LoadedSnapshot> {
  if (option.commit === undefined) {
    return {
      option,
      hierarchy: await fetchJson<NotebookHierarchy>("/api/hierarchy", { method: "GET" }),
    };
  }
  const snapshot = await fetchJson<HistoricalSnapshot>("/api/repository-sync/history/snapshot", {
    method: "POST",
    body: JSON.stringify({
      commit: option.commit.commit,
      ...(compareTo === undefined ? {} : { compareTo }),
    }),
  });
  return {
    option,
    hierarchy: snapshot.hierarchy,
    changes: snapshot.changes,
    ...(snapshot.pageChanges === undefined ? {} : { pageChanges: snapshot.pageChanges }),
  };
}

async function loadPreviewPage(
  snapshot: LoadedSnapshot,
  sectionId: string,
  pageId: string,
): Promise<PreviewPage | undefined> {
  if (!hasPage(snapshot.hierarchy, sectionId, pageId)) return undefined;
  if (snapshot.option.commit === undefined) {
    return fetchJson<PreviewPage>(`/api/pages/${sectionId}/${pageId}`, { method: "GET" });
  }
  return fetchJson<PreviewPage>("/api/repository-sync/history/page", {
    method: "POST",
    body: JSON.stringify({ commit: snapshot.option.commit.commit, sectionId, pageId }),
  });
}

function normalizeSnapshotPair(
  olderId: string,
  newerId: string,
  history: readonly CommitSummary[],
): { readonly olderId: string; readonly newerId: string; readonly swapped: boolean } {
  if (snapshotOrder(olderId, history) >= snapshotOrder(newerId, history)) {
    return { olderId, newerId, swapped: false };
  }
  return { olderId: newerId, newerId: olderId, swapped: true };
}

function snapshotOrder(id: string, history: readonly CommitSummary[]): number {
  if (id === CURRENT_SNAPSHOT_ID) return -1;
  const index = history.findIndex((commit) => commit.commit === id);
  return index === -1 ? Number.POSITIVE_INFINITY : index;
}

function unionComparisonSections(
  older: NotebookHierarchy | undefined,
  newer: NotebookHierarchy | undefined,
): readonly ComparisonSection[] {
  const sections = new Map<
    string,
    { readonly id: string; title: string; pages: Map<string, string> }
  >();
  for (const hierarchy of [older, newer]) {
    if (hierarchy === undefined) continue;
    for (const section of hierarchy.sections) {
      const existing = sections.get(section.manifest.id);
      if (existing === undefined) {
        sections.set(section.manifest.id, {
          id: section.manifest.id,
          title: section.manifest.title,
          pages: new Map(section.pages.map((page) => [page.id, page.title])),
        });
      } else {
        existing.title = section.manifest.title;
        for (const page of section.pages) existing.pages.set(page.id, page.title);
      }
    }
  }
  return [...sections.values()].map((section) => ({
    id: section.id,
    title: section.title,
    pages: [...section.pages].map(([id, title]) => ({ id, title })),
  }));
}

function hasPage(hierarchy: NotebookHierarchy, sectionId: string, pageId: string): boolean {
  return hierarchy.sections.some(
    (section) => section.manifest.id === sectionId && section.manifest.pageIds.includes(pageId),
  );
}

function combinedPreviewBounds(elements: readonly CanvasElement[]): Bounds | undefined {
  if (elements.length === 0) return undefined;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const element of elements) {
    const bounds = elementBounds(element);
    minX = Math.min(minX, bounds.x);
    minY = Math.min(minY, bounds.y);
    maxX = Math.max(maxX, bounds.x + bounds.width);
    maxY = Math.max(maxY, bounds.y + bounds.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function findUnchangedPreviewElementIds(
  newerPage: PreviewPage,
  olderPage: PreviewPage,
): ReadonlySet<string> {
  const olderSignatures = new Set(
    olderPage.canvas.map((element) => previewElementSignature(element, olderPage.markdown)),
  );
  return new Set(
    newerPage.canvas
      .filter((element) =>
        olderSignatures.has(previewElementSignature(element, newerPage.markdown)),
      )
      .map((element) => element.id),
  );
}

function previewElementSignature(
  element: CanvasElement,
  markdownSources: Readonly<Record<string, string>>,
): string {
  return serializeCanonicalJson({
    element,
    markdownSource: element.kind === "markdown" ? (markdownSources[element.id] ?? "") : null,
  });
}

/** A failed snapshot request, carrying the GitHub commit when only its format is invalid. */
class RepositoryRequestError extends Error {
  readonly invalidRemoteCommit: string | undefined;
  readonly invalidSnapshot: boolean;

  constructor(message: string, invalidRemoteCommit: string | undefined, invalidSnapshot: boolean) {
    super(message);
    this.invalidRemoteCommit = invalidRemoteCommit;
    this.invalidSnapshot = invalidSnapshot;
  }
}

async function fetchJson<T>(path: string, init: RequestInit): Promise<T> {
  const headers = new Headers(accessHeaders());
  if (init.body !== undefined) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...init, headers, cache: "no-store" });
  const body = (await response.json().catch(() => ({}))) as {
    readonly error?: unknown;
    readonly remoteSnapshotInvalid?: { readonly remoteCommit?: unknown };
    readonly invalidSnapshot?: unknown;
  } & T;
  if (!response.ok) {
    const remoteCommit = body.remoteSnapshotInvalid?.remoteCommit;
    throw new RepositoryRequestError(
      typeof body.error === "string" ? body.error : `Request failed (${response.status})`,
      typeof remoteCommit === "string" ? remoteCommit : undefined,
      body.invalidSnapshot !== undefined,
    );
  }
  return body;
}

function isInvalidSnapshotError(reason: unknown): boolean {
  return reason instanceof RepositoryRequestError && reason.invalidSnapshot;
}

function invalidRemoteCommitOf(reason: unknown): string | undefined {
  return reason instanceof RepositoryRequestError ? reason.invalidRemoteCommit : undefined;
}

export function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
