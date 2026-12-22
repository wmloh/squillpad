import { createDiagramAnchorResolver } from "./diagram-anchors.js";
import { resolveDiagramColors } from "./diagram-colors.js";
import {
  expandDiagramSelection,
  diagramSelectionRoots,
  remapDiagramIds,
} from "./diagram-commands.js";
import {
  composeDiagramTransforms,
  DIAGRAM_IDENTITY,
  emptyDiagram,
  type DiagramDocument,
  type DiagramEndpoint,
  type DiagramGroup,
  type DiagramPort,
} from "./diagram-model.js";
import { diagramTranslation, type DiagramCatalogEntry } from "./diagram-preset-builder.js";
import { assertDiagramDocument, DIAGRAM_LIMITS } from "./diagram-validation.js";

export const DIAGRAM_MODULE_COUNT_MAX = 100;
const moduleId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface DiagramModuleSummary {
  readonly id: string;
  readonly name: string;
  readonly revision: string;
}

export interface DiagramModuleDefinition extends DiagramModuleSummary {
  readonly version: 1;
  readonly document: DiagramDocument;
}

export function assertDiagramModuleDefinition(
  value: unknown,
): asserts value is DiagramModuleDefinition {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid module definition");
  const definition = value as DiagramModuleDefinition;
  if (
    Object.keys(value).sort().join(",") !== "document,id,name,revision,version" ||
    definition.version !== 1 ||
    typeof definition.id !== "string" ||
    !moduleId.test(definition.id) ||
    typeof definition.revision !== "string" ||
    !moduleId.test(definition.revision) ||
    typeof definition.name !== "string" ||
    definition.name !== definition.name.trim() ||
    !definition.name ||
    definition.name.length > 128 ||
    [...definition.name].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })
  ) {
    throw new Error("Invalid module identity, name or revision");
  }
  assertDiagramModuleDocument(definition.document);
}

export function assertDiagramModuleDocument(value: unknown): asserts value is DiagramDocument {
  assertDiagramDocument(value);
  const roots = value.items.filter((item) => item.parentId === null);
  if (
    roots.length !== 1 ||
    roots[0]?.kind !== "group" ||
    !value.items.some((item) => item.kind === "node") ||
    roots[0].transform.some((entry, index) => entry !== DIAGRAM_IDENTITY[index])
  ) {
    throw new Error("A reusable module needs one local group containing editable shapes");
  }
}

/**
 * Snapshot a sibling selection and its internal links in independent local coordinates. Module color
 * variables are kept; links to variables outside the snapshot become fixed colors.
 */
export function captureDiagramModule(
  document: DiagramDocument,
  selection: readonly string[],
  newId: () => string,
): DiagramDocument {
  const roots = diagramSelectionRoots(document, selection);
  if (!roots.length || roots.some((item) => item.parentId !== roots[0]!.parentId))
    throw new Error("Select modules in one group");
  const expanded = expandDiagramSelection(document, selection);
  const ids = new Set(expanded.map((item) => item.id));
  const internal = (endpoint: DiagramEndpoint) =>
    endpoint.kind === "free" || ids.has(endpoint.itemId);
  const items = document.items.filter((item) => {
    if (item.kind !== "connector") return ids.has(item.id);
    if (!internal(item.start) || !internal(item.end)) return false;
    return (
      ids.has(item.id) ||
      (item.parentId === roots[0]!.parentId &&
        item.start.kind !== "free" &&
        item.end.kind !== "free")
    );
  });
  const top = items.filter((item) => !item.parentId || !ids.has(item.parentId));
  if (!top.some((item) => item.kind !== "connector")) throw new Error("Select at least one module");
  const root = top.length === 1 && top[0]?.kind === "group" ? top[0] : undefined;
  // For an unrotated existing group, preserve its own labels and named external ports directly.
  if (root && root.transform.slice(0, 4).every((v, index) => v === DIAGRAM_IDENTITY[index])) {
    const graph = {
      ...emptyDiagram(),
      items: items.map((item) =>
        item.id === root.id ? { ...root, parentId: null, transform: DIAGRAM_IDENTITY } : item,
      ),
    };
    assertDiagramModuleDocument(graph);
    return remapDiagramIds(structuredClone(resolveDiagramColors(graph)), () => newId());
  }
  const resolver = createDiagramAnchorResolver(document);
  const bounds = top
    .filter((item) => item.kind !== "connector")
    .map((item) => resolver.bounds(item.id, item.transform));
  const origin = diagramTranslation(
    -Math.min(...bounds.map((b) => b.left)),
    -Math.min(...bounds.map((b) => b.top)),
  );
  const groupId = newId();
  const ports: DiagramPort[] = [];
  for (const item of top) {
    if (item.kind === "connector") continue;
    for (const port of item.ports) {
      if (ports.length >= DIAGRAM_LIMITS.ports)
        throw new Error(
          "Too many external ports. Group the selection and choose its external ports first.",
        );
      ports.push({
        id: newId(),
        name: top.length === 1 ? port.name : `${ports.length + 1}. ${port.name}`.slice(0, 128),
        role: port.role,
        location: { kind: "binding", itemId: item.id, portId: port.id },
      });
    }
  }
  const group: DiagramGroup = {
    kind: "group",
    id: groupId,
    parentId: null,
    transform: DIAGRAM_IDENTITY,
    labels: {},
    ports,
  };
  const topIds = new Set(top.map((item) => item.id));
  const graph = {
    ...emptyDiagram(),
    items: [
      group,
      ...items.map((item) =>
        topIds.has(item.id)
          ? {
              ...item,
              parentId: groupId,
              transform: composeDiagramTransforms(origin, item.transform),
            }
          : item,
      ),
    ],
  };
  assertDiagramModuleDocument(graph);
  return remapDiagramIds(structuredClone(resolveDiagramColors(graph)), () => newId());
}

export function diagramModuleCatalogEntry(
  definition: DiagramModuleDefinition,
): DiagramCatalogEntry {
  assertDiagramModuleDefinition(definition);
  const root = definition.document.items.find((item) => item.parentId === null)!;
  const keys = new Map(definition.document.items.map((item, index) => [item.id, `item-${index}`]));
  const bounds = createDiagramAnchorResolver(definition.document).bounds(root.id);
  return {
    id: definition.id,
    name: definition.name,
    category: "custom",
    description: "Shared project module",
    keywords: ["custom"],
    kind: "module",
    defaultSize: { width: bounds.right - bounds.left, height: bounds.bottom - bounds.top },
    defaultLabel: "",
    parameters: [],
    build: ({ builder }) => {
      const copy = remapDiagramIds(structuredClone(definition.document), (id) =>
        builder.id(keys.get(id)!),
      );
      builder.items.push(...copy.items);
      return keys.get(root.id)!;
    },
  };
}
