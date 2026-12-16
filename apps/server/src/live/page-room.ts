import {
  elementFitsPage,
  fitElementsOnPage,
  markdownSourceIds,
  type CanvasPageSize,
} from "@squillpad/core-model";
import type {
  PagePersistenceSnapshot,
  PageRoomIdentity,
  SynchronizedPageContent,
} from "@squillpad/synchronization";
import type { Awareness } from "y-protocols/awareness";
import type { WebSocket } from "ws";
import type * as Y from "yjs";

import type { RuntimeFiles } from "./runtime-page-store.js";

export type CanonicalMaterializationStatus = PagePersistenceSnapshot["status"];

/** One loaded page: its live document, connected clients and persistence progress. */
export interface HostPageRoom extends RuntimeFiles {
  readonly roomId: string;
  readonly document: Y.Doc;
  readonly awareness: Awareness;
  readonly clients: Set<WebSocket>;
  readonly localClients: Set<WebSocket>;
  readonly controlledAwarenessIds: Map<WebSocket, Set<number>>;
  readonly identity: PageRoomIdentity;
  canvasSize?: CanvasPageSize | undefined;
  sectionId: string;
  materializationTimer: ReturnType<typeof setTimeout> | undefined;
  runtimeFlushTimer: ReturnType<typeof setTimeout> | undefined;
  bufferedRuntimeUpdates: Uint8Array[];
  bufferedRuntimeBytes: number;
  /** Serializes this room's runtime and canonical writes. */
  pendingWrites: Promise<void>;
  updatesSinceCompaction: number;
  dirtyRevision: number;
  materializedRevision: number;
  materializedContent: SynchronizedPageContent;
  materializationStatus: CanonicalMaterializationStatus;
  materializationError: string | undefined;
  canonicalBlocked: boolean;
  deletionState?: "pending" | "retired";
  idleTimer?: ReturnType<typeof setTimeout> | undefined;
  /** The profile behind the latest client or host edit; null for the host or anonymous clients. */
  lastEditor?: string | null;
  /** Set once an idle room has left the room map; a joining client must load a fresh room. */
  released?: boolean;
}

/** Content captured at a known room revision, such as a client's manual save. */
export interface PageRevision {
  readonly revision: number;
  readonly content: SynchronizedPageContent;
}

export function roomIsDirty(room: HostPageRoom): boolean {
  return room.dirtyRevision !== room.materializedRevision || room.materializationStatus !== "saved";
}

export function pagePersistenceSnapshot(room: HostPageRoom): PagePersistenceSnapshot {
  return {
    status: room.materializationStatus,
    revision: room.dirtyRevision,
    persistedRevision: room.materializedRevision,
    dirty: roomIsDirty(room),
    ...(room.materializationError === undefined ? {} : { error: room.materializationError }),
  };
}

export function samePageContent(
  left: SynchronizedPageContent,
  right: SynchronizedPageContent,
): boolean {
  return (
    JSON.stringify(left.layers) === JSON.stringify(right.layers) &&
    JSON.stringify(left.canvas) === JSON.stringify(right.canvas) &&
    JSON.stringify(left.markdown) === JSON.stringify(right.markdown)
  );
}

/** Concurrent moves and resizes can combine into geometry that no client submitted alone. */
export function reconcileBoundedPage(
  before: SynchronizedPageContent,
  merged: SynchronizedPageContent,
  size: CanvasPageSize,
): SynchronizedPageContent {
  if (merged.canvas.every((element) => elementFitsPage(element, size))) return merged;
  const previous = new Map(before.canvas.map((element) => [element.id, element]));
  const canvas = merged.canvas.flatMap((element) => {
    if (elementFitsPage(element, size)) return [element];
    const fitted = fitElementsOnPage([element], size);
    if (fitted !== undefined) return fitted;
    const original = previous.get(element.id);
    return original !== undefined && elementFitsPage(original, size) ? [original] : [];
  });
  const markdown = Object.fromEntries(
    markdownSourceIds(canvas).map((id) => [id, merged.markdown[id] ?? before.markdown[id] ?? ""]),
  );
  return { ...merged, canvas, markdown };
}

export function clearIdleTimer(room: HostPageRoom): void {
  if (room.idleTimer === undefined) return;
  clearTimeout(room.idleTimer);
  room.idleTimer = undefined;
}

/** Releases the room's in-memory document and awareness; the room must not be used afterward. */
export function disposeRoom(room: HostPageRoom): void {
  clearIdleTimer(room);
  room.awareness.destroy();
  room.document.destroy();
}
