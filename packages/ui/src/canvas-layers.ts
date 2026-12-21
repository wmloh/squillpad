import {
  DEFAULT_LAYER,
  LAYER_OPACITY_MIN,
  DEFAULT_LAYERS,
  canvasElementsById,
  canvasStackBlocks,
  isNativeDiagramMember,
  elementsByZ,
  layerIdOf,
  orderedLayers,
  projectCanvasElement,
  type CanvasElement,
  type CanvasLayer,
} from "@squillpad/core-model";

const lockedViews = new WeakMap<CanvasElement, CanvasElement>();
const stackedViews = new WeakMap<CanvasElement, CanvasElement>();

function lockedView(element: CanvasElement): CanvasElement {
  let projected = lockedViews.get(element);
  if (projected === undefined) {
    projected = projectCanvasElement(element, { locked: true });
    lockedViews.set(element, projected);
  }
  return projected;
}

function stackedView(element: CanvasElement, z: number): CanvasElement {
  if (element.z === z) return element;
  let projected = stackedViews.get(element);
  if (projected?.z !== z) {
    projected = projectCanvasElement(element, { z });
    stackedViews.set(element, projected);
  }
  return projected;
}

function grouped(elements: readonly CanvasElement[]) {
  const groups = new Map<string, CanvasElement[]>();
  for (const element of elements) {
    const id = layerIdOf(element);
    const group = groups.get(id);
    if (group) group.push(element);
    else groups.set(id, [element]);
  }
  return groups;
}
export function onLayer(element: CanvasElement, id: string): CanvasElement {
  if (id !== DEFAULT_LAYER.id) return { ...element, layerId: id };
  const { layerId: _previous, ...rest } = element;
  return rest;
}

export function deleteLayer(
  layers: readonly CanvasLayer[],
  elements: readonly CanvasElement[],
  id: string,
  move: boolean,
) {
  const ordered = orderedLayers(layers);
  const index = ordered.findIndex((layer) => layer.id === id);
  if (index <= 0) return { layers, elements };
  const below = ordered[index - 1]!;
  return {
    layers: ordered
      .filter((layer) => layer.id !== id)
      .map((layer) =>
        move && layer.id === below.id ? mergeInkTakes(layer, ordered[index]!) : layer,
      ),
    elements: elements.flatMap((element) =>
      layerIdOf(element) !== id ? [element] : move ? [onLayer(element, below.id)] : [],
    ),
  };
}

/** Project effective locks for all editing tools without persisting them on objects. */
export function layerView(
  all: readonly CanvasElement[],
  layers: readonly CanvasLayer[] = DEFAULT_LAYERS,
) {
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const layerOf = (element: CanvasElement) => byId.get(layerIdOf(element)) ?? DEFAULT_LAYER;
  const originals = canvasElementsById(all);
  const hasDiagrams = all.some(isNativeDiagramMember);
  const hidden: CanvasElement[] = [];
  const editable = (records: readonly CanvasElement[], collectHidden?: CanvasElement[]) =>
    layers === DEFAULT_LAYERS
      ? records
      : records.flatMap((element) => {
          const layer = layerOf(element);
          if (!layer.visible) {
            collectHidden?.push(element);
            return [];
          }
          return [layer.locked && !element.locked ? lockedView(element) : element];
        });
  const elements = editable(all, hidden);
  return {
    elements,
    layerOf,
    originals,
    editable(records: readonly CanvasElement[]) {
      return editable(records);
    },
    // Dense display indices keep CSS, hit tests and visual export in the same order.
    display(records: readonly CanvasElement[]) {
      if (layers.length === 1 && !hasDiagrams) return records;
      const groups = grouped(elementsByZ(records));
      return orderedLayers(layers)
        .flatMap((layer) => {
          const onLayer = groups.get(layer.id) ?? [];
          return onLayer.some(isNativeDiagramMember) ? canvasStackBlocks(onLayer).flat() : onLayer;
        })
        .map(stackedView);
    },
    canonical(records: readonly CanvasElement[], activeId: string) {
      if (records === elements) return all;
      const next = records.map((element) => {
        const original = originals.get(element.id);
        if (!original) {
          if (element.kind === "ink" && element.inkReplaySourceId !== undefined) return element;
          return onLayer(element, activeId);
        }
        return layerOf(original).locked ? original : element;
      });
      return hidden.length ? [...next, ...hidden] : next;
    },
  };
}

export function orderWithinLayers(
  elements: readonly CanvasElement[],
  ids: ReadonlySet<string>,
  operation: (
    elements: readonly CanvasElement[],
    ids: ReadonlySet<string>,
  ) => readonly CanvasElement[],
) {
  const changes = new Map<string, CanvasElement>();
  for (const group of grouped(elements).values()) {
    if (!group.some((element) => ids.has(element.id))) continue;
    for (const element of operation(group, ids)) changes.set(element.id, element);
  }
  return elements.map((element) => changes.get(element.id) ?? element);
}

/** Rounds a requested layer opacity into the stored range; full opacity is stored as absent. */
export function withLayerOpacity(layer: CanvasLayer, opacity: number): CanvasLayer {
  const value = Math.round(Math.min(1, Math.max(LAYER_OPACITY_MIN, opacity)) * 100) / 100;
  const { opacity: _previous, ...rest } = layer;
  return value >= 1 ? rest : { ...rest, opacity: value };
}

/** Inserts a layer directly above another one, renumbering the layers above it. */
export function insertLayerAbove(
  layers: readonly CanvasLayer[],
  belowId: string,
  layer: Omit<CanvasLayer, "order">,
): CanvasLayer[] {
  const ordered = orderedLayers(layers);
  const index = ordered.findIndex((item) => item.id === belowId);
  const next = [...ordered];
  next.splice(index < 0 ? next.length : index + 1, 0, { ...layer, order: 0 });
  return next.map((item, order) => ({ ...item, order }));
}

/** Moves a layer to a new position in bottom-to-top order; the default layer stays at the bottom. */
export function moveLayer(layers: readonly CanvasLayer[], id: string, to: number): CanvasLayer[] {
  const ordered = orderedLayers(layers);
  const from = ordered.findIndex((layer) => layer.id === id);
  const target = Math.min(ordered.length - 1, Math.max(1, to));
  if (from <= 0 || from === target) return ordered;
  const next = [...ordered];
  next.splice(target, 0, ...next.splice(from, 1));
  return next.map((layer, order) => ({ ...layer, order }));
}

/** Folds a layer into the one below it, keeping its objects in front of that layer's objects. */
export function mergeLayerDown(
  layers: readonly CanvasLayer[],
  elements: readonly CanvasElement[],
  id: string,
) {
  const ordered = orderedLayers(layers);
  const index = ordered.findIndex((layer) => layer.id === id);
  if (index <= 0) return { layers, elements };
  const below = ordered[index - 1]!;
  // Placing the moved objects above every z keeps them in front once they share a layer.
  const top = elements.reduce((maximum, element) => Math.max(maximum, element.z), -1);
  const moved = new Map(
    elementsByZ(elements.filter((element) => layerIdOf(element) === id)).map((element, i) => [
      element.id,
      { ...onLayer(element, below.id), z: top + 1 + i },
    ]),
  );
  return {
    layers: ordered
      .filter((layer) => layer.id !== id)
      .map((layer, order) => ({
        ...(layer.id === below.id ? mergeInkTakes(layer, ordered[index]!) : layer),
        order,
      })),
    elements: elements.map((element) => moved.get(element.id) ?? element),
  };
}

function mergeInkTakes(target: CanvasLayer, source: CanvasLayer): CanvasLayer {
  return source.inkReplayTakes === undefined
    ? target
    : { ...target, inkReplayTakes: { ...target.inkReplayTakes, ...source.inkReplayTakes } };
}

/** A copy's name: "Sketch" becomes "Sketch copy", then "Sketch copy 2" and so on. */
export function copyLayerName(layers: readonly CanvasLayer[], name: string): string {
  const names = new Set(layers.map((layer) => layer.name));
  const base = name + " copy";
  if (!names.has(base)) return base;
  let n = 2;
  while (names.has(base + " " + n)) n += 1;
  return base + " " + n;
}
