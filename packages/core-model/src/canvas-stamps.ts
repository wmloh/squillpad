import { isNativeDiagramMember } from "./diagram-native.js";
import {
  canonicalCoordinate,
  validateCanvasRecords,
  type CanonicalMetadata,
  type InkCanvasRecord,
  type JsonValue,
  type ShapeCanvasRecord,
} from "./canonical-format.js";
import { elementsByZ, expandGroupedSelection, type CanvasElement } from "./canvas-elements.js";
import { templateBounds } from "./templates.js";

export type StampElement = InkCanvasRecord | ShapeCanvasRecord;

export interface CanvasStamp {
  readonly id: string;
  readonly elements: readonly StampElement[];
}

const STAMPS_KEY = "squillpad:canvas-stamps";
const STABLE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isStampElement(element: CanvasElement): element is StampElement {
  return element.kind === "ink" || element.kind === "shape";
}

export function isCanvasStamp(value: unknown): value is CanvasStamp {
  if (typeof value !== "object" || value === null || !("id" in value) || !("elements" in value)) {
    return false;
  }
  if (typeof value.id !== "string" || !STABLE_ID.test(value.id)) return false;
  const records = validateCanvasRecords(value.elements);
  return records.success && records.data.length > 0 && records.data.every(isStampElement);
}

export function readCanvasStamps(metadata: CanonicalMetadata): readonly CanvasStamp[] {
  const value = metadata[STAMPS_KEY];
  return Array.isArray(value) ? value.filter(isCanvasStamp) : [];
}

export function withCanvasStamp(
  metadata: CanonicalMetadata,
  stamp: CanvasStamp,
): CanonicalMetadata {
  if (!isCanvasStamp(stamp)) throw new Error("Invalid canvas stamp");
  const stamps = readCanvasStamps(metadata).filter(({ id }) => id !== stamp.id);
  return { ...metadata, [STAMPS_KEY]: [...stamps, stamp] as unknown as JsonValue };
}

export function withoutCanvasStamp(metadata: CanonicalMetadata, id: string): CanonicalMetadata {
  return {
    ...metadata,
    [STAMPS_KEY]: readCanvasStamps(metadata).filter(
      (stamp) => stamp.id !== id,
    ) as unknown as JsonValue,
  };
}

/** Captures independent records centered around the origin in their original stacking order. */
export function captureCanvasStamp(
  elements: readonly CanvasElement[],
  selected: ReadonlySet<string>,
  id: string,
): CanvasStamp | undefined {
  const ids = expandGroupedSelection(elements, selected);
  const records = elementsByZ(elements)
    .filter(isStampElement)
    .filter((element) => ids.has(element.id));
  const bounds = templateBounds(records);
  if (bounds === undefined) return undefined;
  const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  return structuredClone({
    id,
    elements: records.map((record, z): StampElement => {
      const { groupId: _group, layerId: _layer, locked: _locked, ...element } = record;
      const position = [
        canonicalCoordinate(
          element.position[0] -
            (isNativeDiagramMember(record) ? canonicalCoordinate(center.x) : center.x),
        ),
        canonicalCoordinate(
          element.position[1] -
            (isNativeDiagramMember(record) ? canonicalCoordinate(center.y) : center.y),
        ),
      ] as const;
      if (element.kind === "ink") {
        const { inkReplaySourceId: _replay, ...ink } = element;
        return { ...ink, position, z };
      }
      return {
        ...element,
        position,
        z,
        ...(isNativeDiagramMember(record) ? { groupId: record.groupId } : {}),
      };
    }),
  });
}

/** Creates fresh editable elements, with an optional single new group, at a world point. */
export function stampElementsAt(
  stamp: CanvasStamp,
  point: { readonly x: number; readonly y: number },
  grouped: boolean,
  createId: () => string,
): readonly StampElement[] {
  const groupId = grouped && stamp.elements.length > 1 ? createId() : undefined;
  const diagramGroups = new Map<string, string>();
  return elementsByZ(stamp.elements)
    .filter(isStampElement)
    .map((record): StampElement => {
      const { groupId: _group, layerId: _layer, locked: _locked, ...element } = record;
      const position = [
        canonicalCoordinate(
          element.position[0] +
            (isNativeDiagramMember(record) ? canonicalCoordinate(point.x) : point.x),
        ),
        canonicalCoordinate(
          element.position[1] +
            (isNativeDiagramMember(record) ? canonicalCoordinate(point.y) : point.y),
        ),
      ] as const;
      let nextGroup = groupId;
      if (isNativeDiagramMember(record)) {
        nextGroup = diagramGroups.get(record.groupId);
        if (nextGroup === undefined) {
          nextGroup = createId();
          diagramGroups.set(record.groupId, nextGroup);
        }
      }
      const base = {
        id: createId(),
        position,
        ...(nextGroup === undefined ? {} : { groupId: nextGroup }),
      };
      if (element.kind === "ink") {
        const { inkReplaySourceId: _replay, ...ink } = element;
        return { ...ink, ...base };
      }
      return { ...element, ...base };
    });
}
