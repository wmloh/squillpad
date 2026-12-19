import {
  boardNoteIds,
  countCanvasWork,
  DEFAULT_LAYER,
  layerIdOf,
  markdownSourceIds,
  validateCanvasRecord,
  type CanvasRecord,
} from "@squillpad/core-model";
import * as Y from "yjs";
import type { SynchronizedPageContent } from "./index.js";
import {
  equalJson,
  formatValidationIssues,
  isPlainObject,
  layerMap,
  markdown,
  objects,
  reconcileMap,
  reconcileRecord,
  sharedBoardCards,
  recordFromShared,
  setMarkdownText,
  sharedPoints,
  toShared,
} from "./shared-page.js";

/** Adds one new record, with the text of every Markdown source it introduces. */
export interface InsertRecordOperation {
  readonly type: "insert";
  readonly record: CanvasRecord;
  readonly sources?: Readonly<Record<string, string>>;
}

/**
 * Replaces or removes top-level fields of an existing record. A board patch that adds card notes
 * supplies their text in `sources`. The record's ID and kind cannot change.
 */
export interface PatchRecordOperation {
  readonly type: "patch";
  readonly id: string;
  readonly set?: Readonly<Record<string, unknown>>;
  readonly unset?: readonly string[];
  readonly sources?: Readonly<Record<string, string>>;
}

/** Removes a record and the Markdown sources it owns. A record that is already gone is skipped. */
export interface RemoveRecordOperation {
  readonly type: "remove";
  readonly id: string;
}

export type PageRecordOperation =
  | InsertRecordOperation
  | PatchRecordOperation
  | RemoveRecordOperation;

/**
 * A local page edit: record operations applied together or not at all, or a complete page for
 * edits whose identities, references or ordering cannot be described by record.
 */
export type PageMutation =
  | { readonly kind: "batch"; readonly operations: readonly PageRecordOperation[] }
  | { readonly kind: "replace"; readonly content: SynchronizedPageContent };

/** The records and Markdown sources a mutation wrote, or a replacement of the whole page. */
export type PageMutationResult =
  | {
      readonly kind: "batch";
      readonly changedRecordIds: readonly string[];
      readonly removedRecordIds: readonly string[];
      readonly changedSourceIds: readonly string[];
      readonly removedSourceIds: readonly string[];
    }
  | { readonly kind: "replace" };

export type PageMutationRejection =
  | "invalid-record"
  | "duplicate-id"
  | "missing-record"
  | "identity-change"
  | "unknown-layer"
  | "missing-source"
  | "unexpected-source";

/** A batch that would leave the page invalid. Nothing in the batch was written. */
export class PageMutationError extends Error {
  readonly reason: PageMutationRejection;
  constructor(reason: PageMutationRejection, message: string) {
    super(message);
    this.name = "PageMutationError";
    this.reason = reason;
  }
}

/** One record as it stood before a canvas edit and after it. */
export interface RecordChange {
  readonly before: CanvasRecord;
  readonly after: CanvasRecord;
}

/** Records a canvas edit added, changed and removed, identified by stable ID. */
export interface RecordChangeSet {
  readonly inserted: readonly CanvasRecord[];
  readonly updated: readonly RecordChange[];
  readonly removed: readonly CanvasRecord[];
}

/**
 * Describes a canvas edit as record operations. Changed fields are found by reference, so
 * unchanged point arrays are neither compared nor sent. `sourceOf` gives the text for each
 * Markdown source the edit introduces.
 */
export function recordOperations(
  change: RecordChangeSet,
  sourceOf: (id: string) => string,
): PageRecordOperation[] {
  const operations: PageRecordOperation[] = [];
  for (const record of change.removed) operations.push({ type: "remove", id: record.id });
  for (const { before, after } of change.updated) {
    const previous = before as unknown as Readonly<Record<string, unknown>>;
    const next = after as unknown as Readonly<Record<string, unknown>>;
    const set: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(next)) if (previous[key] !== value) set[key] = value;
    const unset = Object.keys(previous).filter((key) => !(key in next));
    if (Object.keys(set).length === 0 && unset.length === 0) continue;
    const added = newSourceIds(before, after);
    operations.push({
      type: "patch",
      id: after.id,
      ...(Object.keys(set).length ? { set } : {}),
      ...(unset.length ? { unset } : {}),
      ...(added.length ? { sources: sourcesFor(added, sourceOf) } : {}),
    });
  }
  for (const record of change.inserted) {
    const added = markdownSourceIds([record]);
    operations.push({
      type: "insert",
      record,
      ...(added.length ? { sources: sourcesFor(added, sourceOf) } : {}),
    });
  }
  return operations;
}

/**
 * Validates a batch against the current document and writes it in one transaction. Throws a
 * {@link PageMutationError} without writing anything when a record or page invariant would fail.
 */
export function applyRecordOperations(
  document: Y.Doc,
  operations: readonly PageRecordOperation[],
  origin: unknown,
): PageMutationResult {
  const objectMap = objects(document);
  const textMap = markdown(document);
  const work = globalThis.__squillpadCanvasMeasurement?.work;
  // Decoded records the batch reads, then the staged result: a record, or null once removed.
  const decoded = new Map<string, CanvasRecord | undefined>();
  const staged = new Map<string, CanvasRecord | null>();
  const inserted = new Set<string>();
  const patches = new Map<string, Set<string>>();
  const supplied = new Map<string, string>();
  const read = (id: string): CanvasRecord | undefined => {
    if (staged.has(id)) return staged.get(id) ?? undefined;
    if (!decoded.has(id)) {
      const shared = objectMap.get(id);
      decoded.set(id, shared === undefined ? undefined : (recordFromShared(shared) as never));
    }
    return decoded.get(id);
  };
  const supply = (sources: Readonly<Record<string, string>> | undefined) => {
    for (const [id, text] of Object.entries(sources ?? {})) {
      if (typeof text !== "string")
        throw new PageMutationError("invalid-record", `Markdown source ${id} must be text`);
      supplied.set(id, text);
    }
  };
  const valid = (value: unknown): CanvasRecord => {
    const checked = validateCanvasRecord(value);
    if (!checked.success)
      throw new PageMutationError("invalid-record", formatValidationIssues(checked.issues));
    return checked.data;
  };

  for (const operation of operations) {
    if (operation.type === "insert") {
      const record = valid(operation.record);
      if (staged.has(record.id) || objectMap.has(record.id))
        throw new PageMutationError("duplicate-id", `Object ${record.id} already exists`);
      staged.set(record.id, record);
      inserted.add(record.id);
      supply(operation.sources);
    } else if (operation.type === "patch") {
      const base = read(operation.id);
      if (base === undefined)
        throw new PageMutationError("missing-record", `Object ${operation.id} does not exist`);
      const merged: Record<string, unknown> = { ...base, ...operation.set };
      for (const key of operation.unset ?? []) delete merged[key];
      if (merged.id !== base.id || merged.kind !== base.kind)
        throw new PageMutationError("identity-change", `Object ${base.id} cannot change identity`);
      const record = valid(merged);
      staged.set(record.id, record);
      if (!inserted.has(record.id)) {
        const fields = patches.get(record.id) ?? new Set<string>();
        for (const key of Object.keys(operation.set ?? {})) fields.add(key);
        for (const key of operation.unset ?? []) fields.add(key);
        patches.set(record.id, fields);
      }
      supply(operation.sources);
    } else {
      if (read(operation.id) === undefined) continue;
      if (inserted.has(operation.id))
        throw new PageMutationError(
          "duplicate-id",
          `Object ${operation.id} is inserted and removed`,
        );
      staged.set(operation.id, null);
      patches.delete(operation.id);
    }
  }

  // Cross-record invariants, checked on the affected records against the staged page.
  const layers = layerMap(document);
  const addedSources = new Set<string>();
  const retiredSources = new Set<string>();
  for (const [id, record] of staged) {
    const before = inserted.has(id) ? undefined : (decoded.get(id) ?? undefined);
    const previous = new Set(before === undefined ? [] : ownedSourceIds(before));
    const next = new Set(record === null ? [] : markdownSourceIds([record]));
    for (const source of next) if (!previous.has(source)) addedSources.add(source);
    for (const source of previous) if (!next.has(source)) retiredSources.add(source);
    if (record === null || (!inserted.has(id) && !patches.get(id)?.has("layerId"))) continue;
    const layerId = layerIdOf(record);
    if (layerId !== DEFAULT_LAYER.id && !layers.has(layerId))
      throw new PageMutationError("unknown-layer", `Object ${id} names an unknown layer`);
  }
  for (const id of supplied.keys()) {
    if (!addedSources.has(id))
      throw new PageMutationError("unexpected-source", `Markdown source ${id} is not new`);
  }
  for (const id of addedSources) {
    if (!supplied.has(id))
      throw new PageMutationError("missing-source", `Markdown source ${id} needs its text`);
  }
  if (inserted.size > 0 || addedSources.size > 0) {
    // Object IDs and card note IDs share one namespace because notes are page Markdown files.
    const claimed = new Map<string, string>();
    const claim = (id: string, owner: string) => {
      const other = claimed.get(id);
      if (other !== undefined && other !== owner)
        throw new PageMutationError("duplicate-id", `ID ${id} is already in use`);
      claimed.set(id, owner);
    };
    let visited = 0;
    for (const [id, shared] of objectMap) {
      visited += 1;
      if (staged.has(id)) continue;
      claim(id, id);
      if (shared.get("kind") !== "board") continue;
      const cards = shared.get("cards");
      if (!(cards instanceof Y.Map)) continue;
      for (const [cardId, card] of cards as Y.Map<unknown>) {
        if (card instanceof Y.Map && card.get("notes") === true) claim(cardId, id);
      }
    }
    if (work !== undefined) countCanvasWork(work, "synchronization.membershipChecks", visited);
    for (const [id, record] of staged) {
      if (record === null) continue;
      claim(id, id);
      if (record.kind === "board") for (const note of boardNoteIds(record)) claim(note, id);
    }
  }

  const changedRecordIds: string[] = [];
  const removedRecordIds: string[] = [];
  document.transact(() => {
    for (const [id, record] of staged) {
      if (record === null) {
        objectMap.delete(id);
        removedRecordIds.push(id);
        continue;
      }
      const fields = record as unknown as Record<string, unknown>;
      if (inserted.has(id)) {
        const shared = new Y.Map<unknown>();
        objectMap.set(id, shared);
        reconcileRecord(shared, fields, work);
        changedRecordIds.push(id);
        continue;
      }
      const shared = objectMap.get(id);
      const base = decoded.get(id) as unknown as Record<string, unknown>;
      if (shared === undefined) continue;
      let changed = false;
      for (const key of patches.get(id) ?? []) {
        if (!(key in fields)) {
          if (shared.has(key)) shared.delete(key);
          changed = true;
        } else if (!equalJson(base[key], fields[key])) {
          writeField(
            shared,
            key,
            key === "cards" && record.kind === "board"
              ? sharedBoardCards(fields[key])
              : fields[key],
            work,
          );
          changed = true;
        }
      }
      if (changed) changedRecordIds.push(id);
    }
    for (const id of retiredSources) if (!addedSources.has(id)) textMap.delete(id);
    for (const id of addedSources) setMarkdownText(textMap, id, supplied.get(id)!);
  }, origin);
  if (work !== undefined)
    countCanvasWork(work, "synchronization.recordsReconciled", changedRecordIds.length);
  return {
    kind: "batch",
    changedRecordIds,
    removedRecordIds,
    changedSourceIds: [...addedSources],
    removedSourceIds: [...retiredSources].filter((id) => !addedSources.has(id)),
  };
}

function writeField(
  shared: Y.Map<unknown>,
  key: string,
  value: unknown,
  work: Record<string, number> | undefined,
): void {
  if (isPlainObject(value)) {
    const current = shared.get(key);
    if (current instanceof Y.Map) reconcileMap(current, value);
    else shared.set(key, toShared(value));
  } else if (key === "points" && Array.isArray(value)) {
    // A point change replaces the whole immutable payload; other fields never touch it.
    shared.set(key, sharedPoints(value, work));
  } else if (Array.isArray(value)) {
    shared.set(key, toShared(value));
  } else {
    shared.set(key, value);
  }
}

/** Sources a stored record owns, tolerating a board whose cards arrived incomplete. */
function ownedSourceIds(record: CanvasRecord): string[] {
  if (record.kind === "board" && !isPlainObject(record.cards)) return [];
  return markdownSourceIds([record]);
}

function newSourceIds(before: CanvasRecord, after: CanvasRecord): string[] {
  const previous = new Set(markdownSourceIds([before]));
  return markdownSourceIds([after]).filter((id) => !previous.has(id));
}

function sourcesFor(ids: readonly string[], sourceOf: (id: string) => string) {
  return Object.fromEntries(ids.map((id) => [id, sourceOf(id)]));
}
