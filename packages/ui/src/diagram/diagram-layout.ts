import {
  DIAGRAM_AUTHORING_SCALE,
  composeDiagramTransforms,
  diagramTranslation,
  diagramPointBounds,
  invertDiagramTransform,
  type DiagramTransform,
  type DiagramBounds,
  type CanonicalPoint,
  type DiagramItem,
  type DiagramCommand,
} from "@squillpad/core-model";

export type PreviewEdit = (edit?: DiagramCommand | DiagramCommand[]) => void;
export type Commit = (edit: DiagramCommand | DiagramCommand[]) => boolean;
export type BoundsMap = ReadonlyMap<string, DiagramBounds>;
export const width = (b: DiagramBounds) => b.right - b.left;
export const height = (b: DiagramBounds) => b.bottom - b.top;
export const center = (b: DiagramBounds): CanonicalPoint => [
  (b.left + b.right) / 2,
  (b.top + b.bottom) / 2,
];
export function union(bounds: readonly DiagramBounds[]) {
  return diagramPointBounds(
    bounds.flatMap((b) => [
      [b.left, b.top],
      [b.right, b.bottom],
    ]),
  );
}
export function around([x, y]: CanonicalPoint, angle: number, sx = 1, sy = 1): DiagramTransform {
  const a = Math.cos(angle) * sx,
    b = Math.sin(angle) * sx,
    c = -Math.sin(angle) * sy,
    d = Math.cos(angle) * sy;
  return [a, b, c, d, x - a * x - c * y, y - b * x - d * y];
}
export const arrangements = [
  "Left",
  "Center X",
  "Right",
  "Top",
  "Center Y",
  "Bottom",
  "Space X",
  "Space Y",
  "Equal width",
  "Equal height",
] as const;

export function arrange(
  items: readonly DiagramItem[],
  bounds: BoundsMap,
  world: ReadonlyMap<string, DiagramTransform>,
  mode: (typeof arrangements)[number],
): DiagramCommand {
  const boxes = items.map((item) => bounds.get(item.id)!);
  const all = union(boxes);
  const widest = Math.max(...boxes.map(width)),
    tallest = Math.max(...boxes.map(height));
  const horizontal = mode === "Space X";
  const start = (b: DiagramBounds) => (horizontal ? b.left : b.top);
  const size = horizontal ? width : height;
  const order = [...boxes].sort((a, b) => start(a) - start(b));
  const gap = (size(all) - boxes.reduce((sum, b) => sum + size(b), 0)) / (items.length - 1);
  let cursor = start(all);
  const positions = new Map(
    order.map((b) => {
      const pos = cursor;
      cursor += size(b) + gap;
      return [b, pos];
    }),
  );
  // Apply the independent world deltas together, even inside a transformed parent.
  const parent = items[0]!.parentId;
  const inverse = parent === null ? undefined : invertDiagramTransform(world.get(parent)!);
  return {
    kind: "replace",
    items: items.map((item, i) => {
      const b = boxes[i]!;
      let dx = 0,
        dy = 0,
        sx = 1,
        sy = 1;
      switch (mode) {
        case "Left":
          dx = all.left - b.left;
          break;
        case "Right":
          dx = all.right - b.right;
          break;
        case "Center X":
          dx = center(all)[0] - center(b)[0];
          break;
        case "Top":
          dy = all.top - b.top;
          break;
        case "Bottom":
          dy = all.bottom - b.bottom;
          break;
        case "Center Y":
          dy = center(all)[1] - center(b)[1];
          break;
        case "Space X":
          dx = positions.get(b)! - b.left;
          break;
        case "Space Y":
          dy = positions.get(b)! - b.top;
          break;
        case "Equal width":
          if (width(b)) sx = widest / width(b);
          break;
        case "Equal height":
          if (height(b)) sy = tallest / height(b);
          break;
      }
      const delta =
        sx === 1 && sy === 1 ? diagramTranslation(dx, dy) : around(center(b), 0, sx, sy);
      const next = composeDiagramTransforms(delta, world.get(item.id)!);
      return { ...item, transform: inverse ? composeDiagramTransforms(inverse, next) : next };
    }),
  };
}

/** Most default module dimensions are multiples of half a cell. */
export const DIAGRAM_GRID_SIZE = 20 * DIAGRAM_AUTHORING_SCALE;

/** Pointer input lands on whole units, so freely placed items keep readable, alignable values. */
export const wholePoint = ([x, y]: CanonicalPoint): CanonicalPoint => [
  Math.round(x),
  Math.round(y),
];

export interface SnapOptions {
  grid: boolean;
  align: boolean;
  ports: boolean;
}
export interface Guide {
  x?: number;
  y?: number;
}
/** Snap to ports, guides or the grid; otherwise place the leading edge on a whole unit. */
export function snap(
  point: CanonicalPoint,
  options: SnapOptions,
  zoom: number,
  targets: readonly DiagramBounds[],
  ports: readonly CanonicalPoint[],
  box?: DiagramBounds,
  movingPorts: readonly CanonicalPoint[] = [],
) {
  const [dx, dy] = point;
  const guide: Guide = {};
  const tolerance = 7 / zoom;
  if (options.ports) {
    let best = tolerance;
    for (const [x, y] of movingPorts.length ? movingPorts : [[0, 0] as const]) {
      for (const [tx, ty] of ports) {
        const distance = Math.hypot(tx - x - dx, ty - y - dy);
        if (distance < best) {
          best = distance;
          guide.x = tx;
          guide.y = ty;
          point = [tx - x, ty - y];
        }
      }
    }
    if (guide.x !== undefined) return { point, guide };
  }
  const axes = (b: DiagramBounds, axis: 0 | 1) =>
    axis === 0 ? [b.left, center(b)[0], b.right] : [b.top, center(b)[1], b.bottom];
  function offset(axis: 0 | 1) {
    const values = box ? axes(box, axis) : [0];
    const delta = point[axis];
    let best = tolerance,
      adjustment = options.grid
        ? Math.round((values[0]! + delta) / DIAGRAM_GRID_SIZE) * DIAGRAM_GRID_SIZE -
          values[0]! -
          delta
        : Math.round(values[0]! + delta) - values[0]! - delta;
    if (options.align)
      for (const target of targets)
        for (const v of axes(target, axis))
          for (const value of values) {
            const diff = v - value - delta;
            if (Math.abs(diff) < best) {
              best = Math.abs(diff);
              adjustment = diff;
              guide[axis === 0 ? "x" : "y"] = v;
            }
          }
    return delta + adjustment;
  }
  return { point: [offset(0), offset(1)] as CanonicalPoint, guide };
}
