import { useLayoutEffect, useMemo, useState, type PointerEvent } from "react";
import {
  DIAGRAM_IDENTITY,
  defaultDiagramRoute,
  diagramCatalogEntry,
  diagramDistance,
  diagramPresetConnection,
  diagramRouteHandles,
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
import { connectionTargets, attach, type Target } from "./diagram-connections";
import type { Commit } from "./diagram-layout";
import type { diagramDrawing } from "./DiagramDrawing";

export function Trace({ path }: { path: DiagramPath }) {
  const d = path.segments.map((s) =>
    s.kind === "line"
      ? "L" + s.to.join(",")
      : s.kind === "quadratic"
        ? "Q" + s.control.join(",") + " " + s.to.join(",")
        : "C" + s.control1.join(",") + " " + s.control2.join(",") + " " + s.to.join(","),
  );
  return <path className="diagram-trace" d={`M${path.start.join(",")} ${d.join(" ")}`} />;
}

type Gesture = {
  pointer: number | null;
  origin: CanonicalPoint;
  source?: Target;
  handle?: string;
};
type Event = PointerEvent<SVGSVGElement>;
const arrow = diagramCatalogEntry("connector-arrow")!;
export function useConnections(
  document: DiagramDocument,
  roots: readonly DiagramItem[],
  drawing: ReturnType<typeof diagramDrawing>,
  scope: string | null,
  selected: DiagramItem | undefined,
  zoom: number,
  magnetic: boolean,
  disabled: boolean,
  commit: Commit,
  finish: (id: string) => void,
) {
  const [preset, setPreset] = useState<DiagramCatalogEntry>();
  const [marked, setMarked] = useState(true);
  const [gesture, setGesture] = useState<Gesture>();
  const [target, setTarget] = useState<Target>();
  const [suggestion, suggest] = useState<DiagramRoute>();
  const { resolver } = drawing;
  const targets = useMemo(
    () => connectionTargets(document, roots, resolver),
    [document, roots, resolver],
  );
  const edge = selected?.kind === "connector" ? selected : undefined;
  const handles = edge ? diagramRouteHandles(edge.route) : [];
  const active = !!preset || !!gesture;
  function cancel() {
    setGesture(undefined);
    setTarget(undefined);
    setPreset(undefined);
    suggest(undefined);
  }
  useLayoutEffect(() => {
    cancel();
  }, [document, scope, disabled]);
  useLayoutEffect(() => {
    suggest(undefined);
  }, [edge]);

  function template() {
    const free = { kind: "free" as const, point: [0, 0] as CanonicalPoint };
    const options = diagramPresetConnection(preset ?? arrow, {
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
  function locate(p: CanonicalPoint, alt: boolean, handle = gesture?.handle): Target {
    if (handle && edge && handle !== "start" && handle !== "end") {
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
    return targets.anchor(
      p,
      zoom,
      magnetic,
      handle === "start" || (!gesture && !handle) ? "output" : "input",
      connector,
      editing?.id ?? gesture?.source?.hit?.connector.id,
    );
  }
  function movedRoute(to: Target) {
    const item = handles[Number(gesture?.handle)];
    if (!edge || !item || to.endpoint.kind !== "free") return;
    return moveDiagramRouteHandle(edge.route, item.handle, to.endpoint.point);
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
      cancel();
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
      cancel();
      return;
    }
    const commands: DiagramCommand[] = [];
    let id = edge?.id;
    if (source) {
      id = randomId();
      commands.push({
        kind: "connect",
        ...diagramPresetConnection(preset ?? arrow, {
          id,
          parentId: scope,
          start: attach(source, commands, marked),
          end: attach(to, commands, marked),
        }),
      });
    } else if (edge && (handle === "start" || handle === "end")) {
      commands.push({
        kind: "reconnect",
        id: edge.id,
        side: handle,
        endpoint: attach(to, commands, marked),
      });
    } else if (edge) {
      const route = movedRoute(to);
      if (route) commands.push({ kind: "route", id: edge.id, route });
    }
    if (id && commands.length && commit(commands)) finish(id);
    cancel();
  }

  function preview() {
    if (gesture && target) {
      if (gesture.source) {
        const { connector, options } = template();
        const next = { ...connector, start: gesture.source.endpoint, end: target.endpoint };
        const path = resolveDiagramConnector(document, next, resolver).localPath;
        return {
          ...next,
          route: defaultDiagramRoute(options.routeKind, path.start, path.segments[0]!.to),
        };
      }
      if (edge) {
        const side = gesture.handle;
        return side === "start" || side === "end"
          ? { ...edge, [side]: target.endpoint }
          : { ...edge, route: movedRoute(target) ?? edge.route };
      }
    }
    return edge && suggestion ? { ...edge, route: suggestion } : undefined;
  }
  const next = preview();
  const resolved = edge ? resolveDiagramConnector(document, edge, resolver).worldPath : undefined;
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
            {handles.map(({ point, handle }, i) => {
              const [x, y] = transformDiagramPoint(resolver.transforms.get(edge.id)!, point);
              const segment =
                handle.kind === "control" ? resolved.segments[handle.segment] : undefined;
              const anchor =
                handle.kind === "control" && segment
                  ? handle.control
                    ? segment.to
                    : (resolved.segments[handle.segment - 1]?.to ?? resolved.start)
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
                    <title>Move {handle.kind}</title>
                  </circle>
                </g>
              );
            })}
            {(["start", "end"] as const).map((side) => {
              const [x, y] = side === "start" ? resolved.start : resolved.segments.at(-1)!.to;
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
          {next && <Trace path={resolveDiagramConnector(document, next, resolver).worldPath} />}
          {[gesture?.source, target].map(
            (t, i) =>
              t && (
                <g key={i} data-target={t.hit ? "junction" : t.endpoint.kind} data-marked={marked}>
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
  const status =
    gesture?.handle && gesture.handle !== "start" && gesture.handle !== "end"
      ? "Drag to adjust the route · Escape cancels"
      : active
        ? `${gesture ? "Release or click to finish" : "Click or drag from a port, outline, path or empty space"} · ${target?.hit ? "Split at junction" : (target?.endpoint.kind ?? "Connect")} · Alt for free · Escape cancels`
        : undefined;
  return {
    active,
    targets,
    down,
    up,
    cancel,
    overlay,
    status,
    preset,
    marked,
    setMarked,
    setPreset,
    suggest,
    suggestion,
    leave: () => setTarget(undefined),
    move: (e: Event, p: CanonicalPoint) => {
      if (active && !disabled) setTarget(locate(p, e.altKey));
    },
  };
}
