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
  type JsonValue,
} from "@squillpad/core-model";
import * as Y from "yjs";

const OBJECTS_KEY = "objects";
const MARKDOWN_KEY = "markdown";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The default maximum number of simultaneous host synchronization clients. */
export const DEFAULT_CLIENT_LIMIT = 5;
/** The smallest client limit a host can configure. */
export const MIN_CLIENT_LIMIT = 1;
/** The largest client limit a host can configure. */
export const MAX_CLIENT_LIMIT = 20;
export const PAGE_SYNC_SUBPROTOCOL = "squillpad";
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

/** Reports whether a document has no synchronized page objects or Markdown text. */
export function isPageDocumentEmpty(document: Y.Doc): boolean {
  return (
    layerMap(document).size === 0 && objects(document).size === 0 && markdown(document).size === 0
  );
}

/** Reconciles a complete local page projection into its shared Yjs structures. */
export function replacePageContent(
  document: Y.Doc,
  content: SynchronizedPageContent,
  origin: unknown = "local-page-update",
): void {
  const valid = validateCanvasContent(content.canvas, content.layers);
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
      reconcileMap(shared, record as unknown as Record<string, unknown>, work);
    }

    const textMap = markdown(document);
    for (const id of textMap.keys()) if (!markdownIds.has(id)) textMap.delete(id);
    for (const id of markdownIds) setMarkdownText(textMap, id, content.markdown[id] as string);
  }, origin);
}

/** Applies externally edited canonical content by stable ID while preserving unrelated Yjs data. */
export function reconcilePageContentById(
  document: Y.Doc,
  previous: SynchronizedPageContent,
  next: SynchronizedPageContent,
  origin: unknown = "external-canonical",
): void {
  const valid = validateCanvasContent(next.canvas, next.layers);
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
      reconcileMap(shared, after as unknown as Record<string, unknown>);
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
    if (work !== undefined) {
      const points = value.get("points");
      if (points instanceof Y.Array)
        countCanvasWork(work, "projection.pointsDecoded", points.length);
    }
    return fromShared(value);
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
  const layers = [...layerMap(document).values()].map(fromShared);
  const checked = validateCanvasContent([], layers.length ? layers : undefined);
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
  const notify = () => listener();
  layerMap(document).observeDeep(notify);
  objects(document).observeDeep(notify);
  markdown(document).observeDeep(notify);
  return () => {
    layerMap(document).unobserveDeep(notify);
    objects(document).unobserveDeep(notify);
    markdown(document).unobserveDeep(notify);
  };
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

function objects(document: Y.Doc): Y.Map<Y.Map<unknown>> {
  return document.getMap<Y.Map<unknown>>(OBJECTS_KEY);
}

function markdown(document: Y.Doc): Y.Map<Y.Text> {
  return document.getMap<Y.Text>(MARKDOWN_KEY);
}

function layerMap(document: Y.Doc) {
  return document.getMap<Y.Map<unknown>>("layers");
}
function reconcileLayers(
  document: Y.Doc,
  layers: readonly CanvasLayer[] | undefined,
  previous?: SynchronizedPageContent,
) {
  const target = layerMap(document);
  const next = new Map(layers?.map((layer) => [layer.id, layer]));
  const before = new Map(previous?.layers?.map((layer) => [layer.id, layer]));
  for (const id of previous ? before.keys() : target.keys()) if (!next.has(id)) target.delete(id);
  for (const [id, layer] of next) {
    const old = before.get(id);
    if (old && equalJson(old, layer)) continue;
    let shared = target.get(id);
    if (!shared) {
      shared = new Y.Map();
      target.set(id, shared);
      reconcileMap(shared, { ...layer });
    } else {
      for (const key of Object.keys(layer) as (keyof CanvasLayer)[]) {
        if (old?.[key] !== layer[key] && shared.get(key) !== layer[key])
          shared.set(key, layer[key]);
      }
      // Optional fields such as opacity are removed rather than stored with a default value.
      // Without a previous state this is a replacement, so every field the layer lacks goes.
      for (const key of old ? Object.keys(old) : [...shared.keys()])
        if (!(key in layer) && shared.has(key)) shared.delete(key);
    }
  }
}
function reconcileMap(
  target: Y.Map<unknown>,
  source: Record<string, unknown>,
  work?: Record<string, number>,
): void {
  for (const key of target.keys()) if (!(key in source)) target.delete(key);
  for (const [key, value] of Object.entries(source)) {
    const current = target.get(key);
    if (isPlainObject(value)) {
      let child = current instanceof Y.Map ? current : undefined;
      if (child === undefined) {
        child = new Y.Map<unknown>();
        target.set(key, child);
      }
      reconcileMap(child, value);
    } else if (Array.isArray(value)) {
      if (current instanceof Y.Array) {
        if (work !== undefined && key === "points") {
          countCanvasWork(work, "synchronization.pointsDecodedForComparison", current.length);
          countCanvasWork(
            work,
            "synchronization.pointsSerializedForComparison",
            current.length + value.length,
          );
        }
        if (equalJson(current.toJSON(), value)) continue;
      }
      if (work !== undefined && key === "points") {
        countCanvasWork(work, "synchronization.pointsEncoded", value.length);
      }
      const child = new Y.Array<unknown>();
      child.push(value.map((item) => toShared(item)));
      target.set(key, child);
    } else if (current !== value) {
      target.set(key, value);
    }
  }
}

function toShared(value: unknown): unknown {
  if (Array.isArray(value)) {
    const result = new Y.Array<unknown>();
    result.push(value.map((item) => toShared(item)));
    return result;
  }
  if (isPlainObject(value)) {
    const result = new Y.Map<unknown>();
    for (const [key, item] of Object.entries(value)) result.set(key, toShared(item));
    return result;
  }
  return value;
}

function fromShared(value: unknown): JsonValue {
  if (value instanceof Y.Map) {
    return Object.fromEntries([...value.entries()].map(([key, item]) => [key, fromShared(item)]));
  }
  if (value instanceof Y.Array) return value.toArray().map((item) => fromShared(item));
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  throw new Error("Synchronized canvas data contains an unsupported value");
}

function setMarkdownText(textMap: Y.Map<Y.Text>, id: string, source: string): void {
  let text = textMap.get(id);
  if (text === undefined) {
    text = new Y.Text();
    textMap.set(id, text);
  }
  const current = text.toJSON();
  if (current === source) return;
  let prefix = 0;
  while (prefix < current.length && prefix < source.length && current[prefix] === source[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < current.length - prefix &&
    suffix < source.length - prefix &&
    current[current.length - suffix - 1] === source[source.length - suffix - 1]
  ) {
    suffix += 1;
  }
  const deleteLength = current.length - prefix - suffix;
  if (deleteLength > 0) text.delete(prefix, deleteLength);
  const insertion = source.slice(prefix, source.length - suffix);
  if (insertion.length > 0) text.insert(prefix, insertion);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function equalJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function formatValidationIssues(
  issues: readonly { readonly path: string; readonly message: string }[],
): string {
  return issues.map((issue) => `${issue.path} ${issue.message}`).join("; ");
}

export * from "./page-sync-client.js";
export * from "./page-persistence.js";
export * from "./save-stages.js";
