import {
  DEFAULT_LAYER,
  DEFAULT_LAYERS,
  elementsByZ,
  layerIdOf,
  orderedLayers,
  type CanvasElement,
  type CanvasLayer,
} from "@squillpad/core-model";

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
    layers: ordered.filter((layer) => layer.id !== id),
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
  const originals = new Map(all.map((element) => [element.id, element]));
  const hidden: CanvasElement[] = [];
  const elements =
    layers === DEFAULT_LAYERS
      ? all
      : all.flatMap((element) => {
          const layer = layerOf(element);
          if (!layer.visible) {
            hidden.push(element);
            return [];
          }
          return [layer.locked && !element.locked ? { ...element, locked: true } : element];
        });
  return {
    elements,
    layerOf,
    originals,
    // Dense display indices keep CSS, hit tests and visual export in the same order.
    display(records: readonly CanvasElement[]) {
      if (layers.length === 1) return records;
      const groups = grouped(elementsByZ(records));
      return orderedLayers(layers)
        .flatMap((layer) => groups.get(layer.id) ?? [])
        .map((element, z) => ({ ...element, z }));
    },
    canonical(records: readonly CanvasElement[], activeId: string) {
      if (records === elements) return all;
      const next = records.map((element) => {
        const original = originals.get(element.id);
        if (!original) return onLayer(element, activeId);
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
