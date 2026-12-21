import type { CanonicalPoint } from "./canonical-format.js";
import {
  diagramWorldTransforms,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramItem,
  type DiagramLabel,
  type DiagramLabelSlot,
  type DiagramModule,
  type DiagramNode,
  type DiagramTransform,
} from "./diagram-model.js";
import { assertDiagramDocument, DIAGRAM_LIMITS } from "./diagram-validation.js";

/** Version 2 adds interior outlines to inside labels of non-rectangular modules. */
export const DIAGRAM_PROJECTION_VERSION = 2 as const;
/** Stored groups of every listed version can be reopened; new projections use the latest. */
export const DIAGRAM_PROJECTION_VERSIONS = [1, DIAGRAM_PROJECTION_VERSION] as const;
export type DiagramProjectionVersion = (typeof DIAGRAM_PROJECTION_VERSIONS)[number];

export function isDiagramProjectionVersion(value: unknown): value is DiagramProjectionVersion {
  return DIAGRAM_PROJECTION_VERSIONS.includes(value as DiagramProjectionVersion);
}

interface DiagramPartBase {
  /** Stable across edits to this role; scoped to the diagram's canvas group. */
  readonly partKey: string;
  readonly transform: DiagramTransform;
}

/** Semantic parts in paint order. Native geometry and routing are provided by the adapter. */
export type DiagramPartPlan =
  | (DiagramPartBase & { readonly kind: "geometry"; readonly item: DiagramNode })
  | (DiagramPartBase & { readonly kind: "connector"; readonly item: DiagramConnector })
  | (DiagramPartBase & {
      readonly kind: "label";
      readonly item: DiagramModule;
      readonly slot: DiagramLabelSlot;
      readonly label: DiagramLabel;
    })
  | (DiagramPartBase & {
      readonly kind: "annotation";
      readonly item: DiagramConnector;
      readonly label: NonNullable<DiagramConnector["label"]>;
    });

export interface DiagramSource {
  readonly projectionVersion: DiagramProjectionVersion;
  readonly document: DiagramDocument;
}

/** Native shape data plus the metadata that later canonical members will store. */
export interface DiagramProjectedMember<Native> {
  readonly partKey: string;
  readonly native: Native;
  /** Exactly one member stores the source for the whole group. */
  readonly source?: DiagramSource;
}

/**
 * The adapter materializes one native shape per semantic part, in diagram-local coordinates.
 * Include all geometry, typography, styles and markers in matches; canvas IDs, layer, lock and
 * absolute z belong to the containing canvas group. Translation must shift only native position.
 * A canonical adapter can apply its own coordinate quantization when translating and comparing.
 */
export interface DiagramProjectionAdapter<Native> {
  readonly materialize: (part: DiagramPartPlan, document: DiagramDocument) => Native;
  readonly position: (native: Native) => CanonicalPoint;
  readonly translate: (native: Native, offset: CanonicalPoint) => Native;
  readonly matches: (actual: Native, expected: Native) => boolean;
}

const LABEL_SLOTS: readonly DiagramLabelSlot[] = ["inside", "above", "below"];

export function planDiagramProjection(document: DiagramDocument): readonly DiagramPartPlan[] {
  assertDiagramDocument(document);
  const transforms = diagramWorldTransforms(document);
  const children = new Map<string | null, DiagramItem[]>();
  for (const item of document.items) {
    const siblings = children.get(item.parentId) ?? [];
    siblings.push(item);
    children.set(item.parentId, siblings);
  }
  const parts: DiagramPartPlan[] = [];
  function visit(item: DiagramItem): void {
    const transform = transforms.get(item.id)!;
    if (item.kind === "connector") {
      parts.push({ partKey: `${item.id}:connector`, transform, kind: "connector", item });
      if (item.label)
        parts.push({
          partKey: `${item.id}:annotation`,
          transform,
          kind: "annotation",
          item,
          label: item.label,
        });
      return;
    }
    if (item.kind === "group") {
      for (const child of children.get(item.id) ?? []) visit(child);
    } else {
      parts.push({ partKey: `${item.id}:geometry`, transform, kind: "geometry", item });
    }
    for (const slot of LABEL_SLOTS) {
      const label = item.labels[slot];
      if (label)
        parts.push({
          partKey: `${item.id}:label:${slot}`,
          transform,
          kind: "label",
          item,
          slot,
          label,
        });
    }
  }
  for (const item of children.get(null) ?? []) visit(item);
  return parts;
}

function checkedPoint(point: CanonicalPoint): CanonicalPoint {
  if (
    !Array.isArray(point) ||
    point.length !== 2 ||
    !Number.isFinite(point[0]) ||
    !Number.isFinite(point[1]) ||
    Math.abs(point[0]) > DIAGRAM_LIMITS.coordinate ||
    Math.abs(point[1]) > DIAGRAM_LIMITS.coordinate
  ) {
    throw new Error("Invalid diagram projection position");
  }
  return point;
}

/**
 * Project with one source member and no canvas-specific IDs. Empty graphs remain valid drafts.
 * The adapter must materialize the given projection version.
 */
export function projectDiagram<Native>(
  document: DiagramDocument,
  origin: CanonicalPoint,
  adapter: DiagramProjectionAdapter<Native>,
  projectionVersion: DiagramProjectionVersion = DIAGRAM_PROJECTION_VERSION,
): readonly DiagramProjectedMember<Native>[] {
  checkedPoint(origin);
  const parts = planDiagramProjection(document);
  if (parts.length === 0) throw new Error("Diagram has no native parts");
  const source: DiagramSource = { projectionVersion, document };
  return parts.map((part, index) => {
    const native = adapter.translate(adapter.materialize(part, document), origin);
    checkedPoint(adapter.position(native));
    return { partKey: part.partKey, native, ...(index === 0 ? { source } : {}) };
  });
}

export interface ReconstructedDiagram {
  readonly document: DiagramDocument;
  readonly origin: CanonicalPoint;
  readonly projectionVersion: DiagramProjectionVersion;
}

/**
 * Reopen a complete native group in back-to-front order. The source is the authority for topology.
 * A single translated member determines the origin; every native member must match that projection.
 * Missing, extra, reordered, edited or differently translated members are rejected for explicit recovery.
 * The adapter must materialize the projection version stored with the source.
 */
export function reconstructDiagram<Native>(
  members: readonly DiagramProjectedMember<Native>[],
  adapter: DiagramProjectionAdapter<Native>,
): ReconstructedDiagram {
  const sources = members.filter((member) => member.source !== undefined);
  if (sources.length !== 1) throw new Error("Diagram requires exactly one source member");
  const anchor = sources[0]!;
  const source = anchor.source!;
  if (!isDiagramProjectionVersion(source.projectionVersion))
    throw new Error("Unsupported diagram projection version");
  const document = source.document;
  const plans = planDiagramProjection(document);
  if (
    plans.length !== members.length ||
    plans.some((part, index) => part.partKey !== members[index]?.partKey)
  ) {
    throw new Error("Diagram members do not match source part keys and order");
  }
  const localParts = plans.map((part) => adapter.materialize(part, document));
  const anchorIndex = members.indexOf(anchor);
  const localPosition = checkedPoint(adapter.position(localParts[anchorIndex]!));
  const actualPosition = checkedPoint(adapter.position(anchor.native));
  const origin = checkedPoint([
    actualPosition[0] - localPosition[0],
    actualPosition[1] - localPosition[1],
  ]);
  for (const [index, member] of members.entries()) {
    checkedPoint(adapter.position(member.native));
    const expected = adapter.translate(localParts[index]!, origin);
    if (!adapter.matches(member.native, expected))
      throw new Error(`Diagram native member differs from source: ${member.partKey}`);
  }
  return { document, origin, projectionVersion: source.projectionVersion };
}
