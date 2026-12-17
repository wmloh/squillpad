import { countCanvasWork, type JsonValue } from "@squillpad/core-model";
import * as Y from "yjs";

// Shared Yjs structure helpers for whole-page and per-record page updates.

const OBJECTS_KEY = "objects";
const MARKDOWN_KEY = "markdown";

export function objects(document: Y.Doc): Y.Map<Y.Map<unknown>> {
  return document.getMap<Y.Map<unknown>>(OBJECTS_KEY);
}

export function markdown(document: Y.Doc): Y.Map<Y.Text> {
  return document.getMap<Y.Text>(MARKDOWN_KEY);
}

export function layerMap(document: Y.Doc) {
  return document.getMap<Y.Map<unknown>>("layers");
}
export function reconcileMap(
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
