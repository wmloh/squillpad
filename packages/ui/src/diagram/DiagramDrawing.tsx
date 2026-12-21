import { useMemo } from "react";
import {
  createDiagramAnchorResolver,
  diagramPointBounds,
  diagramSegmentPoints,
  elementBounds,
  nativeDiagramAdapter,
  planDiagramProjection,
  pointShapeSvgPath,
  resolveDiagramConnector,
  type DiagramBounds,
  type DiagramDocument,
  type NativeDiagramPart,
  type PointShapeRecord,
  type ShapeCanvasRecord,
} from "@squillpad/core-model";
import {
  NativeLabelGraphic,
  NativePathGraphic,
  themedDiagramShape,
} from "../native-shape-rendering";

const origin = { x: 0, y: 0 };

function nativeRecord(part: NativeDiagramPart, key: string): ShapeCanvasRecord {
  return { kind: "shape", id: key, z: 0, ...part };
}

/** The editor draws the same native parts the notebook stores and exports. */
function NativePart({ record }: { readonly record: ShapeCanvasRecord }) {
  const themed = themedDiagramShape(record);
  const { geometry } = themed;
  if (geometry.kind === "label") {
    const { width, height } = elementBounds(record);
    return (
      <g pointerEvents="none">
        <NativeLabelGraphic
          element={{ ...themed, geometry }}
          origin={{ x: 0, y: 0, width, height }}
        />
      </g>
    );
  }
  return <NativePathGraphic element={themed as PointShapeRecord} origin={origin} />;
}

/** An invisible wider outline that makes thin lines and unfilled icons easy to click. */
function HitPath({
  record,
  fill,
}: {
  readonly record: ShapeCanvasRecord;
  readonly fill: "none" | "transparent";
}) {
  return (
    <path
      d={pointShapeSvgPath(record as PointShapeRecord, origin)}
      fill={fill}
      stroke="transparent"
      strokeWidth={10}
      vectorEffect="non-scaling-stroke"
    />
  );
}

/** The drawn frame, so selection matches the label at any diagram scale. */
function frameBounds(record: ShapeCanvasRecord): DiagramBounds {
  const { x, y, width, height } = elementBounds(record);
  return { left: x, top: y, right: x + width, bottom: y + height };
}

export function diagramDrawing(document: DiagramDocument, scope: string | null = null) {
  const resolver = createDiagramAnchorResolver(document);
  const parents = new Map(document.items.map((item) => [item.id, item.parentId]));
  const rootOf = (id: string): string => {
    let root = id;
    while (parents.get(root) != null && parents.get(root) !== scope) root = parents.get(root)!;
    return root;
  };
  const visual: DiagramBounds[] = [];
  const selectionBounds = new Map<string, DiagramBounds>();
  const boundsByRoot = new Map<string, DiagramBounds>();
  const partRoots: string[] = [];
  const adapter = nativeDiagramAdapter(document);
  const parts = planDiagramProjection(document).map((part) => {
    const id = rootOf(part.item.id);
    partRoots.push(id);
    const record = nativeRecord(adapter.materialize(part, document), part.partKey);
    let bounds: DiagramBounds;
    let drawing;
    if (part.kind === "geometry") {
      bounds = resolver.bounds(part.item.id, part.transform);
      const geometry = part.item.geometry;
      drawing = (
        <g
          data-diagram-geometry={geometry.kind}
          data-marked={geometry.kind === "junction" ? geometry.radius > 0 : undefined}
        >
          {geometry.kind === "text" && (
            <rect
              transform={`matrix(${part.transform.join(" ")})`}
              width={geometry.width}
              height={geometry.height}
              fill="transparent"
            />
          )}
          {geometry.kind === "path" && (
            <HitPath record={record} fill={geometry.closed ? "transparent" : "none"} />
          )}
          <NativePart record={record} />
        </g>
      );
    } else if (part.kind === "label") {
      bounds =
        part.slot === "inside"
          ? resolver.bounds(part.item.id, part.transform)
          : frameBounds(record);
      const frame = elementBounds(record);
      drawing = (
        <>
          {part.slot !== "inside" && (
            <rect
              x={frame.x}
              y={frame.y}
              width={frame.width}
              height={frame.height}
              fill="transparent"
            />
          )}
          <NativePart record={record} />
        </>
      );
    } else if (part.kind === "connector") {
      const path = resolveDiagramConnector(document, part.item, resolver).worldPath;
      bounds = diagramPointBounds([
        path.start,
        ...path.segments.flatMap((segment, index) =>
          diagramSegmentPoints(path.segments[index - 1]?.to ?? path.start, segment),
        ),
      ]);
      drawing = (
        <>
          <HitPath record={record} fill="none" />
          <NativePart record={record} />
        </>
      );
    } else {
      bounds = frameBounds(record);
      drawing = <NativePart record={record} />;
    }
    visual.push(bounds);
    const selectable = parents.get(id) === scope;
    if (selectable) {
      const previous = selectionBounds.get(id);
      selectionBounds.set(id, previous ? combineBounds([previous, bounds]) : bounds);
    }
    if (selectable && (part.kind === "geometry" || part.kind === "connector")) {
      const previous = boundsByRoot.get(id);
      boundsByRoot.set(id, previous ? combineBounds([previous, bounds]) : bounds);
    }
    return (
      <g
        key={part.partKey}
        data-diagram-item={selectable ? id : undefined}
        opacity={selectable ? 1 : 0.32}
        pointerEvents={selectable ? undefined : "none"}
      >
        {drawing}
      </g>
    );
  });
  for (const item of document.items)
    if (item.parentId === scope && !boundsByRoot.has(item.id))
      boundsByRoot.set(item.id, resolver.bounds(item.id, resolver.transforms.get(item.id)));
  return {
    parts,
    partRoots,
    selectionBounds,
    boundsByRoot,
    resolver,
    bounds: combineBounds(visual),
  };
}

function combineBounds(bounds: readonly DiagramBounds[]): DiagramBounds {
  return diagramPointBounds(
    bounds.flatMap(({ left, top, right, bottom }) => [
      [left, top],
      [right, bottom],
    ]),
  );
}

export function DiagramPreview({ document }: { readonly document: DiagramDocument }) {
  const drawing = useMemo(() => diagramDrawing(document), [document]);
  const { left, top, right, bottom } = drawing.bounds;
  return (
    <svg
      aria-hidden="true"
      viewBox={`${left - 10} ${top - 10} ${Math.max(20, right - left + 20)} ${Math.max(20, bottom - top + 20)}`}
    >
      {drawing.parts}
    </svg>
  );
}
