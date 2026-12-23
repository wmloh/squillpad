import {
  boardNoteIds,
  countCanvasWork,
  elementsByZ,
  markdownSourceIds,
  validateCanvasRecords,
  validateCanvasContent,
  type CanvasLayer,
  DEFAULT_LAYER,
  layerIdOf,
  type CanvasRecord,
} from "@squillpad/core-model";
import * as Y from "yjs";
import { observePageChanges } from "./page-projection.js";
import {
  equalJson,
  assembleLayers,
  formatValidationIssues,
  fromShared,
  layerMap,
  pageSlotArray,
  readPageSlots,
  layerTakeKey,
  markdown,
  objects,
  reconcileMap,
  reconcileRecord,
  recordFromShared,
  setMarkdownText,
  sharedPointCount,
} from "./shared-page.js";
import {
  applyRecordOperations,
  type PageMutation,
  type PageMutationResult,
} from "./page-mutation.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The default maximum number of simultaneous host synchronization clients. */
export const DEFAULT_CLIENT_LIMIT = 5;
/** The smallest client limit a host can configure. */
export const MIN_CLIENT_LIMIT = 1;
/** The largest client limit a host can configure. */
export const MAX_CLIENT_LIMIT = 20;
/** Version 4 adds guarded diagram commands and reservation messages. */
export const PAGE_SYNC_SUBPROTOCOL = "squillpad.4";
/** Close code used when no client slot is available. */
export const CLIENT_LIMIT_CLOSE_CODE = 4429;
export const CLIENT_LIMIT_CLOSE_REASON = "Client limit reached";

export function isClientLimit(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= MIN_CLIENT_LIMIT &&
    (value as number) <= MAX_CLIENT_LIMIT
  );
}

export interface SynchronizedPageContent {
  readonly layers?: readonly CanvasLayer[];
  readonly pageSlots?: readonly string[];
  readonly canvas: readonly CanvasRecord[];
  readonly markdown: Readonly<Record<string, string>>;
}

export interface PageRoomIdentity {
  readonly projectId: string;
  readonly pageId: string;
}

/** Creates a disposable page CRDT and optionally hydrates it from canonical content. */
export function createPageDocument(
  content: SynchronizedPageContent = { canvas: [], markdown: {} },
): Y.Doc {
  const document = new Y.Doc();
  hydratePageDocument(document, content);
  return document;
}

/** Hydrates an empty page document from validated canonical content. */
export function hydratePageDocument(document: Y.Doc, content: SynchronizedPageContent): boolean {
  if (!isPageDocumentEmpty(document)) return false;
  replacePageContent(document, content, "canonical-hydration");
  return true;
}

/** Reports whether a document has no synchronized records, text, layers, or slots. */
export function isPageDocumentEmpty(document: Y.Doc): boolean {
  return (
    layerMap(document).size === 0 &&
    objects(document).size === 0 &&
    markdown(document).size === 0 &&
    pageSlotArray(document).length === 0
  );
}

/** Reconciles a complete local page projection into its shared Yjs structures. */
export function replacePageContent(
  document: Y.Doc,
  content: SynchronizedPageContent,
  origin: unknown = "local-page-update",
): void {
  const valid = validateCanvasContent(content.canvas, content.layers, content.pageSlots);
  if (!valid.success) throw new Error(formatValidationIssues(valid.issues));
  const markdownIds = new Set(markdownSourceIds(valid.data.canvas));
  if (
    Object.keys(content.markdown).some((id) => !markdownIds.has(id)) ||
    [...markdownIds].some((id) => typeof content.markdown[id] !== "string")
  ) {
    throw new Error("Markdown sources must exactly match synchronized Markdown objects");
  }

  const work = globalThis.__squillpadCanvasMeasurement?.work;
  document.transact(() => {
    const objectMap = objects(document);
    reconcileLayers(document, content.layers);
    reconcilePageSlots(document, content.pageSlots);
    const nextIds = new Set(valid.data.canvas.map((record) => record.id));
    if (work !== undefined) {
      countCanvasWork(work, "synchronization.membershipChecks", objectMap.size);
      countCanvasWork(work, "synchronization.recordsReconciled", valid.data.canvas.length);
    }
    for (const id of objectMap.keys()) if (!nextIds.has(id)) objectMap.delete(id);
    for (const record of valid.data.canvas) {
      let shared = objectMap.get(record.id);
      if (shared === undefined) {
        shared = new Y.Map<unknown>();
        objectMap.set(record.id, shared);
      }
      reconcileRecord(shared, record as unknown as Record<string, unknown>, work);
    }

    const textMap = markdown(document);
    for (const id of textMap.keys()) if (!markdownIds.has(id)) textMap.delete(id);
    for (const id of markdownIds) setMarkdownText(textMap, id, content.markdown[id] as string);
  }, origin);
}

/**
 * Applies a local page edit. A batch is validated against the current document and written by
 * record ID in one transaction; a replacement reconciles the complete page.
 */
export function applyPageMutation(
  document: Y.Doc,
  mutation: PageMutation,
  origin: unknown = "local-page-update",
): PageMutationResult {
  if (mutation.kind === "replace") {
    replacePageContent(document, mutation.content, origin);
    return { kind: "replace" };
  }
  return applyRecordOperations(document, mutation.operations, origin);
}

/** Applies externally edited canonical content by stable ID while preserving unrelated Yjs data. */
export function reconcilePageContentById(
  document: Y.Doc,
  previous: SynchronizedPageContent,
  next: SynchronizedPageContent,
  origin: unknown = "external-canonical",
): void {
  const valid = validateCanvasContent(next.canvas, next.layers, next.pageSlots);
  if (!valid.success) throw new Error(formatValidationIssues(valid.issues));
  const nextRecords = new Map(valid.data.canvas.map((record) => [record.id, record]));
  const previousRecords = new Map(previous.canvas.map((record) => [record.id, record]));
  const nextMarkdownIds = new Set(markdownSourceIds(valid.data.canvas));

  if (
    Object.keys(next.markdown).some((id) => !nextMarkdownIds.has(id)) ||
    [...nextMarkdownIds].some((id) => typeof next.markdown[id] !== "string")
  ) {
    throw new Error("Markdown sources must exactly match synchronized Markdown objects");
  }

  document.transact(() => {
    const objectMap = objects(document);
    reconcileLayers(document, next.layers, previous);
    reconcilePageSlots(document, next.pageSlots, previous);
    const changedIds = new Set([...previousRecords.keys(), ...nextRecords.keys()]);
    for (const id of changedIds) {
      const before = previousRecords.get(id);
      const after = nextRecords.get(id);
      if (after === undefined) {
        if (before !== undefined) objectMap.delete(id);
        continue;
      }
      if (before !== undefined && equalJson(before, after)) continue;
      let shared = objectMap.get(id);
      if (shared === undefined) {
        shared = new Y.Map<unknown>();
        objectMap.set(id, shared);
      }
      reconcileRecord(shared, after as unknown as Record<string, unknown>);
    }

    const textMap = markdown(document);
    const previousMarkdownIds = new Set(Object.keys(previous.markdown));
    const markdownIds = new Set([...previousMarkdownIds, ...nextMarkdownIds]);
    for (const id of markdownIds) {
      const before = previous.markdown[id];
      const after = next.markdown[id];
      if (after === undefined) {
        if (before !== undefined) textMap.delete(id);
      } else if (before !== after || textMap.get(id) === undefined) {
        setMarkdownText(textMap, id, after);
      }
    }
  }, origin);
}

/** Updates one Markdown source with a minimal Y.Text splice for concurrent typing. */
export function updateMarkdownSource(
  document: Y.Doc,
  objectId: string,
  source: string,
  origin: unknown = "local-markdown-update",
): void {
  if (!UUID_PATTERN.test(objectId)) throw new Error("Markdown object ID must be a stable UUID");
  document.transact(() => setMarkdownText(markdown(document), objectId, source), origin);
}

/** Projects shared state into the validated canonical page representation. */
export function materializePageDocument(document: Y.Doc): SynchronizedPageContent {
  const work = globalThis.__squillpadCanvasMeasurement?.work;
  const records = [...objects(document).values()].map((value) => {
    if (work !== undefined)
      countCanvasWork(work, "projection.pointsDecoded", sharedPointCount(value.get("points")));
    return recordFromShared(value);
  });
  if (work !== undefined) {
    countCanvasWork(work, "projection.materializations", 1);
    countCanvasWork(work, "projection.recordsDecoded", records.length);
  }
  const valid = validateCanvasRecords(records);
  if (!valid.success) throw new Error(formatValidationIssues(valid.issues));
  const sources: Record<string, string> = {};
  for (const record of valid.data) {
    if (record.kind === "markdown") {
      const text = markdown(document).get(record.id);
      if (text === undefined) throw new Error(`Missing synchronized Markdown source ${record.id}`);
      sources[record.id] = text.toJSON();
    } else if (record.kind === "board") {
      // Notes removed concurrently with a later notes flag read as empty rather than failing.
      for (const id of boardNoteIds(record)) {
        sources[id] = markdown(document).get(id)?.toJSON() ?? "";
      }
    }
  }
  const layers = assembleLayers(
    new Map([...layerMap(document)].map(([key, value]) => [key, fromShared(value)])),
  );
  const checked = validateCanvasContent(
    [],
    layers.length ? layers : undefined,
    readPageSlots(document),
  );
  if (!checked.success) throw new Error(formatValidationIssues(checked.issues));
  // An insertion concurrent with layer deletion survives on the default layer.
  const ids = new Set(checked.data.layers?.map((layer) => layer.id) ?? [DEFAULT_LAYER.id]);
  const canvas = valid.data.map((record) => {
    if (ids.has(layerIdOf(record))) return record;
    const { layerId: _removed, ...rest } = record;
    return rest;
  });
  return { ...checked.data, canvas: elementsByZ(canvas), markdown: sources };
}

/** Observes any durable page content change. */
export function observePageDocument(document: Y.Doc, listener: () => void): () => void {
  return observePageChanges(document, listener);
}

/** Builds a revision-fenced transport and IndexedDB key for one project page. */
export function pageRoomId(generation: string, projectId: string, pageId: string): string {
  if (
    !UUID_PATTERN.test(generation) ||
    !UUID_PATTERN.test(projectId) ||
    !UUID_PATTERN.test(pageId)
  ) {
    throw new Error("Page rooms require lowercase RFC 4122 generation, project, and page UUIDs");
  }
  return `${generation}:${projectId}:${pageId}`;
}

/** Parses a stable page room ID without accepting titles or transient client IDs. */
export function parsePageRoomId(
  roomId: string,
): (PageRoomIdentity & { readonly generation: string }) | undefined {
  const [generation, projectId, pageId, extra] = roomId.split(":");
  if (
    extra !== undefined ||
    generation === undefined ||
    projectId === undefined ||
    pageId === undefined
  ) {
    return undefined;
  }
  if (
    !UUID_PATTERN.test(generation) ||
    !UUID_PATTERN.test(projectId) ||
    !UUID_PATTERN.test(pageId)
  ) {
    return undefined;
  }
  return { generation, projectId, pageId };
}

/** Applies slot changes without replacing unaffected Yjs array items. */
function reconcilePageSlots(
  document: Y.Doc,
  slots: readonly string[] = [],
  previous?: SynchronizedPageContent,
): void {
  const target = pageSlotArray(document);
  const before = previous?.pageSlots ?? [];
  if (equalJson(previous === undefined ? target.toArray() : before, slots)) return;
  const retained = new Set(slots);
  const removed = new Set(previous === undefined ? target.toArray() : before);
  for (let i = target.length - 1; i >= 0; i--) {
    const id = target.get(i);
    const repeated = target.toArray().indexOf(id) < i;
    if (repeated || (removed.has(id) && !retained.has(id))) target.delete(i);
  }

  const reordered =
    previous === undefined ||
    !equalJson(
      before.filter((slot) => retained.has(slot)),
      slots.filter((slot) => before.includes(slot)),
    );
  // Insert using the neighboring stable IDs. Existing shared items retain their identity.
  let index = 0;
  for (const id of slots) {
    const current = target.toArray().indexOf(id);
    if (current < 0) {
      if (previous === undefined || !before.includes(id)) target.insert(index++, [id]);
    } else if (current < index && reordered) {
      target.delete(current);
      target.insert(index - 1, [id]);
    } else {
      index = current + 1;
    }
  }
}

function reconcileLayers(
  document: Y.Doc,
  layers: readonly CanvasLayer[] | undefined,
  previous?: SynchronizedPageContent,
) {
  const target = layerMap(document);
  const next = new Map(layers?.map((layer) => [layer.id, layer]));
  const before = new Map(previous?.layers?.map((layer) => [layer.id, layer]));
  const flattenTakes = (layerList: ReadonlyMap<string, CanvasLayer>) =>
    new Map(
      [...layerList.values()].flatMap((layer) =>
        Object.entries(layer.inkReplayTakes ?? {}).map(
          ([id, take]) => [layerTakeKey(layer.id, id), take] as const,
        ),
      ),
    );
  const nextTakes = flattenTakes(next);
  const beforeTakes = previous ? flattenTakes(before) : undefined;
  for (const id of previous ? [...before.keys(), ...beforeTakes!.keys()] : target.keys()) {
    if (!next.has(id) && !nextTakes.has(id)) target.delete(id);
  }
  for (const [key, take] of nextTakes) {
    const shared = target.get(key);
    if (shared !== undefined && equalJson(fromShared(shared), { take })) continue;
    const entry = new Y.Map<unknown>();
    target.set(key, entry);
    reconcileMap(entry, { take });
  }
  for (const [id, { inkReplayTakes: _takes, ...layer }] of next) {
    const previousLayer = before.get(id);
    const { inkReplayTakes: _oldTakes, ...old } = previousLayer ?? {};
    if (previousLayer && equalJson(old, layer)) continue;
    let shared = target.get(id);
    if (!shared) {
      shared = new Y.Map();
      target.set(id, shared);
      reconcileMap(shared, { ...layer });
    } else {
      for (const key of Object.keys(layer) as (keyof typeof layer)[]) {
        if (previousLayer?.[key] !== layer[key] && shared.get(key) !== layer[key])
          shared.set(key, layer[key]);
      }
      // Optional fields such as opacity are removed rather than stored with a default value.
      // Without a previous state this is a replacement, so every field the layer lacks goes.
      for (const key of previousLayer ? Object.keys(old) : [...shared.keys()])
        if (!(key in layer) && shared.has(key)) shared.delete(key);
    }
  }
}
export * from "./page-mutation.js";
export * from "./page-projection.js";
export * from "./page-sync-client.js";
export { browserReplicaName } from "./browser-replica.js";
export * from "./page-persistence.js";
export * from "./save-stages.js";

export * from "./project-events.js";
export * from "./diagram-reservations.js";
export * from "./diagram-update-admission.js";
