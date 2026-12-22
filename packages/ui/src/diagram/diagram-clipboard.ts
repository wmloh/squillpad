import {
  assertDiagramDocument,
  composeDiagramTransforms,
  createDiagramAnchorResolver,
  diagramTranslation,
  expandDiagramSelection,
  invertDiagramTransform,
  remapDiagramIds,
  transformDiagramPoint,
  type CanonicalPoint,
  type DiagramDocument,
  type DiagramEndpoint,
  type DiagramItem,
  type DiagramTransform,
} from "@squillpad/core-model";
import { randomId } from "../random-id";
import { diagramDrawing } from "./DiagramDrawing";
import { center, wholePoint } from "./diagram-layout";

const FORMAT = "squillpad-diagram-selection";

/** Capture editable roots and their internal connections in document coordinates. */
export function copyDiagramSelection(document: DiagramDocument, ids: readonly string[]): string {
  const expanded = expandDiagramSelection(document, ids);
  const included = new Set(expanded.map((item) => item.id));
  const resolver = createDiagramAnchorResolver(document);
  const items = document.items.filter(
    (item) =>
      included.has(item.id) ||
      (item.kind === "connector" &&
        item.start.kind !== "free" &&
        included.has(item.start.itemId) &&
        item.end.kind !== "free" &&
        included.has(item.end.itemId)),
  );
  const itemIds = new Set(items.map((item) => item.id));
  const fragment: DiagramDocument = {
    version: 1,
    items: items.map((item): DiagramItem => {
      const world = resolver.transforms.get(item.id)!;
      const top = item.parentId === null || !itemIds.has(item.parentId);
      const base = top ? { ...item, parentId: null, transform: world } : item;
      if (base.kind !== "connector" || item.kind !== "connector") return base;
      const endpoint = (value: DiagramEndpoint): DiagramEndpoint =>
        value.kind === "free" || itemIds.has(value.itemId)
          ? value
          : {
              kind: "free",
              point: transformDiagramPoint(
                invertDiagramTransform(world),
                resolver.resolveEndpoint(item, value).point,
              ),
            };
      return { ...base, start: endpoint(item.start), end: endpoint(item.end) };
    }),
  };
  assertDiagramDocument(fragment);
  return JSON.stringify({ format: FORMAT, document: fragment });
}

/** Parse only our diagram clipboard format and reparent fresh items at the requested world point. */
export function pasteDiagramSelection(
  text: string,
  at: CanonicalPoint,
  parentId: string | null,
  inverseParent: DiagramTransform,
): readonly DiagramItem[] | undefined {
  try {
    const value = JSON.parse(text) as { format?: unknown; document?: unknown };
    if (value?.format !== FORMAT) return undefined;
    assertDiagramDocument(value.document);
    if (value.document.items.length === 0) return undefined;
    const document = remapDiagramIds(value.document, randomId);
    // Shift by whole units so pasted items keep the fractional part of their coordinates.
    const [x, y] = center(diagramDrawing(document).bounds);
    const shift = wholePoint([at[0] - x, at[1] - y]);
    const delta = composeDiagramTransforms(inverseParent, diagramTranslation(...shift));
    return document.items.map((item) =>
      item.parentId === null
        ? { ...item, parentId, transform: composeDiagramTransforms(delta, item.transform) }
        : item,
    );
  } catch {
    return undefined;
  }
}
