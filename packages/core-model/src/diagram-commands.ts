import {
  DIAGRAM_IDENTITY,
  composeDiagramTransforms,
  diagramWorldTransforms,
  invertDiagramTransform,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramEndpoint,
  type DiagramGroup,
  type DiagramItem,
  type DiagramLabel,
  type DiagramModule,
  type DiagramTransform,
} from "./diagram-model.js";
import {
  applyDiagramConnectionCommand,
  type DiagramConnectionCommand,
} from "./diagram-connection-commands.js";
import {
  applyDiagramColorCommand,
  releaseDiagramGroupColors,
  resolveDiagramColors,
  type DiagramColorCommand,
} from "./diagram-colors.js";
import { assertDiagramDocument } from "./diagram-validation.js";

export type DiagramCommand =
  | DiagramConnectionCommand
  | DiagramColorCommand
  | { readonly kind: "insert"; readonly items: readonly DiagramItem[] }
  | { readonly kind: "replace"; readonly items: readonly DiagramItem[] }
  | { readonly kind: "delete"; readonly ids: readonly string[] }
  | {
      readonly kind: "transform";
      readonly ids: readonly string[];
      /** Applied in document coordinates, about a pivot chosen by the caller. */
      readonly delta: DiagramTransform;
      /** Set only for proportional text scaling; stretch and mirror retain typography sizes. */
      readonly labelScale?: number;
    }
  | { readonly kind: "group"; readonly ids: readonly string[]; readonly group: DiagramGroup }
  /** Removes the group's own labels and ports. Bound-port links follow the bound descendants. */
  | { readonly kind: "ungroup"; readonly id: string }
  | {
      readonly kind: "duplicate";
      readonly ids: readonly string[];
      readonly newId: (id: string) => string;
      readonly delta?: DiagramTransform;
    }
  | {
      readonly kind: "reorder";
      readonly parentId: string | null;
      /** Complete new back-to-front order for this parent's immediate children. */
      readonly ids: readonly string[];
    };

/** Immediate children are the selectable items when editing a particular group. */
export function diagramChildren(
  document: DiagramDocument,
  parentId: string | null,
): readonly DiagramItem[] {
  return document.items.filter((item) => item.parentId === parentId);
}

/** Reduce mixed ancestor/descendant selections so a child is never transformed twice. */
export function diagramSelectionRoots(
  document: DiagramDocument,
  ids: readonly string[],
): readonly DiagramItem[] {
  const selected = new Set(ids);
  const byId = new Map(document.items.map((item) => [item.id, item]));
  for (const id of ids) {
    if (!byId.has(id)) throw new Error(`Unknown diagram item: ${id}`);
  }
  return document.items.filter((item) => {
    if (!selected.has(item.id)) return false;
    for (let parent = item.parentId; parent !== null; parent = byId.get(parent)!.parentId) {
      if (selected.has(parent)) return false;
    }
    return true;
  });
}

/** Expand selected groups through their descendants, in document order. */
export function expandDiagramSelection(
  document: DiagramDocument,
  ids: readonly string[],
): readonly DiagramItem[] {
  const included = new Set(diagramSelectionRoots(document, ids).map((item) => item.id));
  const byId = new Map(document.items.map((item) => [item.id, item]));
  return document.items.filter((item) => {
    for (
      let current: DiagramItem | undefined = item;
      current;
      current = current.parentId === null ? undefined : byId.get(current.parentId)
    ) {
      if (included.has(current.id)) return true;
    }
    return false;
  });
}

function scaleLabel(label: DiagramLabel, scale: number): DiagramLabel {
  return {
    ...label,
    fontSize: label.fontSize * scale,
    minimumFontSize: label.minimumFontSize * scale,
    padding: label.padding * scale,
    frameScale: (label.frameScale ?? 1) * scale,
  };
}

/** Uniformly scale the diagram's geometry, typography, stroke widths and dash lengths. */
export function scaleDiagramDocument(document: DiagramDocument, scale: number): DiagramDocument {
  if (scale === 1) return document;
  const items = transformSelection(
    document,
    document.items.filter((item) => item.parentId === null).map((item) => item.id),
    [scale, 0, 0, scale, 0, 0],
    scale,
  ).map(
    (item): DiagramItem =>
      item.kind === "group"
        ? item
        : {
            ...item,
            style: {
              ...item.style,
              strokeWidth: item.style.strokeWidth * scale,
              dash: item.style.dash.map((length) => length * scale),
            },
          },
  );
  const result = { ...document, items };
  assertDiagramDocument(result);
  return result;
}

function scaleItemLabels(item: DiagramItem, scale: number): DiagramItem {
  if (item.kind === "connector") {
    return item.label
      ? { ...item, label: { ...item.label, text: scaleLabel(item.label.text, scale) } }
      : item;
  }
  return {
    ...item,
    labels: Object.fromEntries(
      Object.entries(item.labels).map(([slot, label]) => [slot, scaleLabel(label, scale)]),
    ),
  };
}

function transformSelection(
  document: DiagramDocument,
  ids: readonly string[],
  delta: DiagramTransform,
  labelScale?: number,
): readonly DiagramItem[] {
  const roots = new Set(diagramSelectionRoots(document, ids).map((item) => item.id));
  const identity = DIAGRAM_IDENTITY.every((entry, index) => delta[index] === entry);
  const world = diagramWorldTransforms(document);
  const scaled =
    labelScale === undefined
      ? new Set<string>()
      : new Set(expandDiagramSelection(document, ids).map((item) => item.id));
  if (labelScale !== undefined && (!Number.isFinite(labelScale) || labelScale <= 0))
    throw new Error("Invalid label scale");
  return document.items.map((item) => {
    let result = item;
    if (!identity && roots.has(item.id)) {
      const parent = item.parentId === null ? DIAGRAM_IDENTITY : world.get(item.parentId)!;
      result = {
        ...item,
        transform: composeDiagramTransforms(
          invertDiagramTransform(parent),
          composeDiagramTransforms(delta, world.get(item.id)!),
        ),
      };
    }
    if (labelScale !== undefined && labelScale !== 1 && scaled.has(item.id))
      result = scaleItemLabels(result, labelScale);
    return result;
  });
}

/** Remove invalidated bound ports and their incident connectors after an explicit deletion. */
function removeReferences(items: readonly DiagramItem[]): readonly DiagramItem[] {
  const modules = new Map(
    items
      .filter((item): item is DiagramModule => item.kind !== "connector")
      .map((item) => [item.id, item]),
  );
  function hasPort(itemId: string, portId: string): boolean {
    const location = modules.get(itemId)?.ports.find((port) => port.id === portId)?.location;
    return (
      location !== undefined &&
      (location.kind !== "binding" || hasPort(location.itemId, location.portId))
    );
  }
  function hasEndpoint(endpoint: DiagramEndpoint): boolean {
    return (
      endpoint.kind === "free" ||
      (endpoint.kind === "port"
        ? hasPort(endpoint.itemId, endpoint.portId)
        : modules.has(endpoint.itemId))
    );
  }
  return items.flatMap((item): DiagramItem[] => {
    if (item.kind === "connector")
      return hasEndpoint(item.start) && hasEndpoint(item.end) ? [item] : [];
    const ports = item.ports.filter((port) => hasPort(item.id, port.id));
    return [ports.length === item.ports.length ? item : { ...item, ports }];
  });
}

function groupSelection(
  document: DiagramDocument,
  ids: readonly string[],
  group: DiagramGroup,
): readonly DiagramItem[] {
  const roots = diagramSelectionRoots(document, ids);
  if (roots.length === 0 || roots.some((item) => item.parentId !== group.parentId))
    throw new Error("Grouping requires siblings in the same editing scope");
  if (document.items.some((item) => item.id === group.id))
    throw new Error("Group ID already exists");
  const selected = new Set(roots.map((item) => item.id));
  const toGroup = invertDiagramTransform(group.transform);
  return document.items.flatMap((item): DiagramItem[] => {
    if (!selected.has(item.id)) return [item];
    const child = {
      ...item,
      parentId: group.id,
      transform: composeDiagramTransforms(toGroup, item.transform),
    };
    return item.id === roots[0]?.id ? [group, child] : [child];
  });
}

function ungroup(document: DiagramDocument, id: string): readonly DiagramItem[] {
  const group = document.items.find((item) => item.id === id);
  if (group?.kind !== "group") throw new Error("Unknown diagram group");
  const children = diagramChildren(document, id).map((item) => ({
    ...item,
    parentId: group.parentId,
    transform: composeDiagramTransforms(group.transform, item.transform),
  }));
  // Keep links attached through bound external ports when their underlying module survives.
  const redirect = (endpoint: DiagramEndpoint): DiagramEndpoint => {
    if (endpoint.kind !== "port" || endpoint.itemId !== id) return endpoint;
    const location = group.ports.find((port) => port.id === endpoint.portId)?.location;
    return location?.kind === "binding"
      ? { kind: "port", itemId: location.itemId, portId: location.portId }
      : endpoint;
  };
  const items = document.items
    .flatMap((item): DiagramItem[] => {
      if (item.id === id) return children;
      return item.parentId === id ? [] : [item];
    })
    .map((item): DiagramItem => {
      if (item.kind === "connector")
        return { ...item, start: redirect(item.start), end: redirect(item.end) };
      const ports = item.ports.map((port) => {
        if (port.location.kind !== "binding" || port.location.itemId !== id) return port;
        const target = redirect({ kind: "port", itemId: id, portId: port.location.portId });
        return target.kind === "port"
          ? {
              ...port,
              location: { kind: "binding" as const, itemId: target.itemId, portId: target.portId },
            }
          : port;
      });
      return { ...item, ports };
    });
  return removeReferences(items);
}

function remapItems(
  items: readonly DiagramItem[],
  ids: ReadonlyMap<string, string>,
): readonly DiagramItem[] {
  const remap = (id: string): string => ids.get(id) ?? id;
  const endpoint = (value: DiagramEndpoint): DiagramEndpoint =>
    value.kind === "free" ? value : { ...value, itemId: remap(value.itemId) };
  return items.map((item): DiagramItem => {
    const base = {
      id: remap(item.id),
      parentId: item.parentId === null ? null : remap(item.parentId),
    };
    if (item.kind === "connector")
      return { ...item, ...base, start: endpoint(item.start), end: endpoint(item.end) };
    return {
      ...item,
      ...base,
      ports: item.ports.map((port) =>
        port.location.kind === "binding"
          ? { ...port, location: { ...port.location, itemId: remap(port.location.itemId) } }
          : port,
      ),
    };
  });
}

/** Fresh item identities; port IDs stay local to the remapped owner. */
export function remapDiagramIds(
  document: DiagramDocument,
  newId: (id: string) => string,
): DiagramDocument {
  assertDiagramDocument(document);
  const ids = new Map(document.items.map((item) => [item.id, newId(item.id)]));
  const result = { ...document, items: remapItems(document.items, ids) };
  assertDiagramDocument(result);
  return result;
}

function duplicate(
  document: DiagramDocument,
  ids: readonly string[],
  newId: (id: string) => string,
  delta: DiagramTransform,
): readonly DiagramItem[] {
  const expanded = expandDiagramSelection(document, ids);
  const selected = new Set(expanded.map((item) => item.id));
  const linkIsInternal = (endpoint: DiagramEndpoint): boolean =>
    endpoint.kind === "free" || selected.has(endpoint.itemId);
  const internalLink = (item: DiagramConnector): boolean =>
    linkIsInternal(item.start) &&
    linkIsInternal(item.end) &&
    (selected.has(item.id) || (item.start.kind !== "free" && item.end.kind !== "free"));
  const copies = document.items.filter((item) =>
    item.kind === "connector" ? internalLink(item) : selected.has(item.id),
  );
  const replacements = new Map(copies.map((item) => [item.id, newId(item.id)]));
  const mapped = remapItems(copies, replacements);
  const result = { ...document, items: [...document.items, ...mapped] };
  assertDiagramDocument(result);
  return transformSelection(
    result,
    mapped.map((item) => item.id),
    delta,
  );
}

/** Atomic, pure graph edits. A failed command leaves the input document intact. */
export function applyDiagramCommand(
  document: DiagramDocument,
  command: DiagramCommand,
): DiagramDocument {
  assertDiagramDocument(document);
  let base = document;
  let items: readonly DiagramItem[];
  switch (command.kind) {
    case "connect":
    case "reconnect":
    case "route":
    case "insert-on-connector":
    case "junction":
      items = applyDiagramConnectionCommand(document, command);
      break;
    case "set-color":
    case "rename-color":
    case "remove-color":
      base = applyDiagramColorCommand(document, command);
      items = base.items;
      break;
    case "insert":
      items = [...document.items, ...command.items];
      break;
    case "replace": {
      const replacements = new Map(command.items.map((item) => [item.id, item]));
      if (replacements.size !== command.items.length) throw new Error("Duplicate replacement IDs");
      diagramSelectionRoots(document, [...replacements.keys()]);
      items = document.items.map((item) => replacements.get(item.id) ?? item);
      break;
    }
    case "delete": {
      const removed = new Set(expandDiagramSelection(document, command.ids).map((item) => item.id));
      items = removeReferences(document.items.filter((item) => !removed.has(item.id)));
      break;
    }
    case "transform":
      items = transformSelection(document, command.ids, command.delta, command.labelScale);
      break;
    case "group":
      items = groupSelection(document, command.ids, command.group);
      break;
    case "ungroup":
      items = ungroup(releaseDiagramGroupColors(document, command.id), command.id);
      break;
    case "duplicate":
      items = duplicate(document, command.ids, command.newId, command.delta ?? DIAGRAM_IDENTITY);
      break;
    case "reorder": {
      const siblings = diagramChildren(document, command.parentId);
      const byId = new Map(siblings.map((item) => [item.id, item]));
      if (
        new Set(command.ids).size !== siblings.length ||
        command.ids.length !== siblings.length ||
        command.ids.some((id) => !byId.has(id))
      )
        throw new Error("Reorder must include exactly the current siblings");
      let index = 0;
      items = document.items.map((item) =>
        item.parentId === command.parentId ? byId.get(command.ids[index++]!)! : item,
      );
      break;
    }
  }
  const result = resolveDiagramColors({ ...base, items });
  assertDiagramDocument(result);
  return result;
}
