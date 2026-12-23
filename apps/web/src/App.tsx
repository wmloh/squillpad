import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  layerIdOf,
  createPageLinkIndex,
  localDateString,
  substituteTemplateMarkdown,
  isProjectSettingsExport,
  markdownSourceIds,
  readLanHostingEnabled,
  readPageKey,
  readPasswordsRequired,
  serializeCanonicalJson,
  type NotebookHierarchy,
  type PageLinkTarget,
  type ProjectSettingsExport,
  type TrashedPageLinkTarget,
  type TrashItem,
} from "@squillpad/core-model";
import {
  hasUnacknowledgedEdits,
  type SynchronizationStatus,
  type ProjectEventDomain,
} from "@squillpad/synchronization";
import {
  CanvasSession,
  KanbanBoardContext,
  KeyboardShortcutsContext,
  MOTION_LAYOUT_MS,
  MarkdownTemplateContext,
  CanvasTagContext,
  PageLinkContext,
  TagReferenceContext,
  TagRegistryContext,
  closeAnimatedMenuOnEscape,
  dismissAnimatedMenuFromInteraction,
  downloadExport,
  searchMarkdown,
  type CanvasExportRegionMode,
  type CanvasOperationFailure,
  type CanvasTemplateServices,
  type MarkdownTemplateServices,
  type TagReferenceServices,
  type PictureInPictureCapture,
  type CanvasView,
  type SpatialCanvasHandle,
} from "@squillpad/ui";

import { accessHeaders } from "./host-access";
import { useMotionSettle } from "./useMotionSettle";
import { ConnectionScreen } from "./ConnectionScreen";
import { PageWorkspace } from "./PageWorkspace";
import {
  errorMessage,
  isRepositoryOperationRetryExhausted,
  requestJson,
  withRepositoryOperationRetry,
} from "./host-api";
import { fetchImageAsset, uploadImageAsset, restoreImageAssets } from "./page-assets";
import { clearNotebookPageContent } from "./page-content-cache";
import { pageStatusKey, useLivePages } from "./useLivePages";
import { WARM_LIVE_PAGE_LIMIT } from "./live-page-retention";
import { useBrowserActivity } from "./useBrowserActivity";
import { useProjectEvents } from "./useProjectEvents";
import { useCanvasStamps } from "./useCanvasStamps";
import { fetchHierarchy, useNotebookHierarchy } from "./useNotebookHierarchy";
import { usePageShortcuts } from "./usePageShortcuts";
import { PageLinkDialog, usePageLinkServices, type PageLinkPrompt } from "./PageLinks";
import { PageKeyDialog } from "./PageKeyDialog";
import { useTagRegistry } from "./useTagRegistry";
import { useCanvasTagServices } from "./CanvasTags";
import { TemplateDialog, type TemplateRequest } from "./TemplateDialog";
import { KeyboardShortcutsDialog } from "./KeyboardShortcutsDialog";
import { useAppShortcuts, type AppShortcutHandlers } from "./useAppShortcuts";
import { isPageHidden, listedPages } from "./hierarchy-visibility";
import { loadTemplate, loadTemplateAsset } from "./template-api";
import { navigateToHome, navigateToPage, navigateToTodo } from "./page-routing";
import { NotebookHome } from "./NotebookHome";
import { useHomeTodo } from "./HomeTodoSummary";
import { TodoReminders } from "./TodoReminders";
import { TodoWorkspace } from "./TodoWorkspace";
import { useNotebookDashboard } from "./useNotebookDashboard";
import { useHomeBoardPins } from "./useHomeBoardPins";
import { useProfilePreferences } from "./useProfilePreferences";
import { saveApplicationPreferences } from "./application-preferences";
import { useProjectPreferences } from "./project-preferences";
import { ConfirmationDialog } from "./ConfirmationDialog";
import { BoundedPageDialog } from "./BoundedPageDialog";
import { PdfPageDialog } from "./PdfPageDialog";
import { useKanbanCardTemplates } from "./CardTemplates";
import { MarkdownTemplatesDialog } from "./MarkdownTemplatesDialog";
import type { HealthRevealTarget } from "./NotebookHealth";
import type { RepositorySynchronizationHandle } from "./RepositorySynchronization";
import { AppChrome, PowerIcon, type OperationFailureNotice } from "./AppChrome";
import { AppNavigation } from "./AppNavigation";
import type { PictureInPictureView } from "./PictureInPictureOverlay";
import type {
  AuthenticationStatusResponse,
  CanvasFullscreenPhase,
  HierarchyCommand,
  SaveStatus,
  SynchronizationStatusResponse,
  TagRewriteFailures,
  TodoFocusRequest,
  TodoWorkspaceStatus,
} from "./app-types";

const PROJECT_SETTINGS_IMPORT_MAX_BYTES = 256 * 1024;
const EMPTY_KEYS: ReadonlySet<string> = new Set();
let nextPictureInPictureId = 0;

type PendingDeletion =
  | {
      readonly kind: "section";
      readonly sectionId: string;
      readonly title: string;
      readonly pageCount: number;
    }
  | {
      readonly kind: "page";
      readonly sectionId: string;
      readonly pageId: string;
      readonly title: string;
    };

/** A permanent recycle bin deletion awaiting confirmation; only the host can request one. */
type PendingPurge =
  | { readonly kind: "item"; readonly item: TrashItem }
  | { readonly kind: "empty"; readonly count: number };

export type { ProjectPresenceMember } from "./app-types";

export function requiresProfileAuthentication(
  status: AuthenticationStatusResponse | undefined,
): boolean {
  return (
    status !== undefined &&
    (!status.authenticated || (status.hostAuthorized && status.username === undefined))
  );
}

export function isHostSession(
  status: AuthenticationStatusResponse | undefined,
  hostname = typeof window === "undefined" ? undefined : window.location.hostname,
): boolean {
  return isLoopbackHostname(hostname) && (status === undefined || status.hostAuthorized);
}

export function isClientReadOnly({
  hostDisconnected,
  hostStopped,
}: {
  readonly hostDisconnected: boolean;
  readonly hostStopped: boolean;
}): boolean {
  return hostStopped || hostDisconnected;
}

function isLoopbackHostname(hostname: string | undefined): boolean {
  return (
    hostname === undefined ||
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

/** The canvas frame animates fullscreen changes; read it lazily because SpatialCanvas owns it. */
function canvasFrameRef(app: RefObject<HTMLElement | null>): RefObject<Element | null> {
  return {
    get current() {
      return app.current?.querySelector(".page-workspace .spatial-canvas-frame") ?? null;
    },
  } as RefObject<Element | null>;
}

/** A pointer held on the page canvas (ink, pan, selection or resize) blocks layout changes. */
function canvasGestureActive(app: HTMLElement | null): boolean {
  return app?.querySelector(".page-workspace .spatial-canvas[data-canvas-gesture]") != null;
}
// Matches the narrow breakpoint in responsive.css, where navigation becomes an overlay.
const NAVIGATION_OVERLAY_QUERY = "(max-width: 900px)";

function matchesNavigationOverlay(): boolean {
  return typeof window.matchMedia === "function"
    ? window.matchMedia(NAVIGATION_OVERLAY_QUERY).matches
    : false;
}

/** Tracks whether navigation is shown as an overlay; phones and narrow tablets start on the canvas. */
function useNavigationOverlay(): boolean {
  const [overlay, setOverlay] = useState(matchesNavigationOverlay);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(NAVIGATION_OVERLAY_QUERY);
    const update = () => setOverlay(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return overlay;
}

export { HostStoppedNotification, ProjectPresenceAvatars } from "./AppChrome";
export { HelpGuides } from "./AppSettings";
export { moveItem } from "./useNotebookHierarchy";
export { parseLaserPointers } from "./useLivePages";
export { parsePageRoute, resolveSelection } from "./page-routing";

export function App() {
  const canvasSessionRef = useRef(new CanvasSession());
  const canvasRef = useRef<SpatialCanvasHandle>(null);
  const notebookAppRef = useRef<HTMLElement>(null);
  const markdownSearchInputRef = useRef<HTMLInputElement>(null);
  const navigationToggleRef = useRef<HTMLButtonElement>(null);
  const fileMenuRef = useRef<HTMLDetailsElement>(null);
  const sectionSettingsRef = useRef<HTMLDetailsElement>(null);
  const recycleBinRef = useRef<HTMLDetailsElement>(null);
  const lanSharingRef = useRef<HTMLDetailsElement>(null);
  const notebookHealthRef = useRef<HTMLDetailsElement>(null);
  const saveStagesRef = useRef<HTMLDetailsElement>(null);
  const [snapshotRefreshKey, setSnapshotRefreshKey] = useState(0);
  const [todoStatus, setTodoStatus] = useState<TodoWorkspaceStatus>();
  /** The group To-Do shows first after it opens from Home; the sidebar entry clears it. */
  const [todoGroupRequest, setTodoGroupRequest] = useState<string>();
  /** The task a due reminder asked To-Do to show. */
  const [todoFocusRequest, setTodoFocusRequest] = useState<TodoFocusRequest>();
  const clearTodoFocusRequest = useCallback(() => setTodoFocusRequest(undefined), []);
  const repositorySynchronizationRef = useRef<RepositorySynchronizationHandle>(null);
  const navigationOverlay = useNavigationOverlay();
  // Docked and overlay navigation keep separate open states, so a phone session never inherits
  // an open overlay and returning to a wide screen restores the docked choice.
  const [dockedNavigationOpen, setDockedNavigationOpen] = useState(true);
  const [overlayNavigationOpen, setOverlayNavigationOpen] = useState(false);
  const navigationOpen = navigationOverlay ? overlayNavigationOpen : dockedNavigationOpen;
  const [canvasFullscreen, setCanvasFullscreen] = useState(false);
  const [canvasFullscreenPhase, setCanvasFullscreenPhase] =
    useState<CanvasFullscreenPhase>("closed");
  const [markdownSearchQuery, setMarkdownSearchQuery] = useState("");
  const [markdownSearchActiveIndex, setMarkdownSearchActiveIndex] = useState(0);
  const [markdownEditing, setMarkdownEditing] = useState(false);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [repositoryOperationRetrying, setRepositoryOperationRetrying] = useState(false);
  const [repositoryOperationError, setRepositoryOperationError] = useState(false);
  const [projectLoadAttempt, setProjectLoadAttempt] = useState(0);
  const [authenticationRequired, setAuthenticationRequired] = useState(false);
  const [hostSession, setHostSession] = useState(false);
  const [exportRegionMode, setExportRegionMode] = useState<CanvasExportRegionMode>("content");
  const [canvasSelectionCount, setCanvasSelectionCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [eventRevisions, setEventRevisions] = useState<Partial<Record<ProjectEventDomain, number>>>(
    {},
  );
  const [pendingDeletion, setPendingDeletion] = useState<PendingDeletion>();
  const [pendingPurge, setPendingPurge] = useState<PendingPurge>();
  // Bumped after recycle bin commands so an open bin reloads even when the hierarchy is unchanged.
  const [recycleBinRevision, setRecycleBinRevision] = useState(0);
  const [pageLinkPrompt, setPageLinkPrompt] = useState<PageLinkPrompt>();
  const deletionFocusTargetRef = useRef<PendingDeletion>(undefined);
  if (pendingDeletion !== undefined) deletionFocusTargetRef.current = pendingDeletion;
  // The context menu that opened the confirmation is gone once it closes, so return focus to the
  // affected row, or to the active row after the item itself was deleted.
  const deletionDialogFallbackFocus = useCallback(() => {
    const target = deletionFocusTargetRef.current;
    const id = target?.kind === "section" ? target.sectionId : target?.pageId;
    const row =
      id === undefined
        ? null
        : [...document.querySelectorAll<HTMLElement>("li[data-reorder-id]")].find(
            (candidate) => candidate.dataset.reorderId === id,
          );
    return (
      row?.querySelector<HTMLElement>(".hierarchy-context-trigger") ??
      document.querySelector<HTMLElement>("li.is-active .page-select") ??
      document.querySelector<HTMLElement>("li.is-active .section-select")
    );
  }, []);

  const [stoppingHost, setStoppingHost] = useState(false);
  const [hostingStopped, setHostingStopped] = useState(false);
  const [clientHostingStopped, setClientHostingStopped] = useState(false);
  const [clientHostDisconnected, setClientHostDisconnected] = useState(false);
  const [hostStoppedNotificationOpen, setHostStoppedNotificationOpen] = useState(false);
  const [operationFailure, setOperationFailure] = useState<OperationFailureNotice>();
  const operationFailureIdRef = useRef(0);
  const handleCanvasOperationError = useCallback((failure: CanvasOperationFailure) => {
    operationFailureIdRef.current += 1;
    setOperationFailure({ id: operationFailureIdRef.current, failure });
  }, []);
  const operationFailureRef = useRef(operationFailure);
  operationFailureRef.current = operationFailure;
  const dismissCanvasOperationFailure = useCallback(() => setOperationFailure(undefined), []);
  const reportTagRewriteFailures = useCallback(
    (failures: TagRewriteFailures) => {
      const places = [
        ...(failures.pages.length === 0 ? [] : [`pages ${failures.pages.join(", ")}`]),
        ...(failures.profiles === 0
          ? []
          : [
              `To-Do tasks of ${failures.profiles} ${failures.profiles === 1 ? "profile" : "profiles"}`,
            ]),
      ];
      handleCanvasOperationError({
        operation: "tag-rename",
        kind: "storage",
        title: "Some tag references were not updated",
        explanation: `References in ${places.join(" and ")} could not be saved and still use the previous ID. Update them by hand.`,
      });
    },
    [handleCanvasOperationError],
  );
  const retryCanvasOperation = useCallback(() => {
    const retry = operationFailureRef.current?.failure.retry;
    setOperationFailure(undefined);
    // A repeated failure reports a fresh notice after this one is cleared.
    retry?.();
  }, []);
  const clientReadOnlyRef = useRef(false);
  const markdownEditingRef = useRef(false);
  const {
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
  } = useNotebookHierarchy({
    canvasRef,
    clientReadOnlyRef,
    markdownEditingRef,
    refreshRevision: eventRevisions.hierarchy,
    busy,
    setBusy,
    setError,
  });

  useEffect(() => {
    // A canvas failure and its retry belong to the page where it happened.
    setOperationFailure(undefined);
  }, [selection.pageId]);
  const [templateRequest, setTemplateRequest] = useState<TemplateRequest>();
  const [boundedPageSection, setBoundedPageSection] = useState<string>();
  const [pdfPageSection, setPdfPageSection] = useState<string>();
  const [pageKeyTarget, setPageKeyTarget] = useState<{
    readonly sectionId: string;
    readonly pageId: string;
  }>();
  const openBoundedPageDialog = () => setBoundedPageSection(selectedSection?.manifest.id);
  const openPdfPageDialog = () => setPdfPageSection(selectedSection?.manifest.id);
  const [keyboardShortcutsOpen, setKeyboardShortcutsOpen] = useState(false);
  /** The open page as template commands see it when they run. */
  const templateTargetRef = useRef<{ sectionId: string; pageId: string; title: string }>(undefined);
  templateTargetRef.current =
    selectedSection === undefined || selectedPage === undefined
      ? undefined
      : {
          sectionId: selectedSection.manifest.id,
          pageId: selectedPage.id,
          title: selectedPage.title,
        };
  const templateServices = useMemo<CanvasTemplateServices>(
    () => ({
      choose: (insert) =>
        setTemplateRequest({
          kind: "choose",
          purpose: "insert",
          onChoose: async (manifest) => {
            const content = await loadTemplate(manifest.id);
            await insert({
              ...(content.layers === undefined ? {} : { layers: content.layers }),
              elements: content.canvas,
              sources: substituteTemplateMarkdown(content.markdown, {
                date: localDateString(),
                title: templateTargetRef.current?.title ?? "",
              }),
              loadAsset: (asset) => loadTemplateAsset(manifest.id, asset),
            });
          },
        }),
      saveSelection: (content) => {
        const target = templateTargetRef.current;
        if (target === undefined) return;
        setTemplateRequest({
          kind: "save",
          defaultName: "",
          content: {
            scope: "selection",
            ...(content.layers === undefined ? {} : { layers: content.layers }),
            canvas: content.elements,
            markdown: content.sources,
            source: { sectionId: target.sectionId, pageId: target.pageId },
          },
        });
      },
    }),
    [],
  );
  const chooseTemplateForNewPage = () =>
    setTemplateRequest({
      kind: "choose",
      purpose: "page",
      onChoose: (manifest) => createPageFromTemplate(manifest.id),
    });
  const [pictureInPictures, setPictureInPictures] = useState<readonly PictureInPictureView[]>([]);
  const [lanSharingEnabled, setLanSharingEnabled] = useState<boolean>();
  const [synchronizationGeneration, setSynchronizationGeneration] = useState<string>();
  const projectSettingsImportRef = useRef<HTMLInputElement>(null);
  const hostSessionRef = useRef(false);
  const clientHostingStoppedRef = useRef(false);
  const canvasFullscreenRef = useRef(false);
  const canvasFullscreenPhaseRef = useRef<CanvasFullscreenPhase>("closed");
  // Set once the closing animation has settled and native fullscreen is being exited.
  const canvasFullscreenExitingRef = useRef(false);
  hostSessionRef.current = hostSession;
  clientHostingStoppedRef.current = clientHostingStopped;
  canvasFullscreenRef.current = canvasFullscreen;
  canvasFullscreenPhaseRef.current = canvasFullscreenPhase;
  const clientReadOnly = isClientReadOnly({
    hostDisconnected: clientHostDisconnected,
    hostStopped: clientHostingStopped,
  });
  clientReadOnlyRef.current = clientReadOnly;
  const handleMarkdownEditingChange = useCallback((editing: boolean) => {
    markdownEditingRef.current = editing;
    setMarkdownEditing(editing);
  }, []);
  const handleRemoteHostStopped = useCallback(() => {
    if (hostSessionRef.current) return;
    clientReadOnlyRef.current = true;
    clientHostingStoppedRef.current = true;
    markdownEditingRef.current = false;
    setMarkdownEditing(false);
    setClientHostingStopped(true);
    setHostStoppedNotificationOpen(true);
  }, []);
  const handleRemoteHostDisconnected = useCallback(() => {
    if (hostSessionRef.current) return;
    clientReadOnlyRef.current = true;
    markdownEditingRef.current = false;
    setMarkdownEditing(false);
    setClientHostDisconnected(true);
  }, []);
  const handleRemoteHostReconnected = useCallback(() => {
    if (hostSessionRef.current) return;
    setClientHostDisconnected(false);
    clientReadOnlyRef.current = clientHostingStoppedRef.current;
  }, []);
  const {
    applicationPreferences,
    setApplicationPreferences,
    authenticatedUsername,
    drawingPreferences,
    setDrawingPreferences,
    keyboardPanSpeedMultiplier,
    updateKeyboardPanSpeedMultiplier,
    palmRejection,
    savePalmRejection,
    profileDrawingPalettes,
    saveProfileDrawingPalettes,
    diagramConnectorPreferences,
    saveDiagramConnectorPreferences,
    keyboardShortcuts,
    saveKeyboardShortcuts,
    canvasToolbarHeight,
    canvasToolbarHeightDraft,
    setCanvasToolbarHeightDraft,
    commitCanvasToolbarHeight,
    profileSettingsImportRef,
    exportProfileSettings,
    importProfileSettings,
    invalidateProfileSession,
    openProfileSession,
    profileFavoritesAvailable,
    profileFavoritePageIds,
    saveProfileFavoritePageIds,
    profileHomeBoardPins,
    saveProfileHomeBoardPins,
  } = useProfilePreferences({ clientReadOnly, clientReadOnlyRef, setBusy, setError });
  const {
    markdownBoxAppearance,
    markdownColorStyles,
    laserPointerSettings,
    autosaveIntervalSeconds,
    cardTemplates,
    saveCardTemplate,
    deleteCardTemplate,
    markdownTemplates,
    saveMarkdownTemplate,
    deleteMarkdownTemplate,
    updateMarkdownBoxAppearance,
    updateMarkdownColorStyles,
    updateLaserPointerSettings,
    updateAutosaveFrequency,
    efficiencyMode,
    updateEfficiencyMode,
  } = useProjectPreferences(hierarchy, command, clientReadOnlyRef, hostSessionRef);
  const stampServices = useCanvasStamps(hierarchy, command, setError);
  const browserActivity = useBrowserActivity(efficiencyMode);
  /** The camera and selection of a page suspended while hidden, restored when it is shown. */
  const [suspendedCanvasView, setSuspendedCanvasView] = useState<{
    readonly pageId: string;
    readonly view: CanvasView;
  }>();
  const captureSuspendedCanvasView = useCallback((pageId: string) => {
    const view = canvasRef.current?.captureView();
    setSuspendedCanvasView(view === undefined ? undefined : { pageId, view });
  }, []);
  const {
    pages,
    readyPageIds,
    unavailablePageIds,
    syncStatuses,
    saveStatuses,
    saveProgressByPage,
    savingPageId,
    saveCurrentPage,
    updatePage,
    updateMarkdown,
    updateLaserPointers,
    updateGeometryPreview,
    receiveLiveEdits,
    openPageDiagramReservation,
    mutatePageDiagrams,
    laserPointersByPage,
    geometryPreviewsByPage,
  } = useLivePages({
    hierarchy,
    selection,
    synchronizationGeneration,
    // The session is known before the hierarchy, which the page content cache also waits for.
    cachePrincipal:
      authenticatedUsername !== undefined
        ? `profile:${authenticatedUsername}`
        : hostSession
          ? "host"
          : "guest",
    persistenceRevision: eventRevisions.persistence,
    pictureInPictures,
    // Normal mode keeps one previous page warm while active; otherwise inactive pages are freed.
    warmLivePageLimit: !efficiencyMode && !browserActivity.idle ? WARM_LIVE_PAGE_LIMIT : 0,
    suspendSelectedPage:
      efficiencyMode && browserActivity.idle && browserActivity.hidden && !markdownEditing,
    onSuspendSelectedPage: captureSuspendedCanvasView,
    clientReadOnly,
    clientReadOnlyRef,
    clientHostingStoppedRef,
    hostSessionRef,
    handleRemoteHostStopped,
    handleRemoteHostDisconnected,
    handleRemoteHostReconnected,
    setError,
  });
  const unacknowledgedPageIds = Object.keys(saveProgressByPage).filter((pageId) =>
    hasUnacknowledgedEdits(saveProgressByPage[pageId]),
  );
  const hasUnacknowledgedPages = unacknowledgedPageIds.length > 0;
  const browserOnlyChanges = unacknowledgedPageIds.some(
    (pageId) => syncStatuses[pageId] !== "synchronized",
  );
  // Leaving now would strand edits the host has not confirmed in this browser's storage.
  useEffect(() => {
    if (!hasUnacknowledgedPages) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnacknowledgedPages]);
  const pageShortcuts = usePageShortcuts({
    hierarchy,
    selectedPageId: selectedPage?.id,
    profileUsername: authenticatedUsername,
    profileFavoritesAvailable,
    profileFavoritePageIds,
    saveProfileFavoritePageIds,
    clientReadOnly,
  });
  const homeBoards = useHomeBoardPins({
    projectId: hierarchy?.notebook.projectId,
    username: authenticatedUsername,
    profileAvailable: profileFavoritesAvailable,
    profilePins: profileHomeBoardPins,
    saveProfilePins: saveProfileHomeBoardPins,
    readOnly: clientReadOnly,
  });
  const dashboard = useNotebookDashboard(
    hierarchy,
    selectedPage === undefined && selection.todo !== true,
    homeBoards.pins,
    eventRevisions.activity,
  );
  const todoAvailable = authenticatedUsername !== undefined && !clientReadOnly;
  const homeTodo = useHomeTodo(
    authenticatedUsername,
    todoAvailable && selectedPage === undefined && selection.todo !== true,
    eventRevisions.todo,
  );
  /** An element or board card to center once its page is ready. */
  const pendingElementRevealRef = useRef<{
    readonly pageId: string;
    readonly objectId: string;
    readonly cardId?: string;
  }>(undefined);
  const selectedPageReady = selectedPage !== undefined && readyPageIds.has(selectedPage.id);
  // The restored canvas reads its view once on mount, so the view is dropped once it is shown.
  useEffect(() => {
    if (suspendedCanvasView === undefined) return;
    if (selectedPage?.id === suspendedCanvasView.pageId && !selectedPageReady) return;
    setSuspendedCanvasView(undefined);
  }, [selectedPage?.id, selectedPageReady, suspendedCanvasView]);
  useEffect(() => {
    const pending = pendingElementRevealRef.current;
    if (pending === undefined || selectedPage === undefined) return;
    if (pending.pageId !== selectedPage.id) {
      pendingElementRevealRef.current = undefined;
      return;
    }
    if (!selectedPageReady) return;
    pendingElementRevealRef.current = undefined;
    canvasRef.current?.centerElement(pending.objectId, pending.cardId);
  }, [selectedPage, selectedPageReady]);
  const openLinkedPage = (page: PageLinkTarget) => {
    if (hierarchy === undefined || markdownEditingRef.current) return;
    setPageLinkPrompt(undefined);
    navigateToPage(hierarchy.notebook.projectId, page.sectionId, page.pageId);
  };
  const tagRegistry = useTagRegistry(hierarchy?.notebook.projectId, eventRevisions.tags);
  const canvasTags = useCanvasTagServices({
    hierarchy,
    selectedPageId: selectedPage?.id,
    lookup: tagRegistry.lookup,
    readOnly: clientReadOnly,
    mutationDisabled: busy || markdownEditing || clientReadOnly,
    navigationBlocked: () => markdownEditingRef.current,
    setPageKey,
    renameSourceTag,
    onTagRewriteFailures: reportTagRewriteFailures,
  });
  const followTagFromTodo = canvasTags.services?.follow;
  // To-Do tasks belong to no page, so their references name the page and keep no Back place.
  const todoTagReferences = useMemo<TagReferenceServices>(
    () => ({
      contextPageId: undefined,
      ...(followTagFromTodo === undefined
        ? {}
        : { follow: (target: string) => followTagFromTodo(target) }),
    }),
    [followTagFromTodo],
  );
  const pageKeyPage = useMemo(() => {
    if (pageKeyTarget === undefined || hierarchy === undefined) return undefined;
    const page = hierarchy.sections
      .find((section) => section.manifest.id === pageKeyTarget.sectionId)
      ?.pages.find((candidate) => candidate.id === pageKeyTarget.pageId);
    if (page === undefined) return undefined;
    const takenKeys = new Set<string>();
    for (const section of hierarchy.sections) {
      for (const other of section.pages) {
        const key = other.id === page.id ? undefined : readPageKey(other.metadata);
        if (key !== undefined) takenKeys.add(key);
      }
    }
    return { page, pageKey: readPageKey(page.metadata), takenKeys };
  }, [hierarchy, pageKeyTarget]);
  // The dialog keeps showing its page while it animates closed.
  const shownPageKeyPageRef = useRef(pageKeyPage);
  if (pageKeyPage !== undefined) shownPageKeyPageRef.current = pageKeyPage;
  const shownPageKeyPage = pageKeyPage ?? shownPageKeyPageRef.current;
  const { services: pageLinkServices, trash: pageLinkTrash } = usePageLinkServices({
    hierarchy,
    trashRevision: recycleBinRevision,
    onOpenPage: openLinkedPage,
    onPrompt: setPageLinkPrompt,
    onCreatePage: createPageInBackground,
  });

  useEffect(() => {
    if (navigationOverlay) setOverlayNavigationOpen(false);
  }, [navigationOverlay]);
  const toggleNavigation = useCallback(() => {
    if (navigationOverlay) {
      setOverlayNavigationOpen((open) => !open);
      return;
    }
    // The docked sidebar resizes the canvas, so it must not move under a held pointer.
    if (canvasGestureActive(notebookAppRef.current)) return;
    setDockedNavigationOpen((open) => !open);
  }, [navigationOverlay]);
  const closeNavigation = useCallback(
    ({ restoreFocus }: { readonly restoreFocus: boolean }) => {
      (navigationOverlay ? setOverlayNavigationOpen : setDockedNavigationOpen)(false);
      if (restoreFocus) {
        window.requestAnimationFrame(() =>
          navigationToggleRef.current?.focus({ preventScroll: true }),
        );
      }
    },
    [navigationOverlay],
  );
  const completeCanvasFullscreen = useCallback(() => {
    canvasFullscreenExitingRef.current = false;
    canvasFullscreenRef.current = false;
    canvasFullscreenPhaseRef.current = "closed";
    setCanvasFullscreen(false);
    setCanvasFullscreenPhase("closed");
  }, []);
  const fullscreenFrameRef = useMemo(() => canvasFrameRef(notebookAppRef), []);
  const captureFullscreenReversal = useMotionSettle(
    fullscreenFrameRef,
    canvasFullscreenPhase,
    (settled) => {
      if (settled === "opening") {
        if (!canvasFullscreenRef.current) return;
        canvasFullscreenPhaseRef.current = "open";
        setCanvasFullscreenPhase("open");
        return;
      }
      canvasFullscreenExitingRef.current = true;
      const app = notebookAppRef.current;
      if (
        typeof document !== "undefined" &&
        document.fullscreenElement === app &&
        typeof document.exitFullscreen === "function"
      ) {
        void document.exitFullscreen().then(completeCanvasFullscreen, completeCanvasFullscreen);
        return;
      }
      completeCanvasFullscreen();
    },
    { openDurationMs: MOTION_LAYOUT_MS, closeDurationMs: MOTION_LAYOUT_MS },
  );
  const beginCanvasFullscreenOpen = useCallback(() => {
    if (canvasFullscreenPhaseRef.current === "closing") captureFullscreenReversal();
    canvasFullscreenExitingRef.current = false;
    canvasFullscreenPhaseRef.current = "opening";
    setCanvasFullscreenPhase("opening");
  }, [captureFullscreenReversal]);
  const beginCanvasFullscreenClose = useCallback(() => {
    if (!canvasFullscreenRef.current || canvasFullscreenPhaseRef.current === "closing") return;
    if (canvasFullscreenPhaseRef.current === "opening") captureFullscreenReversal();
    canvasFullscreenPhaseRef.current = "closing";
    setCanvasFullscreenPhase("closing");
  }, [captureFullscreenReversal]);
  const toggleCanvasFullscreen = useCallback(
    (next: boolean) => {
      // Fullscreen rescales the canvas, so it must not change under a held pointer.
      if (canvasGestureActive(notebookAppRef.current)) return;
      if (!next) {
        beginCanvasFullscreenClose();
        return;
      }
      canvasFullscreenRef.current = true;
      setCanvasFullscreen(true);
      beginCanvasFullscreenOpen();
      const app = notebookAppRef.current;
      if (
        app === null ||
        typeof document === "undefined" ||
        typeof app.requestFullscreen !== "function" ||
        document.fullscreenElement === app
      ) {
        return;
      }
      try {
        void app.requestFullscreen().then(lockEscapeKey, () => undefined);
      } catch {
        // Keep the in-app fullscreen fallback when the native request is rejected synchronously.
      }
    },
    [beginCanvasFullscreenClose, beginCanvasFullscreenOpen],
  );
  useEffect(() => {
    if (typeof document === "undefined") return;
    const syncNativeFullscreen = () => {
      if (document.fullscreenElement === null) unlockEscapeKey();
      if (document.fullscreenElement === notebookAppRef.current) {
        if (!canvasFullscreenRef.current) {
          canvasFullscreenRef.current = true;
          setCanvasFullscreen(true);
          beginCanvasFullscreenOpen();
        }
        return;
      }
      if (canvasFullscreenPhaseRef.current === "closing") {
        if (canvasFullscreenExitingRef.current) completeCanvasFullscreen();
        return;
      }
      beginCanvasFullscreenClose();
    };
    document.addEventListener("fullscreenchange", syncNativeFullscreen);
    return () => document.removeEventListener("fullscreenchange", syncNativeFullscreen);
  }, [beginCanvasFullscreenClose, beginCanvasFullscreenOpen, completeCanvasFullscreen]);
  useEffect(
    () => () => {
      if (
        typeof document !== "undefined" &&
        document.fullscreenElement === notebookAppRef.current &&
        typeof document.exitFullscreen === "function"
      ) {
        void document.exitFullscreen().catch(() => undefined);
      }
    },
    [],
  );
  const appMenus = useCallback(
    () => [
      fileMenuRef.current,
      sectionSettingsRef.current,
      recycleBinRef.current,
      lanSharingRef.current,
      notebookHealthRef.current,
      saveStagesRef.current,
    ],
    [],
  );
  const dismissSelectionMenus = useCallback(
    (target?: EventTarget | null) => {
      for (const menu of appMenus()) dismissAnimatedMenuFromInteraction(menu, target);
    },
    [appMenus],
  );
  // Escape inside an app menu closes it before the canvas can treat the key as its own.
  const handleMenuKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      for (const menu of appMenus()) if (closeAnimatedMenuOnEscape(menu, event)) return;
    },
    [appMenus],
  );
  const handleMenuPointerDown = useCallback(
    (event: PointerEvent<HTMLElement>) => dismissSelectionMenus(event.target),
    [dismissSelectionMenus],
  );
  const handleCanvasSelectionChange = useCallback(
    (selectedCount: number) => {
      setCanvasSelectionCount(selectedCount);
      dismissSelectionMenus();
    },
    [dismissSelectionMenus],
  );

  useEffect(() => {
    setCanvasSelectionCount(0);
    dismissSelectionMenus();
  }, [dismissSelectionMenus, selection.pageId, selection.sectionId]);

  useEffect(() => {
    setMarkdownSearchQuery("");
    setMarkdownSearchActiveIndex(0);
  }, [selection.pageId]);

  const retryProjectLoad = useCallback(() => {
    setRepositoryOperationRetrying(false);
    setRepositoryOperationError(false);
    setError(undefined);
    setLoading(true);
    setProjectLoadAttempt((attempt) => attempt + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    invalidateProfileSession();
    void fetch("/api/auth/status", { headers: accessHeaders(), cache: "no-store" })
      .then(async (response) => {
        if (response.status === 503) return undefined;
        if (!response.ok) throw new Error("Could not check host authentication");
        return (await response.json()) as AuthenticationStatusResponse;
      })
      .then((status) => {
        const needsCollaboratorLogin = requiresProfileAuthentication(status);
        if (cancelled || needsCollaboratorLogin) {
          if (!cancelled) {
            setAuthenticationRequired(true);
            openProfileSession(undefined);
            setLoading(false);
          }
          return undefined;
        }
        setAuthenticationRequired(false);
        setHostSession(isHostSession(status));
        openProfileSession(status);
        return Promise.all([
          fetchHierarchy((attempt, maximumAttempts) => {
            if (cancelled) return;
            setRepositoryOperationRetrying(true);
            setRepositoryOperationError(false);
            setError(
              `Updating notebook from repository… Retrying shortly (${attempt}/${maximumAttempts})`,
            );
          }),
          fetchSynchronizationStatus(),
        ]);
      })
      .then((next) => {
        if (cancelled || next === undefined) return;
        applyHierarchy(next[0]);
        setSynchronizationGeneration(next[1].synchronizationGeneration);
        setRepositoryOperationRetrying(false);
        setRepositoryOperationError(false);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setRepositoryOperationRetrying(false);
        setRepositoryOperationError(isRepositoryOperationRetryExhausted(reason));
        setError(errorMessage(reason));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applyHierarchy, invalidateProfileSession, openProfileSession, projectLoadAttempt]);

  const { participants: projectPresence, currentMemberId: currentPresenceId } = useProjectEvents({
    projectId: hierarchy?.notebook.projectId,
    username: authenticatedUsername,
    enabled: !loading && !authenticationRequired && !hostingStopped && !clientHostingStopped,
    onEvent: ({ domains }) => {
      const affected = domains.filter(
        (domain) =>
          domain === "hierarchy" ||
          domain === "diagram-modules" ||
          domain === "sharing" ||
          (domain === "activity" && selectedPage === undefined && selection.todo !== true) ||
          domain === "persistence" ||
          domain === "health" ||
          domain === "todo" ||
          domain === "tags",
      );
      if (affected.length === 0) return;
      setEventRevisions((previous) => {
        const next = { ...previous };
        for (const domain of affected) next[domain] = (previous[domain] ?? 0) + 1;
        return next;
      });
    },
    onHostStopped: handleRemoteHostStopped,
    onSessionCheck: () => {
      void requestJson<AuthenticationStatusResponse>("/api/auth/status", { method: "GET" })
        .then((status) => {
          if (requiresProfileAuthentication(status)) location.reload();
        })
        .catch(() => undefined);
    },
  });

  // Project profiles are offered as Kanban card assignees; free text works without them.
  const [profileNames, setProfileNames] = useState<readonly string[]>([]);
  useEffect(() => {
    if (hierarchy?.notebook.projectId === undefined) return;
    let cancelled = false;
    requestJson<{ profiles: readonly string[] }>("/api/auth/profiles", { method: "GET" })
      .then(({ profiles }) => {
        if (!cancelled && Array.isArray(profiles)) setProfileNames(profiles);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [authenticatedUsername, hierarchy?.notebook.projectId]);
  const { services: kanbanBoardServices, dialogs: cardTemplateDialogs } = useKanbanCardTemplates({
    templates: cardTemplates,
    assignees: profileNames,
    username: authenticatedUsername,
    canManage: !clientReadOnly,
    onSave: saveCardTemplate,
    onDelete: deleteCardTemplate,
  });
  const { pins: pinnedBoards, toggle: toggleHomePin, full: homePinsFull } = homeBoards;
  const boardServices = useMemo(
    () => ({
      ...kanbanBoardServices,
      ...(selectedPage === undefined || clientReadOnly
        ? {}
        : {
            isPinnedToHome: (boardId: string) =>
              pinnedBoards.some((pin) => pin.pageId === selectedPage.id && pin.boardId === boardId),
            toggleHomePin: (boardId: string) => toggleHomePin(selectedPage.id, boardId),
            homePinsFull,
          }),
    }),
    [kanbanBoardServices, selectedPage, clientReadOnly, pinnedBoards, toggleHomePin, homePinsFull],
  );
  const [markdownTemplatesOpen, setMarkdownTemplatesOpen] = useState(false);
  const selectedPageTitle = selectedPage?.title ?? "";
  const markdownTemplateServices = useMemo<MarkdownTemplateServices>(
    () => ({
      templates: markdownTemplates,
      pageTitle: selectedPageTitle,
      ...(clientReadOnly ? {} : { manage: () => setMarkdownTemplatesOpen(true) }),
    }),
    [clientReadOnly, markdownTemplates, selectedPageTitle],
  );

  useEffect(() => {
    if (hierarchy === undefined) return;
    setPictureInPictures((current) => {
      let changed = false;
      const next = current.flatMap((view) => {
        const section = hierarchy.sections.find((candidate) =>
          candidate.pages.some((page) => page.id === view.pageId),
        );
        const page = section?.pages.find((candidate) => candidate.id === view.pageId);
        if (section === undefined || page === undefined) {
          changed = true;
          return [];
        }
        if (view.sectionId === section.manifest.id && view.sourceTitle === page.title)
          return [view];
        changed = true;
        return [{ ...view, sectionId: section.manifest.id, sourceTitle: page.title }];
      });
      return changed ? next : current;
    });
  }, [hierarchy]);

  const stopHosting = async () => {
    setStoppingHost(true);
    setError(undefined);
    try {
      await requestJson<{ readonly stopping: boolean }>("/api/host/stop", { method: "POST" });
      setHostingStopped(true);
    } catch (reason) {
      setStoppingHost(false);
      setError(errorMessage(reason));
    }
  };

  const syncNowBeforeStopping = () => {
    const synchronization = repositorySynchronizationRef.current;
    if (synchronization === null) {
      setError("GitHub snapshots are still loading. Try again in a moment.");
      return;
    }
    synchronization.syncNow();
  };

  const appShortcutHandlersRef = useRef<AppShortcutHandlers>({});
  useAppShortcuts(keyboardShortcuts, appShortcutHandlersRef);

  const nextTheme = applicationPreferences.theme === "light" ? "dark" : "light";
  const toggleTheme = () => {
    const preferences = { ...applicationPreferences, theme: nextTheme } as const;
    setApplicationPreferences(preferences);
    if (authenticatedUsername === undefined) {
      // An explicit signed-out choice also persists after an in-place session revocation.
      saveApplicationPreferences(preferences, window.localStorage);
    }
  };

  if (loading) {
    return (
      <main className="loading-screen">
        <h1>SquillPad</h1>
        <p>
          {repositoryOperationRetrying
            ? "Updating notebook from repository… Retrying shortly"
            : "Opening notebook…"}
        </p>
      </main>
    );
  }

  if (hostingStopped) {
    return (
      <main className="hosting-stopped-screen">
        <section className="hosting-stopped-card" aria-labelledby="hosting-stopped-title">
          <PowerIcon />
          <h1 id="hosting-stopped-title">Hosting stopped</h1>
          <p>The notebook was synced and the host is now offline.</p>
        </section>
      </main>
    );
  }

  if (authenticationRequired)
    return (
      <ConnectionScreen
        authentication
        theme={applicationPreferences.theme}
        onToggleTheme={toggleTheme}
      />
    );

  if (hierarchy === undefined)
    return (
      <ConnectionScreen
        theme={applicationPreferences.theme}
        onToggleTheme={toggleTheme}
        {...(error === undefined ? {} : { error })}
        {...(repositoryOperationError
          ? { onRetry: retryProjectLoad, transientOperation: true }
          : {})}
      />
    );

  const selectedPageData = selectedPage === undefined ? undefined : pages[selectedPage.id];
  const markdownSearch = searchMarkdown(
    selectedPageData?.canvas.filter(
      (element) =>
        !selectedPageData.layers?.some(
          (layer) => !layer.visible && layer.id === layerIdOf(element),
        ),
    ) ?? [],
    selectedPageData?.markdown ?? {},
    markdownSearchQuery,
  );
  const moveMarkdownSearch = (direction: number) => {
    const count = markdownSearch.matches.length;
    if (count === 0) return;
    setMarkdownSearchActiveIndex((current) => (current + direction + count) % count);
  };
  const createPictureInPicture = (capture: PictureInPictureCapture) => {
    if (selectedSection === undefined || selectedPage === undefined) return;
    const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    const maximumWidth = Math.max(1, viewportWidth * 0.42);
    const maximumHeight = Math.max(1, viewportHeight * 0.42);
    const minimumScale = Math.max(
      120 / capture.viewportSize.width,
      80 / capture.viewportSize.height,
    );
    const maximumScale = Math.min(
      maximumWidth / capture.viewportSize.width,
      maximumHeight / capture.viewportSize.height,
    );
    const scale = Math.min(maximumScale, Math.max(1, minimumScale));
    const width = capture.viewportSize.width * scale;
    const height = capture.viewportSize.height * scale;
    const cascade = (pictureInPictures.length % 6) * 18;
    const gutter = 20;
    const view: PictureInPictureView = {
      id: `picture-in-picture-${Date.now()}-${nextPictureInPictureId++}`,
      sectionId: selectedSection.manifest.id,
      pageId: selectedPage.id,
      sourceTitle: selectedPage.title,
      bounds: capture.bounds,
      left: Math.max(gutter, viewportWidth - width - gutter - cascade),
      top: Math.max(gutter, viewportHeight - height - gutter - cascade),
      width,
      height,
    };
    setPictureInPictures((current) => [...current, view]);
  };
  const activatePictureInPicture = (id: string) => {
    setPictureInPictures((current) => {
      const active = current.find((view) => view.id === id);
      return active === undefined || current[current.length - 1] === active
        ? current
        : [...current.filter((view) => view.id !== id), active];
    });
  };
  const changePictureInPicture = (id: string, patch: Partial<PictureInPictureView>) => {
    setPictureInPictures((current) =>
      current.map((view) => (view.id === id ? { ...view, ...patch, id: view.id } : view)),
    );
  };

  const requestDeleteSection = (sectionId: string) => {
    if (clientReadOnlyRef.current || busy || markdownEditingRef.current) return;
    const section = hierarchy.sections.find((candidate) => candidate.manifest.id === sectionId);
    if (section === undefined) return;
    setPendingDeletion({
      kind: "section",
      sectionId,
      title: section.manifest.title,
      pageCount: section.pages.length,
    });
  };

  const requestDeletePage = (sectionId: string, pageId: string) => {
    if (clientReadOnlyRef.current || busy || markdownEditingRef.current) return;
    const section = hierarchy.sections.find((candidate) => candidate.manifest.id === sectionId);
    const page = section?.pages.find((candidate) => candidate.id === pageId);
    if (page === undefined) return;
    setPendingDeletion({ kind: "page", sectionId, pageId, title: page.title });
  };

  const confirmPendingDeletion = () => {
    const pending = pendingDeletion;
    if (pending === undefined || clientReadOnlyRef.current || busy) return;
    const removesCurrentPage =
      pending.kind === "page"
        ? pending.pageId === selectedPage?.id
        : pending.sectionId === selectedSection?.manifest.id;
    const remove = () => {
      if (clientReadOnlyRef.current) return;
      const value: HierarchyCommand =
        pending.kind === "section"
          ? { action: "delete-section", sectionId: pending.sectionId, confirmed: true }
          : {
              action: "delete-page",
              sectionId: pending.sectionId,
              pageId: pending.pageId,
              confirmed: true,
            };
      void command(value, () => {
        setPendingDeletion(undefined);
        setRecycleBinRevision((revision) => revision + 1);
      });
    };
    if (removesCurrentPage && canvasRef.current?.confirmLeaveInkRecording(remove) === false) return;
    remove();
  };

  /**
   * Restores a recycle bin item and selects it, or the first page of a restored section. A page
   * link restoring its target selects the page the link now resolves to instead.
   */
  const restoreTrashItem = (item: TrashItem, linkTarget?: string) => {
    if (clientReadOnlyRef.current || busy || markdownEditingRef.current) return;
    void command({ action: "restore-trash-item", itemId: item.id }, (next) => {
      setRecycleBinRevision((revision) => revision + 1);
      if (linkTarget !== undefined) {
        setPageLinkPrompt(undefined);
        const resolution = createPageLinkIndex(next).resolve(linkTarget);
        if (resolution.status === "resolved") {
          // The route outranks a plain selection change, so navigate through it.
          navigateToPage(
            next.notebook.projectId,
            resolution.target.sectionId,
            resolution.target.pageId,
          );
          return;
        }
      }
      const section = next.sections.find((candidate) =>
        item.kind === "section"
          ? candidate.manifest.id === item.id
          : candidate.manifest.pageIds.includes(item.id),
      );
      if (section === undefined) return;
      const pageId = item.kind === "page" ? item.id : section.manifest.pageIds[0];
      if (pageId !== undefined) {
        // The route outranks a plain selection change, so navigate through it.
        navigateToPage(next.notebook.projectId, section.manifest.id, pageId);
        return;
      }
      setSelection({ sectionId: section.manifest.id });
    });
  };

  const restoreLinkedPage = (candidate: TrashedPageLinkTarget) => {
    const item = pageLinkTrash.find((trashed) => trashed.id === candidate.itemId);
    if (item !== undefined && pageLinkPrompt !== undefined) {
      restoreTrashItem(item, pageLinkPrompt.target);
    }
  };

  const requestPurge = (purge: PendingPurge) => {
    if (!hostSessionRef.current || clientReadOnlyRef.current || busy) return;
    setPendingPurge(purge);
  };

  const confirmPendingPurge = () => {
    const pending = pendingPurge;
    if (pending === undefined || clientReadOnlyRef.current || busy) return;
    void command(
      pending.kind === "item"
        ? { action: "purge-trash-item", itemId: pending.item.id }
        : { action: "empty-trash" },
      () => {
        setPendingPurge(undefined);
        setRecycleBinRevision((revision) => revision + 1);
      },
    );
  };

  const exportProjectSettings = async () => {
    if (!hostSessionRef.current || clientReadOnlyRef.current) return;
    setBusy(true);
    setError(undefined);
    try {
      const exported = await withRepositoryOperationRetry(() =>
        requestJson<ProjectSettingsExport>("/api/project/settings/export", { method: "GET" }),
      );
      if (!isProjectSettingsExport(exported)) {
        throw new Error(
          "Could not export project settings: the host sent an unreadable file. Try again.",
        );
      }
      downloadExport(
        "squillpad-project-settings.json",
        serializeCanonicalJson(exported),
        "application/json;charset=utf-8",
      );
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  const importProjectSettings = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file === undefined || !hostSessionRef.current || clientReadOnlyRef.current) return;
    setBusy(true);
    setError(undefined);
    try {
      if (file.size > PROJECT_SETTINGS_IMPORT_MAX_BYTES) {
        throw new Error("Could not import project settings: the file must be 256 KiB or smaller.");
      }
      const parsed: unknown = JSON.parse(await file.text());
      if (!isProjectSettingsExport(parsed)) {
        throw new Error(
          "Could not import project settings: choose a file made by Export project settings.",
        );
      }
      await writeProjectSettings("/api/project/settings/import", "POST", { export: parsed });
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  const updatePasswordsRequired = async (passwordsRequired: boolean) => {
    if (!hostSessionRef.current || clientReadOnlyRef.current) return;
    setBusy(true);
    setError(undefined);
    try {
      await writeProjectSettings("/api/project/settings/passwords", "PUT", { passwordsRequired });
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  function writeProjectSettings(url: string, method: "POST" | "PUT", settings: object) {
    return mutateHierarchy((isCurrent) =>
      withRepositoryOperationRetry(() => {
        if (!isCurrent() || clientReadOnlyRef.current) return Promise.resolve(undefined);
        return requestJson<NotebookHierarchy>(url, {
          method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(settings),
        });
      }),
    );
  }
  const logout = async () => {
    invalidateProfileSession();
    if (hierarchy !== undefined) await clearNotebookPageContent(hierarchy.notebook.projectId);
    await fetch("/api/auth/logout", { method: "POST", headers: accessHeaders() }).catch(
      () => undefined,
    );
    location.reload();
  };
  const navigationDisabled = busy || markdownEditing;
  const mutationDisabled = navigationDisabled || clientReadOnly;
  const openHome = () => {
    if (hierarchy !== undefined && !markdownEditingRef.current) {
      navigateToHome(hierarchy.notebook.projectId);
    }
  };
  const openDashboardTodo = (groupId?: string) => {
    if (hierarchy === undefined || markdownEditingRef.current) return;
    setTodoGroupRequest(groupId);
    navigateToTodo(hierarchy.notebook.projectId);
  };
  const openReminderTask = (groupId: string, taskId: string) => {
    if (hierarchy === undefined || markdownEditingRef.current) return;
    if (canvasFullscreen) toggleCanvasFullscreen(false);
    setTodoFocusRequest({ groupId, taskId });
    navigateToTodo(hierarchy.notebook.projectId);
  };
  const openDashboardPage = (sectionId: string, pageId: string) => {
    if (hierarchy === undefined || markdownEditingRef.current) return;
    pendingElementRevealRef.current = undefined;
    navigateToPage(hierarchy.notebook.projectId, sectionId, pageId);
  };
  const revealHealthProblem = (target: HealthRevealTarget) => {
    if (hierarchy === undefined || markdownEditingRef.current) return;
    if (target.elementId === undefined) {
      pendingElementRevealRef.current = undefined;
    } else if (selectedPage?.id === target.pageId && selectedPageReady) {
      canvasRef.current?.centerElement(target.elementId, target.cardId);
      return;
    } else {
      pendingElementRevealRef.current = {
        pageId: target.pageId,
        objectId: target.elementId,
        ...(target.cardId === undefined ? {} : { cardId: target.cardId }),
      };
    }
    navigateToPage(hierarchy.notebook.projectId, target.sectionId, target.pageId);
  };
  const openDashboardCard = (
    sectionId: string,
    pageId: string,
    boardId: string,
    cardId?: string,
  ) => {
    revealHealthProblem({
      sectionId,
      pageId,
      elementId: boardId,
      ...(cardId === undefined ? {} : { cardId }),
    });
  };
  const selectedSaveSnapshot =
    selectedPage === undefined
      ? undefined
      : saveStatuses[pageStatusKey(hierarchy.notebook.projectId, selectedPage.id)];
  const selectedSaveStatus: SaveStatus =
    savingPageId === selectedPage?.id ? "saving" : (selectedSaveSnapshot?.status ?? "saving");
  const selectedSaveDirty =
    selectedSaveSnapshot?.dirty ??
    (selectedSaveStatus !== "saved" || savingPageId === selectedPage?.id);
  const selectedPageIsSaving = savingPageId === selectedPage?.id;
  const manualSaveActive =
    lanSharingEnabled === false && selectedSaveDirty && !selectedPageIsSaving;
  const selectedSaveLabel = manualSaveActive
    ? selectedSaveStatus === "error"
      ? "Retry save"
      : "Save now"
    : saveStatusLabel(selectedSaveStatus, selectedSaveDirty);
  const selectedSyncStatus = syncStatuses[selectedPage?.id ?? ""] ?? "connecting";
  const saveTooltip = saveStatusTooltip(
    selectedSaveStatus,
    selectedSaveDirty,
    lanSharingEnabled,
    manualSaveActive,
  );
  const selectedSaveTooltip =
    manualSaveActive && selectedSaveSnapshot?.error
      ? `${selectedSaveSnapshot.error}\n${saveTooltip}`
      : saveTooltip;
  const selectedSyncTooltip = synchronizationStatusTooltip(selectedSyncStatus, lanSharingEnabled);
  const todoActive = selection.todo === true && authenticatedUsername !== undefined;
  const todoSaveStatus: SaveStatus = todoStatus?.saving
    ? "saving"
    : todoStatus?.saveError || (!todoStatus?.loaded && (todoStatus?.refreshError || clientReadOnly))
      ? "error"
      : todoStatus?.loaded
        ? "saved"
        : "saving";
  const todoSaveLabel =
    !todoStatus?.loaded && !todoStatus?.saving
      ? todoStatus?.refreshError || clientReadOnly
        ? "Unavailable"
        : "Loading…"
      : saveStatusLabel(todoSaveStatus);
  const todoSaveTooltip = todoStatus?.saveError
    ? `Unable to save task changes. Retry the task action.\n${todoStatus.saveError}`
    : !todoStatus?.loaded
      ? (todoStatus?.refreshError ??
        (clientReadOnly
          ? "Personal tasks are unavailable."
          : "Loading personal tasks from the host."))
      : todoStatus.saving
        ? "Saving task changes to disk."
        : "All task changes saved to disk. Tasks are saved automatically when submitted.";
  const todoSyncStatus: SynchronizationStatus = clientHostingStopped
    ? "host-stopped"
    : clientReadOnly || (currentPresenceId === undefined && todoStatus?.loaded)
      ? "offline"
      : todoStatus?.refreshError
        ? "error"
        : currentPresenceId === undefined ||
            !todoStatus?.loaded ||
            todoStatus.refreshing ||
            todoStatus.saving
          ? "connecting"
          : "synchronized";
  const todoSyncTooltip =
    todoSyncStatus === "synchronized"
      ? "Personal tasks are synchronized with the host. Changes sync automatically for this profile."
      : todoSyncStatus === "offline"
        ? "Connection lost. Task changes require a connection to the host."
        : todoSyncStatus === "error"
          ? `Unable to refresh personal tasks from the host.\n${todoStatus?.refreshError}`
          : todoSyncStatus === "host-stopped"
            ? "The host has stopped."
            : "Connecting to the host and refreshing personal tasks.";
  const stepSelectedPage = (step: -1 | 1) => {
    if (selectedSection === undefined || selectedPage === undefined) return false;
    if (navigationDisabled) return true;
    const filter = isPageHidden(selectedSection, selectedPage) ? "archived" : "active";
    const pages = listedPages(selectedSection, filter);
    const index = pages.findIndex((page) => page.id === selectedPage.id);
    const next = index < 0 ? undefined : pages[index + step];
    if (next !== undefined) navigateToSelectedSectionPage(next.id);
    return true;
  };
  appShortcutHandlersRef.current = {
    "page.save": () => {
      // Submitted personal tasks are already saved by the host.
      if (todoActive) return true;
      if (selectedPage === undefined) return false;
      // The browser's own Save page dialog never applies inside a notebook page.
      if (manualSaveActive && hostSession && !clientReadOnly) void saveCurrentPage(selectedPage.id);
      return true;
    },
    "view.fullscreen": () => {
      if (selectedPage === undefined) return false;
      toggleCanvasFullscreen(!canvasFullscreen);
      return true;
    },
    "view.sidebar": () => toggleNavigation(),
    "navigation.home": () => openHome(),
    "navigation.previousPage": () => stepSelectedPage(-1),
    "navigation.nextPage": () => stepSelectedPage(1),
    "navigation.tagBack": () => canvasTags.goBack(),
  };

  const notebookApp = (
    <main
      ref={notebookAppRef}
      className={`notebook-app ${canvasFullscreen ? "is-canvas-fullscreen" : ""}`}
      data-theme={applicationPreferences.theme}
      data-fullscreen-phase={canvasFullscreenPhase}
      onPointerDownCapture={handleMenuPointerDown}
      onFocusCapture={(event) => dismissSelectionMenus(event.target)}
      onKeyDown={handleMenuKeyDown}
    >
      <AppChrome
        theme={applicationPreferences.theme}
        projectTitle={hierarchy.notebook.title}
        projectTitleDisabled={mutationDisabled}
        onProjectTitleCommit={(title) => void command({ action: "rename-project", title })}
        projectPresence={projectPresence}
        currentPresenceId={currentPresenceId}
        selectedPageId={selectedPage?.id}
        todoActive={todoActive}
        busy={busy}
        selectedSaveLabel={todoActive ? todoSaveLabel : selectedSaveLabel}
        selectedSaveStatus={todoActive ? todoSaveStatus : selectedSaveStatus}
        selectedSaveDirty={todoActive ? false : selectedSaveDirty}
        saveInProgress={todoActive ? !!todoStatus?.saving : savingPageId !== undefined}
        selectedSyncStatus={todoActive ? todoSyncStatus : selectedSyncStatus}
        selectedSaveTooltip={todoActive ? todoSaveTooltip : selectedSaveTooltip}
        selectedSyncTooltip={todoActive ? todoSyncTooltip : selectedSyncTooltip}
        selectedSectionId={selectedSection?.manifest.id}
        selectedSaveProgress={
          selectedPage === undefined ? undefined : saveProgressByPage[selectedPage.id]
        }
        selectedSaveError={selectedSaveSnapshot?.error}
        browserOnlyChanges={browserOnlyChanges}
        saveStagesRef={saveStagesRef}
        snapshotRefreshKey={snapshotRefreshKey}
        onSnapshotOperationSettled={() => setSnapshotRefreshKey((key) => key + 1)}
        lanSharingEnabled={lanSharingEnabled}
        hostSession={hostSession}
        clientReadOnly={clientReadOnly}
        saveCurrentPage={saveCurrentPage}
        lanSharingRef={lanSharingRef}
        sharingRevision={eventRevisions.sharing}
        onLanSharingEnabledChange={setLanSharingEnabled}
        notebookHealthRef={notebookHealthRef}
        notebookHealthAvailable={hierarchy !== undefined}
        notebookHealthRevision={eventRevisions.health}
        onRevealHealthProblem={revealHealthProblem}
        repositorySynchronizationRef={repositorySynchronizationRef}
        authenticatedUsername={authenticatedUsername}
        onLogout={() => void logout()}
        stoppingHost={stoppingHost}
        onStopHosting={() => void stopHosting()}
        onSyncNowBeforeStopping={syncNowBeforeStopping}
        error={error}
        onDismissError={() => setError(undefined)}
        clientHostingStopped={clientHostingStopped}
        hostStoppedNotificationOpen={hostStoppedNotificationOpen}
        onDismissHostStoppedNotification={() => setHostStoppedNotificationOpen(false)}
        operationFailure={operationFailure}
        onRetryOperation={retryCanvasOperation}
        onDismissOperationFailure={dismissCanvasOperationFailure}
      />
      <AppNavigation
        hierarchy={hierarchy}
        selectedSection={selectedSection}
        selectedPage={selectedPage}
        navigationOpen={navigationOpen}
        navigationToggleRef={navigationToggleRef}
        onToggleNavigation={toggleNavigation}
        mutationDisabled={mutationDisabled}
        navigationDisabled={navigationDisabled}
        theme={applicationPreferences.theme}
        pageShortcuts={pageShortcuts}
        homeActive={selectedPage === undefined && selection.todo !== true}
        todoActive={selection.todo === true}
        todoAvailable={todoAvailable}
        onOpenTodo={() => {
          setTodoGroupRequest(undefined);
          navigateToTodo(hierarchy.notebook.projectId);
        }}
        onOpenHome={openHome}
        recycleBin={{
          detailsRef: recycleBinRef,
          hierarchy,
          revision: recycleBinRevision,
          disabled: mutationDisabled,
          onRestore: (item) => restoreTrashItem(item),
          onRequestPurge: (item) => requestPurge({ kind: "item", item }),
          onRequestEmpty: (count) => requestPurge({ kind: "empty", count }),
        }}
        settings={{
          detailsRef: sectionSettingsRef,
          markdownBoxAppearance,
          laserPointerSettings,
          keyboardPanSpeedMultiplier,
          autosaveIntervalSeconds,
          efficiencyMode,
          drawingPreferences,
          palmRejection,
          canvasToolbarHeightDraft,
          authenticatedUsername,
          applicationTheme: applicationPreferences.theme,
          applicationPageBackground: applicationPreferences.pageBackground,
          hostSession,
          lanHostingEnabled: readLanHostingEnabled(hierarchy.notebook.settings.metadata),
          passwordsRequired: readPasswordsRequired(hierarchy.notebook.settings.metadata),
          clientReadOnly,
          busy,
          profileSettingsImportRef,
          projectSettingsImportRef,
          onMarkdownBoxAppearanceChange: updateMarkdownBoxAppearance,
          onLaserPointerSettingsChange: updateLaserPointerSettings,
          onKeyboardPanSpeedMultiplierChange: updateKeyboardPanSpeedMultiplier,
          onAutosaveIntervalChange: updateAutosaveFrequency,
          onEfficiencyModeChange: updateEfficiencyMode,
          onPenDrawsTouchNavigatesChange: (enabled) => {
            if (clientReadOnlyRef.current) return;
            setDrawingPreferences((current) => ({
              ...current,
              penDrawsTouchNavigates: enabled,
            }));
          },
          onRadialToolbarEnabledChange: (enabled) => {
            if (clientReadOnlyRef.current) return;
            setDrawingPreferences((current) => ({
              ...current,
              radialToolbarEnabled: enabled,
            }));
          },
          onLeftHandedModeChange: (enabled) => {
            if (clientReadOnlyRef.current) return;
            setDrawingPreferences((current) => ({ ...current, leftHandedMode: enabled }));
          },
          onPalmRejectionChange: savePalmRejection,
          onCanvasToolbarHeightDraftChange: setCanvasToolbarHeightDraft,
          onCanvasToolbarHeightCommit: commitCanvasToolbarHeight,
          onPageBackgroundChange: (pageBackground) =>
            setApplicationPreferences((current) => ({ ...current, pageBackground })),
          onExportProfileSettings: exportProfileSettings,
          onImportProfileSettings: (event) => void importProfileSettings(event),
          onExportProjectSettings: () => void exportProjectSettings(),
          onImportProjectSettings: (event) => void importProjectSettings(event),
          onLanHostingEnabledChange: (enabled) => {
            if (hostSessionRef.current) void command({ action: "update-lan-hosting", enabled });
          },
          onPasswordsRequiredChange: (required) => void updatePasswordsRequired(required),
          onOpenKeyboardShortcuts: () => setKeyboardShortcutsOpen(true),
        }}
        onCreateSection={createSection}
        onCreatePage={createPage}
        onCreateBoundedPage={openBoundedPageDialog}
        onCreatePdfPage={openPdfPageDialog}
        onCreatePageFromTemplate={chooseTemplateForNewPage}
        onRenameSection={(title) =>
          void command({
            action: "rename-section",
            sectionId: selectedSection?.manifest.id ?? "",
            title,
          })
        }
        onSectionColorChange={updateSectionColor}
        onSetIcon={setIcon}
        onEditPageKey={(sectionId, pageId) => setPageKeyTarget({ sectionId, pageId })}
        onSetArchived={setArchived}
        onDeleteSection={requestDeleteSection}
        onReorderSection={reorderSection}
        onNavigateToPage={navigateToSelectedSectionPage}
        onReorderPage={reorderPage}
        onMovePage={movePage}
        onPasteSection={(sourceSectionId, targetIndex) =>
          duplicateSection(sourceSectionId, targetIndex, receiveLiveEdits)
        }
        onDuplicateSection={(sectionId, targetIndex) =>
          duplicateSection(sectionId, targetIndex, receiveLiveEdits)
        }
        onPastePage={(sourceSectionId, sourcePageId, targetSectionId, targetIndex) =>
          duplicatePage(
            sourceSectionId,
            sourcePageId,
            targetSectionId,
            targetIndex,
            receiveLiveEdits,
          )
        }
        onDuplicatePage={(sectionId, pageId, targetIndex) =>
          duplicatePage(sectionId, pageId, sectionId, targetIndex, receiveLiveEdits)
        }
        onDeletePage={requestDeletePage}
        onSelectionChange={setSelection}
        navigationOverlay={navigationOverlay}
        onCloseNavigation={closeNavigation}
        nextTheme={nextTheme}
        onToggleTheme={toggleTheme}
      >
        <PageLinkContext.Provider value={pageLinkServices}>
          <TagRegistryContext.Provider value={tagRegistry}>
            <CanvasTagContext.Provider value={canvasTags.services}>
              <KanbanBoardContext.Provider value={boardServices}>
                <MarkdownTemplateContext.Provider value={markdownTemplateServices}>
                  {selection.todo === true ? (
                    <TagReferenceContext.Provider value={todoTagReferences}>
                      <TodoWorkspace
                        key={`${hierarchy.notebook.projectId}:${authenticatedUsername ?? ""}`}
                        username={authenticatedUsername}
                        disabled={clientReadOnly}
                        refreshRevision={eventRevisions.todo}
                        initialGroupId={todoGroupRequest}
                        focusRequest={todoFocusRequest}
                        onFocusRequestHandled={clearTodoFocusRequest}
                        onStatusChange={setTodoStatus}
                      />
                    </TagReferenceContext.Provider>
                  ) : selectedPage === undefined ? (
                    <NotebookHome
                      hierarchy={hierarchy}
                      selectedSection={selectedSection}
                      favorites={pageShortcuts.favorites}
                      recent={pageShortcuts.recent}
                      dashboard={dashboard}
                      creationDisabled={mutationDisabled}
                      navigationDisabled={navigationDisabled}
                      homeBoards={homeBoards}
                      todo={todoAvailable ? homeTodo : undefined}
                      onCreatePage={() => createPage()}
                      onCreateBoundedPage={openBoundedPageDialog}
                      onCreatePdfPage={openPdfPageDialog}
                      onCreatePageFromTemplate={chooseTemplateForNewPage}
                      onCreateSection={() => createSection()}
                      onOpenPage={openDashboardPage}
                      onOpenCard={openDashboardCard}
                      onOpenTodo={openDashboardTodo}
                    />
                  ) : (
                    <PageWorkspace
                      diagramConnectorPreferences={diagramConnectorPreferences}
                      onDiagramConnectorPreferencesChange={saveDiagramConnectorPreferences}
                      diagramLibraryRevision={eventRevisions["diagram-modules"] ?? 0}
                      openPageDiagramReservation={openPageDiagramReservation}
                      mutatePageDiagrams={mutatePageDiagrams}
                      diagramProfileUsername={authenticatedUsername}
                      diagramScope={JSON.stringify([
                        hierarchy.notebook.projectId,
                        selectedPage?.id,
                        authenticatedUsername !== undefined
                          ? `profile:${authenticatedUsername}`
                          : hostSession
                            ? "host"
                            : "guest",
                      ])}
                      selectedSection={selectedSection}
                      selectedPage={selectedPage}
                      selectedPageData={selectedPageData}
                      pages={pages}
                      pictureInPictures={pictureInPictures}
                      session={canvasSessionRef.current}
                      pageReady={selectedPageReady}
                      pageUnavailable={
                        selectedPage !== undefined &&
                        selectedPageData === undefined &&
                        unavailablePageIds.has(selectedPage.id)
                      }
                      mutationDisabled={mutationDisabled}
                      busy={busy}
                      clientReadOnly={clientReadOnly}
                      pageFavorite={
                        selectedPage !== undefined && pageShortcuts.isFavorite(selectedPage.id)
                      }
                      favoriteDisabled={pageShortcuts.favoritesDisabled}
                      onToggleFavorite={() => {
                        if (selectedPage !== undefined)
                          pageShortcuts.toggleFavorite(selectedPage.id);
                      }}
                      pageBackground={applicationPreferences.pageBackground}
                      theme={applicationPreferences.theme}
                      canvasFullscreen={canvasFullscreen}
                      canvasToolbarHeight={canvasToolbarHeight}
                      exportRegionMode={exportRegionMode}
                      canvasSelectionCount={canvasSelectionCount}
                      laserPointerDecaySeconds={laserPointerSettings.decaySeconds}
                      keyboardPanSpeedMultiplier={keyboardPanSpeedMultiplier}
                      drawingPreferences={drawingPreferences}
                      palmRejection={palmRejection}
                      profileDrawingPalettes={profileDrawingPalettes}
                      markdownSearchQuery={markdownSearchQuery}
                      markdownSearchActiveIndex={markdownSearchActiveIndex}
                      markdownSearch={markdownSearch}
                      markdownSearchInputRef={markdownSearchInputRef}
                      markdownBoxAppearance={markdownBoxAppearance}
                      markdownColorStyles={markdownColorStyles}
                      geometryPreviews={geometryPreviewsByPage[selectedPage?.id ?? ""] ?? []}
                      laserPointers={laserPointersByPage[selectedPage?.id ?? ""] ?? []}
                      canvasRef={canvasRef}
                      initialCanvasView={
                        suspendedCanvasView?.pageId === selectedPage?.id
                          ? suspendedCanvasView?.view
                          : undefined
                      }
                      fileMenuRef={fileMenuRef}
                      onPageTitleCommit={(title) => {
                        if (selectedSection === undefined || selectedPage === undefined) return;
                        void command({
                          action: "rename-page",
                          sectionId: selectedSection.manifest.id,
                          pageId: selectedPage.id,
                          title,
                        });
                      }}
                      onPdfColorModeChange={(colorMode) => {
                        if (selectedSection === undefined || selectedPage === undefined) return;
                        void command({
                          action: "set-pdf-color-mode",
                          sectionId: selectedSection.manifest.id,
                          pageId: selectedPage.id,
                          colorMode,
                        });
                      }}
                      onDuplicatePdfSheet={(slotId, newSlotId) =>
                        selectedSection === undefined || selectedPage === undefined
                          ? Promise.resolve(false)
                          : duplicatePdfSheet(
                              selectedSection.manifest.id,
                              selectedPage.id,
                              slotId,
                              newSlotId,
                            )
                      }
                      findPageManifest={(pageId) =>
                        hierarchy?.sections
                          .flatMap((section) => section.pages)
                          .find((page) => page.id === pageId)
                      }
                      onMarkdownSearchQueryChange={(query) => {
                        setMarkdownSearchQuery(query);
                        setMarkdownSearchActiveIndex(0);
                      }}
                      onMarkdownSearchActiveIndexChange={setMarkdownSearchActiveIndex}
                      onMoveMarkdownSearch={moveMarkdownSearch}
                      onExportRegionModeChange={setExportRegionMode}
                      onFullscreenChange={toggleCanvasFullscreen}
                      onSelectionChange={handleCanvasSelectionChange}
                      onPictureInPictureCapture={createPictureInPicture}
                      onPictureInPictureActivate={activatePictureInPicture}
                      onPictureInPictureChange={changePictureInPicture}
                      onPictureInPictureClose={(id) =>
                        setPictureInPictures((current) => current.filter((view) => view.id !== id))
                      }
                      onDrawingPreferencesChange={setDrawingPreferences}
                      onProfileDrawingPalettesChange={saveProfileDrawingPalettes}
                      onMarkdownColorStylesChange={updateMarkdownColorStyles}
                      onMarkdownEditingChange={handleMarkdownEditingChange}
                      onGeometryPreviewChange={(preview) => {
                        if (selectedPage !== undefined)
                          updateGeometryPreview(selectedPage.id, preview);
                      }}
                      onLaserPointerChange={(pointers) => {
                        if (selectedPage !== undefined)
                          updateLaserPointers(selectedPage.id, pointers);
                      }}
                      onElementsChange={(elements, layers, change, pageSlots) => {
                        if (selectedPage === undefined) return;
                        updatePage(
                          selectedPage.id,
                          (page) => {
                            const markdown = Object.fromEntries(
                              markdownSourceIds(elements).map((id) => [
                                id,
                                page.markdown[id] ?? "",
                              ]),
                            );
                            return {
                              ...page,
                              ...(layers ? { layers } : {}),
                              ...(pageSlots ? { pageSlots } : {}),
                              canvas: elements,
                              markdown,
                            };
                          },
                          change,
                        );
                      }}
                      onMarkdownSourceChange={(elementId, source) => {
                        if (selectedPage !== undefined)
                          updateMarkdown(selectedPage.id, elementId, source);
                      }}
                      onMarkdownCommit={(elementId, source) => {
                        if (selectedPage !== undefined)
                          updateMarkdown(selectedPage.id, elementId, source, true);
                      }}
                      loadImageAsset={(asset) =>
                        selectedSection === undefined || selectedPage === undefined
                          ? Promise.reject(new Error("Page is unavailable"))
                          : fetchImageAsset(selectedSection.manifest.id, selectedPage.id, asset)
                      }
                      saveImageAsset={(blob) =>
                        selectedSection === undefined || selectedPage === undefined
                          ? Promise.reject(new Error("Page is unavailable"))
                          : uploadImageAsset(selectedSection.manifest.id, selectedPage.id, blob)
                      }
                      restoreImageAssets={(assets) =>
                        selectedSection === undefined || selectedPage === undefined
                          ? Promise.reject(new Error("Page is unavailable"))
                          : restoreImageAssets(selectedSection.manifest.id, selectedPage.id, assets)
                      }
                      loadPictureInPictureImageAsset={(sectionId, pageId, asset) =>
                        fetchImageAsset(sectionId, pageId, asset)
                      }
                      onOperationError={handleCanvasOperationError}
                      templates={templateServices}
                      stamps={stampServices}
                      onSavePageAsTemplate={() => {
                        const target = templateTargetRef.current;
                        if (target === undefined || selectedPageData === undefined) return;
                        setTemplateRequest({
                          kind: "save",
                          defaultName: target.title,
                          content: {
                            scope: "page",
                            ...(selectedPageData.layers === undefined
                              ? {}
                              : { layers: selectedPageData.layers }),
                            canvas: selectedPageData.canvas,
                            markdown: selectedPageData.markdown,
                            source: { sectionId: target.sectionId, pageId: target.pageId },
                          },
                        });
                      }}
                    />
                  )}
                </MarkdownTemplateContext.Provider>
              </KanbanBoardContext.Provider>
            </CanvasTagContext.Provider>
          </TagRegistryContext.Provider>
        </PageLinkContext.Provider>
      </AppNavigation>
      <TagRegistryContext.Provider value={tagRegistry}>
        {canvasTags.dialogs}
      </TagRegistryContext.Provider>
      <PageKeyDialog
        open={pageKeyPage !== undefined && !clientReadOnly}
        pageTitle={shownPageKeyPage?.page.title ?? ""}
        pageKey={shownPageKeyPage?.pageKey}
        takenKeys={shownPageKeyPage?.takenKeys ?? EMPTY_KEYS}
        disabled={mutationDisabled}
        onCancel={() => setPageKeyTarget(undefined)}
        onSubmit={async (pageKey) => {
          if (pageKeyTarget === undefined) return;
          const failures = await setPageKey(pageKeyTarget.sectionId, pageKeyTarget.pageId, pageKey);
          setPageKeyTarget(undefined);
          if (failures !== undefined) reportTagRewriteFailures(failures);
        }}
      />
      <BoundedPageDialog
        open={
          boundedPageSection !== undefined && boundedPageSection === selectedSection?.manifest.id
        }
        disabled={mutationDisabled}
        onCancel={() => setBoundedPageSection(undefined)}
        onCreate={(preset, flow) => {
          setBoundedPageSection(undefined);
          if (mutationDisabled || boundedPageSection !== selectedSection?.manifest.id) return;
          if (navigationOverlay) closeNavigation({ restoreFocus: false });
          createPage(undefined, preset, flow);
        }}
      />
      <PdfPageDialog
        open={pdfPageSection !== undefined && pdfPageSection === selectedSection?.manifest.id}
        disabled={mutationDisabled}
        onCancel={() => setPdfPageSection(undefined)}
        onCreate={async (request) => {
          await createPdfPage(request);
          setPdfPageSection(undefined);
          if (navigationOverlay) closeNavigation({ restoreFocus: false });
        }}
      />
      <TemplateDialog
        request={templateRequest}
        theme={applicationPreferences.theme}
        readOnly={clientReadOnly}
        onClose={() => setTemplateRequest(undefined)}
      />
      <PageLinkDialog
        prompt={pageLinkPrompt}
        restoreDisabled={mutationDisabled}
        busy={busy}
        onOpenPage={openLinkedPage}
        onRestore={restoreLinkedPage}
        onClose={() => setPageLinkPrompt(undefined)}
      />
      {cardTemplateDialogs}
      <MarkdownTemplatesDialog
        open={markdownTemplatesOpen && !clientReadOnly}
        templates={markdownTemplates}
        onSave={saveMarkdownTemplate}
        onDelete={deleteMarkdownTemplate}
        onClose={() => setMarkdownTemplatesOpen(false)}
      />
      <ConfirmationDialog
        open={pendingDeletion !== undefined}
        title={pendingDeletion?.kind === "section" ? "Delete section?" : "Delete page?"}
        description={
          pendingDeletion?.kind === "section" ? (
            <>
              Move <strong>“{pendingDeletion.title}”</strong> and its {pendingDeletion.pageCount}{" "}
              {pendingDeletion.pageCount === 1 ? "page" : "pages"} to the recycle bin? You can
              restore them from the bin in the sidebar footer.
            </>
          ) : pendingDeletion === undefined ? (
            ""
          ) : (
            <>
              Move <strong>“{pendingDeletion.title}”</strong> to the recycle bin? You can restore it
              from the bin in the sidebar footer.
            </>
          )
        }
        confirmLabel={pendingDeletion?.kind === "section" ? "Delete section" : "Delete page"}
        busyLabel="Deleting…"
        busy={busy}
        onConfirm={confirmPendingDeletion}
        onCancel={() => setPendingDeletion(undefined)}
        fallbackFocus={deletionDialogFallbackFocus}
      />
      <ConfirmationDialog
        open={pendingPurge !== undefined}
        title={pendingPurge?.kind === "empty" ? "Empty recycle bin?" : "Delete forever?"}
        description={
          pendingPurge === undefined ? (
            ""
          ) : pendingPurge.kind === "empty" ? (
            <>
              Permanently delete {pendingPurge.count === 1 ? "the" : `all ${pendingPurge.count}`}{" "}
              {pendingPurge.count === 1 ? "item" : "items"} in the recycle bin? This cannot be
              undone.
            </>
          ) : (
            <>
              Permanently delete <strong>“{pendingPurge.item.title}”</strong>
              {pendingPurge.item.kind === "section" ? " and its pages" : ""}? This cannot be undone.
            </>
          )
        }
        confirmLabel={pendingPurge?.kind === "empty" ? "Empty bin" : "Delete forever"}
        busyLabel="Deleting…"
        busy={busy}
        onConfirm={confirmPendingPurge}
        onCancel={() => setPendingPurge(undefined)}
        fallbackFocus={() => recycleBinRef.current?.querySelector("summary")}
      />
      <KeyboardShortcutsDialog
        open={keyboardShortcutsOpen}
        bindings={keyboardShortcuts}
        readOnly={clientReadOnly}
        onChange={saveKeyboardShortcuts}
        onClose={() => setKeyboardShortcutsOpen(false)}
        fallbackFocus={() => sectionSettingsRef.current?.querySelector("summary")}
      />
    </main>
  );

  return (
    <KeyboardShortcutsContext.Provider value={keyboardShortcuts}>
      {notebookApp}
      {/* Outside the app element, so using a reminder does not dismiss the menus open below it. */}
      <TodoReminders
        username={authenticatedUsername}
        enabled={todoAvailable}
        refreshRevision={eventRevisions.todo}
        navigationDisabled={navigationDisabled}
        onSeeTask={openReminderTask}
      />
    </KeyboardShortcutsContext.Provider>
  );
}

async function fetchSynchronizationStatus(): Promise<SynchronizationStatusResponse> {
  return requestJson<SynchronizationStatusResponse>("/api/sync/status", { method: "GET" });
}

function synchronizationStatusDescription(status: SynchronizationStatus): string {
  switch (status) {
    case "connecting":
      return "Connecting to the notebook host.";
    case "waiting-for-slot":
      return "The host is at its connection limit. Retrying automatically.";
    case "synchronized":
      return "Connected to the notebook host. Page changes sync automatically.";
    case "offline":
      return "Connection lost. Your edits stay in this browser and sync when the host reconnects.";
    case "error":
      return "Unable to sync with the host. Reload the page if the problem continues.";
    case "host-disconnected":
      return "The host disconnected. This page is read-only until it reconnects.";
    case "project-reloaded":
      return "Reloading this page after the project changed on the host.";
    case "page-deleted":
      return "This page has been deleted from the notebook.";
    case "host-stopped":
      return "The host has stopped. This page is read-only.";
    case "session-revoked":
      return "You were signed out. Sign in again to continue editing.";
    case "version-mismatch":
      return "The host needs a SquillPad update. Your edits stay in this browser and sync after the update and page reload.";
  }
}

/** Live page connection; LAN sharing and disk saves have their own header statuses. */
export function synchronizationStatusTooltip(
  status: SynchronizationStatus,
  lanSharingEnabled?: boolean,
): string {
  const sharing =
    lanSharingEnabled === false && status === "synchronized"
      ? "\nLAN sharing is off. Other devices cannot access this notebook."
      : "";
  return `${synchronizationStatusDescription(status)}${sharing}`;
}

function saveStatusLabel(status: SaveStatus, dirty = false): string {
  switch (status) {
    case "saving":
      return "Saving…";
    case "saved":
      return dirty ? "Unsaved" : "Saved";
    case "error":
      return "Save failed";
  }
}

/** Describes whether the selected page's changes are written to the project files on disk. */
export function saveStatusTooltip(
  status: SaveStatus,
  dirty: boolean,
  lanSharingEnabled: boolean | undefined,
  manualSaveActive: boolean,
): string {
  let description: string;
  if (manualSaveActive) {
    description =
      status === "error"
        ? "Unable to save to disk. Select to retry."
        : "Unsaved changes. Select to save now or wait for autosave.";
  } else {
    switch (status) {
      case "saving":
        description = "Saving changes to disk.";
        break;
      case "saved":
        description = dirty ? "Changes are waiting to be saved." : "All changes saved to disk.";
        break;
      case "error":
        description = "Unable to save to disk.";
        break;
    }
    if (lanSharingEnabled === true) {
      description += "\nSaving is automatic while LAN sharing is on.";
    }
  }
  return description;
}

interface KeyboardLock {
  lock?(keyCodes?: readonly string[]): Promise<void>;
  unlock?(): void;
}

function keyboardLock(): KeyboardLock | undefined {
  return typeof navigator === "undefined"
    ? undefined
    : (navigator as Navigator & { readonly keyboard?: KeyboardLock }).keyboard;
}

/**
 * In native fullscreen the browser exits on Escape before the page sees it. Where the Keyboard
 * Lock API exists, Escape reaches the page so it closes the top-most surface first; holding
 * Escape still leaves fullscreen.
 */
function lockEscapeKey(): void {
  try {
    void keyboardLock()
      ?.lock?.(["Escape"])
      .catch(() => undefined);
  } catch {
    // Browsers without the API keep their own Escape behavior.
  }
}

function unlockEscapeKey(): void {
  try {
    keyboardLock()?.unlock?.();
  } catch {
    // Nothing is locked where the API is missing.
  }
}
