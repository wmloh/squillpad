import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  createDiagramAnchorResolver,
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

export function diagramDrawing(document: DiagramDocument) {
  const resolver = createDiagramAnchorResolver(document);
  const parents = new Map(document.items.map((item) => [item.id, item.parentId]));
  const rootOf = (id: string): string => {
    let root = id;
    while (parents.get(root) != null) root = parents.get(root)!;
    return root;
  };
  const boundsByRoot = new Map<string, DiagramBounds>();
  const parts = planDiagramProjection(document).map((part) => {
    const id = rootOf(part.item.id);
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
      drawing = <Label label={part.label} bounds={bounds} />;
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
        drawing = (
          <g opacity={paint.opacity}>
            <path
              d={pointShapeSvgPath(marked, origin)}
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
    const previous = boundsByRoot.get(id);
    boundsByRoot.set(id, previous ? combineBounds([previous, bounds]) : bounds);
    return (
      <g key={part.partKey} data-diagram-item={id}>
        {drawing}
      </g>
    );
  });
  return { parts, boundsByRoot, bounds: combineBounds([...boundsByRoot.values()]) };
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
