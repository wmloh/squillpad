import {
  countCanvasWork,
  packInkPoints,
  unpackInkPoints,
  type InkPoint,
  type JsonValue,
} from "@squillpad/core-model";
import * as Y from "yjs";

// Shared Yjs structure helpers for whole-page and per-record page updates.
//
// Ink points are stored as one immutable packed binary value (see ink-point-codec.ts) under
// the record's `points` key. Points the codec cannot represent exactly use nested Y.Arrays
// of [x, y] pairs to preserve their original coordinates.

const OBJECTS_KEY = "objects";
const MARKDOWN_KEY = "markdown";

export function objects(document: Y.Doc): Y.Map<Y.Map<unknown>> {
  return document.getMap<Y.Map<unknown>>(OBJECTS_KEY);
}

export function markdown(document: Y.Doc): Y.Map<Y.Text> {
  return document.getMap<Y.Text>(MARKDOWN_KEY);
}

export function pageSlotArray(document: Y.Doc): Y.Array<string> {
  return document.getArray<string>("pageSlots");
}

export function readPageSlots(document: Y.Doc): readonly string[] | undefined {
  const slots = pageSlotArray(document).toArray();
  return slots.length === 0 ? undefined : slots;
}

export function layerMap(document: Y.Doc) {
  return document.getMap<Y.Map<unknown>>("layers");
}

const TAKE_KEY_SEPARATOR = ":";

export function layerTakeKey(layerId: string, takeId: string): string {
  return layerId + TAKE_KEY_SEPARATOR + takeId;
}

/** Takes have separate shared keys, so concurrent Stop actions do not replace each other. */
export function assembleLayers(entries: ReadonlyMap<string, JsonValue>): JsonValue[] {
  const layers = new Map<string, Record<string, JsonValue>>();
  for (const [key, value] of entries) {
    if (key.includes(TAKE_KEY_SEPARATOR)) continue;
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return [...entries.values()];
    layers.set(key, { ...(value as Record<string, JsonValue>) });
  }
  for (const [key, take] of entries) {
    const split = key.indexOf(TAKE_KEY_SEPARATOR);
    if (split < 0) continue;
    const layer = layers.get(key.slice(0, split));
    if (layer === undefined) continue;
    const takeId = key.slice(split + 1);
    const takes = (layer.inkReplayTakes ??= Object.create(null)) as Record<string, JsonValue>;
    takes[takeId] = (take as Record<string, JsonValue>).take ?? null;
  }
  return [...layers.values()];
}

const POINTS_KEY = "points";

// Packed bytes by the point array they were written from or decoded into, so an unchanged
// array is recognized by reference instead of being packed again for comparison.
const packedPoints = new WeakMap<object, Uint8Array>();

/** Reconciles a canvas record into its shared map, storing ink points in packed form. */
export function reconcileRecord(
  target: Y.Map<unknown>,
  source: Record<string, unknown>,
  work?: Record<string, number>,
): void {
  const fields =
    source.kind === "board" ? { ...source, cards: sharedBoardCards(source.cards) } : source;
  reconcileFields(target, fields, work, true);
}

export function reconcileMap(
  target: Y.Map<unknown>,
  source: Record<string, unknown>,
  work?: Record<string, number>,
): void {
  reconcileFields(target, source, work, false);
}

function reconcileFields(
  target: Y.Map<unknown>,
  source: Record<string, unknown>,
  work: Record<string, number> | undefined,
  record: boolean,
): void {
  for (const key of target.keys()) if (!(key in source)) target.delete(key);
  for (const [key, value] of Object.entries(source)) {
    const current = target.get(key);
    if (record && key === POINTS_KEY && Array.isArray(value)) {
      reconcilePoints(target, current, value as readonly InkPoint[], work);
    } else if (isPlainObject(value)) {
      let child = current instanceof Y.Map ? current : undefined;
      if (child === undefined) {
        child = new Y.Map<unknown>();
        target.set(key, child);
      }
      reconcileMap(child, value);
    } else if (Array.isArray(value)) {
      if (current instanceof Y.Array && equalJson(current.toJSON(), value)) continue;
      target.set(key, toShared(value));
    } else if (current !== value) {
      target.set(key, value);
    }
  }
}

// Leave unchanged point sequences in place, including the lossless array fallback.
function reconcilePoints(
  target: Y.Map<unknown>,
  current: unknown,
  points: readonly InkPoint[],
  work: Record<string, number> | undefined,
): void {
  if (current instanceof Uint8Array) {
    if (packedPoints.get(points) === current) return;
    const packed = packInkPoints(points);
    if (work !== undefined)
      countCanvasWork(work, "synchronization.pointsSerializedForComparison", points.length);
    if (packed !== undefined && equalBytes(packed, current)) {
      packedPoints.set(points, current);
      return;
    }
    target.set(POINTS_KEY, sharedPointsFrom(points, packed, work));
    return;
  }
  if (current instanceof Y.Array) {
    if (work !== undefined) {
      countCanvasWork(work, "synchronization.pointsDecodedForComparison", current.length);
      countCanvasWork(
        work,
        "synchronization.pointsSerializedForComparison",
        current.length + points.length,
      );
    }
    if (equalJson(current.toJSON(), points)) return;
  }
  target.set(POINTS_KEY, sharedPoints(points, work));
}

/**
 * The shared value for an ink point sequence: one immutable packed value, or nested arrays
 * when the codec cannot represent every coordinate exactly.
 */
export function sharedPoints(
  points: readonly InkPoint[],
  work?: Record<string, number>,
): Uint8Array | Y.Array<unknown> {
  return sharedPointsFrom(points, packInkPoints(points), work);
}

function sharedPointsFrom(
  points: readonly InkPoint[],
  packed: Uint8Array | undefined,
  work: Record<string, number> | undefined,
): Uint8Array | Y.Array<unknown> {
  if (work !== undefined) countCanvasWork(work, "synchronization.pointsEncoded", points.length);
  if (packed === undefined) return toShared(points) as Y.Array<unknown>;
  packedPoints.set(points, packed);
  return packed;
}

const COMMENT_KEY_PREFIX = "comment:";

/** Store each comment directly on its card map so concurrent first posts have separate keys. */
export function sharedBoardCards(value: unknown): unknown {
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([id, card]) => {
      if (!isPlainObject(card) || !isPlainObject(card.comments)) return [id, card];
      const { comments, ...fields } = card;
      for (const [commentId, comment] of Object.entries(comments)) {
        fields[COMMENT_KEY_PREFIX + commentId] = comment;
      }
      return [id, fields];
    }),
  );
}

function canonicalBoardCards(cards: JsonValue): JsonValue {
  if (!isPlainObject(cards)) return cards;
  const result = Object.create(null) as Record<string, JsonValue>;
  for (const [id, card] of Object.entries<JsonValue>(cards)) {
    if (!isPlainObject(card)) {
      result[id] = card;
      continue;
    }
    let fields: Record<string, JsonValue> | undefined;
    const comments = Object.create(null) as Record<string, JsonValue>;
    for (const [key, comment] of Object.entries<JsonValue>(card)) {
      if (!key.startsWith(COMMENT_KEY_PREFIX)) continue;
      fields ??= { ...card };
      comments[key.slice(COMMENT_KEY_PREFIX.length)] = comment;
      delete fields[key];
    }
    result[id] = fields === undefined ? card : { ...fields, comments };
  }
  return result;
}

/** Projects one shared canvas record, decoding packed ink points. */
export function recordFromShared(value: Y.Map<unknown>): JsonValue {
  const record: Record<string, JsonValue> = {};
  for (const [key, item] of value.entries()) {
    if (key === POINTS_KEY && item instanceof Uint8Array) {
      const points = unpackInkPoints(item);
      packedPoints.set(points, item);
      record[key] = points as unknown as JsonValue;
    } else {
      record[key] = fromShared(item);
    }
  }
  if (record.kind === "board" && record.cards !== undefined) {
    record.cards = canonicalBoardCards(record.cards);
  }
  return record;
}

/** The number of points a shared `points` value holds, without decoding packed coordinates. */
export function sharedPointCount(value: unknown): number {
  if (value instanceof Y.Array) return value.length;
  if (!(value instanceof Uint8Array)) return 0;
  // Packed layout: version byte, then the point count as an unsigned base-128 varint.
  let count = 0;
  let scale = 1;
  for (let index = 1; index < value.length && index < 9; index += 1) {
    const byte = value[index]!;
    count += (byte & 0x7f) * scale;
    if (byte < 0x80) return count;
    scale *= 128;
  }
  return 0;
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function toShared(value: unknown): unknown {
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

export function fromShared(value: unknown): JsonValue {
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

export function setMarkdownText(textMap: Y.Map<Y.Text>, id: string, source: string): void {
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

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function equalJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function formatValidationIssues(
  issues: readonly { readonly path: string; readonly message: string }[],
): string {
  return issues.map((issue) => `${issue.path} ${issue.message}`).join("; ");
}
