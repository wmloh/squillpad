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
  type DiagramLabel,
  type NativeDiagramPart,
  type PointShapeRecord,
  type ShapeCanvasRecord,
} from "@squillpad/core-model";
import { NativeLabelGraphic, NativePathGraphic } from "../native-shape-rendering";

const origin = { x: 0, y: 0 };

function nativeRecord(part: NativeDiagramPart, key: string): ShapeCanvasRecord {
  return { kind: "shape", id: key, z: 0, ...part };
}

/** Reverse perceptual lightness while preserving hue and chroma. */
function previewColor(color: string): string {
  return `light-dark(${color}, oklch(from ${color} clamp(0.24, calc(1.12 - l * 0.88), 0.94) c h))`;
}

/** The editor draws the same native parts the notebook stores and exports. */
function NativePart({ record }: { readonly record: ShapeCanvasRecord }) {
  const geometry = record.geometry;
  if (geometry.kind === "label") {
    const { width, height } = elementBounds(record);
    return (
      <g pointerEvents="none">
        <NativeLabelGraphic
          element={{
            ...record,
            geometry: {
              ...geometry,
              text: { ...geometry.text, color: previewColor(geometry.text.color) },
            },
          }}
          origin={{ x: 0, y: 0, width, height }}
        />
      </g>
    );
  }
  const style = record.style;
  return (
    <NativePathGraphic
      element={
        {
          ...record,
          style: {
            ...style,
            strokeColor: previewColor(style.strokeColor),
            fillColor: style.fillColor === null ? null : previewColor(style.fillColor),
          },
        } as PointShapeRecord
      }
      origin={origin}
    />
  );
}

function exteriorBounds(
  bounds: DiagramBounds,
  label: DiagramLabel,
  slot: "above" | "below",
): DiagramBounds {
  const height = Math.max(
    label.fontSize * 1.5 * label.source.split("\n").length + 2 * label.padding,
    24,
  );
  return slot === "above"
    ? { ...bounds, top: bounds.top - height, bottom: bounds.top }
    : { ...bounds, top: bounds.bottom, bottom: bounds.bottom + height };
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
          <NativePart record={record} />
        </g>
      );
    } else if (part.kind === "label") {
      bounds = resolver.bounds(part.item.id, part.transform);
      if (part.slot !== "inside") bounds = exteriorBounds(bounds, part.label, part.slot);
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
          <path
            d={pointShapeSvgPath(record as PointShapeRecord, origin)}
            fill="none"
            stroke="transparent"
            strokeWidth={10}
            vectorEffect="non-scaling-stroke"
          />
          <NativePart record={record} />
        </>
      );
    } else {
      const frame = elementBounds(record);
      bounds = {
        left: frame.x,
        top: frame.y,
        right: frame.x + frame.width,
        bottom: frame.y + frame.height,
      };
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
