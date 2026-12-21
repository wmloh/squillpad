import {
  applyDiagramCommand,
  closestDiagramPathPosition,
  createDiagramAnchorResolver,
  diagramDistance,
  diagramFreeEndpoint,
  diagramPolylineRoute,
  DiagramValidationError,
  diagramPathPoint,
  diagramSegmentPoints,
  diagramPointBounds,
  invertDiagramTransform,
  resolveDiagramConnector,
  suggestDiagramModuleInsertion,
  suggestDiagramOrthogonalRoute,
  transformDiagramPoint,
  type CanonicalPoint,
  type DiagramBounds,
  type DiagramCommand,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramEndpoint,
  type DiagramItem,
  type DiagramPath,
  type DiagramPathPosition,
  diagramConnectorTransform,
} from "@squillpad/core-model";
import { randomId } from "../random-id";
import type { BoundsMap } from "./diagram-layout";

type Resolver = ReturnType<typeof createDiagramAnchorResolver>;
export interface PathHit {
  connector: DiagramConnector;
  path: DiagramPath;
  position: DiagramPathPosition;
  point: CanonicalPoint;
}

export function connectionTargets(
  document: DiagramDocument,
  roots: readonly DiagramItem[],
  resolver: Resolver,
) {
  const modules = roots.filter((i) => i.kind !== "connector");
  const outlines = modules.map((item) => ({
    item,
    bounds: resolver.bounds(item.id, resolver.transforms.get(item.id)),
  }));
  function near([x, y]: CanonicalPoint, b: DiagramBounds, r: number) {
    return x >= b.left - r && x <= b.right + r && y >= b.top - r && y <= b.bottom + r;
  }
  const ports = modules.flatMap((item) =>
    item.ports.map((port) => ({
      endpoint: { kind: "port" as const, itemId: item.id, portId: port.id },
      name: port.name,
      role: port.role,
      point: resolver.resolvePort(item.id, port.id).point,
    })),
  );
  const paths = roots.flatMap((connector) => {
    if (connector.kind !== "connector") return [];
    const path = resolveDiagramConnector(document, connector, resolver).worldPath;
    const bounds = diagramPointBounds(
      path.segments.flatMap((s, i) =>
        diagramSegmentPoints(path.segments[i - 1]?.to ?? path.start, s),
      ),
    );
    return [{ connector, path, bounds }];
  });
  function hitPath(p: CanonicalPoint, zoom: number, exclude?: string): PathHit | undefined {
    let best: PathHit | undefined;
    let distance = Infinity,
      second = Infinity;
    for (const { connector, path, bounds } of paths) {
      if (connector.id === exclude || !near(p, bounds, 9 / zoom)) continue;
      const position = closestDiagramPathPosition(path, p);
      const point = diagramPathPoint(path, position);
      const d = diagramDistance(point, p) * zoom;
      if (
        d > 9 ||
        Math.min(
          diagramDistance(point, path.start),
          diagramDistance(point, path.segments.at(-1)!.to),
        ) *
          zoom <
          6
      )
        continue;
      if (d < distance) {
        second = distance;
        distance = d;
        best = { connector, path, position, point };
      } else second = Math.min(second, d);
    }
    return second - distance < 3 ? undefined : best;
  }
  function anchor(
    p: CanonicalPoint,
    zoom: number,
    magnetic: boolean,
    role: "input" | "output",
    edge: DiagramConnector,
    exclude?: string,
  ): Target {
    let distance = magnetic ? 14 : 5;
    let endpoint: DiagramEndpoint | undefined;
    let preferred = false;
    for (const port of ports) {
      const d = diagramDistance(port.point, p) * zoom;
      if (d < distance || (d === distance && (!preferred || port.role === role))) {
        distance = d;
        endpoint = port.endpoint;
        preferred = port.role === role;
      }
    }
    if (!endpoint) {
      distance = 7;
      for (const { item, bounds } of outlines) {
        if (!near(p, bounds, 7 / zoom)) continue;
        const outline = resolver.nearestPerimeter(item.id, p);
        if (outline.distance * zoom <= distance) {
          distance = outline.distance * zoom;
          endpoint = {
            kind: "perimeter",
            itemId: item.id,
            perimeter: { segment: outline.segment, t: outline.t },
          };
        }
      }
    }
    if (endpoint)
      return { endpoint, hit: undefined, point: resolver.resolveEndpoint(edge, endpoint).point };
    const hit = hitPath(p, zoom, exclude);
    const point = hit?.point ?? p;
    return {
      point,
      endpoint: diagramFreeEndpoint(diagramConnectorTransform(resolver, edge), point),
      hit,
    };
  }
  return { ports, hitPath, anchor };
}
export interface Target {
  point: CanonicalPoint;
  endpoint: DiagramEndpoint;
  hit: PathHit | undefined;
}

/** Snap to an axis or diagonal through a neighboring vertex, within a screen-space radius. */
export function snapConnectorPoint(
  point: CanonicalPoint,
  neighbors: readonly CanonicalPoint[],
  tolerance: number,
): CanonicalPoint {
  let best = point;
  let distance = tolerance;
  if (neighbors.length === 2) {
    const [a, b] = neighbors as readonly [CanonicalPoint, CanonicalPoint];
    for (const candidate of [
      [a[0], b[1]],
      [b[0], a[1]],
    ] as CanonicalPoint[]) {
      const offset = diagramDistance(point, candidate);
      if (offset < distance) {
        best = candidate;
        distance = offset;
      }
    }
    if (best !== point) return best;
  }
  for (const [x, y] of neighbors) {
    const dx = point[0] - x,
      dy = point[1] - y;
    for (const candidate of [
      [point[0], y],
      [x, point[1]],
      [x + (dx + dy) / 2, y + (dx + dy) / 2],
      [x + (dx - dy) / 2, y - (dx - dy) / 2],
    ] as CanonicalPoint[]) {
      const offset = diagramDistance(point, candidate);
      if (offset < distance) {
        best = candidate;
        distance = offset;
      }
    }
  }
  return best;
}

export function snapConnectionTarget(
  target: Target,
  neighbors: readonly CanonicalPoint[],
  tolerance: number,
  edge: DiagramConnector,
  resolver: Resolver,
): Target {
  if (target.hit || target.endpoint.kind === "port") return target;
  const point = snapConnectorPoint(target.point, neighbors, tolerance);
  if (point === target.point) return target;
  if (target.endpoint.kind === "perimeter") {
    const { itemId } = target.endpoint;
    const { segment, t, distance } = resolver.nearestPerimeter(itemId, point);
    if (distance > tolerance / 100) return target;
    const endpoint = { kind: "perimeter" as const, itemId, perimeter: { segment, t } };
    return { ...target, endpoint, point: resolver.resolveEndpoint(edge, endpoint).point };
  }
  return {
    ...target,
    point,
    endpoint: diagramFreeEndpoint(diagramConnectorTransform(resolver, edge), point),
  };
}

/** Remove tiny jogs and straighten near-aligned endpoints while keeping named attachments. */
export function tidyConnector(
  document: DiagramDocument,
  edge: DiagramConnector,
  zoom: number,
): DiagramConnector {
  if (edge.route.kind === "curved") return edge;
  const resolver = createDiagramAnchorResolver(document);
  const { worldPath } = resolveDiagramConnector(document, edge, resolver);
  const points = [worldPath.start, ...worldPath.segments.map((segment) => segment.to)];
  const tolerance = 8 / zoom;
  for (let i = 1; i < points.length - 1; ) {
    const start = points[i - 1]!,
      end = points[i + 1]!;
    const path: DiagramPath = { start, segments: [{ kind: "line", to: end }] };
    const nearest = diagramPathPoint(path, closestDiagramPathPosition(path, points[i]!));
    if (diagramDistance(nearest, points[i]!) <= tolerance) {
      points.splice(i, 1);
      i = Math.max(1, i - 1);
    } else i++;
  }
  let next = edge;
  const targets = connectionTargets(
    document,
    document.items.filter((item) => item.parentId === edge.parentId),
    resolver,
  );
  // Prefer retaining the source when both ends could move.
  for (const side of ["end", "start"] as const) {
    const index = side === "start" ? 0 : points.length - 1;
    const adjacent = points[side === "start" ? 1 : index - 1]!;
    const original: Target = { point: points[index]!, endpoint: next[side], hit: undefined };
    const nearby =
      original.endpoint.kind === "free"
        ? targets.anchor(
            original.point,
            zoom,
            true,
            side === "start" ? "output" : "input",
            next,
            edge.id,
          )
        : original;
    const attached =
      nearby.endpoint.kind !== "free" && diagramDistance(nearby.point, original.point) <= tolerance
        ? nearby
        : original;
    const target = snapConnectionTarget(attached, [adjacent], tolerance, next, resolver);
    points[index] = target.point;
    next = { ...next, [side]: target.endpoint };
  }
  if (edge.route.kind === "straight") return next;
  const inverse = invertDiagramTransform(diagramConnectorTransform(resolver, edge));
  for (let i = 1; i < points.length - 1; i++) {
    points[i] = snapConnectorPoint(points[i]!, [points[i - 1]!, points[i + 1]!], tolerance);
  }
  const local = points.map((point) => transformDiagramPoint(inverse, point));
  return {
    ...next,
    route: diagramPolylineRoute({
      start: local[0]!,
      segments: local.slice(1).map((to) => ({ kind: "line", to })),
    }),
  };
}

export function attach(target: Target, commands: DiagramCommand[]): DiagramEndpoint {
  if (!target.hit) return target.endpoint;
  const { connector, position } = target.hit;
  const junctionId = randomId();
  commands.push({
    kind: "junction",
    id: connector.id,
    secondId: randomId(),
    junctionId,
    position,
    radius: 0,
  });
  return { kind: "port", itemId: junctionId, portId: "center" };
}

export function insertion(
  document: DiagramDocument,
  hit: PathHit,
  moduleId: string,
  edit: DiagramCommand,
) {
  try {
    return planInsertion(document, hit, moduleId, edit);
  } catch (error) {
    // A split can exceed the graph or route limits even when ordinary placement fits.
    if (error instanceof DiagramValidationError) return;
    throw error;
  }
}

// Find the two cuts around the hovered traversal, even on a returning route.
function planInsertion(
  document: DiagramDocument,
  hit: PathHit,
  moduleId: string,
  edit: DiagramCommand,
) {
  const { connector, path, position } = hit;
  if ([connector.start, connector.end].some((e) => e.kind !== "free" && e.itemId === moduleId))
    return;
  const moved = applyDiagramCommand(document, edit);
  const resolver = createDiagramAnchorResolver(moved);
  const inverse = invertDiagramTransform(resolver.transforms.get(moduleId)!);
  const b = resolver.bounds(moduleId);
  function inside(pos: DiagramPathPosition) {
    const [x, y] = transformDiagramPoint(inverse, diagramPathPoint(path, pos));
    return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
  }
  if (!inside(position)) return;
  function cut(direction: 1 | -1) {
    for (let segment = position.segment; path.segments[segment]; segment += direction) {
      let inner = segment === position.segment ? position.t : direction === 1 ? 0 : 1;
      const step = direction / (path.segments[segment]!.kind === "line" ? 1 : 64);
      while (direction === 1 ? inner < 1 : inner > 0) {
        let outer = Math.max(0, Math.min(1, inner + step));
        if (inside({ segment, t: outer })) {
          inner = outer;
          continue;
        }
        for (let i = 0; i < 20; i++) {
          const t = (inner + outer) / 2;
          if (inside({ segment, t })) inner = t;
          else outer = t;
        }
        return { segment, t: inner };
      }
    }
    return undefined;
  }
  const entry = cut(-1),
    exit = cut(1);
  if (!entry || !exit) return;
  const suggestion = suggestDiagramModuleInsertion(moved, connector.id, moduleId, entry, exit);
  const split: DiagramCommand = {
    kind: "insert-on-connector",
    id: connector.id,
    secondId: randomId(),
    ...suggestion,
  };
  const result = applyDiagramCommand(moved, split);
  const anchors = createDiagramAnchorResolver(result);
  const paths = result.items.flatMap((item) =>
    item.kind === "connector" && (item.id === connector.id || item.id === split.secondId)
      ? [resolveDiagramConnector(result, item, anchors).worldPath]
      : [],
  );
  return { commands: [edit, split], paths, id: connector.id };
}

export function routeSuggestion(
  document: DiagramDocument,
  edge: DiagramConnector,
  bounds: BoundsMap,
  resolver = createDiagramAnchorResolver(document),
) {
  const inverse = invertDiagramTransform(diagramConnectorTransform(resolver, edge));
  const path = resolveDiagramConnector(document, edge, resolver).localPath;
  const obstacles = document.items.flatMap((item) => {
    if (
      item.parentId !== edge.parentId ||
      item.kind === "connector" ||
      (item.kind === "node" && item.geometry.kind === "junction") ||
      [edge.start, edge.end].some((e) => e.kind !== "free" && e.itemId === item.id)
    )
      return [];
    const b = bounds.get(item.id)!;
    return [
      diagramPointBounds(
        [b.left, b.right].flatMap((x) =>
          [b.top, b.bottom].map((y) => transformDiagramPoint(inverse, [x, y])),
        ),
      ),
    ];
  });
  return suggestDiagramOrthogonalRoute(
    path.start,
    path.segments.at(-1)!.to,
    obstacles,
    edge.route.kind === "orthogonal" || edge.route.kind === "polyline" ? edge.route.bends : [],
  );
}
