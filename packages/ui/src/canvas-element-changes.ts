import type { CanvasElement } from "@squillpad/core-model";

/** One element as it stood before a canvas edit and after it. */
export interface CanvasElementUpdate {
  readonly before: CanvasElement;
  readonly after: CanvasElement;
}

/** Canonical elements a canvas edit added, changed and removed since the previous canvas state. */
export interface CanvasElementsChange {
  readonly inserted: readonly CanvasElement[];
  readonly updated: readonly CanvasElementUpdate[];
  readonly removed: readonly CanvasElement[];
}

/**
 * Compares two canonical element lists by ID and reference. Canvas edits replace only the records
 * they change, so an unchanged record keeps its identity and is never compared field by field.
 */
export function describeElementChanges(
  before: readonly CanvasElement[],
  after: readonly CanvasElement[],
): CanvasElementsChange {
  const previous = new Map(before.map((element) => [element.id, element]));
  const inserted: CanvasElement[] = [];
  const updated: CanvasElementUpdate[] = [];
  for (const element of after) {
    const old = previous.get(element.id);
    previous.delete(element.id);
    if (old === undefined) inserted.push(element);
    else if (old !== element) updated.push({ before: old, after: element });
  }
  return { inserted, updated, removed: [...previous.values()] };
}
