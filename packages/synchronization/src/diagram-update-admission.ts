import { DEFAULT_LAYER } from "@squillpad/core-model";
import * as Y from "yjs";
import { observePageChanges, type PageDocumentChanges } from "./page-projection.js";
import {
  equalJson,
  fromShared,
  layerMap,
  markdown,
  objects,
  pageSlotArray,
  reconcileMap,
  recordFromShared,
  reconcileRecord,
} from "./shared-page.js";

/**
 * Incoming CRDT changes are integrated into a private mirror first. If they touch attached
 * diagrams, repair those keys there and publish the input and repair as one update. Keeping
 * the original Yjs structures lets unrelated concurrent and offline updates retain their IDs.
 */
export class DiagramUpdateAdmission {
  #mirror = new Y.Doc();
  readonly #document: Y.Doc;
  readonly #members = new Map<string, { group: string; layer: string }>();
  readonly #groups = new Map<string, number>();
  readonly #layers = new Map<string, number>();
  readonly #stopObserving: () => void;
  readonly #mirrorHost: (update: Uint8Array) => void;

  constructor(document: Y.Doc) {
    this.#document = document;
    Y.applyUpdate(this.#mirror, Y.encodeStateAsUpdate(document));
    for (const id of objects(document).keys()) this.#index(id);
    this.#stopObserving = observePageChanges(document, ({ recordIds }) => {
      for (const id of recordIds) this.#index(id);
    });
    this.#mirrorHost = (update) => Y.applyUpdate(this.#mirror, update);
    document.on("update", this.#mirrorHost);
  }

  #index(id: string): void {
    const previous = this.#members.get(id);
    if (previous) {
      decrement(this.#groups, previous.group);
      decrement(this.#layers, previous.layer);
      this.#members.delete(id);
    }
    const shared = objects(this.#document).get(id);
    if (!(shared instanceof Y.Map) || !shared.has("diagram")) return;
    const group = shared.get("groupId");
    if (typeof group !== "string") return;
    const layerId = shared.get("layerId");
    const layer = typeof layerId === "string" ? layerId : DEFAULT_LAYER.id;
    this.#members.set(id, { group, layer });
    increment(this.#groups, group);
    increment(this.#layers, layer);
  }

  /** Returns a correction to send back to the submitting client, if anything was rejected. */
  apply(update: Uint8Array, origin: unknown): Uint8Array | undefined {
    try {
      return this.#apply(update, origin);
    } catch (error) {
      // A malformed update may have partially integrated into the staging document before throwing.
      this.#mirror.destroy();
      this.#mirror = new Y.Doc();
      Y.applyUpdate(this.#mirror, Y.encodeStateAsUpdate(this.#document));
      throw error;
    }
  }

  #apply(update: Uint8Array, origin: unknown): Uint8Array | undefined {
    const changes: Record<keyof PageDocumentChanges, Set<string>> = {
      recordIds: new Set(),
      layerIds: new Set(),
      sourceIds: new Set(),
    };
    const stop = observePageChanges(this.#mirror, (next) => {
      for (const key of ["recordIds", "layerIds", "sourceIds"] as const) {
        for (const id of next[key]) changes[key].add(id);
      }
    });
    try {
      Y.applyUpdate(this.#mirror, update);
    } finally {
      stop();
    }
    const candidate = objects(this.#mirror);
    const original = objects(this.#document);
    const rejected = new Set<string>();
    const addedGroups = new Set<string>();
    for (const id of changes.recordIds) {
      const record = candidate.get(id);
      const group =
        record instanceof Y.Map && record.has("diagram") ? record.get("groupId") : undefined;
      if (typeof group === "string") addedGroups.add(group);
    }
    for (const id of changes.recordIds) {
      const before = original.get(id);
      const after = candidate.get(id);
      if (
        this.#members.has(id) ||
        [before, after].some(
          (shared) =>
            shared instanceof Y.Map &&
            (shared.has("diagram") ||
              this.#groups.has(String(shared.get("groupId"))) ||
              addedGroups.has(String(shared.get("groupId")))),
        )
      ) {
        rejected.add(id);
      }
    }
    const layers = [...changes.layerIds].filter((id) => this.#layers.has(id));
    const slots = pageSlotArray(this.#document).toArray();
    const restoreSlots =
      this.#groups.size > 0 && !equalJson(slots, pageSlotArray(this.#mirror).toArray());
    const sources = [...changes.sourceIds].filter(
      (id) => rejected.has(id) || this.#members.has(id),
    );
    if (!rejected.size && !layers.length && !restoreSlots && !sources.length) {
      Y.applyUpdate(this.#document, update, origin);
      return undefined;
    }
    const repairs: Uint8Array[] = [];
    const collect = (repair: Uint8Array) => repairs.push(repair);
    this.#mirror.on("update", collect);
    try {
      this.#mirror.transact(() => {
        for (const id of rejected) {
          const before = original.get(id);
          if (before === undefined) candidate.delete(id);
          else {
            const replacement = new Y.Map<unknown>();
            candidate.set(id, replacement);
            reconcileRecord(replacement, recordFromShared(before) as Record<string, unknown>);
          }
        }
        for (const id of layers) {
          const before = layerMap(this.#document).get(id);
          if (before === undefined) layerMap(this.#mirror).delete(id);
          else {
            const replacement = new Y.Map<unknown>();
            layerMap(this.#mirror).set(id, replacement);
            reconcileMap(replacement, fromShared(before) as Record<string, unknown>);
          }
        }
        if (restoreSlots) {
          const array = pageSlotArray(this.#mirror);
          array.delete(0, array.length);
          array.insert(0, slots);
        }
        for (const id of sources) {
          const before = markdown(this.#document).get(id);
          if (before === undefined) markdown(this.#mirror).delete(id);
          else {
            const text = new Y.Text(before.toJSON());
            markdown(this.#mirror).set(id, text);
          }
        }
      });
    } finally {
      this.#mirror.off("update", collect);
    }
    const accepted = Y.mergeUpdates([update, ...repairs]);
    Y.applyUpdate(this.#document, accepted, origin);
    return accepted;
  }

  dispose(): void {
    this.#stopObserving();
    this.#document.off("update", this.#mirrorHost);
    this.#mirror.destroy();
  }
}

function increment(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function decrement(counts: Map<string, number>, key: string): void {
  const count = counts.get(key)! - 1;
  if (count === 0) counts.delete(key);
  else counts.set(key, count);
}
