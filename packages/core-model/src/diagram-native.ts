import {
  canonicalCoordinate,
  DEFAULT_LAYERS,
  type CanvasLayer,
  layerIdOf,
  serializeCanonicalJson,
  type CanvasRecord,
  type CanonicalPoint,
  type ShapeCanvasRecord,
  type ShapeStyle,
} from "./canonical-format.js";
import { createDiagramAnchorResolver } from "./diagram-anchors.js";
import {
  transformDiagramPoint,
  type DiagramDocument,
  type DiagramGeometry,
  type DiagramLabel,
  type DiagramPathSegment,
} from "./diagram-model.js";
import { transformDiagramPath, type DiagramBounds, type DiagramPath } from "./diagram-path.js";
import {
  reconstructDiagram,
  projectDiagram,
  type DiagramProjectionAdapter,
  type DiagramSource,
} from "./diagram-projection.js";
import { resolveDiagramConnector } from "./diagram-routing.js";
import { normalizeShapeRotation } from "./shape-geometry.js";

export interface DiagramMemberMetadata {
  readonly partKey: string;
  readonly source?: DiagramSource;
  /** Only the source member carries the current host-issued revision. */
  readonly revision?: string;
}

export type NativeDiagramPart = Pick<ShapeCanvasRecord, "position" | "geometry" | "style">;
export type NativeDiagramMember = ShapeCanvasRecord & {
  readonly groupId: string;
  readonly diagram: DiagramMemberMetadata;
};

export function isNativeDiagramMember(record: CanvasRecord): record is NativeDiagramMember {
  return record.kind === "shape" && record.groupId !== undefined && record.diagram !== undefined;
}

function coordinate([x, y]: CanonicalPoint): CanonicalPoint {
  return [canonicalCoordinate(x), canonicalCoordinate(y)];
}

function localPath(geometry: DiagramGeometry): DiagramPath {
  if (geometry.kind === "path") return geometry;
  if (geometry.kind === "polygon") return polygonPath(geometry.points);
  if (geometry.kind === "ellipse" || geometry.kind === "junction") {
    const rx = geometry.kind === "junction" ? geometry.radius : geometry.width / 2;
    const ry = geometry.kind === "junction" ? geometry.radius : geometry.height / 2;
    const cx = geometry.kind === "ellipse" ? rx : 0;
    const cy = geometry.kind === "ellipse" ? ry : 0;
    const k = (4 / 3) * (Math.sqrt(2) - 1);
    return {
      start: [cx + rx, cy],
      segments: [
        {
          kind: "cubic",
          control1: [cx + rx, cy + k * ry],
          control2: [cx + k * rx, cy + ry],
          to: [cx, cy + ry],
        },
        {
          kind: "cubic",
          control1: [cx - k * rx, cy + ry],
          control2: [cx - rx, cy + k * ry],
          to: [cx - rx, cy],
        },
        {
          kind: "cubic",
          control1: [cx - rx, cy - k * ry],
          control2: [cx - k * rx, cy - ry],
          to: [cx, cy - ry],
        },
        {
          kind: "cubic",
          control1: [cx + k * rx, cy - ry],
          control2: [cx + rx, cy - k * ry],
          to: [cx + rx, cy],
        },
      ],
    };
  }
  const { width: w, height: h } = geometry;
  const r = geometry.kind === "rectangle" ? geometry.radius : 0;
  if (!r)
    return polygonPath([
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ]);
  const k = r * (4 / 3) * (Math.sqrt(2) - 1);
  return {
    start: [r, 0],
    segments: [
      { kind: "line", to: [w - r, 0] },
      { kind: "cubic", control1: [w - r + k, 0], control2: [w, r - k], to: [w, r] },
      { kind: "line", to: [w, h - r] },
      { kind: "cubic", control1: [w, h - r + k], control2: [w - r + k, h], to: [w - r, h] },
      { kind: "line", to: [r, h] },
      { kind: "cubic", control1: [r - k, h], control2: [0, h - r + k], to: [0, h - r] },
      { kind: "line", to: [0, r] },
      { kind: "cubic", control1: [0, r - k], control2: [r - k, 0], to: [r, 0] },
    ],
  };
}

function polygonPath(points: readonly CanonicalPoint[]): DiagramPath {
  return { start: points[0]!, segments: points.slice(1).map((to) => ({ kind: "line", to })) };
}

function roundedSegment(segment: DiagramPathSegment): DiagramPathSegment {
  const to = coordinate(segment.to);
  if (segment.kind === "line") return { ...segment, to };
  if (segment.kind === "quadratic") return { ...segment, to, control: coordinate(segment.control) };
  return {
    ...segment,
    to,
    control1: coordinate(segment.control1),
    control2: coordinate(segment.control2),
  };
}

function nativePath(path: DiagramPath, style: ShapeStyle, closed: boolean): NativeDiagramPart {
  const position = coordinate(path.start);
  const local = transformDiagramPath(path, [1, 0, 0, 1, -position[0], -position[1]]);
  return {
    position,
    style: {
      ...style,
      opacity: Math.round(style.opacity * 10000) / 10000,
      strokeWidth: canonicalCoordinate(style.strokeWidth),
      ...(style.dash ? { dash: style.dash.map(canonicalCoordinate) } : {}),
      fillColor: closed ? style.fillColor : null,
    },
    geometry: {
      kind: "path",
      closed,
      start: coordinate(local.start),
      segments: local.segments.map(roundedSegment),
    },
  };
}

const transparent: ShapeStyle = {
  strokeColor: "#000000",
  strokeWidth: 0,
  fillColor: null,
  opacity: 1,
};

function nativeLabel(label: DiagramLabel, bounds: DiagramBounds, angle = 0): NativeDiagramPart {
  const width = Math.max(0.001, canonicalCoordinate(bounds.right - bounds.left));
  const height = Math.max(0.001, canonicalCoordinate(bounds.bottom - bounds.top));
  const [x, y] = [(bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2];
  const center = transformDiagramPoint(
    [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0],
    [x, y],
  );
  const rotation = normalizeShapeRotation((angle * 180) / Math.PI);
  return {
    position: coordinate([center[0] - width / 2, center[1] - height / 2]),
    style: transparent,
    geometry: {
      kind: "label",
      width,
      height,
      text: {
        ...label,
        fontSize: canonicalCoordinate(label.fontSize),
        minimumFontSize: canonicalCoordinate(label.minimumFontSize),
        padding: canonicalCoordinate(label.padding),
      },
      ...(rotation === undefined ? {} : { rotation }),
    },
  };
}

/** The host and canvas must use the same projection when admitting attached diagram records. */
export function nativeDiagramAdapter(
  document: DiagramDocument,
): DiagramProjectionAdapter<NativeDiagramPart> {
  const resolver = createDiagramAnchorResolver(document);
  return {
    materialize(part) {
      if (part.kind === "geometry") {
        const geometry = part.item.geometry;
        const style = geometry.kind === "text" ? transparent : part.item.style;
        return nativePath(
          transformDiagramPath(localPath(geometry), part.transform),
          style,
          geometry.kind !== "path" || geometry.closed,
        );
      }
      if (part.kind === "connector" || part.kind === "annotation") {
        const connector = resolveDiagramConnector(document, part.item, resolver);
        if (part.kind === "connector") {
          const native = nativePath(connector.worldPath, connector.style, false);
          return {
            ...native,
            geometry: {
              ...native.geometry,
              kind: "path",
              startMarker: connector.startMarker,
              endMarker: connector.endMarker,
            } as ShapeCanvasRecord["geometry"],
          };
        }
        const {
          point: [x, y],
          text,
        } = connector.label!;
        const width = Math.max(100, text.fontSize * 6);
        const height = text.fontSize * 2 + 2 * text.padding;
        return nativeLabel(text, {
          left: x - width / 2,
          right: x + width / 2,
          top: y - height / 2,
          bottom: y + height / 2,
        });
      }
      const [a, b, c, d, e, f] = part.transform;
      const angle = part.slot === "inside" && part.label.rotateWithItem ? Math.atan2(b, a) : 0;
      const cos = Math.cos(angle),
        sin = Math.sin(angle);
      const bounds = resolver.bounds(part.item.id, [
        a * cos + b * sin,
        b * cos - a * sin,
        c * cos + d * sin,
        d * cos - c * sin,
        e * cos + f * sin,
        f * cos - e * sin,
      ]);
      if (part.slot === "inside") return nativeLabel(part.label, bounds, angle);
      const height = Math.max(
        part.label.fontSize * 1.5 * part.label.source.split("\n").length + 2 * part.label.padding,
        24,
      );
      return nativeLabel(
        part.label,
        part.slot === "above"
          ? { ...bounds, top: bounds.top - height, bottom: bounds.top }
          : { ...bounds, top: bounds.bottom, bottom: bounds.bottom + height },
      );
    },
    position: (part) => part.position,
    translate: (part, [x, y]) => ({
      ...part,
      position: coordinate([
        part.position[0] + canonicalCoordinate(x),
        part.position[1] + canonicalCoordinate(y),
      ]),
    }),
    matches: (actual, expected) =>
      serializeCanonicalJson(actual) === serializeCanonicalJson(expected),
  };
}

/** Validates the whole group, including the graph, exact native projection, and group membership. */
export function reconstructNativeDiagram(records: readonly CanvasRecord[]) {
  const members = records.filter(isNativeDiagramMember).sort((a, b) => a.z - b.z);
  const anchor = members.find((member) => member.diagram.source !== undefined);
  if (
    !anchor?.diagram.source ||
    !anchor.diagram.revision ||
    members.length !== records.length ||
    new Set(members.map((member) => member.z)).size !== members.length ||
    new Set(members.map((member) => member.id)).size !== members.length ||
    members.some(
      (member) =>
        member.groupId !== anchor.groupId ||
        (member !== anchor && member.diagram.revision !== undefined) ||
        layerIdOf(member) !== layerIdOf(anchor) ||
        Boolean(member.locked) !== Boolean(anchor.locked),
    )
  ) {
    throw new Error("Diagram members must share a group, layer and lock state with one source.");
  }
  const { document, origin } = reconstructDiagram(
    members.map(({ diagram, geometry, position, style }) => ({
      ...diagram,
      native: { geometry, position, style },
    })),
    nativeDiagramAdapter(anchor.diagram.source.document),
  );
  return {
    document,
    origin: coordinate(origin),
    revision: anchor.diagram.revision,
    layerId: layerIdOf(anchor),
    locked: Boolean(anchor.locked),
    members,
  };
}

/** Create a complete native group, reusing the identities of surviving semantic parts. */
export function materializeNativeDiagram(
  document: DiagramDocument,
  origin: CanonicalPoint,
  options: {
    readonly groupId: string;
    readonly revision: string;
    readonly layerId?: string;
    readonly z: number;
    readonly createId: () => string;
    readonly previous?: readonly NativeDiagramMember[];
  },
): readonly NativeDiagramMember[] {
  const ids = new Map(options.previous?.map((member) => [member.diagram.partKey, member.id]));
  return projectDiagram(document, origin, nativeDiagramAdapter(document)).map((part, index) => ({
    kind: "shape",
    ...part.native,
    id: ids.get(part.partKey) ?? options.createId(),
    groupId: options.groupId,
    ...(options.layerId === undefined ? {} : { layerId: options.layerId }),
    z: options.z + index,
    diagram: {
      partKey: part.partKey,
      ...(part.source ? { source: part.source, revision: options.revision } : {}),
    },
  }));
}

export function nativeDiagramGroups(
  records: readonly CanvasRecord[],
): Map<string, readonly CanvasRecord[]> {
  const groups = new Map<string, CanvasRecord[]>();
  for (const record of records) {
    if (record.groupId === undefined) continue;
    const group = groups.get(record.groupId) ?? [];
    group.push(record);
    groups.set(record.groupId, group);
  }
  for (const [id, group] of groups) {
    if (!group.some(isNativeDiagramMember)) groups.delete(id);
  }
  return groups;
}

export function detachNativeDiagramMember(record: NativeDiagramMember): ShapeCanvasRecord {
  const { groupId: _groupId, diagram: _diagram, ...shape } = record;
  return shape;
}

/** A header edit affects a group if its own layer or the discrete page layout changes. */
export function diagramHeaderChanged(
  member: CanvasRecord,
  before: { readonly layers?: readonly CanvasLayer[]; readonly pageSlots?: readonly string[] },
  after: { readonly layers?: readonly CanvasLayer[]; readonly pageSlots?: readonly string[] },
): boolean {
  const id = layerIdOf(member);
  const previous = (before.layers ?? DEFAULT_LAYERS).find((layer) => layer.id === id);
  const next = (after.layers ?? DEFAULT_LAYERS).find((layer) => layer.id === id);
  return (
    serializeCanonicalJson(previous ?? null) !== serializeCanonicalJson(next ?? null) ||
    serializeCanonicalJson(before.pageSlots ?? []) !== serializeCanonicalJson(after.pageSlots ?? [])
  );
}
