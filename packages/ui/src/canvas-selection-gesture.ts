import { expandGroupedSelection, isLockedElement, type CanvasElement } from "@squillpad/core-model";

import type { Point } from "./canvas-camera";
import { lassoSelectElements } from "./drawing-tools";

export function selectCanvasElement(
  elements: readonly CanvasElement[],
  selection: ReadonlySet<string>,
  element: CanvasElement,
  additive: boolean,
  wasTextGroupSelected: boolean,
): ReadonlySet<string> {
  const next = new Set(selection);
  const groupMemberIds = new Set(
    elements
      .filter(
        (candidate) =>
          candidate.id === element.id ||
          (element.groupId !== undefined && candidate.groupId === element.groupId),
      )
      .map((candidate) => candidate.id),
  );
  if (additive) {
    const removeGroup = [...groupMemberIds].every((id) => next.has(id));
    for (const id of groupMemberIds) {
      if (removeGroup) next.delete(id);
      else next.add(id);
    }
  } else if (wasTextGroupSelected || !next.has(element.id)) {
    next.clear();
    next.add(element.id);
  }
  // Text boxes can only move vertically relative to their text-box group.
  return element.kind === "markdown" && element.textGroupId !== undefined
    ? expandGroupedSelection(elements, next)
    : withoutGroupedTextBoxes(elements, expandGroupedSelection(elements, next));
}

export function selectCanvasLasso(
  elements: readonly CanvasElement[],
  points: readonly Point[],
  selection: ReadonlySet<string>,
  additive: boolean | undefined,
): ReadonlySet<string> {
  // Locked objects are only selected by clicking them.
  const lassoIds = expandLassoSelection(
    elements,
    lassoSelectElements(
      elements.filter((element) => !isLockedElement(element)),
      points,
    ),
  );
  return additive
    ? filterMixedTextBoxSelection(elements, new Set([...selection, ...lassoIds]))
    : lassoIds;
}

function withoutGroupedTextBoxes(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set(
    elements
      .filter((element) => ids.has(element.id))
      .filter((element) => !(element.kind === "markdown" && element.textGroupId !== undefined))
      .map((element) => element.id),
  );
}

function expandLassoSelection(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
): ReadonlySet<string> {
  const selected = elements.find((element) => ids.has(element.id));
  if (ids.size === 1 && selected?.kind === "markdown" && selected.textGroupId !== undefined) {
    return new Set(ids);
  }
  const expanded = expandGroupedSelection(elements, ids);
  return new Set(
    [...expanded].filter((id) => {
      const element = elements.find((candidate) => candidate.id === id);
      return (
        element === undefined ||
        element.kind !== "markdown" ||
        element.textGroupId === undefined ||
        ids.has(id)
      );
    }),
  );
}

function filterMixedTextBoxSelection(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
): ReadonlySet<string> {
  const selected = elements.filter((element) => ids.has(element.id));
  if (selected.length <= 1) return new Set(ids);
  return new Set(
    selected
      .filter((element) => !(element.kind === "markdown" && element.textGroupId !== undefined))
      .map((element) => element.id),
  );
}
