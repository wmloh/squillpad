import type { AutosaveIntervalSeconds } from "@squillpad/core-model";
import type { SynchronizedPageContent } from "@squillpad/synchronization";
import * as Y from "yjs";

import type { StructuredLogger } from "../logging.js";
import {
  capturePageRevision,
  roomIsDirty,
  samePageContent,
  type HostPageRoom,
  type PageRevision,
} from "./page-room.js";
import { appendRuntimeUpdate, compactRuntimeFiles } from "./runtime-page-store.js";

const COMPACT_AFTER_UPDATES = 100;
const RUNTIME_FLUSH_DELAY_MS = 1_000;
const RUNTIME_FLUSH_SIZE_BYTES = 1024 * 1024;
const MATERIALIZE_DELAY_MS = 250;

/** Origin of document updates applied from external canonical file changes. */
export const EXTERNAL_CANONICAL_ORIGIN = "external-canonical";

/** A manual save: content at a revision, plus the exact runtime state to store with it. */
export type SubmittedRevision = PageRevision & { readonly runtime: Uint8Array | undefined };

/** What the scheduler needs from the room owner, which keeps mode, blockers and watching. */
export interface PagePersistenceHost {
  readonly logger: StructuredLogger;
  readonly projectId: () => string;
  /** Shared rooms save soon after each edit; otherwise the autosave interval applies. */
  readonly sharingEnabled: () => boolean;
  readonly closed: () => boolean;
  /** A project-wide reason canonical saves are blocked, such as an unreadable canonical file. */
  readonly canonicalBlocker: () => string | undefined;
  /** True while external file changes await reconciliation; local saves wait until then. */
  readonly externalChangesPending: () => boolean;
  /** Writes page content to canonical storage, recording the write as the host's own. */
  readonly writeCanonical: (room: HostPageRoom, content: SynchronizedPageContent) => Promise<void>;
  readonly publish: (room: HostPageRoom) => void;
}

export interface PagePersistenceOptions {
  readonly autosaveIntervalSeconds: AutosaveIntervalSeconds;
  readonly materializeDelayMs?: number;
  readonly runtimeFlushDelayMs?: number;
  readonly runtimeFlushSizeBytes?: number;
}

/**
 * Schedules each room's runtime journal writes and canonical saves. All writes for a room run in
 * order on `room.pendingWrites`, which owners await to drain a room before releasing or closing it.
 */
export class PagePersistenceScheduler {
  readonly #host: PagePersistenceHost;
  readonly #options: PagePersistenceOptions;
  #autosaveIntervalSeconds: AutosaveIntervalSeconds;

  constructor(host: PagePersistenceHost, options: PagePersistenceOptions) {
    this.#host = host;
    this.#options = options;
    this.#autosaveIntervalSeconds = options.autosaveIntervalSeconds;
  }

  /** Records a document update: journals it while shared and schedules a save for local edits. */
  recordUpdate(room: HostPageRoom, update: Uint8Array, origin: unknown): void {
    const external = origin === EXTERNAL_CANONICAL_ORIGIN;
    if (this.#host.sharingEnabled()) {
      room.bufferedRuntimeUpdates.push(update);
      room.bufferedRuntimeBytes += update.byteLength;
      if (external) {
        this.queueRuntimeFlush(room);
      } else if (
        room.bufferedRuntimeBytes >=
        (this.#options.runtimeFlushSizeBytes ?? RUNTIME_FLUSH_SIZE_BYTES)
      ) {
        this.queueRuntimeFlush(room);
      } else if (room.runtimeFlushTimer === undefined) {
        room.runtimeFlushTimer = setTimeout(() => {
          room.runtimeFlushTimer = undefined;
          this.queueRuntimeFlush(room);
        }, this.#options.runtimeFlushDelayMs ?? RUNTIME_FLUSH_DELAY_MS);
      }
    }

    room.dirtyRevision += 1;
    this.#host.publish(room);
    if (!external && !this.#host.externalChangesPending()) this.schedule(room);
  }

  /** Schedules a canonical save after `delay`, or after the current mode's default delay. */
  schedule(room: HostPageRoom, delay?: number): void {
    if (
      room.deletionState !== undefined ||
      room.canonicalBlocked ||
      this.#host.canonicalBlocker() !== undefined ||
      this.#host.closed()
    )
      return;
    const effectiveDelay = delay ?? this.#defaultDelay();
    if (effectiveDelay === undefined) return;
    if (room.materializationTimer !== undefined) {
      // An autosave interval is not pushed back by further edits.
      if (!this.#host.sharingEnabled() && delay === undefined) return;
      clearTimeout(room.materializationTimer);
    }
    room.materializationStatus = "saving";
    this.#host.publish(room);
    room.materializationTimer = setTimeout(() => {
      room.materializationTimer = undefined;
      room.pendingWrites = room.pendingWrites
        .then(async () => {
          if (!this.#host.externalChangesPending()) {
            await this.#materialize(room, !this.#host.sharingEnabled());
          }
        })
        .catch((error: unknown) => {
          room.materializationStatus = "error";
          room.materializationError = errorMessage(error);
          this.#logFailure("sync.canonical_materialization_failed", room, error);
          this.#host.publish(room);
        });
    }, effectiveDelay);
  }

  /** Schedules the immediate follow-up save used after reconnects and changed revisions. */
  scheduleFollowUp(room: HostPageRoom): void {
    this.schedule(room, this.#host.sharingEnabled() ? 0 : undefined);
  }

  cancelScheduled(room: HostPageRoom): void {
    if (room.materializationTimer === undefined) return;
    clearTimeout(room.materializationTimer);
    room.materializationTimer = undefined;
  }

  /** Stops both timers without writing; used when a room is discarded. */
  stopTimers(room: HostPageRoom): void {
    this.cancelScheduled(room);
    if (room.runtimeFlushTimer !== undefined) clearTimeout(room.runtimeFlushTimer);
    room.runtimeFlushTimer = undefined;
  }

  /** Updates the autosave interval and reschedules rooms that are waiting on it. */
  setAutosaveIntervalSeconds(
    seconds: AutosaveIntervalSeconds,
    rooms: Iterable<Promise<HostPageRoom>>,
  ): void {
    this.#autosaveIntervalSeconds = seconds;
    if (this.#host.sharingEnabled()) return;
    for (const roomPromise of rooms) {
      void roomPromise.then(
        (room) => {
          this.cancelScheduled(room);
          if (seconds === 0) {
            if (room.materializationStatus === "saving") room.materializationStatus = "saved";
            this.#host.publish(room);
          } else if (!this.#host.sharingEnabled() && roomIsDirty(room)) {
            this.schedule(room);
          }
        },
        () => undefined,
      );
    }
  }

  queueRuntimeFlush(room: HostPageRoom): void {
    const update = takeBufferedRuntimeUpdate(room);
    if (update === undefined) return;
    room.pendingWrites = room.pendingWrites
      .then(() => this.#persistRuntimeUpdate(room, update))
      .catch((error: unknown) => {
        room.materializationError = `Runtime synchronization persistence failed: ${errorMessage(error)}`;
        this.#logFailure("sync.runtime_persistence_failed", room, error);
        this.#host.publish(room);
      });
  }

  /** Saves the room now, after earlier writes, and fails if the page could not be saved. */
  async flush(room: HostPageRoom, submitted?: SubmittedRevision): Promise<void> {
    this.stopTimers(room);
    const flush = room.pendingWrites.then(async () => {
      if (room.deletionState !== undefined || room.released) return;
      const materialize =
        submitted === undefined || submitted.revision >= room.materializedRevision;
      if (materialize) await this.#materialize(room, false, submitted);
      const blocker = this.#host.canonicalBlocker();
      if (
        room.materializationError !== undefined ||
        room.canonicalBlocked ||
        blocker !== undefined
      ) {
        throw new Error(room.materializationError ?? blocker ?? "Canonical save is blocked");
      }
      if (materialize) {
        try {
          await this.compact(room, this.#host.sharingEnabled() ? undefined : submitted?.runtime);
        } catch (error) {
          room.materializationStatus = "error";
          room.materializationError = `Runtime synchronization compaction failed: ${errorMessage(error)}`;
          this.#host.publish(room);
          throw error;
        }
      }
    });
    room.pendingWrites = flush.catch(() => undefined);
    await flush;
    if (
      submitted !== undefined &&
      room.dirtyRevision > room.materializedRevision &&
      room.materializationTimer === undefined &&
      !this.#host.externalChangesPending()
    ) {
      this.schedule(room);
    }
  }

  /** Stores the full document state (or a submitted state) as the room's runtime snapshot. */
  compact(room: HostPageRoom, snapshot?: Uint8Array): Promise<void> {
    return compactRuntimeFiles(room, snapshot ?? Y.encodeStateAsUpdate(room.document));
  }

  #defaultDelay(): number | undefined {
    return this.#host.sharingEnabled()
      ? (this.#options.materializeDelayMs ?? MATERIALIZE_DELAY_MS)
      : this.#autosaveIntervalSeconds * 1000 || undefined;
  }

  async #persistRuntimeUpdate(room: HostPageRoom, update: Uint8Array): Promise<void> {
    room.updatesSinceCompaction += 1;
    if (room.updatesSinceCompaction < COMPACT_AFTER_UPDATES) {
      try {
        await appendRuntimeUpdate(room, update);
      } catch (error) {
        // The journal now lacks this update, so the next write must store the full document.
        room.updatesSinceCompaction = COMPACT_AFTER_UPDATES;
        throw error;
      }
      return;
    }
    await this.compact(room);
    room.updatesSinceCompaction = 0;
  }

  async #materialize(
    room: HostPageRoom,
    compactRuntime = false,
    submitted?: PageRevision,
  ): Promise<void> {
    if (
      room.deletionState !== undefined ||
      room.released ||
      room.canonicalBlocked ||
      this.#host.canonicalBlocker() !== undefined
    )
      return;
    const { revision, content } = submitted ?? capturePageRevision(room);
    if (revision < room.materializedRevision) return;
    const runtimeUpdate = takeBufferedRuntimeUpdate(room);
    if (runtimeUpdate !== undefined) await this.#persistRuntimeUpdate(room, runtimeUpdate);
    if (
      room.materializationError === undefined &&
      samePageContent(content, room.materializedContent)
    ) {
      room.materializedRevision = revision;
      room.materializationStatus = "saved";
      room.materializationError = undefined;
      if (compactRuntime) await this.compact(room);
      this.#host.publish(room);
      return;
    }

    room.materializationStatus = "saving";
    room.materializationError = undefined;
    this.#host.publish(room);
    try {
      await this.#host.writeCanonical(room, content);
      room.materializedContent = content;
      room.materializedRevision = revision;
      room.materializationStatus = "saved";
      room.materializationError = undefined;
      if (compactRuntime) await this.compact(room);
      this.#host.publish(room);
      if (room.dirtyRevision !== revision) this.scheduleFollowUp(room);
    } catch (error) {
      room.materializationStatus = "error";
      room.materializationError = `Canonical save failed: ${errorMessage(error)}`;
      this.#logFailure("sync.canonical_materialization_failed", room, error);
      this.#host.publish(room);
    }
  }

  #logFailure(event: string, room: HostPageRoom, error: unknown): void {
    this.#host.logger.error(event, {
      error: errorMessage(error),
      pageId: room.identity.pageId,
      projectId: this.#host.projectId(),
    });
  }
}

/** Takes buffered runtime updates as one merged update, cancelling the pending flush timer. */
function takeBufferedRuntimeUpdate(room: HostPageRoom): Uint8Array | undefined {
  if (room.runtimeFlushTimer !== undefined) {
    clearTimeout(room.runtimeFlushTimer);
    room.runtimeFlushTimer = undefined;
  }
  if (room.bufferedRuntimeUpdates.length === 0) return undefined;
  const updates = room.bufferedRuntimeUpdates;
  room.bufferedRuntimeUpdates = [];
  room.bufferedRuntimeBytes = 0;
  return updates.length === 1 ? updates[0] : Y.mergeUpdates(updates);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
