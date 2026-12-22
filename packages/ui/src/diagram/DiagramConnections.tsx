import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import {
  DIAGRAM_IDENTITY,
  defaultDiagramRoute,
  diagramDistance,
  DIAGRAM_AUTHORING_SCALE,
  diagramPresetConnection,
  diagramPolylineRoute,
  diagramRouteHandles,
  DIAGRAM_LIMITS,
  interpolateDiagramPoint,
  invertDiagramTransform,
  moveDiagramRouteHandle,
  resolveDiagramConnector,
  transformDiagramPoint,
  splitDiagramPath,
  type CanonicalPoint,
  type DiagramCatalogEntry,
  type DiagramCommand,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramItem,
  type DiagramPath,
  type DiagramRoute,
} from "@squillpad/core-model";
import { randomId } from "../random-id";
import {
  connectionTargets,
  attach,
  routeSuggestion,
  snapConnectorPoint,
  snapConnectionTarget,
  type Target,
} from "./diagram-connections";
import { wholePoint, type Commit } from "./diagram-layout";
import type { diagramDrawing } from "./DiagramDrawing";

export function Trace({
  path,
  startArrow,
  endArrow,
  zoom = 1,
}: {
  path: DiagramPath;
  startArrow?: boolean;
  endArrow?: boolean;
  zoom?: number;
}) {
  const markerId = useId();
  const d = path.segments.map((s) =>
    s.kind === "line"
      ? "L" + s.to.join(",")
      : s.kind === "quadratic"
        ? "Q" + s.control.join(",") + " " + s.to.join(",")
        : "C" + s.control1.join(",") + " " + s.control2.join(",") + " " + s.to.join(","),
  );
  return (
    <>
      {(startArrow || endArrow) && (
        <defs>
          <marker
            id={markerId}
            markerWidth={10 / zoom}
            markerHeight={10 / zoom}
            viewBox="0 0 10 10"
            refX="10"
            refY="5"
            orient="auto-start-reverse"
            markerUnits="userSpaceOnUse"
          >
            <path className="diagram-trace-arrow" d="M0 0 L10 5 L0 10 Z" />
          </marker>
        </defs>
      )}
      <path
        className="diagram-trace"
        d={`M${path.start.join(",")} ${d.join(" ")}`}
        markerStart={startArrow ? `url(#${markerId})` : undefined}
        markerEnd={endArrow ? `url(#${markerId})` : undefined}
      />
    </>
  );
}

type Gesture = {
  pointer: number | null;
  origin: CanonicalPoint;
  source?: Target;
  handle?: string;
};
type Event = PointerEvent<SVGSVGElement>;
export function useConnections(
  document: DiagramDocument,
  roots: readonly DiagramItem[],
  drawing: ReturnType<typeof diagramDrawing>,
  scope: string | null,
  selected: DiagramItem | undefined,
  zoom: number,
  magnetic: boolean,
  angleSnap: boolean,
  disabled: boolean,
  preferred: DiagramCatalogEntry,
  commit: Commit,
  /** `created` is the library connector a new connection was drawn with. */
  finish: (id: string, created?: DiagramCatalogEntry) => void,
) {
  const [preset, setPreset] = useState<DiagramCatalogEntry>();
  const [gesture, setGesture] = useState<Gesture>();
  const [target, setTarget] = useState<Target>();
  const [suggestion, suggest] = useState<DiagramRoute>();
  const lastBendClick = useRef<
    { id: string; handle: string; time: number; point: CanonicalPoint } | undefined
  >(undefined);
  const { resolver } = drawing;
  const targets = useMemo(
    () => connectionTargets(document, roots, resolver),
    [document, roots, resolver],
  );
  const edge = selected?.kind === "connector" ? selected : undefined;
  const resolved = edge ? resolveDiagramConnector(document, edge, resolver) : undefined;
  const linearRoute =
    edge && resolved && edge.route.kind !== "curved"
      ? diagramPolylineRoute(resolved.localPath)
      : undefined;
  const handles = edge ? diagramRouteHandles(linearRoute ?? edge.route) : [];
  const vertices = resolved
    ? [resolved.worldPath.start, ...resolved.worldPath.segments.map((segment) => segment.to)]
    : [];
  const active = !!preset || !!gesture;
  function cancelGesture() {
    setGesture(undefined);
    setTarget(undefined);
    suggest(undefined);
  }
  function cancel() {
    cancelGesture();
    setPreset(undefined);
  }
  useLayoutEffect(() => {
    cancelGesture();
    lastBendClick.current = undefined;
  }, [document, scope, disabled]);
  useLayoutEffect(() => {
    setPreset(undefined);
  }, [scope, disabled]);
  useLayoutEffect(() => {
    suggest(undefined);
  }, [edge]);

  function template() {
    const free = { kind: "free" as const, point: [0, 0] as CanonicalPoint };
    const options = diagramPresetConnection(preset ?? preferred, {
      scale: DIAGRAM_AUTHORING_SCALE,
      id: "preview",
      parentId: scope,
      start: free,
      end: free,
    });
    const connector: DiagramConnector = {
      ...options,
      kind: "connector",
      transform: DIAGRAM_IDENTITY,
      route: { kind: "straight" },
      startMarker: options.startMarker ?? "none",
      endMarker: options.endMarker ?? "arrow",
    };
    return { connector, options };
  }
  function newRoute(source: Target, end: Target): DiagramRoute {
    const { connector, options } = template();
    const edge = { ...connector, start: source.endpoint, end: end.endpoint };
    const path = resolveDiagramConnector(document, edge, resolver).localPath;
    const fallback = defaultDiagramRoute(options.routeKind, path.start, path.segments.at(-1)!.to);
    if (options.routeKind !== "orthogonal" && options.routeKind !== "polyline") return fallback;
    const suggested = routeSuggestion(document, edge, drawing.boundsByRoot, resolver);
    if (!suggested) return fallback;
    return options.routeKind === "polyline" ? { ...suggested, kind: "polyline" } : suggested;
  }
  function locate(p: CanonicalPoint, alt: boolean, handle = gesture?.handle): Target {
    p = wholePoint(p);
    if (handle && edge && handle !== "start" && handle !== "end") {
      if (linearRoute && angleSnap && !alt) {
        const insert = handle.startsWith("insert:");
        const index = Number(insert ? handle.slice(7) : handle);
        const neighbors = [vertices[index]!, vertices[index + (insert ? 1 : 2)]!];
        p = snapConnectorPoint(p, neighbors, 8 / zoom);
      }
      const point = transformDiagramPoint(
        invertDiagramTransform(resolver.transforms.get(edge.id)!),
        p,
      );
      return { point: p, endpoint: { kind: "free", point }, hit: undefined };
    }
    const editing = handle ? edge : undefined;
    const connector = editing ?? template().connector;
    if (alt) {
      const transform = editing
        ? resolver.transforms.get(editing.id)!
        : scope
          ? resolver.transforms.get(scope)!
          : DIAGRAM_IDENTITY;
      return {
        point: p,
        endpoint: {
          kind: "free",
          point: transformDiagramPoint(invertDiagramTransform(transform), p),
        },
        hit: undefined,
      };
    }
    const found = targets.anchor(
      p,
      zoom,
      magnetic,
      handle === "start" || (!gesture && !handle) ? "output" : "input",
      connector,
      editing?.id ?? gesture?.source?.hit?.connector.id,
    );
    if (
      !angleSnap ||
      connector.route.kind === "curved" ||
      (!editing && (preset ?? preferred).connector?.routeKind === "curved")
    )
      return found;
    const neighbor = editing
      ? vertices[handle === "start" ? 1 : vertices.length - 2]
      : gesture?.source?.point;
    return neighbor
      ? snapConnectionTarget(found, [neighbor], 8 / zoom, connector, resolver)
      : found;
  }
  function movedRoute(to: Target) {
    if (!edge || to.endpoint.kind !== "free") return;
    const handle = gesture?.handle;
    if (linearRoute && handle?.startsWith("insert:")) {
      const bends = [...linearRoute.bends];
      bends.splice(Number(handle.slice(7)), 0, to.endpoint.point);
      return { ...linearRoute, bends };
    }
    const item = handles[Number(handle)];
    return item
      ? moveDiagramRouteHandle(linearRoute ?? edge.route, item.handle, to.endpoint.point)
      : undefined;
  }
  function removeBend(handle: string | null) {
    if (disabled || !edge || !linearRoute || handle === null || !/^\d+$/.test(handle)) return false;
    const index = Number(handle);
    if (!linearRoute.bends[index]) return false;
    return commit({
      kind: "route",
      id: edge.id,
      route: { ...linearRoute, bends: linearRoute.bends.filter((_, i) => i !== index) },
    });
  }
  function down(e: Event, p: CanonicalPoint) {
    const el = e.target as Element;
    const handle = el.getAttribute("data-route") ?? undefined;
    if (disabled || (!active && !handle && !el.hasAttribute("data-port"))) return false;
    const start = locate(p, e.altKey, handle);
    suggest(undefined);
    setTarget(start);
    setGesture(
      gesture
        ? { ...gesture, pointer: e.pointerId }
        : { pointer: e.pointerId, origin: p, ...(handle ? { handle } : { source: start }) },
    );
    e.currentTarget.setPointerCapture(e.pointerId);
    return true;
  }
  function up(e: Event, p: CanonicalPoint) {
    if (!gesture || gesture.pointer !== e.pointerId) return;
    if (disabled || e.type !== "pointerup") {
      cancelGesture();
      return;
    }
    const { source, handle } = gesture;
    const to = locate(p, e.altKey);
    if (
      source &&
      (diagramDistance(gesture.origin, p) * zoom < 3 ||
        diagramDistance(source.point, to.point) * zoom < 3)
    ) {
      setGesture({ ...gesture, pointer: null });
      return;
    }
    if (handle && diagramDistance(gesture.origin, p) * zoom < 2) {
      if (edge && linearRoute && /^\d+$/.test(handle)) {
        const previous = lastBendClick.current;
        if (
          previous?.id === edge.id &&
          previous.handle === handle &&
          e.timeStamp - previous.time <= 400 &&
          diagramDistance(previous.point, p) * zoom <= 5
        ) {
          lastBendClick.current = undefined;
          removeBend(handle);
        } else lastBendClick.current = { id: edge.id, handle, time: e.timeStamp, point: p };
      } else lastBendClick.current = undefined;
      cancelGesture();
      return;
    }
    lastBendClick.current = undefined;
    const commands: DiagramCommand[] = [];
    let id = edge?.id;
    if (source) {
      id = randomId();
      commands.push({
        kind: "connect",
        ...diagramPresetConnection(preset ?? preferred, {
          scale: DIAGRAM_AUTHORING_SCALE,
          id,
          parentId: scope,
          start: attach(source, commands),
          end: attach(to, commands),
        }),
      });
      if (["orthogonal", "polyline"].includes((preset ?? preferred).connector?.routeKind ?? ""))
        commands.push({ kind: "route", id, route: newRoute(source, to) });
    } else if (edge && (handle === "start" || handle === "end")) {
      commands.push({
        kind: "reconnect",
        id: edge.id,
        side: handle,
        endpoint: attach(to, commands),
      });
      if (
        edge.route.kind === "orthogonal" &&
        linearRoute &&
        linearRoute.bends.length < DIAGRAM_LIMITS.pathSegments
      )
        commands.push({ kind: "route", id: edge.id, route: linearRoute });
    } else if (edge) {
      const route = movedRoute(to);
      if (route) commands.push({ kind: "route", id: edge.id, route });
    }
    if (id && commands.length && commit(commands)) finish(id, source && (preset ?? preferred));
    cancelGesture();
  }

  function preview() {
    if (gesture && target) {
      if (gesture.source) {
        const { connector } = template();
        const next = { ...connector, start: gesture.source.endpoint, end: target.endpoint };
        return {
          ...next,
          route: newRoute(gesture.source, target),
        };
      }
      if (edge) {
        const side = gesture.handle;
        return side === "start" || side === "end"
          ? {
              ...edge,
              [side]: target.endpoint,
              route:
                edge.route.kind === "orthogonal" &&
                linearRoute &&
                linearRoute.bends.length < DIAGRAM_LIMITS.pathSegments
                  ? linearRoute
                  : edge.route,
            }
          : { ...edge, route: movedRoute(target) ?? edge.route };
      }
    }
    return edge && suggestion ? { ...edge, route: suggestion } : undefined;
  }
  const next = preview();
  function overlay(ids: string[]) {
    if (disabled) return null;
    return (
      <>
        {targets.ports.map(
          ({ endpoint, point: [x, y], name }, i) =>
            (active || ids.includes(endpoint.itemId)) && (
              <circle
                key={i}
                data-port={endpoint.portId}
                className="diagram-port"
                cx={x}
                cy={y}
                r={5 / zoom}
              >
                <title>Connect from {name}</title>
              </circle>
            ),
        )}
        {!active && edge && resolved && (
          <g className="diagram-handles">
            {linearRoute &&
              linearRoute.bends.length < DIAGRAM_LIMITS.pathSegments - 1 &&
              resolved.worldPath.segments.map((segment, i) => {
                const start = vertices[i]!;
                if (diagramDistance(start, segment.to) * zoom < 26) return null;
                const [x, y] = interpolateDiagramPoint(start, segment.to, 0.5);
                return (
                  <circle
                    key={`insert:${i}`}
                    data-route={`insert:${i}`}
                    className="diagram-bend-insert"
                    cx={x}
                    cy={y}
                    r={4 / zoom}
                  >
                    <title>Drag to add a bend</title>
                  </circle>
                );
              })}
            {handles.map(({ point, handle }, i) => {
              const [x, y] = transformDiagramPoint(resolver.transforms.get(edge.id)!, point);
              const segment =
                handle.kind === "control" ? resolved.worldPath.segments[handle.segment] : undefined;
              const anchor =
                handle.kind === "control" && segment
                  ? handle.control
                    ? segment.to
                    : (resolved.worldPath.segments[handle.segment - 1]?.to ??
                      resolved.worldPath.start)
                  : undefined;
              return (
                <g key={i}>
                  {anchor && (
                    <line
                      x1={x}
                      y1={y}
                      x2={anchor[0]}
                      y2={anchor[1]}
                      strokeDasharray="3 3"
                      pointerEvents="none"
                    />
                  )}
                  <circle data-route={i} cx={x} cy={y} r={5 / zoom}>
                    <title>
                      {handle.kind === "bend"
                        ? "Drag to move bend · Double-click to remove"
                        : `Move ${handle.kind}`}
                    </title>
                  </circle>
                </g>
              );
            })}
            {(["start", "end"] as const).map((side) => {
              const [x, y] =
                side === "start"
                  ? resolved.worldPath.start
                  : resolved.worldPath.segments.at(-1)!.to;
              return (
                <circle
                  key={side}
                  data-route={side}
                  data-attachment={edge[side].kind}
                  cx={x}
                  cy={y}
                  r={6 / zoom}
                >
                  <title>
                    Reconnect {side} · {edge[side].kind}
                  </title>
                </circle>
              );
            })}
          </g>
        )}
        <g pointerEvents="none">
          {next && (
            <Trace
              path={resolveDiagramConnector(document, next, resolver).worldPath}
              startArrow={next.startMarker === "arrow"}
              endArrow={next.endMarker === "arrow"}
              zoom={zoom}
            />
          )}
          {[gesture?.source, target].map(
            (t, i) =>
              t && (
                <g key={i} data-target={t.hit ? "junction" : t.endpoint.kind}>
                  {t.hit &&
                    splitDiagramPath(t.hit.path, t.hit.position).map((path, j) => (
                      <Trace path={path} key={j} />
                    ))}
                  <circle className="diagram-target" cx={t.point[0]} cy={t.point[1]} r={7 / zoom} />
                </g>
              ),
          )}
        </g>
      </>
    );
  }
  const targetDescription = target?.hit
    ? gesture?.source
      ? "Merge at junction"
      : gesture?.handle
        ? "Attach at junction"
        : "Branch from junction"
    : (target?.endpoint.kind ?? "Connect");
  const status =
    gesture?.handle && gesture.handle !== "start" && gesture.handle !== "end"
      ? "Drag to adjust the route · Alt bypasses angle snapping · Escape cancels"
      : active
        ? `${(preset ?? preferred).name} · ${gesture ? "Release or click to finish" : "Click or drag from a port, outline, path or empty space"} · ${targetDescription} · Alt for free · Right-click cancels`
        : undefined;
  return {
    active,
    creating: !!preset || !!gesture?.source,
    drawing: gesture !== undefined,
    targets,
    down,
    up,
    cancel,
    cancelGesture,
    overlay,
    status,
    preset,
    setPreset,
    suggest,
    suggestion,
    leave: () => setTarget(undefined),
    move: (e: Event, p: CanonicalPoint) => {
      if (active && !disabled) setTarget(locate(p, e.altKey));
    },
  };
}
