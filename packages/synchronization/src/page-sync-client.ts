import { IndexeddbPersistence } from "y-indexeddb";
import { WebsocketProvider } from "y-websocket";
import type * as Y from "yjs";

import { CLIENT_LIMIT_CLOSE_CODE, PAGE_SYNC_SUBPROTOCOL, pageRoomId } from "./index.js";
import { browserReplicaName } from "./browser-replica.js";
import {
  DIAGRAM_RESERVATION_MESSAGE,
  DiagramReservationRejectedError,
  decodeDiagramReservationMessage,
  encodeDiagramReservationMessage,
  type DiagramReservationCommand,
  type DiagramReservationResponse,
  type DiagramReservationResult,
} from "./diagram-reservations.js";
import {
  decodePagePersistencePayload,
  encodePagePersistenceMessage,
  PAGE_PERSISTENCE_MESSAGE,
  type PagePersistenceRequest,
  type PagePersistenceResponse,
  type PagePersistenceSnapshot,
} from "./page-persistence.js";
import {
  initialSaveProgress,
  recordBrowserRetained,
  recordHostSnapshot,
  recordLocalEdit,
  hasUnacknowledgedEdits,
  type PageSaveProgress,
} from "./save-stages.js";

export type SynchronizationStatus =
  | "connecting"
  | "waiting-for-slot"
  | "synchronized"
  | "offline"
  | "error"
  | "host-disconnected"
  | "project-reloaded"
  | "page-deleted"
  | "session-revoked"
  | "host-stopped"
  | "version-mismatch";

export const HOST_STOPPED_CLOSE_CODE = 4401;
export const HOST_STOPPED_CLOSE_REASON = "Host stopped";
export const SESSION_REVOKED_CLOSE_REASON = "Session revoked";
export const REPOSITORY_OPERATION_CLOSE_CODE = 4423;
export const REPOSITORY_OPERATION_CLOSE_REASON = "Repository snapshot operation in progress";
export const PROJECT_RELOADED_CLOSE_CODE = 4409;
export const PROJECT_RELOADED_CLOSE_REASON = "Project snapshot replaced";
export const PAGE_DELETED_CLOSE_CODE = 4410;
export const PAGE_UNAVAILABLE_CLOSE_CODE = 4404;
const RECONNECT_INITIAL_DELAY_MS = 250;
const RECONNECT_MAX_DELAY_MS = 5_000;
const PAGE_PERSISTENCE_TIMEOUT_MS = 15_000;
/** Quiet period after a local edit before confirming it reached IndexedDB and the host. */
const SAVE_CONFIRMATION_DELAY_MS = 300;
// A browser tab can unload and recreate a page's live client without changing its lease identity.
const browserDiagramTabId = typeof window === "undefined" ? undefined : diagramRequestId();

export interface PagePresence {
  readonly clientId: number;
  readonly state: Readonly<Record<string, unknown>>;
}

export interface PageSyncClientOptions {
  readonly document: Y.Doc;
  readonly pageId: string;
  readonly projectId: string;
  readonly serverUrl: string;
  readonly synchronizationGeneration: string;
  readonly accessToken?: string;
  readonly disableIndexedDb?: boolean;
  readonly WebSocketPolyfill?: typeof WebSocket;
}

/** Browser-owned network, offline persistence, status, and awareness for one page document. */
export class PageSyncClient {
  readonly document: Y.Doc;
  readonly provider: WebsocketProvider;
  readonly persistence: IndexeddbPersistence | undefined;
  readonly #listeners = new Set<(status: SynchronizationStatus) => void>();
  readonly #offlineHandler: (() => void) | undefined;
  readonly #onlineHandler: (() => void) | undefined;
  readonly #persistenceRequests = new Map<number, (response: PagePersistenceResponse) => void>();
  readonly #diagramRequests = new Map<string, (response: DiagramReservationResponse) => void>();
  readonly #diagramListeners = new Set<(notice?: string) => void>();
  readonly #completedDiagramRequests = new Set<string>();
  readonly #diagramTabId = browserDiagramTabId ?? diagramRequestId();
  #nextPersistenceRequest = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  #reconnectDelayMs = RECONNECT_INITIAL_DELAY_MS;
  #clientLimitRefusals = 0;
  #clientOffline = false;
  #hostDisconnected = false;
  #stopped = false;
  #status: SynchronizationStatus = "connecting";
  readonly #saveProgressListeners = new Set<(progress: PageSaveProgress) => void>();
  readonly #documentUpdateHandler: (update: Uint8Array, origin: unknown) => void;
  #saveProgress: PageSaveProgress;
  #browserConfirmationTimer: ReturnType<typeof setTimeout> | undefined;
  #hostConfirmationTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: PageSyncClientOptions) {
    this.document = options.document;
    const roomId = pageRoomId(options.synchronizationGeneration, options.projectId, options.pageId);
    this.persistence = options.disableIndexedDb
      ? undefined
      : new IndexeddbPersistence(browserReplicaName(roomId), options.document);
    this.#saveProgress = initialSaveProgress(this.persistence !== undefined);
    const protocols = [PAGE_SYNC_SUBPROTOCOL];
    if (options.accessToken !== undefined) protocols.push(`squillpad-token.${options.accessToken}`);
    this.provider = new WebsocketProvider(options.serverUrl, roomId, options.document, {
      connect: false,
      // Every browser must receive diagram changes through host admission.
      disableBc: true,
      protocols,
      ...(options.WebSocketPolyfill === undefined
        ? {}
        : { WebSocketPolyfill: options.WebSocketPolyfill }),
    });
    this.provider.connect();
    this.provider.messageHandlers[PAGE_PERSISTENCE_MESSAGE] = (_encoder, decoder) => {
      const response = decodePagePersistencePayload(
        decoder.arr.subarray(decoder.pos),
      ) as PagePersistenceResponse;
      this.#persistenceRequests.get(response.id)?.(response);
    };
    this.provider.messageHandlers[DIAGRAM_RESERVATION_MESSAGE] = (_encoder, decoder) => {
      const response = decodeDiagramReservationMessage(
        decoder.arr.subarray(decoder.pos),
      ) as DiagramReservationResponse;
      if ("requestId" in response) this.#diagramRequests.get(response.requestId)?.(response);
      else
        for (const listener of this.#diagramListeners)
          listener("notice" in response ? response.notice : undefined);
    };
    this.provider.on("status", ({ status }: { status: string }) => {
      if (this.#stopped) return;
      if (status === "connected") {
        this.#clearReconnectTimer();
        // The provider sends its first sync message after this event. Disconnecting sends only
        // an awareness removal, and a closing socket neither sends nor delivers sync messages.
        if (this.provider.ws?.protocol !== PAGE_SYNC_SUBPROTOCOL) {
          this.#stopForVersionMismatch();
          return;
        }
      }
      const next = status === "connecting" || status === "connected" ? "connecting" : "offline";
      if (next === "offline" && this.#status === "waiting-for-slot") return;
      if (next === "offline" && this.#hostDisconnected && !this.#clientOffline) {
        this.#setStatus("host-disconnected");
        this.#scheduleReconnect();
        return;
      }
      if (next === "offline" && !this.#clientOffline) this.#scheduleReconnect();
      this.#setStatus(next);
    });
    this.provider.on("sync", (synced: boolean) => {
      if (synced && !this.#stopped) {
        this.#clientLimitRefusals = 0;
        this.#reconnectDelayMs = RECONNECT_INITIAL_DELAY_MS;
        this.#hostDisconnected = false;
        this.#setStatus("synchronized");
        this.#scheduleHostConfirmation(0);
      }
    });
    // Registered after IndexedDB persistence, so its write is already queued when this runs.
    this.#documentUpdateHandler = (_update, origin) => {
      if (this.#stopped || origin === this.provider || origin === this.persistence) return;
      this.#updateSaveProgress(recordLocalEdit(this.#saveProgress));
      this.#scheduleBrowserConfirmation();
      this.#scheduleHostConfirmation(SAVE_CONFIRMATION_DELAY_MS);
    };
    options.document.on("update", this.#documentUpdateHandler);
    void this.persistence?.whenSynced.then(() => this.#confirmBrowserRetention());
    this.provider.on("connection-error", () => {
      if (!this.#stopped) {
        this.#hostDisconnected = true;
        this.#setStatus("host-disconnected");
        this.#scheduleReconnect();
      }
    });
    this.provider.on("closed", (event: { readonly code: number; readonly reason: string }) => {
      if (this.#stopped) return;
      if (this.#clientOffline) {
        this.#setStatus("offline");
        return;
      }
      const terminalStatus =
        event.code === PROJECT_RELOADED_CLOSE_CODE
          ? "project-reloaded"
          : event.code === HOST_STOPPED_CLOSE_CODE
            ? event.reason === SESSION_REVOKED_CLOSE_REASON
              ? "session-revoked"
              : "host-stopped"
            : event.code === PAGE_DELETED_CLOSE_CODE
              ? "page-deleted"
              : undefined;
      if (terminalStatus !== undefined) {
        this.#stopped = true;
        this.#clearReconnectTimer();
        this.provider.disconnect();
        this.#setStatus(terminalStatus);
        return;
      }
      if (event.code === CLIENT_LIMIT_CLOSE_CODE) {
        this.#clientLimitRefusals += 1;
        this.#hostDisconnected = false;
        this.#setStatus("waiting-for-slot");
        this.provider.disconnect();
        this.#scheduleReconnect();
        return;
      }
      if (event.code === REPOSITORY_OPERATION_CLOSE_CODE) {
        this.#setStatus("connecting");
        this.#scheduleReconnect();
        return;
      }
      if (event.code === PAGE_UNAVAILABLE_CLOSE_CODE) {
        this.#setStatus("error");
        this.#scheduleReconnect();
        return;
      }
      this.#hostDisconnected = true;
      this.#setStatus("host-disconnected");
      this.#scheduleReconnect();
    });
    if (typeof window === "undefined") {
      this.#offlineHandler = undefined;
      this.#onlineHandler = undefined;
    } else {
      this.#offlineHandler = () => {
        if (this.#stopped) return;
        this.#clientOffline = true;
        this.#clientLimitRefusals = 0;
        this.#hostDisconnected = false;
        this.#clearReconnectTimer();
        this.provider.disconnect();
        this.#setStatus("offline");
      };
      this.#onlineHandler = () => {
        if (this.#stopped) return;
        this.#clientOffline = false;
        this.#hostDisconnected = false;
        this.#setStatus("connecting");
        this.provider.connect();
      };
      window.addEventListener("offline", this.#offlineHandler);
      window.addEventListener("online", this.#onlineHandler);
      if (!navigator.onLine) {
        this.#clientOffline = true;
        this.#setStatus("offline");
      }
    }
  }

  get status(): SynchronizationStatus {
    return this.#status;
  }

  /** Give ordinary inactive-page releases a chance to free a slot before dropping a warm page. */
  get waitingForSlotAfterRetry(): boolean {
    return this.#status === "waiting-for-slot" && this.#clientLimitRefusals > 1;
  }

  /** Save confirmations for this page's local edits; see `deriveSaveStages`. */
  get saveProgress(): PageSaveProgress {
    return this.#saveProgress;
  }

  subscribeSaveProgress(listener: (progress: PageSaveProgress) => void): () => void {
    this.#saveProgressListeners.add(listener);
    listener(this.#saveProgress);
    return () => this.#saveProgressListeners.delete(listener);
  }

  /** Observes host persistence after the preceding updates on this connection. */
  readPersistence(): Promise<PagePersistenceSnapshot> {
    return this.#requestPersistence("status");
  }

  /** Saves the host revision reached after the preceding updates on this connection. */
  save(): Promise<PagePersistenceSnapshot> {
    return this.#requestPersistence("save");
  }

  subscribeDiagramReservations(listener: (notice?: string) => void): () => void {
    this.#diagramListeners.add(listener);
    return () => this.#diagramListeners.delete(listener);
  }

  /** Supply the same request ID when retrying an interrupted guarded mutation. */
  requestDiagram(
    command: DiagramReservationCommand,
    requestId = diagramRequestId(),
  ): Promise<DiagramReservationResult> {
    const socket = this.provider.ws;
    if (
      this.#stopped ||
      this.#status !== "synchronized" ||
      socket === null ||
      socket.readyState !== socket.OPEN
    ) {
      return Promise.reject(
        new Error("The page is offline. Keep your diagram draft and retry after reconnecting."),
      );
    }
    if (this.#diagramRequests.has(requestId))
      return Promise.reject(new Error("This diagram request is already in progress."));
    const submittedVersion = this.#saveProgress.localVersion;
    return new Promise((resolve, reject) => {
      const finish = (response: DiagramReservationResponse) => {
        clearTimeout(timeout);
        this.#diagramRequests.delete(requestId);
        if ("error" in response) reject(new DiagramReservationRejectedError(response.error));
        else if (
          !("result" in response) ||
          socket !== this.provider.ws ||
          socket.readyState !== socket.OPEN
        )
          reject(new Error("The page connection changed. Retry the diagram request."));
        else {
          if (
            response.result.kind === "mutated" &&
            !this.#completedDiagramRequests.has(requestId)
          ) {
            this.#completedDiagramRequests.add(requestId);
            const progress = recordLocalEdit(this.#saveProgress);
            const acknowledged =
              progress.localVersion === submittedVersion + 1
                ? progress.localVersion
                : submittedVersion;
            this.#updateSaveProgress(
              recordHostSnapshot(progress, acknowledged, response.result.snapshot, Date.now()),
            );
            this.#scheduleBrowserConfirmation();
            this.#scheduleHostConfirmation(0);
          }
          resolve(response.result);
        }
      };
      const timeout = setTimeout(
        () =>
          finish({
            requestId,
            error: "The host did not confirm the diagram request. Retry to recover its result.",
          }),
        PAGE_PERSISTENCE_TIMEOUT_MS,
      );
      this.#diagramRequests.set(requestId, finish);
      try {
        socket.send(
          encodeDiagramReservationMessage({ ...command, requestId, tabId: this.#diagramTabId }),
        );
      } catch {
        finish({
          requestId,
          error: "The page connection was interrupted. Retry after reconnecting.",
        });
      }
    });
  }

  subscribe(listener: (status: SynchronizationStatus) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#status);
    return () => this.#listeners.delete(listener);
  }

  subscribePresence(listener: (presence: readonly PagePresence[]) => void): () => void {
    const awareness = this.provider.awareness;
    const notify = () => {
      listener(
        [...awareness.getStates().entries()]
          .filter(([clientId]) => clientId !== awareness.clientID)
          .map(([clientId, state]) => ({ clientId, state })),
      );
    };
    awareness.on("change", notify);
    notify();
    return () => awareness.off("change", notify);
  }

  setPresence(value: Readonly<Record<string, unknown>> | null): void {
    this.provider.awareness.setLocalState(value);
  }

  setPresenceField(name: string, value: unknown): void {
    this.provider.awareness.setLocalStateField(name, value);
  }

  destroy(): void {
    this.#stopped = true;
    this.document.off("update", this.#documentUpdateHandler);
    clearTimeout(this.#browserConfirmationTimer);
    clearTimeout(this.#hostConfirmationTimer);
    this.#saveProgressListeners.clear();
    this.#interruptPersistenceRequests();
    this.#interruptDiagramRequests();
    this.#diagramListeners.clear();
    this.#clearReconnectTimer();
    if (typeof window !== "undefined") {
      if (this.#offlineHandler !== undefined)
        window.removeEventListener("offline", this.#offlineHandler);
      if (this.#onlineHandler !== undefined)
        window.removeEventListener("online", this.#onlineHandler);
    }
    this.provider.destroy();
    void this.persistence?.destroy();
    this.#listeners.clear();
  }

  /** Stops syncing with a host of another version; edits stay in the browser replica. */
  #stopForVersionMismatch(): void {
    this.#stopped = true;
    this.#clearReconnectTimer();
    this.provider.disconnect();
    this.#setStatus("version-mismatch");
  }

  #setStatus(status: SynchronizationStatus): void {
    if (this.#status === status) return;
    this.#status = status;
    if (status !== "synchronized") {
      this.#interruptPersistenceRequests();
      this.#interruptDiagramRequests();
    }
    for (const listener of this.#listeners) listener(status);
  }

  #updateSaveProgress(progress: PageSaveProgress): void {
    if (progress === this.#saveProgress) return;
    const onStage = globalThis.__squillpadCanvasMeasurement?.saveStage;
    if (onStage !== undefined) {
      for (const stage of ["browser", "host", "disk"] as const) {
        const mark = progress[stage];
        if (mark !== undefined && mark.version > (this.#saveProgress[stage]?.version ?? 0)) {
          onStage(stage, mark.version);
        }
      }
    }
    this.#saveProgress = progress;
    for (const listener of this.#saveProgressListeners) listener(progress);
  }

  #scheduleBrowserConfirmation(): void {
    if (this.persistence === undefined || this.#browserConfirmationTimer !== undefined) return;
    this.#browserConfirmationTimer = setTimeout(() => {
      this.#browserConfirmationTimer = undefined;
      void this.#confirmBrowserRetention();
    }, SAVE_CONFIRMATION_DELAY_MS);
  }

  /**
   * IndexedDB runs transactions on one store in creation order, so a read transaction that
   * completes proves every update write queued before it has committed.
   */
  async #confirmBrowserRetention(): Promise<void> {
    const database = this.persistence?.db;
    if (this.#stopped || database === null || database === undefined) return;
    const version = this.#saveProgress.localVersion;
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(database.objectStoreNames, "readonly");
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB failed"));
        transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB aborted"));
      });
    } catch {
      return;
    }
    if (!this.#stopped) {
      this.#updateSaveProgress(recordBrowserRetained(this.#saveProgress, version, Date.now()));
    }
  }

  /** Asks the host to acknowledge local edits that no other persistence request has covered. */
  #scheduleHostConfirmation(delay: number): void {
    clearTimeout(this.#hostConfirmationTimer);
    this.#hostConfirmationTimer = setTimeout(() => {
      this.#hostConfirmationTimer = undefined;
      if (this.#stopped || this.#status !== "synchronized") return;
      if (!hasUnacknowledgedEdits(this.#saveProgress)) return;
      this.readPersistence().catch(() => undefined);
    }, delay);
  }

  async #requestPersistence(
    action: PagePersistenceRequest["action"],
  ): Promise<PagePersistenceSnapshot> {
    const socket = this.provider.ws;
    if (
      this.#stopped ||
      this.#status !== "synchronized" ||
      socket === null ||
      socket.readyState !== socket.OPEN
    ) {
      throw new Error("The page is unavailable. Retry after it reconnects.");
    }
    const id = ++this.#nextPersistenceRequest;
    const version = this.#saveProgress.localVersion;
    return new Promise((resolve, reject) => {
      const finish = (response: PagePersistenceResponse) => {
        clearTimeout(timeout);
        this.#persistenceRequests.delete(id);
        if ("error" in response) reject(new Error(response.error));
        else if (socket !== this.provider.ws || socket.readyState !== socket.OPEN) {
          reject(new Error("The page connection changed. Retry after it reconnects."));
        } else {
          this.#updateSaveProgress(
            recordHostSnapshot(this.#saveProgress, version, response.snapshot, Date.now()),
          );
          resolve(response.snapshot);
        }
      };
      const timeout = setTimeout(
        () =>
          finish({
            id,
            error: "The host did not confirm the request. Try again.",
          }),
        PAGE_PERSISTENCE_TIMEOUT_MS,
      );
      this.#persistenceRequests.set(id, finish);
      try {
        socket.send(encodePagePersistenceMessage({ id, action }));
      } catch {
        finish({
          id,
          error: "The page connection was interrupted. Try again.",
        });
      }
    });
  }

  #interruptPersistenceRequests(): void {
    for (const [id, finish] of this.#persistenceRequests) {
      finish({
        id,
        error: "The page connection was interrupted. Retry after it reconnects.",
      });
    }
  }

  #interruptDiagramRequests(): void {
    for (const [requestId, finish] of this.#diagramRequests) {
      finish({
        requestId,
        error: "The page connection was interrupted. Retry the diagram request after reconnecting.",
      });
    }
  }

  #scheduleReconnect(): void {
    if (this.#reconnectTimer !== undefined) return;
    const delay = this.#reconnectDelayMs;
    this.#reconnectDelayMs = Math.min(delay * 2, RECONNECT_MAX_DELAY_MS);
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = undefined;
      if (this.#stopped) return;
      this.provider.connect();
    }, delay);
  }

  #clearReconnectTimer(): void {
    if (this.#reconnectTimer === undefined) return;
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = undefined;
  }
}

/** Random IDs also work on a trusted LAN's HTTP origin. */
export function diagramRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
