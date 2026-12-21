import type { CanonicalPoint } from "./canonical-format.js";
import { createDiagramAnchorResolver } from "./diagram-anchors.js";
import {
  DIAGRAM_IDENTITY,
  composeDiagramTransforms,
  invertDiagramTransform,
  transformDiagramPoint,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramRoute,
} from "./diagram-model.js";
import {
  diagramDistance,
  diagramPathPoint,
  diagramPathPositionAtFraction,
  transformDiagramPath,
  type DiagramBounds,
  type DiagramPath,
} from "./diagram-path.js";
import { DIAGRAM_LIMITS } from "./diagram-validation.js";

export function diagramConnectorTransform(
  resolver: ReturnType<typeof createDiagramAnchorResolver>,
  connector: DiagramConnector,
) {
  return composeDiagramTransforms(
    connector.parentId === null ? DIAGRAM_IDENTITY : resolver.transforms.get(connector.parentId)!,
    connector.transform,
  );
}

function orthogonalPoints(points: readonly CanonicalPoint[]): CanonicalPoint[] {
  const result = [points[0]!];
  for (const next of points.slice(1)) {
    const previous = result.at(-1)!;
    if (previous[0] !== next[0] && previous[1] !== next[1]) result.push([next[0], previous[1]]);
    if (diagramDistance(result.at(-1)!, next) > 0) result.push(next);
  }
  return result;
}

export interface ResolvedDiagramConnector {
  readonly localPath: DiagramPath;
  readonly worldPath: DiagramPath;
  readonly startMarker: DiagramConnector["startMarker"];
  readonly endMarker: DiagramConnector["endMarker"];
  readonly style: DiagramConnector["style"];
  readonly label?: {
    readonly point: CanonicalPoint;
    readonly text: NonNullable<DiagramConnector["label"]>["text"];
  };
}

/** Endpoints track their attachments. Bends and cubic handles stay in connector-local coordinates. */
export function resolveDiagramConnector(
  document: DiagramDocument,
  connector: DiagramConnector,
  resolver = createDiagramAnchorResolver(document),
): ResolvedDiagramConnector {
  const transform = diagramConnectorTransform(resolver, connector);
  const inverse = invertDiagramTransform(transform);
  const point = (endpoint: DiagramConnector["start"]) =>
    endpoint.kind === "free"
      ? endpoint.point
      : transformDiagramPoint(inverse, resolver.resolveEndpoint(connector, endpoint).point);
  const start = point(connector.start),
    end = point(connector.end);
  const route = connector.route;
  let localPath: DiagramPath;
  if (route.kind === "curved") {
    localPath = {
      start,
      segments: route.controls.map(([control1, control2], index) => ({
        kind: "cubic",
        control1,
        control2,
        to: route.knots[index] ?? end,
      })),
    };
  } else {
    const points =
      route.kind === "straight"
        ? [start, end]
        : route.kind === "polyline"
          ? [start, ...route.bends, end]
          : orthogonalPoints([start, ...route.bends, end]);
    localPath = {
      start,
      segments: (points.length === 1 ? [end] : points.slice(1)).map((to) => ({ kind: "line", to })),
    };
  }
  const result = {
    localPath,
    worldPath: transformDiagramPath(localPath, transform),
    style: connector.style,
    startMarker: connector.startMarker,
    endMarker: connector.endMarker,
  };
  if (!connector.label) return result;
  const anchor = diagramPathPoint(
    localPath,
    diagramPathPositionAtFraction(localPath, connector.label.t),
  );
  const [dx, dy] = connector.label.offset;
  return {
    ...result,
    label: {
      point: transformDiagramPoint(transform, [anchor[0] + dx, anchor[1] + dy]),
      text: connector.label.text,
    },
  };
}

export type DiagramRouteHandle =
  | { readonly kind: "bend" | "knot"; readonly index: number }
  | { readonly kind: "control"; readonly segment: number; readonly control: 0 | 1 };

export function diagramRouteHandles(
  route: DiagramRoute,
): readonly { readonly handle: DiagramRouteHandle; readonly point: CanonicalPoint }[] {
  if (route.kind === "straight") return [];
  if (route.kind === "orthogonal" || route.kind === "polyline")
    return route.bends.map((point, index) => ({ handle: { kind: "bend", index }, point }));
  return [
    ...route.knots.map((point, index) => ({ handle: { kind: "knot" as const, index }, point })),
    ...route.controls.flatMap(([first, second], segment) => [
      { handle: { kind: "control" as const, segment, control: 0 as const }, point: first },
      { handle: { kind: "control" as const, segment, control: 1 as const }, point: second },
    ]),
  ];
}

export function moveDiagramRouteHandle(
  route: DiagramRoute,
  handle: DiagramRouteHandle,
  point: CanonicalPoint,
): DiagramRoute {
  if (
    (route.kind === "orthogonal" || route.kind === "polyline") &&
    handle.kind === "bend" &&
    route.bends[handle.index]
  )
    return {
      ...route,
      bends: route.bends.map((bend, index) => (index === handle.index ? point : bend)),
    };
  if (route.kind === "curved" && handle.kind === "knot" && route.knots[handle.index])
    return {
      ...route,
      knots: route.knots.map((knot, index) => (index === handle.index ? point : knot)),
    };
  if (
    route.kind === "curved" &&
    handle.kind === "control" &&
    route.controls[handle.segment]?.[handle.control]
  )
    return {
      ...route,
      controls: route.controls.map((pair, index) =>
        index !== handle.segment
          ? pair
          : handle.control === 0
            ? [point, pair[1]]
            : [pair[0], point],
      ),
    };
  throw new Error("Unknown diagram route handle");
}

/** Explicit mode conversion resets route handles from the currently resolved endpoints. */
export function defaultDiagramRoute(
  kind: DiagramRoute["kind"],
  start: CanonicalPoint,
  end: CanonicalPoint,
): DiagramRoute {
  if (kind === "straight") return { kind };
  if (kind === "orthogonal" || kind === "polyline") {
    const middle = (start[0] + end[0]) / 2;
    const bends: CanonicalPoint[] = [
      [middle, start[1]],
      [middle, end[1]],
    ];
    return {
      kind,
      bends: kind === "polyline" ? orthogonalPoints([start, ...bends, end]).slice(1, -1) : bends,
    };
  }
  const dx = (end[0] - start[0]) / 2;
  return {
    kind,
    knots: [],
    controls: [
      [
        [start[0] + dx, start[1]],
        [end[0] - dx, end[1]],
      ],
    ],
  };
}

/** Materialize the displayed corners, including implicit corners of legacy elbow routes. */
export function diagramPolylineRoute(
  path: DiagramPath,
): Extract<DiagramRoute, { kind: "polyline" }> {
  return { kind: "polyline", bends: path.segments.slice(0, -1).map((segment) => segment.to) };
}

function inside(point: CanonicalPoint, bounds: DiagramBounds): boolean {
  return (
    point[0] > bounds.left &&
    point[0] < bounds.right &&
    point[1] > bounds.top &&
    point[1] < bounds.bottom
  );
}

function clearSegment(
  a: CanonicalPoint,
  b: CanonicalPoint,
  obstacles: readonly DiagramBounds[],
): boolean {
  const left = Math.min(a[0], b[0]),
    right = Math.max(a[0], b[0]);
  const top = Math.min(a[1], b[1]),
    bottom = Math.max(a[1], b[1]);
  return !obstacles.some(
    (box) => right > box.left && left < box.right && bottom > box.top && top < box.bottom,
  );
}

/** A rectilinear visibility grid can route around intersecting and overlapping boxes. */
function routeLeg(
  start: CanonicalPoint,
  end: CanonicalPoint,
  boxes: readonly DiagramBounds[],
): readonly CanonicalPoint[] | undefined {
  if (boxes.some((box) => inside(start, box) || inside(end, box))) return undefined;
  for (const corner of [
    [end[0], start[1]],
    [start[0], end[1]],
  ] as const) {
    if (clearSegment(start, corner, boxes) && clearSegment(corner, end, boxes))
      return orthogonalPoints([start, corner, end]);
  }
  const xs = [...new Set([start[0], end[0], ...boxes.flatMap((b) => [b.left, b.right])])].sort(
    (a, b) => a - b,
  );
  const ys = [...new Set([start[1], end[1], ...boxes.flatMap((b) => [b.top, b.bottom])])].sort(
    (a, b) => a - b,
  );
  // Keep interactive suggestions bounded; callers can retry with nearby obstacles.
  if (xs.length * ys.length > 40_000) return undefined;
  const index = (x: number, y: number) => y * xs.length + x;
  const point = (id: number): CanonicalPoint => [
    xs[id % xs.length]!,
    ys[Math.floor(id / xs.length)]!,
  ];
  const source = index(xs.indexOf(start[0]), ys.indexOf(start[1]));
  const target = index(xs.indexOf(end[0]), ys.indexOf(end[1]));
  const parent = new Map<number, number>([[source, source]]);
  const queue = [source];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head]!;
    if (current === target) {
      const route = [end];
      for (let id = target; id !== source; ) {
        id = parent.get(id)!;
        route.push(point(id));
      }
      return route.reverse();
    }
    const x = current % xs.length,
      y = Math.floor(current / xs.length);
    for (const [nx, ny] of [
      [x + 1, y],
      [x - 1, y],
      [x, y + 1],
      [x, y - 1],
    ] as const) {
      if (nx < 0 || nx >= xs.length || ny < 0 || ny >= ys.length) continue;
      const next = index(nx, ny);
      if (parent.has(next) || !clearSegment(point(current), point(next), boxes)) continue;
      parent.set(next, current);
      queue.push(next);
    }
  }
  return undefined;
}

/** Returns a connector-local route proposal from caller-supplied obstacle bounds.
 * Exclude endpoint modules; existing bends are mandatory waypoints in order.
 */
export function suggestDiagramOrthogonalRoute(
  start: CanonicalPoint,
  end: CanonicalPoint,
  obstacles: readonly DiagramBounds[],
  waypoints: readonly CanonicalPoint[] = [],
  clearance = 8,
): Extract<DiagramRoute, { kind: "orthogonal" }> | undefined {
  if (!Number.isFinite(clearance) || clearance < 0) throw new Error("Invalid route clearance");
  const boxes = obstacles.map(({ left, right, top, bottom }) => ({
    left: left - clearance,
    right: right + clearance,
    top: top - clearance,
    bottom: bottom + clearance,
  }));
  const targets = [...waypoints, end];
  const bends: CanonicalPoint[] = [];
  let previous = start;
  for (const [index, target] of targets.entries()) {
    const leg = routeLeg(previous, target, boxes);
    if (!leg) return undefined;
    const points = leg.filter((point, index) => {
      const a = leg[index - 1],
        b = leg[index + 1];
      return (
        !a ||
        !b ||
        !((a[0] === point[0] && point[0] === b[0]) || (a[1] === point[1] && point[1] === b[1]))
      );
    });
    bends.push(...points.slice(1, -1));
    if (index < waypoints.length) bends.push(target);
    previous = target;
  }
  if (bends.length > DIAGRAM_LIMITS.pathSegments) return undefined;
  return { kind: "orthogonal", bends };
}
