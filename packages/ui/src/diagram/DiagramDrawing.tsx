import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  createDiagramAnchorResolver,
  labelLayoutBounds,
  transformDiagramPoint,
  type CanonicalPoint,
  type DiagramTransform,
  diagramPointBounds,
  diagramSegmentPoints,
  pathMarkerOutlines,
  planDiagramProjection,
  pointShapeSvgPath,
  resolveDiagramConnector,
  type DiagramBounds,
  type DiagramDocument,
  type DiagramLabel,
  type DiagramNode,
  type DiagramPath,
  type DiagramStyle,
  type PointShapeRecord,
} from "@squillpad/core-model";
import { fitNativeLabel, nativeLabelHtml } from "../native-shape-rendering";

function pathRecord(path: DiagramPath, style: DiagramStyle, closed = false): PointShapeRecord {
  return {
    kind: "shape",
    id: "preview",
    position: [0, 0],
    z: 0,
    style,
    geometry: { kind: "path", ...path, closed },
  };
}

const origin = { x: 0, y: 0 };

function NodeShape({ node }: { readonly node: DiagramNode }) {
  const { geometry, style } = node;
  const paint = {
    fill: style.fillColor ?? "none",
    stroke: style.strokeColor,
    strokeWidth: style.strokeWidth,
    strokeDasharray: style.dash.join(" "),
    strokeLinejoin: "round" as const,
    strokeLinecap: "round" as const,
  };
  switch (geometry.kind) {
    case "rectangle":
      return (
        <rect width={geometry.width} height={geometry.height} rx={geometry.radius} {...paint} />
      );
    case "ellipse":
      return (
        <ellipse
          cx={geometry.width / 2}
          cy={geometry.height / 2}
          rx={geometry.width / 2}
          ry={geometry.height / 2}
          {...paint}
        />
      );
    case "junction":
      return <circle r={geometry.radius} {...paint} />;
    case "polygon":
      return <polygon points={geometry.points.map((p) => p.join(",")).join(" ")} {...paint} />;
    case "path":
      return (
        <path
          d={pointShapeSvgPath(pathRecord(geometry, style, geometry.closed), origin)}
          {...paint}
          fill={geometry.closed ? paint.fill : "none"}
        />
      );
    case "text":
      return <rect width={geometry.width} height={geometry.height} fill="transparent" />;
  }
}

function Label({
  label,
  bounds,
}: {
  readonly label: DiagramLabel;
  readonly bounds: DiagramBounds;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const width = Math.max(1, bounds.right - bounds.left - 2 * label.padding);
  const height = Math.max(1, bounds.bottom - bounds.top - 2 * label.padding);
  const html = useMemo(() => nativeLabelHtml(label.source), [label.source]);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    let active = true;
    const fit = () => {
      if (active && ref.current) setOverflow(fitNativeLabel(ref.current, label, width, height));
    };
    fit();
    void document.fonts?.ready.then(fit);
    return () => {
      active = false;
    };
  }, [html, label, width, height]);
  return (
    <foreignObject
      x={bounds.left + label.padding}
      y={bounds.top + label.padding}
      width={width}
      height={height}
      pointerEvents="none"
      data-label-overflow={overflow || undefined}
    >
      <div className="diagram-label" style={{ justifyContent: overflow ? "start" : "center" }}>
        <div
          ref={ref}
          style={{
            fontSize: label.fontSize,
            color: label.color,
            textAlign: label.alignment,
            whiteSpace: label.wrap ? "pre-wrap" : "pre",
            overflowWrap: label.wrap ? "anywhere" : "normal",
          }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </foreignObject>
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

// Measure in the label's axes so a reflected shape never reflects its glyphs.
function interior(
  node: DiagramNode,
  transform: DiagramTransform,
  bounds: DiagramBounds,
  label: DiagramLabel,
) {
  const g = node.geometry;
  const width = bounds.right - bounds.left,
    height = bounds.bottom - bounds.top;
  if (!width || !height) return bounds;
  let points: readonly CanonicalPoint[];
  if (g.kind === "polygon") points = g.points;
  else if (g.kind === "ellipse")
    points = Array.from({ length: 32 }, (_, i) => [
      ((1 + Math.cos((i * Math.PI) / 16)) * g.width) / 2,
      ((1 + Math.sin((i * Math.PI) / 16)) * g.height) / 2,
    ]);
  else if (g.kind === "rectangle" && (transform[1] || transform[2]))
    points = [
      [0, 0],
      [g.width, 0],
      [g.width, g.height],
      [0, g.height],
    ];
  else return bounds;
  const region = points.map((p) => {
    const [x, y] = transformDiagramPoint(transform, p);
    return [(x - bounds.left) / width, (y - bounds.top) / height] as const;
  });
  const layout = labelLayoutBounds({
    kind: "label",
    width,
    height,
    region,
    text: { ...label, padding: node.style.strokeWidth / 2 },
  });
  const left = bounds.left + layout.x,
    top = bounds.top + layout.y;
  return { left, top, right: left + layout.width, bottom: top + layout.height };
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
  const parts = planDiagramProjection(document).map((part) => {
    const id = rootOf(part.item.id);
    partRoots.push(id);
    let bounds: DiagramBounds;
    let drawing;
    if (part.kind === "geometry") {
      bounds = resolver.bounds(part.item.id, part.transform);
      drawing = (
        <g opacity={part.item.style.opacity} transform={`matrix(${part.transform.join(" ")})`}>
          <NodeShape node={part.item} />
        </g>
      );
    } else if (part.kind === "label") {
      bounds = resolver.bounds(part.item.id, part.transform);
      if (part.slot !== "inside") bounds = exteriorBounds(bounds, part.label, part.slot);
      const [a, b, c, d, e, f] = part.transform;
      const rotate = part.label.rotateWithItem && part.slot === "inside";
      const angle = rotate ? Math.atan2(b, a) : 0;
      const cos = Math.cos(angle),
        sin = Math.sin(angle);
      const axes: DiagramTransform = rotate
        ? [
            a * cos + b * sin,
            b * cos - a * sin,
            c * cos + d * sin,
            d * cos - c * sin,
            e * cos + f * sin,
            f * cos - e * sin,
          ]
        : part.transform;
      const frame = rotate ? resolver.bounds(part.item.id, axes) : bounds;
      const region =
        part.slot === "inside" && part.item.kind === "node"
          ? interior(part.item, axes, frame, part.label)
          : frame;
      drawing = (
        <g transform={rotate ? `rotate(${(angle * 180) / Math.PI})` : undefined}>
          {part.slot !== "inside" && (
            <rect
              x={frame.left}
              y={frame.top}
              width={frame.right - frame.left}
              height={frame.bottom - frame.top}
              fill="transparent"
            />
          )}
          <Label label={part.label} bounds={region} />
        </g>
      );
    } else {
      const resolved = resolveDiagramConnector(document, part.item, resolver);
      if (part.kind === "connector") {
        const path = resolved.worldPath;
        const record = pathRecord(path, part.item.style);
        const geometry = {
          ...record.geometry,
          kind: "path" as const,
          ...path,
          closed: false,
          startMarker: resolved.startMarker,
          endMarker: resolved.endMarker,
        };
        const marked: PointShapeRecord = { ...record, geometry };
        bounds = diagramPointBounds([
          path.start,
          ...path.segments.flatMap((segment, index) =>
            diagramSegmentPoints(path.segments[index - 1]?.to ?? path.start, segment),
          ),
        ]);
        const paint = part.item.style;
        const d = pointShapeSvgPath(marked, origin);
        drawing = (
          <g opacity={paint.opacity}>
            <path
              d={d}
              fill="none"
              stroke="transparent"
              strokeWidth={10}
              vectorEffect="non-scaling-stroke"
            />
            <path
              d={d}
              fill="none"
              stroke={paint.strokeColor}
              strokeWidth={paint.strokeWidth}
              strokeDasharray={paint.dash.join(" ")}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {pathMarkerOutlines(marked).map((points, index) => (
              <polygon
                key={index}
                points={points.map(({ x, y }) => `${x},${y}`).join(" ")}
                fill={paint.strokeColor}
              />
            ))}
          </g>
        );
      } else {
        const [x, y] = resolved.label!.point;
        const label = resolved.label!.text;
        const width = Math.max(100, label.fontSize * 6);
        const height = label.fontSize * 2 + 2 * label.padding;
        bounds = {
          left: x - width / 2,
          right: x + width / 2,
          top: y - height / 2,
          bottom: y + height / 2,
        };
        drawing = <Label label={label} bounds={bounds} />;
      }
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
