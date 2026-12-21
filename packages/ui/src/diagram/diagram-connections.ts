import {
  applyDiagramCommand,
  closestDiagramPathPosition,
  createDiagramAnchorResolver,
  diagramDistance,
  diagramFreeEndpoint,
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

export function attach(
  target: Target,
  commands: DiagramCommand[],
  marked: boolean,
): DiagramEndpoint {
  if (!target.hit) return target.endpoint;
  const { connector, position } = target.hit;
  const junctionId = randomId();
  commands.push({
    kind: "junction",
    id: connector.id,
    secondId: randomId(),
    junctionId,
    position,
    radius: marked ? 4 : 0,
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
) {
  const resolver = createDiagramAnchorResolver(document);
  const inverse = invertDiagramTransform(resolver.transforms.get(edge.id)!);
  const path = resolveDiagramConnector(document, edge, resolver).localPath;
  const obstacles = document.items.flatMap((item) => {
    if (
      item.parentId !== edge.parentId ||
      item.kind === "connector" ||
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
    edge.route.kind === "orthogonal" ? edge.route.bends : [],
  );
}
