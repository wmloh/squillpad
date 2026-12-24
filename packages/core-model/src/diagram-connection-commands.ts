import type { CanonicalPoint } from "./canonical-format.js";
import { createDiagramAnchorResolver } from "./diagram-anchors.js";
import {
  DIAGRAM_IDENTITY,
  composeDiagramTransforms,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramEndpoint,
  type DiagramItem,
  type DiagramModule,
  type DiagramNode,
  type DiagramRoute,
  type DiagramStyle,
} from "./diagram-model.js";
import {
  closestDiagramPathPosition,
  diagramDistance,
  diagramPathFraction,
  diagramPathLength,
  diagramPathPoint,
  diagramPathPositionAtFraction,
  interpolateDiagramPoint,
  splitDiagramPath,
  type DiagramPath,
  type DiagramPathPosition,
} from "./diagram-path.js";
import { defaultDiagramRoute, resolveDiagramConnector } from "./diagram-routing.js";
import { diagramStrokeChoice, setDiagramFill } from "./diagram-colors.js";
import { assertDiagramDocument } from "./diagram-validation.js";

export interface DiagramConnection {
  readonly id: string;
  readonly parentId: string | null;
  readonly start: DiagramEndpoint;
  readonly end: DiagramEndpoint;
  readonly routeKind: DiagramRoute["kind"];
  readonly style: DiagramStyle;
  readonly startMarker?: DiagramConnector["startMarker"];
  readonly endMarker?: DiagramConnector["endMarker"];
}

export type DiagramModuleEndpoint = Exclude<DiagramEndpoint, { kind: "free" }>;

export type DiagramConnectionCommand =
  | ({ readonly kind: "connect" } & DiagramConnection)
  | {
      readonly kind: "reconnect";
      readonly id: string;
      readonly side: "start" | "end";
      readonly endpoint: DiagramEndpoint;
    }
  | { readonly kind: "route"; readonly id: string; readonly route: DiagramRoute }
  | {
      readonly kind: "insert-on-connector";
      readonly id: string;
      readonly secondId: string;
      /** The module may already exist, or be inserted with these items in the same edit. */
      readonly items?: readonly DiagramItem[];
      readonly entry: DiagramModuleEndpoint;
      readonly exit: DiagramModuleEndpoint;
      readonly entryPosition: DiagramPathPosition;
      readonly exitPosition: DiagramPathPosition;
    }
  | {
      readonly kind: "junction";
      readonly id: string;
      readonly secondId: string;
      readonly junctionId: string;
      readonly position: DiagramPathPosition;
      /** Zero is an unmarked junction; all connections attach to the center. */
      readonly radius: number;
      /** An optional additional incoming or outgoing connection to the junction. */
      readonly branch?: Omit<DiagramConnection, "start" | "end"> & {
        readonly side: "incoming" | "outgoing";
        readonly endpoint: DiagramEndpoint;
      };
    };

function connectorById(document: DiagramDocument, id: string): DiagramConnector {
  const item = document.items.find((item) => item.id === id);
  if (item?.kind !== "connector") throw new Error("Unknown diagram connector: " + id);
  return item;
}

/**
 * Propose attachments for a module placed over a route interval. The preview
 * document may include an uncommitted module; the command still takes explicit endpoints.
 */
export function suggestDiagramModuleInsertion(
  document: DiagramDocument,
  connectorId: string,
  moduleId: string,
  entryPosition: DiagramPathPosition,
  exitPosition: DiagramPathPosition,
): {
  readonly entry: DiagramModuleEndpoint;
  readonly exit: DiagramModuleEndpoint;
  readonly entryPosition: DiagramPathPosition;
  readonly exitPosition: DiagramPathPosition;
} {
  const connector = connectorById(document, connectorId);
  const module = document.items.find(
    (item): item is DiagramModule => item.id === moduleId && item.kind !== "connector",
  );
  if (!module) throw new Error("Unknown insertion module");
  const resolver = createDiagramAnchorResolver(document);
  const path = resolveDiagramConnector(document, connector, resolver).worldPath;
  const entryPoint = diagramPathPoint(path, entryPosition);
  const exitPoint = diagramPathPoint(path, exitPosition);
  const candidates = module.ports.map((port) => ({
    port,
    point: resolver.resolvePort(moduleId, port.id).point,
  }));
  let entry: DiagramModuleEndpoint;
  let exit: DiagramModuleEndpoint;
  if (candidates.length === 0) {
    const attachment = (point: CanonicalPoint): DiagramModuleEndpoint => {
      const { segment, t } = resolver.nearestPerimeter(moduleId, point);
      return { kind: "perimeter", itemId: moduleId, perimeter: { segment, t } };
    };
    entry = attachment(entryPoint);
    exit = attachment(exitPoint);
  } else {
    let bestDistance = Infinity;
    let bestRole = -1;
    let pair = [candidates[0]!.port, candidates[0]!.port] as const;
    for (const input of candidates) {
      for (const output of candidates) {
        if (candidates.length > 1 && input.port.id === output.port.id) continue;
        const distance =
          diagramDistance(input.point, entryPoint) + diagramDistance(output.point, exitPoint);
        const role = Number(input.port.role !== "output") + Number(output.port.role !== "input");
        if (distance < bestDistance || (distance === bestDistance && role > bestRole)) {
          bestDistance = distance;
          bestRole = role;
          pair = [input.port, output.port];
        }
      }
    }
    entry = { kind: "port", itemId: moduleId, portId: pair[0].id };
    exit = { kind: "port", itemId: moduleId, portId: pair[1].id };
  }
  return { entry, exit, entryPosition, exitPosition };
}

/** Free endpoints in a quick connection use its parent coordinate system. */
function quickConnection(document: DiagramDocument, options: DiagramConnection): DiagramConnector {
  const connector: DiagramConnector = {
    kind: "connector",
    id: options.id,
    parentId: options.parentId,
    transform: DIAGRAM_IDENTITY,
    start: options.start,
    end: options.end,
    route: { kind: "straight" },
    style: options.style,
    startMarker: options.startMarker ?? "none",
    endMarker: options.endMarker ?? "arrow",
  };
  const path = resolveDiagramConnector(document, connector).localPath;
  return {
    ...connector,
    route: defaultDiagramRoute(options.routeKind, path.start, path.segments.at(-1)!.to),
  };
}

function samePoint(a: CanonicalPoint, b: CanonicalPoint): boolean {
  return diagramDistance(a, b) <= 1e-9;
}

/** Preserve explicit geometry outside the cut, extending it to the new attachment as needed. */
function splitRoute(
  route: DiagramRoute,
  path: DiagramPath,
  start: CanonicalPoint,
  end: CanonicalPoint,
): DiagramRoute {
  if (route.kind === "straight") return route;
  if (route.kind === "orthogonal" || route.kind === "polyline") {
    const bends = [path.start, ...path.segments.map((segment) => segment.to)];
    if (samePoint(bends[0]!, start)) bends.shift();
    if (bends.length && samePoint(bends.at(-1)!, end)) bends.pop();
    return { kind: route.kind, bends };
  }
  const segments = path.segments.map((segment) => {
    if (segment.kind !== "cubic") throw new Error("Expected a cubic connector");
    return segment;
  });
  const line = (a: CanonicalPoint, b: CanonicalPoint) => ({
    kind: "cubic" as const,
    control1: interpolateDiagramPoint(a, b, 1 / 3),
    control2: interpolateDiagramPoint(a, b, 2 / 3),
    to: b,
  });
  if (!samePoint(start, path.start)) segments.unshift(line(start, path.start));
  const last = segments.at(-1)?.to ?? path.start;
  if (!samePoint(last, end)) segments.push(line(last, end));
  if (segments.length === 0) segments.push(line(start, end));
  return {
    kind: "curved",
    knots: segments.slice(0, -1).map((segment) => segment.to),
    controls: segments.map((segment) => [segment.control1, segment.control2]),
  };
}

function splitConnector(
  document: DiagramDocument,
  connector: DiagramConnector,
  secondId: string,
  entry: DiagramModuleEndpoint,
  exit: DiagramModuleEndpoint,
  entryPosition: DiagramPathPosition,
  exitPosition: DiagramPathPosition,
): readonly DiagramItem[] {
  if (entry.itemId !== exit.itemId) throw new Error("Connector insertion requires one module");
  const module = document.items.find(
    (item): item is DiagramModule => item.id === entry.itemId && item.kind !== "connector",
  );
  if (!module) throw new Error("Unknown insertion module");
  if (document.items.some((item) => item.id === secondId))
    throw new Error("Connector ID already exists");
  const resolver = createDiagramAnchorResolver(document);
  const original = resolveDiagramConnector(document, connector, resolver).localPath;
  const entryFraction = diagramPathFraction(original, entryPosition);
  const exitFraction = diagramPathFraction(original, exitPosition);
  if (entryPosition.segment + entryPosition.t > exitPosition.segment + exitPosition.t)
    throw new Error("Connector insertion positions are reversed");
  if (entryFraction <= 0 || exitFraction >= 1)
    throw new Error("Connector insertion requires interior path positions");

  const [before] = splitDiagramPath(original, entryPosition);
  const [, after] = splitDiagramPath(original, exitPosition);
  const { label, ...base } = connector;
  let first: DiagramConnector = { ...base, end: entry, endMarker: "none" };
  let second: DiagramConnector = { ...base, id: secondId, start: exit, startMarker: "none" };

  const firstEndpoints = resolveDiagramConnector(
    document,
    { ...first, route: { kind: "straight" } },
    resolver,
  ).localPath;
  const secondEndpoints = resolveDiagramConnector(
    document,
    { ...second, route: { kind: "straight" } },
    resolver,
  ).localPath;
  first = {
    ...first,
    route: splitRoute(
      connector.route,
      before,
      firstEndpoints.start,
      firstEndpoints.segments[0]!.to,
    ),
  };
  second = {
    ...second,
    route: splitRoute(
      connector.route,
      after,
      secondEndpoints.start,
      secondEndpoints.segments[0]!.to,
    ),
  };

  if (label) {
    // Preserve the label's prior attachment point on the retained route. When the
    // removed section contained it, attach it to the nearer cut.
    const keepFirst = label.t <= (entryFraction + exitFraction) / 2;
    const preservedFraction = keepFirst
      ? Math.min(label.t, entryFraction)
      : Math.max(label.t, exitFraction);
    const point = diagramPathPoint(
      original,
      diagramPathPositionAtFraction(original, preservedFraction),
    );
    const chosen = keepFirst ? first : second;
    const path = resolveDiagramConnector(document, chosen, resolver).localPath;
    // Measure from the original outer endpoint, so a crossing on the retained
    // route does not move a label to a different traversal of the same point.
    const length = diagramPathLength(path);
    const originalLength = diagramPathLength(original);
    const distance = originalLength * (keepFirst ? preservedFraction : 1 - preservedFraction);
    const t =
      connector.route.kind === "straight"
        ? diagramPathFraction(path, closestDiagramPathPosition(path, point))
        : length === 0
          ? 0
          : keepFirst
            ? distance / length
            : 1 - distance / length;
    const annotated = { ...chosen, label: { ...label, t: Math.max(0, Math.min(1, t)) } };
    if (keepFirst) first = annotated;
    else second = annotated;
  }
  return document.items.flatMap((item) => (item.id === connector.id ? [first, second] : [item]));
}

export function applyDiagramConnectionCommand(
  document: DiagramDocument,
  command: DiagramConnectionCommand,
): readonly DiagramItem[] {
  if (command.kind === "connect") return [...document.items, quickConnection(document, command)];
  const connector = connectorById(document, command.id);
  if (command.kind === "reconnect" || command.kind === "route") {
    const replacement =
      command.kind === "route"
        ? { ...connector, route: command.route }
        : { ...connector, [command.side]: command.endpoint };
    return document.items.map((item) => (item.id === connector.id ? replacement : item));
  }
  if (command.kind === "insert-on-connector") {
    const expanded = { ...document, items: [...document.items, ...(command.items ?? [])] };
    assertDiagramDocument(expanded);
    return splitConnector(
      expanded,
      connector,
      command.secondId,
      command.entry,
      command.exit,
      command.entryPosition,
      command.exitPosition,
    );
  }

  const path = resolveDiagramConnector(document, connector).localPath;
  const point = diagramPathPoint(path, command.position);
  const junction: DiagramNode = {
    kind: "node",
    id: command.junctionId,
    parentId: connector.parentId,
    transform: composeDiagramTransforms(connector.transform, [1, 0, 0, 1, point[0], point[1]]),
    geometry: { kind: "junction", radius: command.radius },
    ports: [
      { id: "center", name: "Center", role: "either", location: { kind: "point", point: [0, 0] } },
    ],
    labels: {},
    style: setDiagramFill(
      { ...connector.style, strokeWidth: 0, dash: [] },
      command.radius === 0 ? null : diagramStrokeChoice(connector.style),
    ),
  };
  const endpoint: DiagramModuleEndpoint = { kind: "port", itemId: junction.id, portId: "center" };
  const expanded = { ...document, items: [...document.items, junction] };
  assertDiagramDocument(expanded);
  const items = splitConnector(
    expanded,
    connector,
    command.secondId,
    endpoint,
    endpoint,
    command.position,
    command.position,
  );
  if (!command.branch) return items;
  const { side, endpoint: other, ...options } = command.branch;
  return [
    ...items,
    quickConnection(
      { ...document, items },
      {
        ...options,
        start: side === "incoming" ? other : endpoint,
        end: side === "incoming" ? endpoint : other,
      },
    ),
  ];
}
