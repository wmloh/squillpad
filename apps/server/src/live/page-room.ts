import {
  elementFitsLayout,
  fitElementsInLayout,
  pageCountForSlots,
  type CanvasFlow,
  markdownSourceIds,
  type CanvasPageSize,
  type createCanvasRecordSerializer,
} from "@squillpad/core-model";
import {
  materializePageDocument,
  type DiagramUpdateAdmission,
  type observePageProjection,
  type PagePersistenceSnapshot,
  type PageRoomIdentity,
  type SynchronizedPageContent,
} from "@squillpad/synchronization";
import type { SavedCanvasRevision } from "@squillpad/storage";
import type { Awareness } from "y-protocols/awareness";
import type { WebSocket } from "ws";
import type * as Y from "yjs";

import type { RuntimeFiles } from "./runtime-page-store.js";
import type { DiagramReservations } from "./diagram-reservations.js";

export type CanonicalMaterializationStatus = PagePersistenceSnapshot["status"];

/** One loaded page: its live document, connected clients and persistence progress. */
export interface HostPageRoom extends RuntimeFiles {
  readonly roomId: string;
  readonly document: Y.Doc;
  readonly diagramAdmission: DiagramUpdateAdmission;
  readonly diagramReservations: DiagramReservations;
  readonly awareness: Awareness;
  readonly clients: Set<WebSocket>;
  readonly localClients: Set<WebSocket>;
  readonly controlledAwarenessIds: Map<WebSocket, Set<number>>;
  readonly identity: PageRoomIdentity;
  canvasSize?: CanvasPageSize | undefined;
  canvasFlow?: CanvasFlow | undefined;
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
  readonly projection: ReturnType<typeof observePageProjection>;
  serializeRecord: ReturnType<typeof createCanvasRecordSerializer>;
  savedCanvas?: SavedCanvasRevision | undefined;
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

/** Captures the current revision with identities for unchanged records and Markdown sources. */
export function capturePageRevision(room: HostPageRoom): PageRevision {
  return {
    revision: room.dirtyRevision,
    content: room.projection.read() ?? materializePageDocument(room.document),
  };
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
    (left.pageSlots === right.pageSlots ||
      JSON.stringify(left.pageSlots ?? []) === JSON.stringify(right.pageSlots ?? [])) &&
    (left.layers === right.layers ||
      JSON.stringify(left.layers) === JSON.stringify(right.layers)) &&
    (left.canvas === right.canvas ||
      (left.canvas.length === right.canvas.length &&
        left.canvas.every((record, index) => {
          const prior = right.canvas[index];
          return record === prior || JSON.stringify(record) === JSON.stringify(prior);
        }))) &&
    (left.markdown === right.markdown ||
      (Object.keys(left.markdown).length === Object.keys(right.markdown).length &&
        Object.entries(left.markdown).every(([id, source]) => right.markdown[id] === source)))
  );
}

/** Concurrent moves and resizes can combine into geometry that no client submitted alone. */
export function reconcileBoundedPage(
  before: SynchronizedPageContent,
  merged: SynchronizedPageContent,
  size: CanvasPageSize,
  flow?: CanvasFlow,
): SynchronizedPageContent {
  const layout = { size, flow, pageCount: pageCountForSlots(merged.pageSlots) };
  if (merged.canvas.every((element) => elementFitsLayout(element, layout))) return merged;
  const previous = new Map(before.canvas.map((element) => [element.id, element]));
  const canvas = merged.canvas.flatMap((element) => {
    if (elementFitsLayout(element, layout)) return [element];
    const fitted = fitElementsInLayout([element], layout);
    if (fitted !== undefined) return fitted;
    const original = previous.get(element.id);
    return original === undefined ? [] : (fitElementsInLayout([original], layout) ?? []);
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
  room.diagramReservations.dispose();
  room.diagramAdmission.dispose();
  room.projection.dispose();
  room.awareness.destroy();
  room.document.destroy();
}
