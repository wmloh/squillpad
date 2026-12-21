import type { CanonicalPoint } from "./canonical-format.js";
import {
  DIAGRAM_IDENTITY,
  composeDiagramTransforms,
  diagramWorldTransforms,
  invertDiagramTransform,
  transformDiagramPoint,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramEndpoint,
  type DiagramGeometry,
  type DiagramModule,
  type DiagramPerimeter,
  type DiagramPort,
  type DiagramTransform,
} from "./diagram-model.js";
import {
  closestDiagramParameter,
  diagramBezierPoint,
  diagramDistance,
  diagramPointBounds,
  diagramSegmentPoints,
  type DiagramBounds,
} from "./diagram-path.js";

interface OutlineSegment {
  readonly point: (t: number) => CanonicalPoint;
  readonly extrema: (transform: DiagramTransform) => readonly CanonicalPoint[];
  readonly linear: boolean;
}

function bezierOutline(points: readonly CanonicalPoint[]): OutlineSegment {
  return {
    linear: points.length === 2,
    point: (t) => diagramBezierPoint(points, t),
    extrema: (transform) => {
      const world = points.map((point) => transformDiagramPoint(transform, point));
      const parameters = [0, 1];
      const add = (t: number) => {
        if (t > 0 && t < 1) parameters.push(t);
      };
      for (const axis of [0, 1] as const) {
        const [p0, p1, p2, p3] = world.map((point) => point[axis]);
        if (p2 === undefined) continue;
        const c = p1! - p0!;
        const b = p2 - 2 * p1! + p0!;
        if (p3 === undefined) add(-c / b);
        else {
          const a = p3 - 3 * p2 + 3 * p1! - p0!;
          if (a === 0) add(-c / (2 * b));
          else {
            const discriminant = b * b - a * c;
            if (discriminant >= 0) {
              add((-b - Math.sqrt(discriminant)) / a);
              add((-b + Math.sqrt(discriminant)) / a);
            }
          }
        }
      }
      return parameters.map((t) => diagramBezierPoint(world, t));
    },
  };
}

function arcOutline(
  center: CanonicalPoint,
  rx: number,
  ry: number,
  start: number,
  sweep: number,
): OutlineSegment {
  const point = (t: number): CanonicalPoint => {
    const angle = start + sweep * t;
    return [center[0] + rx * Math.cos(angle), center[1] + ry * Math.sin(angle)];
  };
  return {
    point,
    linear: false,
    extrema: ([a, b, c, d, e, f]) => {
      const angles = [start, start + sweep];
      for (const angle of [Math.atan2(c * ry, a * rx), Math.atan2(d * ry, b * rx)]) {
        for (let k = -2; k <= 4; k++) {
          const candidate = angle + k * Math.PI;
          if (candidate > start && candidate < start + sweep) angles.push(candidate);
        }
      }
      return angles.map((angle) =>
        transformDiagramPoint([a, b, c, d, e, f], point((angle - start) / sweep)),
      );
    },
  };
}

function polygonOutline(points: readonly CanonicalPoint[]): readonly OutlineSegment[] {
  return points.map((point, index) => bezierOutline([point, points[(index + 1) % points.length]!]));
}

function rectangleOutline(
  { left, top, right, bottom }: DiagramBounds,
  radius = 0,
): readonly OutlineSegment[] {
  if (radius === 0)
    return polygonOutline([
      [left, top],
      [right, top],
      [right, bottom],
      [left, bottom],
    ]);
  const r = radius;
  return [
    bezierOutline([
      [left + r, top],
      [right - r, top],
    ]),
    arcOutline([right - r, top + r], r, r, -Math.PI / 2, Math.PI / 2),
    bezierOutline([
      [right, top + r],
      [right, bottom - r],
    ]),
    arcOutline([right - r, bottom - r], r, r, 0, Math.PI / 2),
    bezierOutline([
      [right - r, bottom],
      [left + r, bottom],
    ]),
    arcOutline([left + r, bottom - r], r, r, Math.PI / 2, Math.PI / 2),
    bezierOutline([
      [left, bottom - r],
      [left, top + r],
    ]),
    arcOutline([left + r, top + r], r, r, Math.PI, Math.PI / 2),
  ];
}

function geometryOutline(geometry: DiagramGeometry): readonly OutlineSegment[] {
  switch (geometry.kind) {
    case "rectangle":
    case "text":
      return rectangleOutline(
        { left: 0, top: 0, right: geometry.width, bottom: geometry.height },
        geometry.kind === "rectangle" ? geometry.radius : 0,
      );
    case "ellipse":
      return [
        arcOutline(
          [geometry.width / 2, geometry.height / 2],
          geometry.width / 2,
          geometry.height / 2,
          -Math.PI / 2,
          2 * Math.PI,
        ),
      ];
    case "junction":
      return [arcOutline([0, 0], geometry.radius, geometry.radius, -Math.PI / 2, 2 * Math.PI)];
    case "polygon":
      return polygonOutline(geometry.points);
    case "path": {
      const segments = geometry.segments.map((segment, index) =>
        bezierOutline(
          diagramSegmentPoints(geometry.segments[index - 1]?.to ?? geometry.start, segment),
        ),
      );
      if (geometry.closed)
        segments.push(bezierOutline([geometry.segments.at(-1)!.to, geometry.start]));
      return segments;
    }
  }
}

function nearestOutline(
  outline: readonly OutlineSegment[],
  target: CanonicalPoint,
  transform: DiagramTransform,
): DiagramPerimeter & { readonly distance: number } {
  let best = { segment: 0, t: 0, distance: Infinity };
  for (const [index, segment] of outline.entries()) {
    const point = (t: number) => transformDiagramPoint(transform, segment.point(t));
    const t = closestDiagramParameter(point, target, segment.linear);
    const distance = diagramDistance(point(t), target);
    if (distance < best.distance) best = { segment: index, t, distance };
  }
  return best;
}

export interface DiagramAnchor {
  readonly point: CanonicalPoint;
  /** Unit direction in document coordinates, when a port specifies one. */
  readonly direction?: CanonicalPoint;
}

/** Reuse for one document snapshot while resolving multiple connectors or hit targets. */
export function createDiagramAnchorResolver(document: DiagramDocument) {
  const transforms = diagramWorldTransforms(document);
  const modules = new Map(
    document.items
      .filter((item): item is DiagramModule => item.kind !== "connector")
      .map((item) => [item.id, item]),
  );
  const outlines = new Map<string, readonly OutlineSegment[]>();
  const children = new Map<string, DiagramModule[]>();
  for (const module of modules.values()) {
    if (module.parentId === null) continue;
    const siblings = children.get(module.parentId) ?? [];
    siblings.push(module);
    children.set(module.parentId, siblings);
  }

  function moduleById(id: string): DiagramModule {
    const module = modules.get(id);
    if (!module) throw new Error("Unknown diagram module: " + id);
    return module;
  }

  // Groups use the local bounds of descendant node outlines. Connectors and labels
  // cannot change those bounds, so an attachment to a group cannot depend on itself.
  function descendantExtrema(module: DiagramModule, transform: DiagramTransform): CanonicalPoint[] {
    if (module.kind === "node")
      return geometryOutline(module.geometry).flatMap((segment) => segment.extrema(transform));
    return (children.get(module.id) ?? []).flatMap((child) =>
      descendantExtrema(child, composeDiagramTransforms(transform, child.transform)),
    );
  }

  function outline(module: DiagramModule): readonly OutlineSegment[] {
    const cached = outlines.get(module.id);
    if (cached) return cached;
    const result =
      module.kind === "node"
        ? geometryOutline(module.geometry)
        : rectangleOutline(diagramPointBounds(descendantExtrema(module, DIAGRAM_IDENTITY)));
    outlines.set(module.id, result);
    return result;
  }

  function bounds(id: string, transform = DIAGRAM_IDENTITY): DiagramBounds {
    return diagramPointBounds(
      outline(moduleById(id)).flatMap((segment) => segment.extrema(transform)),
    );
  }

  function perimeterPoint(module: DiagramModule, perimeter: DiagramPerimeter): CanonicalPoint {
    const segment = outline(module)[perimeter.segment];
    if (!segment || !Number.isFinite(perimeter.t) || perimeter.t < 0 || perimeter.t > 1)
      throw new Error("Invalid module perimeter position");
    return segment.point(perimeter.t);
  }

  function portAnchor(module: DiagramModule, port: DiagramPort): DiagramAnchor {
    const world = transforms.get(module.id)!;
    const location = port.location;
    let anchor: DiagramAnchor;
    if (location.kind === "binding") {
      anchor = resolvePort(location.itemId, location.portId);
    } else {
      let point: CanonicalPoint;
      if (location.kind === "point") point = location.point;
      else if (location.kind === "perimeter") point = perimeterPoint(module, location.perimeter);
      else {
        const { left, top, right, bottom } = bounds(module.id);
        point = [
          left + (right - left) * location.point[0],
          top + (bottom - top) * location.point[1],
        ];
      }
      anchor = { point: transformDiagramPoint(world, point) };
    }
    if (!port.direction) return anchor;
    const [a, b, c, d] = world;
    const [x, y] = port.direction;
    const dx = a * x + c * y,
      dy = b * x + d * y;
    const length = Math.hypot(dx, dy);
    return { point: anchor.point, direction: [dx / length, dy / length] };
  }

  function resolvePort(itemId: string, portId: string): DiagramAnchor {
    const module = moduleById(itemId);
    const port = module.ports.find((port) => port.id === portId);
    if (!port) throw new Error("Unknown diagram port: " + portId);
    return portAnchor(module, port);
  }

  function resolveEndpoint(connector: DiagramConnector, endpoint: DiagramEndpoint): DiagramAnchor {
    if (endpoint.kind === "free") {
      const parent =
        connector.parentId === null ? DIAGRAM_IDENTITY : transforms.get(connector.parentId)!;
      return {
        point: transformDiagramPoint(
          composeDiagramTransforms(parent, connector.transform),
          endpoint.point,
        ),
      };
    }
    if (endpoint.kind === "port") return resolvePort(endpoint.itemId, endpoint.portId);
    const module = moduleById(endpoint.itemId);
    return {
      point: transformDiagramPoint(
        transforms.get(module.id)!,
        perimeterPoint(module, endpoint.perimeter),
      ),
    };
  }

  function nearestPerimeter(itemId: string, point: CanonicalPoint) {
    return nearestOutline(outline(moduleById(itemId)), point, transforms.get(itemId)!);
  }

  /** Explicit port overrides remain available; proximity is measured after all transforms. */
  function nearestPort(itemId: string, point: CanonicalPoint, role: "input" | "output") {
    const module = moduleById(itemId);
    const candidates = module.ports.map((port) => ({ port, anchor: portAnchor(module, port) }));
    return candidates
      .map(({ port, anchor }) => ({
        port,
        anchor,
        distance: diagramDistance(point, anchor.point),
      }))
      .sort(
        (a, b) =>
          a.distance - b.distance || Number(b.port.role === role) - Number(a.port.role === role),
      )[0];
  }

  return { transforms, bounds, resolvePort, resolveEndpoint, nearestPerimeter, nearestPort };
}

/** Default recommendations lie on the actual outline; junctions connect at their center. */
export function recommendedDiagramPorts(geometry: DiagramGeometry): readonly DiagramPort[] {
  if (geometry.kind === "junction")
    return [
      { id: "center", name: "Center", role: "either", location: { kind: "point", point: [0, 0] } },
    ];
  const outline = geometryOutline(geometry);
  const { left, top, right, bottom } = diagramPointBounds(
    outline.flatMap((segment) => segment.extrema(DIAGRAM_IDENTITY)),
  );
  const cx = (left + right) / 2,
    cy = (top + bottom) / 2;
  const recommendations: readonly {
    id: string;
    name: string;
    direction: CanonicalPoint;
    target: CanonicalPoint;
  }[] = [
    { id: "top", name: "Top", direction: [0, -1], target: [cx, top] },
    { id: "right", name: "Right", direction: [1, 0], target: [right, cy] },
    { id: "bottom", name: "Bottom", direction: [0, 1], target: [cx, bottom] },
    { id: "left", name: "Left", direction: [-1, 0], target: [left, cy] },
  ];
  return recommendations.map(({ id, name, direction, target }) => {
    const { segment, t } = nearestOutline(outline, target, DIAGRAM_IDENTITY);
    return {
      id,
      name,
      role: "either",
      direction,
      location: { kind: "perimeter", perimeter: { segment, t } },
    };
  });
}

export function diagramFreeEndpoint(
  transform: DiagramTransform,
  worldPoint: CanonicalPoint,
): DiagramEndpoint {
  return {
    kind: "free",
    point: transformDiagramPoint(invertDiagramTransform(transform), worldPoint),
  };
}
