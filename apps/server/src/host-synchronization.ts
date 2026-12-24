import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import type { Server, IncomingMessage } from "node:http";

import {
  createCanvasRecordSerializer,
  DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
  isAutosaveIntervalSeconds,
  isNativeDiagramMember,
  type CanvasLayer,
  type CanvasRecord,
  type AutosaveIntervalSeconds,
  type NotebookHierarchy,
} from "@squillpad/core-model";
import {
  applyPageMutation,
  createPageDocument,
  decodePagePersistencePayload,
  decodeDiagramReservationMessage,
  encodeDiagramReservationMessage,
  DIAGRAM_RESERVATION_MESSAGE,
  DiagramUpdateAdmission,
  encodePagePersistenceMessage,
  materializePageDocument,
  observePageProjection,
  parsePageRoomId,
  pageRoomId,
  reconcilePageContentById,
  HOST_STOPPED_CLOSE_CODE,
  HOST_STOPPED_CLOSE_REASON,
  SESSION_REVOKED_CLOSE_REASON,
  REPOSITORY_OPERATION_CLOSE_CODE,
  REPOSITORY_OPERATION_CLOSE_REASON,
  PROJECT_RELOADED_CLOSE_CODE,
  PROJECT_RELOADED_CLOSE_REASON,
  PAGE_DELETED_CLOSE_CODE,
  PAGE_UNAVAILABLE_CLOSE_CODE,
  PAGE_PERSISTENCE_MESSAGE,
  PAGE_SYNC_SUBPROTOCOL,
  CLIENT_LIMIT_CLOSE_CODE,
  CLIENT_LIMIT_CLOSE_REASON,
  DEFAULT_CLIENT_LIMIT,
  isClientLimit,
  updateMarkdownSource,
  type PagePersistenceSnapshot,
  type SynchronizedPageContent,
  PROJECT_EVENTS_PATH,
  type ProjectEventDomain,
} from "@squillpad/synchronization";
import {
  cleanupRuntimeCache,
  type NotebookHealthChange,
  type RuntimeCacheCleanupResult,
  type ProjectHierarchyService,
  type StoredPageContent,
} from "@squillpad/storage";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { Awareness, applyAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import * as Y from "yjs";

import type { AuthenticationService } from "./authentication.js";
import {
  CanonicalFileWatcher,
  canonicalRelativePath,
  isManifestPath,
  isWithin,
  pageIdentityFromCanonicalPath,
  type CanonicalFileMap,
} from "./live/canonical-file-watcher.js";
import { EXTERNAL_CANONICAL_ORIGIN, PagePersistenceScheduler } from "./live/page-persistence.js";

import {
  capturePageRevision,
  clearIdleTimer,
  disposeRoom,
  pagePersistenceSnapshot,
  reconcileBoundedPage,
  roomIsDirty,
  samePageContent,
  type HostPageRoom,
} from "./live/page-room.js";
import {
  MESSAGE_AWARENESS,
  MESSAGE_QUERY_AWARENESS,
  MESSAGE_SYNC,
  awarenessClientIds,
  awarenessMessage,
  closeWithReason,
  rawBytes,
  roomFromUrl,
  send,
  sendAwareness,
  sendSyncStepOne,
  syncUpdateMessage,
} from "./live/page-sync-messages.js";
import { ProjectPresenceRoster, type ProjectPresenceMember } from "./live/project-presence.js";
import {
  loadRuntimeDocument,
  prepareRuntimeFiles,
  quarantineRuntimeFiles,
  readSynchronizationGeneration,
  runtimeFileNames,
  writeSynchronizationGeneration,
} from "./live/runtime-page-store.js";
import { consoleLogger, type StructuredLogger } from "./logging.js";
import { PageActivityIndex } from "./page-activity.js";
import { TagRegistry, hasSourceTags, type TagRegistryPageContent } from "./tag-registry.js";
import { isLoopbackAddress } from "./security.js";
import {
  DiagramReservations,
  fenceExternalDiagramChanges,
  type DiagramMutationReceipt,
} from "./live/diagram-reservations.js";

export type { CanonicalMaterializationStatus } from "./live/page-room.js";
export type { ProjectPresenceMember } from "./live/project-presence.js";

/** Origin of host edits that keep `[[Page]]` links pointing at renamed or moved pages. */
const PAGE_LINK_REWRITE_ORIGIN = "page-link-rewrite";
const CANONICAL_RESCAN_DELAY_MS = 80;
const IDLE_ROOM_RELEASE_MS = 30_000;
const MAX_PENDING_INBOUND_BYTES = 8 * 1024 * 1024;
const MAX_MESSAGES_PER_SECOND = 200;

export type CanonicalPageStatus = PagePersistenceSnapshot;

export interface HostSynchronizationStatus {
  readonly activeRooms: number;
  readonly connectedClients: number;
  readonly clientSlotsUsed: number;
  readonly clientLimit: number;
  readonly synchronizationGeneration: string;
  readonly canonical?: Readonly<Record<string, CanonicalPageStatus>>;
  readonly canonicalError?: string;
  readonly hierarchyRevision?: number;
}

export interface HostSynchronizationOptions {
  readonly hierarchy: ProjectHierarchyService;
  readonly projectId: string;
  readonly projectRoot: string;
  readonly sharingEnabled?: boolean;
  readonly clientLimit?: number;
  readonly autosaveIntervalSeconds?: AutosaveIntervalSeconds;
  readonly materializePage?: (
    sectionId: string,
    pageId: string,
    content: StoredPageContent,
  ) => Promise<void>;
  readonly materializeDelayMs?: number;
  readonly runtimeFlushDelayMs?: number;
  readonly runtimeFlushSizeBytes?: number;
  readonly canonicalRescanDelayMs?: number;
  /** How long a clean room stays loaded after its last client leaves. */
  readonly idleRoomReleaseMs?: number;
  readonly logger?: StructuredLogger;
  readonly onProjectChange?: (domains: readonly ProjectEventDomain[]) => void;
  /** Reports canonical and asset changes that cached health summaries must measure again. */
  readonly onHealthChange?: (change: NotebookHealthChange) => void;
}

/**
 * Owns live page rooms: client admission and the Yjs wire protocol, room loading, idle release,
 * deletion and reload, and the serialized canonical operations that coordinate them. Saving is
 * delegated to `PagePersistenceScheduler`, external file changes to `CanonicalFileWatcher`.
 *
 * `close` owns shutdown and runs in this order: stop admitting work, wait for running canonical
 * operations, stop watching files, disconnect clients, drain each room's writes with a final
 * save, release room documents, then close the WebSocket server.
 */
export class HostSynchronizationService {
  /** Page modification times and last editors, updated by every canonical page save. */
  readonly pageActivity: PageActivityIndex;
  /** Page IDs, source tags and reference counts from canonical pages and live rooms. */
  readonly tagRegistry: TagRegistry;
  readonly #options: HostSynchronizationOptions;
  readonly #logger: StructuredLogger;
  readonly #rooms = new Map<string, Promise<HostPageRoom>>();
  /** Rooms released while clean; their runtime state matched canonical files at release. */
  readonly #releasedRooms = new Set<string>();
  readonly #pageStatuses = new Map<string, CanonicalPageStatus>();
  readonly #webSockets = new WebSocketServer({
    noServer: true,
    maxPayload: 8 * 1024 * 1024,
    perMessageDeflate: false,
    handleProtocols: (protocols) =>
      protocols.has(PAGE_SYNC_SUBPROTOCOL) ? PAGE_SYNC_SUBPROTOCOL : false,
  });
  readonly #watcher: CanonicalFileWatcher;
  readonly #persistence: PagePersistenceScheduler;
  /**
   * Reasons canonical saves are blocked, keyed by path, or by "project" for an unreadable
   * hierarchy and "rescan" for a failed scan.
   */
  readonly #canonicalErrors = new Map<string, string>();
  readonly #presence = new ProjectPresenceRoster();
  readonly #watchReady: Promise<void>;
  #projectId: string;
  #canonicalOperations: Promise<void> = Promise.resolve();
  #hierarchyDeletion: Promise<void> | undefined;
  #hierarchyRevision = 0;
  #closed = false;
  #notifyClientsOnClose = false;
  #connectedClients = 0;
  readonly #manualSaves = new WeakSet<WebSocket>();
  /** The signed-in profile of each client socket, or null for the host or an anonymous client. */
  readonly #clientEditors = new WeakMap<WebSocket, string | null>();
  readonly #diagramSessions = new WeakMap<WebSocket, string>();
  readonly #diagramReceipts = new Map<string, DiagramMutationReceipt>();
  readonly #httpPageWrites = new Set<string>();
  #localClientCount = 0;
  #clientLimit: number;
  #sharingEnabled: boolean;
  #sharingTransition: Promise<void> = Promise.resolve();
  #repositoryOperationActive = false;
  #runtimeCleanup: Promise<RuntimeCacheCleanupResult> | undefined;
  #synchronizationGeneration: string = randomUUID();

  constructor(options: HostSynchronizationOptions) {
    this.#options = options;
    this.pageActivity = new PageActivityIndex(options.projectRoot);
    this.tagRegistry = new TagRegistry(
      {
        loadHierarchy: () => options.hierarchy.loadCached(),
        loadCanonicalPage: (sectionId, pageId) => options.hierarchy.loadPage(sectionId, pageId),
        loadLivePages: (pageIds) => this.#projectedPageContent(pageIds),
      },
      { onChange: () => options.onProjectChange?.(["tags"]) },
    );
    this.#projectId = options.projectId;
    this.#logger = options.logger ?? consoleLogger;
    this.#sharingEnabled = options.sharingEnabled ?? true;
    this.#clientLimit = options.clientLimit ?? DEFAULT_CLIENT_LIMIT;
    if (!isClientLimit(this.#clientLimit)) {
      throw new Error("Client limit must be a whole number between 1 and 20");
    }
    const autosaveIntervalSeconds =
      options.autosaveIntervalSeconds ?? DEFAULT_AUTOSAVE_INTERVAL_SECONDS;
    if (!isAutosaveIntervalSeconds(autosaveIntervalSeconds)) {
      throw new Error("Autosave interval must be one of the supported project intervals");
    }
    this.#watcher = new CanonicalFileWatcher({
      projectRoot: options.projectRoot,
      rescanDelayMs: options.canonicalRescanDelayMs ?? CANONICAL_RESCAN_DELAY_MS,
      isActive: () => !this.#closed,
      // Local saves wait for the rescan so they cannot overwrite an external change.
      onEvent: () => {
        for (const roomPromise of this.#rooms.values()) {
          void roomPromise.then(
            (room) => this.#persistence.cancelScheduled(room),
            () => undefined,
          );
        }
      },
      onRescanDue: () => {
        void this.#serializeCanonicalOperation(() => this.#rescanCanonicalFiles());
      },
      onWatchError: (directory, message) => {
        this.#canonicalErrors.set(directory, message);
        // External changes may go unobserved until watching recovers.
        this.#canonicalChanged({ all: true });
        this.#projectChanged(["health", "persistence"]);
      },
      onWatchRecovered: (directory) => this.#clearCanonicalError(directory),
    });
    this.#persistence = new PagePersistenceScheduler(
      {
        logger: this.#logger,
        projectId: () => this.#projectId,
        sharingEnabled: () => this.#sharingEnabled,
        closed: () => this.#closed,
        canonicalBlocker: () => firstError(this.#canonicalErrors),
        externalChangesPending: () => this.#watcher.busy,
        writeCanonical: (room, content) => this.#writeCanonical(room, content),
        publish: (room) => this.#publishRoomStatus(room),
      },
      {
        autosaveIntervalSeconds,
        ...(options.materializeDelayMs === undefined
          ? {}
          : { materializeDelayMs: options.materializeDelayMs }),
        ...(options.runtimeFlushDelayMs === undefined
          ? {}
          : { runtimeFlushDelayMs: options.runtimeFlushDelayMs }),
        ...(options.runtimeFlushSizeBytes === undefined
          ? {}
          : { runtimeFlushSizeBytes: options.runtimeFlushSizeBytes }),
      },
    );
    this.#watchReady = this.#initialize();
  }

  attach(
    server: Server,
    guard: (request: IncomingMessage, websocket: boolean) => number | undefined,
    authentication?: AuthenticationService,
    projectEventsAttached = false,
  ): void {
    server.on("upgrade", (request, socket, head) => {
      if (projectEventsAttached && request.url === PROJECT_EVENTS_PATH) return;
      // A client can reset the socket before ws has attached its own listener.
      socket.on("error", () => undefined);
      const rejected = guard(request, true);
      if (rejected !== undefined) {
        socket.end(
          `HTTP/1.1 ${rejected} Request denied\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        );
        return;
      }
      const closeAfterUpgrade = (code: number, reason: string) =>
        this.#webSockets.handleUpgrade(request, socket, head, (client) => {
          client.close(code, reason);
        });
      const offered = request.headers["sec-websocket-protocol"]?.split(/\s*,\s*/) ?? [];
      if (!offered.includes(PAGE_SYNC_SUBPROTOCOL)) {
        socket.end(
          "HTTP/1.1 403 Incompatible synchronization version\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        return;
      }
      if (this.#repositoryOperationActive) {
        closeAfterUpgrade(REPOSITORY_OPERATION_CLOSE_CODE, REPOSITORY_OPERATION_CLOSE_REASON);
        return;
      }
      const roomId = roomFromUrl(request.url);
      if (roomId === undefined) {
        socket.destroy();
        return;
      }
      const identity = parsePageRoomId(roomId);
      if (identity === undefined || identity.generation !== this.#synchronizationGeneration) {
        closeAfterUpgrade(PROJECT_RELOADED_CLOSE_CODE, PROJECT_RELOADED_CLOSE_REASON);
        return;
      }
      if (identity.projectId !== this.#projectId) {
        closeAfterUpgrade(PAGE_UNAVAILABLE_CLOSE_CODE, "Synchronization room unavailable");
        return;
      }
      const localClient = isLoopbackAddress(request.socket.remoteAddress);
      if (this.#connectionLimitReached(localClient)) {
        // Browsers cannot read the status of a rejected WebSocket handshake.
        this.#webSockets.handleUpgrade(request, socket, head, (client) =>
          closeAtClientLimit(client),
        );
        return;
      }
      this.#webSockets.handleUpgrade(request, socket, head, (client) => {
        this.#clientEditors.set(client, authentication?.sessionUsername(request, true) ?? null);
        this.#diagramSessions.set(
          client,
          authentication?.synchronizationSessionIdentity(request) ?? "local",
        );
        const authorized = () => authentication?.acceptsRequest(request, true) ?? true;
        const hostAuthorized = () =>
          localClient && (authentication?.isHostRequest(request, true) ?? true);
        const revoke = () => {
          if (!authorized()) client.close(HOST_STOPPED_CLOSE_CODE, SESSION_REVOKED_CLOSE_REASON);
        };
        const unsubscribe = authentication?.onSessionsRevoked(revoke);
        client.once("close", () => unsubscribe?.());
        void this.#accept(client, roomId, localClient, authorized, hostAuthorized).catch(() => {
          this.#logger.warn("sync.room_unavailable", {
            pageId: parsePageRoomId(roomId)?.pageId,
            roomId,
          });
          client.close(PAGE_UNAVAILABLE_CLOSE_CODE, "Synchronization room unavailable");
        });
      });
    });
  }

  status(): HostSynchronizationStatus {
    const canonical = Object.fromEntries(this.#pageStatuses.entries());
    const canonicalError = firstError(this.#canonicalErrors);
    return {
      activeRooms: this.#rooms.size,
      connectedClients: this.#connectedClients,
      clientSlotsUsed: this.#connectedClients + (this.#localClientCount === 0 ? 1 : 0),
      clientLimit: this.#clientLimit,
      synchronizationGeneration: this.#synchronizationGeneration,
      ...(this.#pageStatuses.size === 0 ? {} : { canonical }),
      ...(canonicalError === undefined ? {} : { canonicalError }),
      ...(this.#hierarchyRevision === 0 ? {} : { hierarchyRevision: this.#hierarchyRevision }),
    };
  }

  /** Updates the process-local maximum without changing canonical project data. */
  setClientLimit(limit: number): void {
    if (!isClientLimit(limit)) {
      throw new Error("Client limit must be a whole number between 1 and 20");
    }
    this.#clientLimit = limit;
    this.#projectChanged(["sharing"]);
  }

  /** Resolves after the initial canonical snapshot and filesystem watchers are ready. */
  async ready(): Promise<void> {
    await this.#watchReady;
  }

  /** Saves every loaded room after its queued writes, failing if any room cannot be saved. */
  async flush(): Promise<void> {
    await this.#watchReady.catch(() => undefined);
    await this.#hierarchyDeletion;
    const rooms = await this.#loadedRooms();
    // Wait for every room, so callers can release rooms even when one of them fails to save.
    const saves = await Promise.allSettled(rooms.map((room) => this.#persistence.flush(room)));
    for (const save of saves) if (save.status === "rejected") throw save.reason;
  }

  /** The legacy whole-page HTTP writer cannot overwrite a committed or newly inserted diagram. */
  saveOrdinaryPageContent(
    sectionId: string,
    pageId: string,
    canvas: readonly CanvasRecord[],
    markdown: Readonly<Record<string, string>>,
    layers?: readonly CanvasLayer[],
    pageSlots?: readonly string[],
  ): Promise<StoredPageContent> {
    return this.#serializeCanonicalOperation(async () => {
      this.#httpPageWrites.add(pageId);
      try {
        const canonical = await this.#options.hierarchy.loadPage(sectionId, pageId);
        const room = await this.#roomForPage(pageId);
        const current = room ? capturePageRevision(room).content.canvas : canonical.canvas;
        if ([...current, ...canonical.canvas, ...canvas].some(isNativeDiagramMember))
          throw new Error("Pages with attached diagrams require live guarded editing.");
        return await this.#options.hierarchy.savePageContent(
          sectionId,
          pageId,
          canvas,
          markdown,
          layers,
          pageSlots,
        );
      } finally {
        this.#httpPageWrites.delete(pageId);
      }
    });
  }

  /** Enables or disables remote LAN clients while keeping the local host room alive. */
  async setSharingEnabled(enabled: boolean): Promise<void> {
    if (typeof enabled !== "boolean") throw new Error("Sharing state must be a boolean");
    const transition = this.#sharingTransition.then(async () => {
      if (enabled === this.#sharingEnabled) return;
      if (!enabled) {
        this.#sharingEnabled = false;
        for (const room of await this.#loadedRooms()) {
          for (const client of room.clients) {
            if (!room.localClients.has(client)) closeSharingClient(client);
          }
        }
        await this.flush();
        return;
      }
      await this.flush();
      this.#sharingEnabled = true;
    });
    this.#sharingTransition = transition.catch(() => undefined);
    await transition;
  }

  /** Updates the project autosave interval used while LAN sharing is disabled. */
  setAutosaveIntervalSeconds(seconds: AutosaveIntervalSeconds): void {
    if (!isAutosaveIntervalSeconds(seconds)) {
      throw new Error("Autosave interval must be one of the supported project intervals");
    }
    this.#persistence.setAutosaveIntervalSeconds(seconds, this.#rooms.values());
  }

  /** Saves one loaded page immediately, including its runtime baseline. */
  async flushPage(pageId: string): Promise<void> {
    await this.#hierarchyDeletion;
    const room = await this.#roomForPage(pageId);
    if (room === undefined) throw new Error("The page room is unavailable. Try again.");
    await this.#persistence.flush(room);
  }

  /** Keeps the watcher from observing a confirmed deletion before its rooms are retired. */
  runHierarchyMutation<T extends NotebookHierarchy>(
    mutate: () => Promise<T>,
    deletion?: { readonly sectionId: string; readonly pageId?: string },
  ): Promise<T> {
    const operation = this.#serializeCanonicalOperation(async () => {
      if (this.#closed || this.#repositoryOperationActive) {
        throw new Error("The host is stopping or busy with a repository snapshot");
      }
      if (deletion === undefined) {
        const next = await mutate();
        const sectionsByPage = new Map(
          next.sections.flatMap(({ manifest }) =>
            manifest.pageIds.map((pageId) => [pageId, manifest.id] as const),
          ),
        );
        for (const room of await this.#loadedRooms()) {
          const sectionId = sectionsByPage.get(room.identity.pageId);
          if (sectionId !== undefined && room.sectionId !== sectionId) {
            room.sectionId = sectionId;
            invalidateCanonicalSave(room);
          }
        }
        this.tagRegistry.invalidate({ hierarchy: true });
        return next;
      }
      await this.#watchReady;
      this.#hierarchyDeletion = operation.then(
        () => undefined,
        () => undefined,
      );
      const rooms: HostPageRoom[] = [];
      try {
        const pageIds =
          deletion.pageId === undefined
            ? await this.#options.hierarchy
                .loadSectionPageIds(deletion.sectionId)
                .catch(() => undefined)
            : [deletion.pageId];
        for (const room of await this.#loadedRooms()) {
          if (
            !pageIds?.includes(room.identity.pageId) &&
            (deletion.pageId !== undefined || room.sectionId !== deletion.sectionId)
          )
            continue;
          rooms.push(room);
        }
        // Deleted pages go to the recycle bin, so save their latest live edits first. A page that
        // cannot be saved is still deleted with its last canonical content.
        await Promise.all(
          rooms.map((room) => this.#persistence.flush(room).catch(() => undefined)),
        );
        for (const room of rooms) room.deletionState = "pending";
        await Promise.all(rooms.map((room) => room.pendingWrites));
        const next = await mutate();
        const remaining = new Set(next.sections.flatMap((section) => section.manifest.pageIds));
        const retired = rooms.filter((room) => !remaining.has(room.identity.pageId));
        for (const room of retired) this.#retireDeletedRoom(room);
        for (const pageId of pageIds ?? []) {
          if (!remaining.has(pageId)) {
            this.#clearPageErrors(pageId);
            this.#clearDiagramReceipts(
              pageRoomId(this.#synchronizationGeneration, this.#projectId, pageId),
            );
          }
        }
        for (const room of retired) this.#clearPageErrors(room.identity.pageId);
        const directory = join(
          this.#options.projectRoot,
          "sections",
          deletion.sectionId,
          ...(deletion.pageId === undefined ? [] : ["pages", deletion.pageId]),
        );
        for (const path of this.#canonicalErrors.keys()) {
          if (isWithin(directory, resolve(this.#options.projectRoot, path))) {
            this.#canonicalErrors.delete(path);
          }
        }
        await Promise.all(retired.map((room) => room.pendingWrites));
        for (const room of retired) disposeRoom(room);
        return next;
      } finally {
        for (const room of rooms) {
          if (room.deletionState === "pending") delete room.deletionState;
        }
        this.tagRegistry.invalidate({ hierarchy: true });
        // On either outcome, reconcile the resulting disk state and refresh directory watches.
        await this.#rescanCanonicalFiles();
        this.#hierarchyDeletion = undefined;
      }
    });
    return operation;
  }

  /**
   * Applies a Markdown rewrite to every loaded page room as a host edit that clients receive and
   * autosave persists, and returns those rooms' page IDs. Callers rewrite other pages on disk.
   * Call only from inside a serialized hierarchy mutation.
   */
  rewriteLoadedMarkdown(
    rewrite: (source: string) => string | undefined,
  ): Promise<ReadonlySet<string>> {
    return this.rewriteLoadedContent((_pageId, content) => {
      const markdown: Record<string, string> = {};
      for (const [objectId, source] of Object.entries(content.markdown)) {
        const next = rewrite(source);
        if (next !== undefined) markdown[objectId] = next;
      }
      return { markdown };
    }, PAGE_LINK_REWRITE_ORIGIN);
  }

  /**
   * Applies a content rewrite to every loaded page room, as {@link rewriteLoadedMarkdown} does,
   * and returns those rooms' page IDs, including rooms whose rewrite failed. Record updates are
   * validated and applied together; a page whose rewrite fails is left unchanged and its ID is
   * added to `failed` when given. Call only from inside a serialized hierarchy mutation.
   */
  async rewriteLoadedContent(
    rewrite: (pageId: string, content: SynchronizedPageContent) => LoadedPageRewrite | undefined,
    origin: string,
    failed?: Set<string>,
  ): Promise<ReadonlySet<string>> {
    const pageIds = new Set<string>();
    for (const room of await this.#loadedRooms()) {
      if (room.deletionState !== undefined) continue;
      pageIds.add(room.identity.pageId);
      try {
        applyLoadedPageRewrite(
          room.document,
          rewrite(room.identity.pageId, materializePageDocument(room.document)),
          origin,
        );
      } catch {
        failed?.add(room.identity.pageId);
      }
    }
    return pageIds;
  }

  /**
   * Applies a content rewrite to one loaded page room. Returns false, without calling `rewrite`,
   * when the page has no loaded room so the caller edits its canonical files instead. Call only
   * from inside a serialized hierarchy mutation.
   */
  async rewriteLoadedPage(
    pageId: string,
    rewrite: (content: SynchronizedPageContent) => LoadedPageRewrite | undefined,
    origin: string,
  ): Promise<boolean> {
    for (const room of await this.#loadedRooms()) {
      if (room.deletionState !== undefined || room.identity.pageId !== pageId) continue;
      applyLoadedPageRewrite(
        room.document,
        rewrite(materializePageDocument(room.document)),
        origin,
      );
      return true;
    }
    return false;
  }

  /** Returns the current content of loaded pages, keyed by page ID. */
  async loadedPageContent(
    pageIds?: ReadonlySet<string>,
  ): Promise<ReadonlyMap<string, SynchronizedPageContent>> {
    const result = new Map<string, SynchronizedPageContent>();
    for (const room of await this.#loadedRooms()) {
      if (
        room.deletionState !== undefined ||
        (pageIds !== undefined && !pageIds.has(room.identity.pageId))
      )
        continue;
      try {
        result.set(room.identity.pageId, materializePageDocument(room.document));
      } catch {
        // An unreadable room is skipped; its page is read from canonical files instead.
      }
    }
    return result;
  }

  /**
   * Duplicates pages from one capture of their loaded rooms without flushing or marking them saved.
   * Each receipt is a room revision a client observed after sending its edits on that page's socket.
   */
  runPageDuplication<T>(
    scope: () => Promise<readonly string[]>,
    receipts: ReadonlyMap<string, number>,
    duplicate: (content: ReadonlyMap<string, StoredPageContent>) => Promise<T>,
  ): Promise<T> {
    return this.#serializeCanonicalOperation(async () => {
      if (this.#closed || this.#repositoryOperationActive) {
        throw new Error("The host is stopping or busy with a repository snapshot");
      }
      const pageIds = new Set(await scope());
      const loaded = new Map<string, HostPageRoom>();
      for (const room of await this.#loadedRooms()) {
        if (room.deletionState === undefined) loaded.set(room.identity.pageId, room);
      }
      for (const [pageId, revision] of receipts) {
        const room = loaded.get(pageId);
        if (room === undefined || room.dirtyRevision < revision) {
          throw new Error("A page being duplicated is unavailable. Try again.");
        }
      }
      // Capture synchronously so every loaded page reflects the same moment.
      const content = new Map<string, StoredPageContent>();
      for (const pageId of pageIds) {
        const room = loaded.get(pageId);
        if (room !== undefined) content.set(pageId, materializePageDocument(room.document));
      }
      try {
        return await duplicate(content);
      } finally {
        this.tagRegistry.invalidate({ hierarchy: true });
      }
    });
  }

  /** Quiesces live page rooms until one repository mutation completes. */
  async beginRepositoryOperation(): Promise<() => void> {
    if (this.#repositoryOperationActive) {
      throw new Error("Another repository snapshot operation is already running");
    }
    this.#repositoryOperationActive = true;
    try {
      await this.#canonicalOperations;
      await this.#runtimeCleanup;
      for (const room of await this.#loadedRooms()) {
        for (const client of room.clients) {
          client.close(REPOSITORY_OPERATION_CLOSE_CODE, REPOSITORY_OPERATION_CLOSE_REASON);
        }
      }
      await this.flush();
    } catch (error) {
      this.#repositoryOperationActive = false;
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#repositoryOperationActive = false;
    };
  }

  /** Discards loaded runtime rooms after Git replaces the canonical project tree. */
  async reloadCanonicalProject(projectId: string): Promise<void> {
    if (this.#closed) throw new Error("Synchronization service is closed");
    await this.#rotateSynchronizationGeneration();
    this.#watcher.reset();
    this.#options.hierarchy.invalidateCachedHierarchy();

    for (const room of await this.#loadedRooms()) {
      this.#persistence.stopTimers(room);
      for (const client of room.clients) client.terminate();
      room.clients.clear();
      room.localClients.clear();
      room.controlledAwarenessIds.clear();
      disposeRoom(room);
    }
    this.#rooms.clear();
    this.#releasedRooms.clear();
    this.#connectedClients = 0;
    this.#localClientCount = 0;
    this.#presence.clear();
    this.#pageStatuses.clear();
    this.#canonicalErrors.clear();
    await this.pageActivity.settled();
    this.pageActivity.reset();
    this.#projectId = projectId;
    this.#hierarchyRevision += 1;
    this.#canonicalChanged({ all: true });
    await cleanupRuntimeCache(this.#options.projectRoot);
    await this.#startWatching();
  }

  /** Keeps live room baselines intact while removing unused runtime history. */
  cleanupRuntimeCache(): Promise<RuntimeCacheCleanupResult> {
    if (this.#runtimeCleanup !== undefined) return this.#runtimeCleanup;
    const preservedFiles = new Set<string>();
    for (const roomId of this.#rooms.keys()) {
      for (const name of runtimeFileNames(roomId)) preservedFiles.add(name);
    }
    const cleanup = cleanupRuntimeCache(this.#options.projectRoot, preservedFiles);
    this.#runtimeCleanup = cleanup;
    void cleanup.then(
      () => {
        this.#runtimeCleanup = undefined;
      },
      () => {
        this.#runtimeCleanup = undefined;
      },
    );
    return cleanup;
  }

  /** Shuts down in the order described on the class; later calls are no-ops. */
  async close(options: { readonly notifyClients?: boolean } = {}): Promise<void> {
    if (this.#closed) return;
    this.#notifyClientsOnClose = options.notifyClients === true;
    // New connections, messages, saves and file events are refused from here on.
    this.#closed = true;
    this.tagRegistry.close();
    await this.#canonicalOperations;
    this.#watcher.close();
    for (const room of await this.#loadedRooms()) {
      for (const client of room.clients) this.#closeClient(client);
    }
    try {
      await this.flush();
    } finally {
      for (const room of await this.#loadedRooms()) disposeRoom(room);
      this.#presence.clear();
      this.#webSockets.close();
    }
  }

  /** Records a named project client and returns the current active roster. */
  updateProjectPresence(
    id: string,
    username: string,
    ipAddress: string,
  ): readonly ProjectPresenceMember[] {
    return this.#presence.update(id, username, ipAddress);
  }

  /** Removes one project client and returns the current active roster. */
  removeProjectPresence(id: string): readonly ProjectPresenceMember[] {
    return this.#presence.remove(id);
  }

  /** Returns named clients whose five-second heartbeats have not gone stale. */
  listProjectPresence(): readonly ProjectPresenceMember[] {
    return this.#presence.list();
  }

  /**
   * Reports whether a page holds source tags, reading its live room when loaded so unsaved tags
   * count. Call from inside a serialized hierarchy mutation.
   */
  async pageHasSourceTags(sectionId: string, pageId: string): Promise<boolean> {
    const live = (await this.#projectedPageContent(new Set([pageId]))).get(pageId);
    return hasSourceTags(live ?? (await this.#options.hierarchy.loadPage(sectionId, pageId)));
  }

  /** Current content of loaded rooms from their incremental projections. */
  async #projectedPageContent(
    pageIds: ReadonlySet<string>,
  ): Promise<ReadonlyMap<string, TagRegistryPageContent>> {
    const result = new Map<string, TagRegistryPageContent>();
    for (const room of await this.#loadedRooms()) {
      if (room.deletionState !== undefined || !pageIds.has(room.identity.pageId)) continue;
      try {
        result.set(room.identity.pageId, capturePageRevision(room).content);
      } catch {
        // An unreadable room is skipped; its page is read from canonical files instead.
      }
    }
    return result;
  }

  /** Reports canonical changes to cached health summaries and the tag registry. */
  #canonicalChanged(change: NotebookHealthChange): void {
    const pageIds = change.pageIds === undefined ? undefined : [...change.pageIds];
    this.tagRegistry.invalidate({
      ...(change.all === true ? { all: true } : {}),
      ...(change.structure === true ? { hierarchy: true } : {}),
      ...(pageIds === undefined ? {} : { pageIds }),
    });
    this.#options.onHealthChange?.(pageIds === undefined ? change : { ...change, pageIds });
  }

  #projectChanged(domains: readonly ProjectEventDomain[]): void {
    if (domains.includes("hierarchy")) this.tagRegistry.invalidate({ hierarchy: true });
    this.#options.onProjectChange?.(domains);
  }

  async #initialize(): Promise<void> {
    const stored = await readSynchronizationGeneration(this.#options.projectRoot);
    if (stored !== undefined) {
      this.#synchronizationGeneration = stored;
    } else {
      await writeSynchronizationGeneration(
        this.#options.projectRoot,
        this.#synchronizationGeneration,
      );
    }
    await this.#startWatching();
  }

  async #rotateSynchronizationGeneration(): Promise<void> {
    const generation = randomUUID();
    await writeSynchronizationGeneration(this.#options.projectRoot, generation);
    this.#synchronizationGeneration = generation;
    this.#diagramReceipts.clear();
  }

  async #startWatching(): Promise<void> {
    try {
      await this.#watcher.start();
    } catch (error) {
      this.#canonicalErrors.set("project", errorMessage(error));
      this.#logger.error("sync.canonical_scan_failed", {
        error: errorMessage(error),
        projectId: this.#projectId,
      });
    }
  }

  #serializeCanonicalOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#canonicalOperations.then(operation);
    this.#canonicalOperations = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Waits for rooms that are still loading and leaves out any that fail to load. */
  async #loadedRooms(): Promise<HostPageRoom[]> {
    const rooms = await Promise.all(
      [...this.#rooms.values()].map((room) => room.catch(() => undefined)),
    );
    return rooms.filter((room) => room !== undefined);
  }

  #retireDeletedRoom(room: HostPageRoom): void {
    room.deletionState = "retired";
    this.#persistence.stopTimers(room);
    clearIdleTimer(room);
    this.#rooms.delete(room.roomId);
    this.#clearDiagramReceipts(room.roomId);
    this.#pageStatuses.delete(`${room.identity.projectId}:${room.identity.pageId}`);
    for (const client of room.clients) {
      client.close(PAGE_DELETED_CLOSE_CODE, "Page deleted");
      this.#disconnect(room, client);
    }
  }

  #clearDiagramReceipts(roomId: string): void {
    for (const key of this.#diagramReceipts.keys())
      if (key.startsWith(`${roomId}:`)) this.#diagramReceipts.delete(key);
  }

  async #accept(
    client: WebSocket,
    roomId: string,
    localClient: boolean,
    authorized: () => boolean,
    hostAuthorized: () => boolean,
  ): Promise<void> {
    const checkAuthorization = () => {
      if (authorized()) return true;
      client.close(HOST_STOPPED_CLOSE_CODE, SESSION_REVOKED_CLOSE_REASON);
      return false;
    };
    // Admission is checked before and again after loading the room, which can take a while.
    const admit = () => {
      if (!checkAuthorization()) return false;
      if (this.#closed) {
        this.#closeClient(client);
        return false;
      }
      if (!localClient && !this.#sharingEnabled) {
        closeSharingClient(client);
        return false;
      }
      return true;
    };
    if (!checkAuthorization()) return;
    if (this.#closed) {
      this.#closeClient(client);
      return;
    }
    if (this.#connectionLimitReached(localClient)) {
      closeAtClientLimit(client);
      return;
    }
    if (!localClient && !this.#sharingEnabled) {
      closeSharingClient(client);
      return;
    }
    const state: { disconnected: boolean; room?: HostPageRoom } = { disconnected: false };
    const bufferedMessages: RawData[] = [];
    let bufferedBytes = 0;
    let windowStart = Date.now();
    let messages = 0;
    client.on("message", (data) => {
      if (client.readyState !== WebSocket.OPEN || !checkAuthorization()) return;
      if (Date.now() - windowStart > 1000) {
        windowStart = Date.now();
        messages = 0;
      }
      if (++messages > MAX_MESSAGES_PER_SECOND) {
        client.close(4408, "Too many messages");
        return;
      }
      if (state.room === undefined) {
        bufferedBytes += rawBytes(data).length;
        if (bufferedBytes > MAX_PENDING_INBOUND_BYTES) {
          client.close(4408, "Too much pending data");
          return;
        }
        bufferedMessages.push(data);
      } else this.#receive(state.room, client, data, hostAuthorized);
    });
    const disconnect = () => {
      state.disconnected = true;
      if (state.room !== undefined) this.#disconnect(state.room, client);
    };
    client.on("close", disconnect);
    client.on("error", disconnect);
    let room = await this.#getRoom(roomId);
    // An idle release can complete while this join waits; the next lookup loads a fresh room.
    while (room.released === true) room = await this.#getRoom(roomId);
    state.room = room;
    if (room.deletionState === "retired") {
      client.close(PAGE_DELETED_CLOSE_CODE, "Page deleted");
      return;
    }
    if (this.#repositoryOperationActive) {
      client.close(REPOSITORY_OPERATION_CLOSE_CODE, REPOSITORY_OPERATION_CLOSE_REASON);
      return;
    }
    if (!admit()) return;
    if (state.disconnected || client.readyState !== WebSocket.OPEN) return;
    if (this.#connectionLimitReached(localClient)) {
      closeAtClientLimit(client);
      return;
    }
    room.clients.add(client);
    clearIdleTimer(room);
    if (localClient) {
      room.localClients.add(client);
      this.#localClientCount += 1;
    }
    this.#connectedClients += 1;
    this.#projectChanged(["sharing"]);
    room.controlledAwarenessIds.set(client, new Set());
    client.binaryType = "arraybuffer";
    // The provider replies to this step before receiving its own sync response and becoming ready.
    sendSyncStepOne(client, room.document);
    for (const data of bufferedMessages) this.#receive(room, client, data, hostAuthorized);
    const awarenessIds = [...room.awareness.getStates().keys()];
    if (awarenessIds.length > 0) sendAwareness(client, room.awareness, awarenessIds);
  }

  #closeClient(client: WebSocket): void {
    if (this.#notifyClientsOnClose && client.readyState === WebSocket.OPEN) {
      client.close(HOST_STOPPED_CLOSE_CODE, HOST_STOPPED_CLOSE_REASON);
    } else {
      client.terminate();
    }
  }

  #connectionLimitReached(localClient: boolean): boolean {
    return this.#connectedClients >= (localClient ? this.#clientLimit : this.#clientLimit - 1);
  }

  async #getRoom(roomId: string): Promise<HostPageRoom> {
    while (this.#hierarchyDeletion !== undefined) await this.#hierarchyDeletion;
    let room = this.#rooms.get(roomId);
    if (room === undefined) {
      room = this.#loadRoom(roomId);
      this.#rooms.set(roomId, room);
      void room.catch(() => this.#rooms.delete(roomId));
    }
    return room;
  }

  async #loadRoom(roomId: string): Promise<HostPageRoom> {
    await this.#runtimeCleanup;
    await this.#watchReady.catch(() => undefined);
    const identity = parsePageRoomId(roomId);
    if (identity === undefined || identity.projectId !== this.#projectId) {
      throw new Error("Unknown synchronization room");
    }
    const hierarchy = await this.#options.hierarchy.load();
    const section = hierarchy.sections.find((candidate) =>
      candidate.manifest.pageIds.includes(identity.pageId),
    );
    if (section === undefined) throw new Error("Synchronized page was not found");
    const canonical = await this.#options.hierarchy.loadPage(section.manifest.id, identity.pageId);
    const runtimeFiles = await prepareRuntimeFiles(this.#options.projectRoot, roomId);
    const document = await loadRuntimeDocument(runtimeFiles, canonical).catch(async () => {
      this.#logger.warn("sync.runtime_state_rebuilt", {
        pageId: identity.pageId,
        projectId: identity.projectId,
      });
      await quarantineRuntimeFiles(runtimeFiles);
      return createPageDocument(canonical);
    });
    const content: SynchronizedPageContent = {
      ...(canonical.layers ? { layers: canonical.layers } : {}),
      ...(canonical.pageSlots === undefined ? {} : { pageSlots: canonical.pageSlots }),
      canvas: canonical.canvas,
      markdown: canonical.markdown,
    };
    // A released room stored its state while it matched the canonical files. Any difference now is
    // an external change made while it was unloaded, so apply it as the watcher would have.
    let reconciled = false;
    if (this.#releasedRooms.delete(roomId)) {
      const released = materializePageDocument(document);
      if (!samePageContent(released, content)) {
        const fenced = fenceExternalDiagramChanges(released, content);
        reconcilePageContentById(document, released, fenced.content, EXTERNAL_CANONICAL_ORIGIN);
        reconciled = true;
      }
    }
    const projection = observePageProjection(document, () => undefined);
    projection.refresh();
    const room: HostPageRoom = {
      ...runtimeFiles,
      roomId,
      document,
      diagramAdmission: new DiagramUpdateAdmission(document),
      diagramReservations: new DiagramReservations(() => {
        const message = encodeDiagramReservationMessage({ reservationsChanged: true });
        for (const client of this.#broadcastClients(room)) send(client, message);
      }, this.#diagramReceipts),
      awareness: new Awareness(document),
      clients: new Set(),
      localClients: new Set(),
      controlledAwarenessIds: new Map(),
      identity,
      canvasSize: canonical.manifest.canvasSize,
      canvasFlow: canonical.manifest.canvasFlow,
      sectionId: section.manifest.id,
      pendingWrites: Promise.resolve(),
      materializationTimer: undefined,
      runtimeFlushTimer: undefined,
      bufferedRuntimeUpdates: [],
      bufferedRuntimeBytes: 0,
      updatesSinceCompaction: 0,
      dirtyRevision: 0,
      materializedRevision: 0,
      materializedContent: content,
      projection,
      serializeRecord: createCanvasRecordSerializer(),
      materializationStatus: "saved",
      materializationError: undefined,
      canonicalBlocked: false,
    };
    // Persist hydration before incremental updates can refer to its Yjs structures.
    if (this.#sharingEnabled || reconciled) await this.#persistence.compact(room);
    this.#publishRoomStatus(room);
    document.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin instanceof WebSocket) room.lastEditor = this.#clientEditors.get(origin) ?? null;
      const message = syncUpdateMessage(update);
      for (const client of this.#broadcastClients(room)) {
        if (client !== origin) send(client, message);
      }
      this.#persistence.recordUpdate(room, update, origin);
      this.tagRegistry.livePageChanged(room.identity.pageId);
    });
    room.awareness.on(
      "update",
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        const ids = [...added, ...updated, ...removed];
        if (ids.length === 0) return;
        const message = awarenessMessage(room.awareness, ids);
        for (const client of this.#broadcastClients(room)) {
          if (client !== origin) send(client, message);
        }
      },
    );

    const runtimeContent = capturePageRevision(room).content;
    if (!samePageContent(runtimeContent, content)) {
      room.dirtyRevision = 1;
      this.#persistence.scheduleFollowUp(room);
    } else {
      room.materializedContent = runtimeContent;
    }
    this.#scheduleIdleRelease(room);
    return room;
  }

  /** Remote clients receive updates only while LAN sharing is enabled. */
  #broadcastClients(room: HostPageRoom): Set<WebSocket> {
    return this.#sharingEnabled ? room.clients : room.localClients;
  }

  #receive(
    room: HostPageRoom,
    client: WebSocket,
    data: RawData,
    hostAuthorized: () => boolean,
  ): void {
    if (this.#closed || client.readyState !== WebSocket.OPEN) return;
    if (!this.#sharingEnabled && !room.localClients.has(client)) {
      closeSharingClient(client);
      return;
    }
    try {
      const bytes = rawBytes(data);
      const decoder = decoding.createDecoder(bytes);
      const messageType = decoding.readVarUint(decoder);
      if (messageType === MESSAGE_SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        const size = room.canvasSize;
        const before =
          size !== undefined && decoding.peekVarUint(decoder) !== syncProtocol.messageYjsSyncStep1
            ? capturePageRevision(room).content
            : undefined;
        const syncType = decoding.peekVarUint(decoder);
        if (syncType === syncProtocol.messageYjsSyncStep1) {
          syncProtocol.readSyncMessage(decoder, encoder, room.document, client);
        } else if (
          syncType === syncProtocol.messageYjsSyncStep2 ||
          syncType === syncProtocol.messageYjsUpdate
        ) {
          decoding.readVarUint(decoder);
          const correction = room.diagramAdmission.apply(
            decoding.readVarUint8Array(decoder),
            client,
          );
          if (correction !== undefined) {
            send(client, syncUpdateMessage(correction));
            send(
              client,
              encodeDiagramReservationMessage({
                notice:
                  "Diagram changes require a guarded command. The committed diagram was restored; other page edits were retained.",
              }),
            );
          }
        } else throw new Error("Unknown synchronization message");
        if (before !== undefined && size !== undefined) {
          const merged = capturePageRevision(room).content;
          const fitted = reconcileBoundedPage(before, merged, size, room.canvasFlow);
          if (merged !== fitted)
            reconcilePageContentById(room.document, merged, fitted, "page-boundary");
        }
        if (encoding.length(encoder) > 1) send(client, encoding.toUint8Array(encoder));
      } else if (messageType === MESSAGE_AWARENESS) {
        const update = decoding.readVarUint8Array(decoder);
        for (const id of awarenessClientIds(update))
          room.controlledAwarenessIds.get(client)?.add(id);
        applyAwarenessUpdate(room.awareness, update, client);
      } else if (messageType === MESSAGE_QUERY_AWARENESS) {
        sendAwareness(client, room.awareness, [...room.awareness.getStates().keys()]);
      } else if (messageType === DIAGRAM_RESERVATION_MESSAGE) {
        const request = decodeDiagramReservationMessage(bytes.subarray(decoder.pos));
        if (
          typeof request !== "object" ||
          request === null ||
          !("requestId" in request) ||
          typeof request.requestId !== "string"
        )
          throw new Error("Invalid diagram request");
        const { requestId } = request;
        try {
          if (
            this.#repositoryOperationActive ||
            room.deletionState !== undefined ||
            room.released ||
            room.canonicalBlocked ||
            this.#httpPageWrites.has(room.identity.pageId)
          )
            throw new Error(
              "The page is unavailable for diagram editing. Retry when it is available.",
            );
          const result = room.diagramReservations.handle(
            room,
            this.#diagramSessions.get(client)!,
            this.#clientEditors.get(client) ?? null,
            request,
            true,
          );
          send(client, encodeDiagramReservationMessage({ requestId, result }));
        } catch (reason) {
          send(client, encodeDiagramReservationMessage({ requestId, error: errorMessage(reason) }));
        }
      } else if (messageType === PAGE_PERSISTENCE_MESSAGE && bytes.length <= 128) {
        const request = decodePagePersistencePayload(bytes.subarray(decoder.pos));
        if (
          typeof request !== "object" ||
          request === null ||
          !("id" in request) ||
          typeof request.id !== "number" ||
          !Number.isSafeInteger(request.id) ||
          !("action" in request) ||
          (request.action !== "status" && request.action !== "save")
        ) {
          throw new Error("Invalid page persistence request");
        }
        const { id } = request;
        const result =
          request.action === "status"
            ? Promise.resolve(pagePersistenceSnapshot(room))
            : this.#saveSubmittedPage(room, client, hostAuthorized);
        void result.then(
          (snapshot) => send(client, encodePagePersistenceMessage({ id, snapshot })),
          (error: unknown) =>
            send(client, encodePagePersistenceMessage({ id, error: errorMessage(error) })),
        );
      } else {
        throw new Error("Unknown message type");
      }
    } catch {
      this.#logger.warn("sync.invalid_message", {
        pageId: room.identity.pageId,
        projectId: this.#projectId,
      });
      client.close(4400, "Invalid synchronization message");
    }
  }

  async #saveSubmittedPage(
    room: HostPageRoom,
    client: WebSocket,
    hostAuthorized: () => boolean,
  ): Promise<PagePersistenceSnapshot> {
    if (!hostAuthorized()) throw new Error("Manual saves require the local host access token.");
    if (this.#manualSaves.has(client)) throw new Error("A save is already in progress. Try again.");
    if (this.#repositoryOperationActive || room.deletionState !== undefined) {
      throw new Error("The page room is unavailable. Try again.");
    }
    // The socket is ordered. Capture the revision now, before queued writes or later edits run.
    const submitted = {
      ...capturePageRevision(room),
      runtime: this.#sharingEnabled ? undefined : Y.encodeStateAsUpdate(room.document),
    };
    this.#manualSaves.add(client);
    try {
      await this.#persistence.flush(room, submitted);
      if (
        this.#closed ||
        this.#repositoryOperationActive ||
        room.deletionState !== undefined ||
        !room.clients.has(client) ||
        room.materializedRevision < submitted.revision
      ) {
        throw new Error("The page room became unavailable during the save. Try again.");
      }
      return pagePersistenceSnapshot(room);
    } finally {
      this.#manualSaves.delete(client);
    }
  }

  /** Writes page content through storage while the watcher treats the files as expected. */
  async #writeCanonical(room: HostPageRoom, content: SynchronizedPageContent): Promise<void> {
    let expected: CanonicalFileMap | undefined;
    try {
      if (this.#options.materializePage !== undefined) {
        expected = this.#watcher.expectPageWrite(
          room.sectionId,
          room.identity.pageId,
          content,
          room.materializedContent,
        );
        await this.#options.materializePage(room.sectionId, room.identity.pageId, content);
      } else {
        room.savedCanvas = await this.#options.hierarchy.saveLivePageContent(
          room.sectionId,
          room.identity.pageId,
          content,
          {
            previousCanvas: room.savedCanvas,
            serializeRecord: room.serializeRecord,
            observedFile: (path) => this.#watcher.observedFile(path),
            onPlan: (changes) => {
              expected = this.#watcher.expectWrites(changes);
            },
          },
        );
      }
    } catch (error) {
      invalidateCanonicalSave(room);
      if (expected !== undefined) this.#watcher.completeWrites(expected, false);
      throw error;
    }
    if (expected !== undefined) this.#watcher.completeWrites(expected, true);
    this.pageActivity.record(room.identity.pageId, room.lastEditor);
    this.#canonicalChanged({ pageIds: [room.identity.pageId] });
    this.#projectChanged(["activity", "health"]);
  }

  #disconnect(room: HostPageRoom, client: WebSocket): void {
    if (!room.clients.delete(client)) return;
    if (room.localClients.delete(client)) {
      this.#localClientCount = Math.max(0, this.#localClientCount - 1);
    }
    this.#connectedClients = Math.max(0, this.#connectedClients - 1);
    this.#projectChanged(["sharing"]);
    const ids = [...(room.controlledAwarenessIds.get(client) ?? [])];
    room.controlledAwarenessIds.delete(client);
    if (ids.length > 0) removeAwarenessStates(room.awareness, ids, client);
    if (room.clients.size === 0) this.#scheduleIdleRelease(room);
  }

  #scheduleIdleRelease(room: HostPageRoom): void {
    if (this.#closed || room.released || room.deletionState !== undefined) return;
    clearIdleTimer(room);
    room.idleTimer = setTimeout(() => {
      room.idleTimer = undefined;
      void this.#releaseIdleRoom(room);
    }, this.#options.idleRoomReleaseMs ?? IDLE_ROOM_RELEASE_MS);
    room.idleTimer.unref?.();
  }

  /** Reports whether nothing would be lost or interrupted by unloading the room now. */
  #roomIsReleasable(room: HostPageRoom): boolean {
    return (
      !this.#closed &&
      !room.released &&
      room.deletionState === undefined &&
      room.clients.size === 0 &&
      !room.diagramReservations.hasActiveLease() &&
      this.#rooms.has(room.roomId) &&
      !this.#repositoryOperationActive &&
      this.#hierarchyDeletion === undefined &&
      !this.#watcher.busy &&
      this.#runtimeCleanup === undefined &&
      !room.canonicalBlocked &&
      room.materializationError === undefined &&
      room.materializationTimer === undefined &&
      room.runtimeFlushTimer === undefined &&
      room.bufferedRuntimeUpdates.length === 0 &&
      !roomIsDirty(room)
    );
  }

  /**
   * Unloads a clean room without clients after storing its exact Yjs state, so a returning client
   * continues the same document history. Dirty or busy rooms stay loaded and are checked again.
   */
  async #releaseIdleRoom(room: HostPageRoom): Promise<void> {
    if (!this.#roomIsReleasable(room)) {
      if (room.clients.size === 0) this.#scheduleIdleRelease(room);
      return;
    }
    const revision = room.dirtyRevision;
    const compaction = room.pendingWrites.then(() =>
      this.#roomIsReleasable(room)
        ? this.#persistence.compact(room)
        : Promise.reject(new Error("busy")),
    );
    room.pendingWrites = compaction.catch(() => undefined);
    const stored = await compaction.then(
      () => true,
      () => false,
    );
    if (!stored || room.dirtyRevision !== revision || !this.#roomIsReleasable(room)) {
      if (room.clients.size === 0) this.#scheduleIdleRelease(room);
      return;
    }
    room.released = true;
    this.#rooms.delete(room.roomId);
    this.#releasedRooms.add(room.roomId);
    disposeRoom(room);
  }

  /** Applies external canonical changes to loaded rooms; runs as a canonical operation. */
  async #rescanCanonicalFiles(): Promise<void> {
    if (this.#closed) return;
    const eventPaths = this.#watcher.beginRescan();
    try {
      await Promise.all(
        [...this.#rooms.values()].map(async (roomPromise) => {
          const room = await roomPromise.catch(() => undefined);
          await room?.pendingWrites;
        }),
      );
      const scan = await this.#watcher.scan(eventPaths);
      await this.#reconcileCanonicalChanges(scan.changed, scan.massChange);
      this.#watcher.accept(scan.current);
      this.#clearCanonicalError("rescan");
      const health = healthChangeFromPaths(scan.changed, eventPaths, this.#options.projectRoot);
      if (health !== undefined) this.#canonicalChanged(health);
      if (scan.changed.length === 0 && health !== undefined) {
        this.#projectChanged(["health"]);
      }
      if (scan.changed.length > 0) {
        const affectedPages = new Map<string, string>();
        for (const path of scan.changed) {
          const identity = pageIdentityFromCanonicalPath(path, this.#options.projectRoot);
          if (identity !== undefined) affectedPages.set(identity.pageId, identity.sectionId);
        }
        this.pageActivity.recordExternalChanges(affectedPages);
        const manifests = scan.changed.some((path) =>
          isManifestPath(canonicalRelativePath(path, this.#options.projectRoot)),
        );
        this.#projectChanged(
          manifests
            ? ["hierarchy", "activity", "health", "persistence", "templates"]
            : ["activity", "health", "persistence"],
        );
      }
    } catch (error) {
      this.#canonicalErrors.set("rescan", errorMessage(error));
      this.#options.hierarchy.invalidateCachedHierarchy();
      this.#canonicalChanged({ all: true });
      this.#projectChanged(["hierarchy", "health", "persistence"]);
      this.#logger.error("sync.external_rescan_failed", {
        error: errorMessage(error),
        projectId: this.#projectId,
      });
    } finally {
      if (!this.#watcher.finishRescan()) {
        for (const roomPromise of this.#rooms.values()) {
          void roomPromise.then(
            (room) => {
              if (room.dirtyRevision > room.materializedRevision && !room.canonicalBlocked) {
                this.#persistence.schedule(room);
              }
            },
            () => undefined,
          );
        }
      }
    }
  }

  async #reconcileCanonicalChanges(changed: readonly string[], massChange: boolean): Promise<void> {
    if (changed.length === 0) return;
    const root = this.#options.projectRoot;
    const hierarchyChanges = changed.some((path) =>
      isManifestPath(canonicalRelativePath(path, root)),
    );
    let hierarchy;
    if (hierarchyChanges || massChange) {
      this.#options.hierarchy.invalidateCachedHierarchy();
      try {
        hierarchy = await this.#options.hierarchy.load();
        this.#canonicalErrors.delete("project");
        this.#hierarchyRevision += 1;
      } catch (error) {
        this.#canonicalErrors.set(
          "project",
          `External canonical rescan failed: ${errorMessage(error)}`,
        );
        for (const path of changed) this.#markRoomBlocked(path, errorMessage(error));
        return;
      }
    }

    const affectedPages = new Set<string>();
    for (const path of changed) {
      const identity = pageIdentityFromCanonicalPath(path, root);
      if (identity !== undefined) affectedPages.add(identity.pageId);
    }
    for (const pageId of affectedPages) {
      const room = await this.#roomForPage(pageId);
      if (room === undefined) continue;
      invalidateCanonicalSave(room);
      try {
        hierarchy ??= await this.#options.hierarchy.load();
        const section = hierarchy.sections.find((candidate) =>
          candidate.manifest.pageIds.includes(pageId),
        );
        if (section === undefined)
          throw new Error(`Page ${pageId} is no longer referenced by the hierarchy`);
        const canonical = await this.#options.hierarchy.loadPage(section.manifest.id, pageId);
        const next: SynchronizedPageContent = {
          ...(canonical.layers ? { layers: canonical.layers } : {}),
          ...(canonical.pageSlots === undefined ? {} : { pageSlots: canonical.pageSlots }),
          canvas: canonical.canvas,
          markdown: canonical.markdown,
        };
        const previous = room.materializedContent;
        if (massChange || !samePageContent(previous, next)) {
          const fenced = fenceExternalDiagramChanges(previous, next);
          reconcilePageContentById(
            room.document,
            previous,
            fenced.content,
            EXTERNAL_CANONICAL_ORIGIN,
          );
          room.diagramReservations.invalidateGroups(fenced.changedGroups);
        }
        room.sectionId = section.manifest.id;
        room.canvasSize = canonical.manifest.canvasSize;
        room.canvasFlow = canonical.manifest.canvasFlow;
        room.materializedContent = next;
        room.canonicalBlocked = false;
        room.materializationError = undefined;
        const projected = capturePageRevision(room).content;
        if (samePageContent(projected, next)) {
          room.materializedContent = projected;
          room.materializedRevision = room.dirtyRevision;
          room.materializationStatus = "saved";
        } else {
          room.materializationStatus = "saving";
        }
        this.#clearPageErrors(pageId);
        this.#publishRoomStatus(room);
      } catch (error) {
        const message = `External canonical change was not applied: ${errorMessage(error)}`;
        room.canonicalBlocked = true;
        room.materializationStatus = "error";
        room.materializationError = message;
        this.#publishRoomStatus(room);
        for (const path of changed) {
          if (pageIdentityFromCanonicalPath(path, root)?.pageId === pageId) {
            this.#canonicalErrors.set(path, message);
          }
        }
      }
    }
  }

  /** The page's room once loaded; undefined when it has none or its room fails to load. */
  async #roomForPage(pageId: string): Promise<HostPageRoom | undefined> {
    for (const [roomId, roomPromise] of this.#rooms) {
      const identity = parsePageRoomId(roomId);
      if (identity?.pageId !== pageId) continue;
      return roomPromise.catch(() => undefined);
    }
    return undefined;
  }

  #markRoomBlocked(path: string, message: string): void {
    const identity = pageIdentityFromCanonicalPath(path, this.#options.projectRoot);
    if (identity === undefined) return;
    void this.#roomForPage(identity.pageId).then((room) => {
      if (room === undefined) return;
      room.canonicalBlocked = true;
      room.materializationStatus = "error";
      room.materializationError = message;
      this.#publishRoomStatus(room);
    });
  }

  /** Clears one save blocker; dirty rooms are rescheduled when the running rescan finishes. */
  #clearCanonicalError(key: string): void {
    if (this.#canonicalErrors.delete(key)) this.#projectChanged(["health", "persistence"]);
  }

  #clearPageErrors(pageId: string): void {
    for (const path of this.#canonicalErrors.keys()) {
      if (pageIdentityFromCanonicalPath(path, this.#options.projectRoot)?.pageId === pageId) {
        this.#canonicalErrors.delete(path);
      }
    }
  }

  #publishRoomStatus(room: HostPageRoom): void {
    if (room.deletionState === "retired") return;
    const key = `${this.#projectId}:${room.identity.pageId}`;
    const next = pagePersistenceSnapshot(room);
    const previous = this.#pageStatuses.get(key);
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    this.#pageStatuses.set(key, next);
    // Health shows only failed saves; content changes are reported when saves complete.
    const failureChanged = (previous?.status === "error") !== (next.status === "error");
    this.#projectChanged([
      "persistence",
      ...(failureChanged ? (["health"] as const) : []),
      ...(previous?.revision !== next.revision ? (["activity"] as const) : []),
    ]);
  }
}

const PAGE_ASSET_PATH = /^sections\/([0-9a-f-]{36})\/pages\/([0-9a-f-]{36})\/assets(?:\/[^/]+)?$/;

/**
 * Localizes canonical changes and asset events to health summaries. Manifest changes may move
 * pages or change link targets, so they remeasure the layout and verify summaries against files.
 */
function healthChangeFromPaths(
  changed: readonly string[],
  eventPaths: readonly string[],
  projectRoot: string,
): NotebookHealthChange | undefined {
  const pageIds = new Set<string>();
  const assetPageIds = new Set<string>();
  let structure = false;
  for (const path of changed) {
    const identity = pageIdentityFromCanonicalPath(path, projectRoot);
    if (identity !== undefined) pageIds.add(identity.pageId);
    if (identity === undefined || isManifestPath(canonicalRelativePath(path, projectRoot))) {
      structure = true;
    }
  }
  for (const path of eventPaths) {
    const match = PAGE_ASSET_PATH.exec(canonicalRelativePath(path, projectRoot));
    if (match !== null) assetPageIds.add(match[2]!);
  }
  if (!structure && pageIds.size === 0 && assetPageIds.size === 0) return undefined;
  return {
    ...(structure ? { structure, verify: true } : {}),
    pageIds,
    assetPageIds,
  };
}

function invalidateCanonicalSave(room: HostPageRoom): void {
  room.savedCanvas = undefined;
  room.serializeRecord = createCanvasRecordSerializer();
}

function closeSharingClient(client: WebSocket): void {
  closeWithReason(client, HOST_STOPPED_CLOSE_CODE, HOST_STOPPED_CLOSE_REASON);
}

function closeAtClientLimit(client: WebSocket): void {
  closeWithReason(client, CLIENT_LIMIT_CLOSE_CODE, CLIENT_LIMIT_CLOSE_REASON);
}

function firstError(errors: ReadonlyMap<string, string>): string | undefined {
  return errors.values().next().value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Markdown sources to replace and record fields to set in one loaded page. */
export interface LoadedPageRewrite {
  readonly markdown?: Readonly<Record<string, string>>;
  readonly records?: readonly {
    readonly id: string;
    readonly set: Readonly<Record<string, unknown>>;
    readonly unset?: readonly string[];
  }[];
}

function applyLoadedPageRewrite(
  document: Y.Doc,
  rewrite: LoadedPageRewrite | undefined,
  origin: string,
): void {
  if (rewrite === undefined) return;
  document.transact(() => {
    if (rewrite.records !== undefined && rewrite.records.length > 0) {
      applyPageMutation(
        document,
        {
          kind: "batch",
          operations: rewrite.records.map(({ id, set, unset }) => ({
            type: "patch",
            id,
            set,
            ...(unset === undefined ? {} : { unset }),
          })),
        },
        origin,
      );
    }
    for (const [objectId, source] of Object.entries(rewrite.markdown ?? {})) {
      updateMarkdownSource(document, objectId, source, origin);
    }
  }, origin);
}
