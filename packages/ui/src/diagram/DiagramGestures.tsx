import type { insertion } from "./diagram-connections";
import {
  diagramTranslation,
  diagramPointBounds,
  transformDiagramPoint,
  invertDiagramTransform,
  type CanonicalPoint,
  type DiagramBounds,
  type DiagramCommand,
  type DiagramNode,
  type DiagramTransform,
} from "@squillpad/core-model";
import { around, center, width, height, wholePoint, type Guide } from "./diagram-layout";

export interface Drag {
  pointerId: number;
  start: CanonicalPoint;
  ids: string[];
  box: DiagramBounds;
  handle: string;
}
export interface Preview {
  split?: ReturnType<typeof insertion>;
  command?: DiagramCommand;
  delta?: DiagramTransform;
  guide?: Guide;
  marquee?: DiagramBounds;
  vertices?: readonly CanonicalPoint[];
}
export function vertices(node: DiagramNode) {
  const g = node.geometry;
  return g.kind === "polygon"
    ? g.points
    : g.kind === "path" && !g.closed && g.segments.every((s) => s.kind === "line")
      ? [g.start, ...g.segments.map((s) => s.to)]
      : [];
}
export function polyGeometry(
  points: readonly CanonicalPoint[],
  closed: boolean,
): DiagramNode["geometry"] {
  return closed
    ? { kind: "polygon", points }
    : {
        kind: "path",
        closed: false,
        start: points[0]!,
        segments: points.slice(1).map((to) => ({ kind: "line", to })),
      };
}
export function previewDrag(
  drag: Drag,
  point: CanonicalPoint,
  proportional: boolean,
  snap: (p: CanonicalPoint, b?: DiagramBounds) => { point: CanonicalPoint; guide: Guide },
  node?: DiagramNode,
  world?: DiagramTransform,
): Preview {
  const { box, ids, start, handle } = drag;
  const dx = point[0] - start[0],
    dy = point[1] - start[1];
  if (handle === "marquee") return { marquee: diagramPointBounds([start, point]) };
  let delta: DiagramTransform;
  let guide: Guide = {};
  let labelScale = 1;
  if (handle === "rotate") {
    const [x, y] = center(box);
    const angle = Math.atan2(point[1] - y, point[0] - x) - Math.atan2(start[1] - y, start[0] - x);
    delta = around(
      [x, y],
      proportional
        ? (Math.round((angle * 12) / Math.PI) * Math.PI) / 12
        : (Math.round((angle * 180) / Math.PI) * Math.PI) / 180,
    );
  } else if (handle === "resize") {
    const result = snap([box.right + dx, box.bottom + dy]);
    guide = result.guide;
    // Without a guide to meet, keep the size itself whole even if the fixed edge is fractional.
    const size = wholePoint([result.point[0] - box.left, result.point[1] - box.top]);
    const w = guide.x === undefined ? Math.max(1, size[0]) : result.point[0] - box.left;
    const h = guide.y === undefined ? Math.max(1, size[1]) : result.point[1] - box.top;
    let sx = width(box) ? Math.max(0.01, w / width(box)) : 1;
    let sy = height(box) ? Math.max(0.01, h / height(box)) : 1;
    if (proportional) {
      labelScale = Math.abs(sx - 1) > Math.abs(sy - 1) ? sx : sy;
      sx = sy = labelScale;
      guide = {};
    }
    delta = around([box.left, box.top], 0, sx, sy);
  } else if (handle.startsWith("vertex") && node && world) {
    const index = Number(handle.slice(6)),
      result = snap(point);
    const points = vertices(node).map((p, i) =>
      i === index ? transformDiagramPoint(invertDiagramTransform(world), result.point) : p,
    );
    const geometry = polyGeometry(points, node.geometry.kind === "polygon");
    return {
      vertices: points.map((p) => transformDiagramPoint(world, p)),
      guide: result.guide,
      command: { kind: "replace", items: [{ ...node, geometry }] },
    };
  } else {
    const result = snap([dx, dy], box);
    guide = result.guide;
    delta = diagramTranslation(...result.point);
  }
  return {
    delta,
    guide,
    command: { kind: "transform", ids, delta, ...(labelScale === 1 ? {} : { labelScale }) },
  };
}

export function Handles({
  box,
  outline,
  zoom,
  points,
}: {
  box: DiagramBounds;
  outline: DiagramBounds;
  zoom: number;
  points: readonly CanonicalPoint[];
}) {
  const x = center(box)[0],
    y = outline.top - 26 / zoom;
  return (
    <g className="diagram-handles">
      <line x1={x} x2={x} y1={outline.top} y2={y} pointerEvents="none" />
      <circle data-handle="rotate" cx={x} cy={y} r={6 / zoom}>
        <title>Rotate · Shift for 15° steps</title>
      </circle>
      <rect
        data-handle="resize"
        x={outline.right + 4 / zoom}
        y={outline.bottom + 4 / zoom}
        width={12 / zoom}
        height={12 / zoom}
      >
        <title>Resize · Shift to scale proportionally</title>
      </rect>
      {points.map(([x, y], i) => (
        <circle key={i} data-handle={"vertex" + i} cx={x} cy={y} r={4 / zoom}>
          <title>Move vertex</title>
        </circle>
      ))}
    </g>
  );
}
