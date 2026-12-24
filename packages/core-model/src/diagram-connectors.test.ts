import { describe, expect, it } from "vitest";
import {
  applyDiagramCommand,
  assertDiagramDocument,
  closestDiagramPathPosition,
  commitDiagramCommands,
  createDiagramAnchorResolver,
  createDiagramHistory,
  DIAGRAM_IDENTITY,
  diagramFreeEndpoint,
  diagramPathPoint,
  diagramRouteHandles,
  diagramWorldTransforms,
  emptyDiagram,
  moveDiagramRouteHandle,
  materializeNativeDiagram,
  recommendedDiagramPorts,
  reconstructNativeDiagram,
  redoDiagram,
  resolveDiagramConnector,
  suggestDiagramModuleInsertion,
  suggestDiagramOrthogonalRoute,
  transformDiagramPoint,
  undoDiagram,
  type CanonicalPoint,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramGroup,
  type DiagramNode,
  type DiagramStyle,
} from "./index.js";

const style: DiagramStyle = {
  strokeColor: "#123456",
  strokeWidth: 2,
  fillColor: null,
  opacity: 0.7,
  dash: [5, 3],
};
const geometry = { kind: "rectangle", width: 40, height: 20, radius: 5 } as const;
function box(id: string, x: number, y: number): DiagramNode {
  return {
    kind: "node",
    id,
    parentId: null,
    transform: [1, 0, 0, 1, x, y],
    geometry,
    style,
    labels: {},
    ports: recommendedDiagramPorts(geometry),
  };
}
function document(...items: DiagramDocument["items"]): DiagramDocument {
  return { ...emptyDiagram(), items };
}
function connector(doc: DiagramDocument, id: string): DiagramConnector {
  return doc.items.find(
    (item): item is DiagramConnector => item.id === id && item.kind === "connector",
  )!;
}
function pointClose(actual: CanonicalPoint, expected: CanonicalPoint): void {
  expect(actual[0]).toBeCloseTo(expected[0], 5);
  expect(actual[1]).toBeCloseTo(expected[1], 5);
}
const label = {
  text: {
    source: "$QK^T$",
    color: "#123456",
    fontSize: 12,
    minimumFontSize: 8,
    alignment: "center",
    wrap: true,
    fit: true,
    rotateWithItem: false,
    padding: 2,
  },
  t: 0.8,
  offset: [0, -7],
} as const;
const line: DiagramConnector = {
  kind: "connector",
  id: "line",
  parentId: null,
  transform: DIAGRAM_IDENTITY,
  start: { kind: "free", point: [0, 0] },
  end: { kind: "free", point: [100, 0] },
  route: { kind: "straight" },
  style,
  startMarker: "circle",
  endMarker: "arrow",
  label,
};

describe("diagram anchors", () => {
  it("recommends real rounded and elliptical perimeter points and supports open and closed outlines", () => {
    const ellipse = {
      ...box("ellipse", 0, 0),
      geometry: { kind: "ellipse", width: 100, height: 40 },
    } as const;
    const path = {
      ...box("path", 0, 0),
      geometry: {
        kind: "path",
        start: [0, 0],
        segments: [{ kind: "quadratic", control: [20, 40], to: [40, 0] }],
        closed: true,
      },
    } as const;
    const rounded = box("rounded", 0, 0);
    const doc = document(
      rounded,
      { ...ellipse, ports: recommendedDiagramPorts(ellipse.geometry) },
      { ...path, ports: [] },
    );
    assertDiagramDocument(doc);
    const resolver = createDiagramAnchorResolver(doc);
    pointClose(resolver.resolvePort("rounded", "right").point, [40, 10]);
    pointClose(resolver.resolvePort("ellipse", "bottom").point, [50, 40]);
    const corner = resolver.nearestPerimeter("rounded", [40, 0]);
    expect(corner.segment).toBe(1);
    expect(corner.t).toBeCloseTo(0.5, 5);
    const curve = resolver.nearestPerimeter("path", [20, 22]);
    expect(curve.segment).toBe(0);
    expect(curve.t).toBeCloseTo(0.5, 5);
    expect(resolver.nearestPerimeter("path", [20, -2])).toMatchObject({ segment: 1, t: 0.5 });
    expect(resolver.bounds("path")).toEqual({ left: 0, top: 0, right: 40, bottom: 20 });
  });

  it("resolves bound, relative and perimeter attachments through mirrored, rotated and stretched nesting", () => {
    const outer: DiagramGroup = {
      kind: "group",
      id: "outer",
      parentId: null,
      transform: [-2, 0, 0, 3, 100, 40],
      labels: {},
      ports: [
        {
          id: "bound",
          name: "Bound",
          role: "output",
          location: { kind: "binding", itemId: "node", portId: "right" },
        },
        {
          id: "middle",
          name: "Middle",
          role: "either",
          location: { kind: "relative", point: [0.5, 0.5] },
        },
      ],
    };
    const inner: DiagramGroup = {
      ...outer,
      id: "inner",
      parentId: outer.id,
      transform: [0, 1, -1, 0, 20, 10],
      ports: [],
    };
    const node = { ...box("node", 10, 20), parentId: inner.id };
    const doc = document(outer, inner, node);
    assertDiagramDocument(doc);
    const resolver = createDiagramAnchorResolver(doc);
    const world = diagramWorldTransforms(doc).get(node.id)!;
    pointClose(
      resolver.resolvePort(outer.id, "bound").point,
      transformDiagramPoint(world, [40, 10]),
    );
    pointClose(resolver.resolvePort(outer.id, "bound").direction!, [0, 1]);
    pointClose(
      resolver.resolvePort(outer.id, "middle").point,
      transformDiagramPoint(world, [20, 10]),
    );
    const point = transformDiagramPoint(world, [20, 0]);
    const perimeter = resolver.nearestPerimeter(node.id, point);
    expect(perimeter.segment).toBe(0);
    expect(perimeter.t).toBeCloseTo(0.5);
    expect(perimeter.distance).toBeCloseTo(0);
    const connected = applyDiagramCommand(doc, {
      kind: "connect",
      id: "link",
      parentId: inner.id,
      start: { kind: "port", itemId: outer.id, portId: "bound" },
      end: diagramFreeEndpoint(diagramWorldTransforms(doc).get(inner.id)!, [10, 15]),
      routeKind: "orthogonal",
      style,
    });
    const link = connector(connected, "link");
    const original = resolveDiagramConnector(connected, link);
    pointClose(original.worldPath.start, resolver.resolvePort(outer.id, "bound").point);
    pointClose(original.worldPath.segments.at(-1)!.to, [10, 15]);
    const moved = applyDiagramCommand(connected, {
      kind: "transform",
      ids: [node.id],
      delta: [1, 0, 0, 1, 15, -5],
    });
    const changed = resolveDiagramConnector(moved, connector(moved, "link"));
    pointClose(changed.worldPath.start, [
      original.worldPath.start[0] + 15,
      original.worldPath.start[1] - 5,
    ]);
    expect(connector(moved, "link").route).toEqual(link.route);
  });
});

describe("diagram routes", () => {
  it("persists and splits arbitrary-angle elbow segments without adding orthogonal corners", () => {
    const routed: DiagramConnector = {
      ...line,
      route: {
        kind: "polyline",
        bends: [
          [20, 30],
          [70, -10],
        ],
      },
    };
    const doc = document(routed);
    const path = resolveDiagramConnector(doc, routed).localPath;
    expect(path.segments.map((segment) => segment.to)).toEqual([
      [20, 30],
      [70, -10],
      [100, 0],
    ]);
    const split = applyDiagramCommand(doc, {
      kind: "junction",
      id: routed.id,
      secondId: "second",
      junctionId: "join",
      radius: 0,
      position: { segment: 1, t: 0.5 },
    });
    expect(
      resolveDiagramConnector(split, connector(split, routed.id)).localPath.segments.map(
        (segment) => segment.to,
      ),
    ).toEqual([
      [20, 30],
      [45, 10],
    ]);
    expect(
      resolveDiagramConnector(split, connector(split, "second")).localPath.segments.map(
        (segment) => segment.to,
      ),
    ).toEqual([
      [70, -10],
      [100, 0],
    ]);
    let id = 0;
    const records = materializeNativeDiagram(split, [0, 0], {
      groupId: "group",
      revision: "revision",
      z: 0,
      createId: () => `part-${++id}`,
    });
    const saved = JSON.parse(JSON.stringify(records)) as typeof records;
    expect(reconstructNativeDiagram(saved).document).toEqual(split);
  });

  it("keeps manual bends and curve handles through reconnection, movement, JSON and local/world resolution", () => {
    const left = box("left", 0, 0),
      right = box("right", 200, 80);
    const doc = applyDiagramCommand(document(left, right), {
      kind: "connect",
      id: "link",
      parentId: null,
      start: { kind: "port", itemId: left.id, portId: "right" },
      end: { kind: "port", itemId: right.id, portId: "left" },
      style,
      routeKind: "orthogonal",
    });
    const route = {
      kind: "orthogonal",
      bends: [
        [80, 10],
        [80, 90],
      ],
    } as const;
    const edited = applyDiagramCommand(doc, {
      kind: "route",
      id: "link",
      route: moveDiagramRouteHandle(route, { kind: "bend", index: 0 }, [90, 20]),
    });
    const reconnected = applyDiagramCommand(edited, {
      kind: "reconnect",
      id: "link",
      side: "end",
      endpoint: { kind: "free", point: [220, 130] },
    });
    const saved = JSON.parse(JSON.stringify(reconnected)) as DiagramDocument;
    assertDiagramDocument(saved);
    const link = connector(saved, "link");
    expect(link.route).toEqual({
      kind: "orthogonal",
      bends: [
        [90, 20],
        [80, 90],
      ],
    });
    const path = resolveDiagramConnector(saved, link).localPath;
    let previous = path.start;
    for (const segment of path.segments) {
      expect(segment.to[0] === previous[0] || segment.to[1] === previous[1]).toBe(true);
      previous = segment.to;
    }
    expect(previous).toEqual([220, 130]);
    const curved = {
      kind: "curved",
      knots: [[100, 50]],
      controls: [
        [
          [60, 5],
          [90, 50],
        ],
        [
          [120, 50],
          [180, 80],
        ],
      ],
    } as const;
    expect(diagramRouteHandles(curved)).toHaveLength(5);
    const newCurve = moveDiagramRouteHandle(
      curved,
      { kind: "control", segment: 1, control: 0 },
      [150, 100],
    );
    const updated = applyDiagramCommand(saved, { kind: "route", id: "link", route: newCurve });
    expect(
      resolveDiagramConnector(updated, connector(updated, "link")).localPath.segments[1],
    ).toMatchObject({ kind: "cubic", control1: [150, 100], to: [220, 130] });
    expect(() => moveDiagramRouteHandle(curved, { kind: "knot", index: 2 }, [0, 0])).toThrow();
  });

  it("offers obstacle detours while preserving mandatory waypoints and reports blocked endpoints", () => {
    const obstacle = { left: 40, top: -10, right: 60, bottom: 10 };
    const suggested = suggestDiagramOrthogonalRoute([0, 0], [100, 0], [obstacle], [[80, 20]], 5)!;
    expect(suggested.bends).toContainEqual([80, 20]);
    const gridDetour = suggestDiagramOrthogonalRoute([0, 0], [100, 0], [obstacle], [], 5)!;
    expect(gridDetour.bends.length).toBeGreaterThan(0);
    for (const route of [suggested, gridDetour]) {
      const link = { ...line, route };
      const path = resolveDiagramConnector(document(link), link).localPath;
      let a = path.start;
      for (const { to: b } of path.segments) {
        expect(a[0] === b[0] || a[1] === b[1]).toBe(true);
        const overlaps =
          Math.max(a[0], b[0]) > 35 &&
          Math.min(a[0], b[0]) < 65 &&
          Math.max(a[1], b[1]) > -15 &&
          Math.min(a[1], b[1]) < 15;
        expect(overlaps).toBe(false);
        a = b;
      }
    }
    expect(suggestDiagramOrthogonalRoute([50, 0], [100, 0], [obstacle])).toBeUndefined();
  });
});

describe("diagram connection commands", () => {
  it("inserts a module into a directed path with preserved outer markers, style, annotation and undo", () => {
    const original = document(line);
    const module = {
      ...box("module", 40, -10),
      geometry: { kind: "rectangle", width: 20, height: 20, radius: 0 },
    } as const;
    const withPorts = { ...module, ports: recommendedDiagramPorts(module.geometry) };
    const entryPosition = { segment: 0, t: 0.4 },
      exitPosition = { segment: 0, t: 0.6 };
    const proposal = suggestDiagramModuleInsertion(
      document(line, withPorts),
      line.id,
      module.id,
      entryPosition,
      exitPosition,
    );
    expect(proposal).toMatchObject({
      entry: { kind: "port", portId: "left" },
      exit: { kind: "port", portId: "right" },
    });
    const arbitrary = suggestDiagramModuleInsertion(
      document(line, { ...module, ports: [] }),
      line.id,
      module.id,
      entryPosition,
      exitPosition,
    );
    expect(arbitrary).toMatchObject({
      entry: { kind: "perimeter", perimeter: { segment: 3, t: 0.5 } },
      exit: { kind: "perimeter", perimeter: { segment: 1, t: 0.5 } },
    });
    const history = commitDiagramCommands(createDiagramHistory(original), [
      {
        kind: "insert-on-connector",
        id: "line",
        secondId: "second",
        items: [withPorts],
        ...proposal,
      },
    ]);
    const first = connector(history.document, "line"),
      second = connector(history.document, "second");
    expect(first).toMatchObject({
      start: line.start,
      startMarker: "circle",
      endMarker: "none",
      style,
    });
    expect(first.label).toBeUndefined();
    expect(second).toMatchObject({
      end: line.end,
      startMarker: "none",
      endMarker: "arrow",
      style,
      label: { t: 0.5, text: label.text, offset: label.offset },
    });
    pointClose(resolveDiagramConnector(history.document, second).label!.point, [80, -7]);
    expect(undoDiagram(history).document).toEqual(original);
    expect(redoDiagram(undoDiagram(history)).document).toEqual(history.document);
    const saved = JSON.parse(JSON.stringify(history.document)) as DiagramDocument;
    assertDiagramDocument(saved);
    expect(resolveDiagramConnector(saved, connector(saved, "second"))).toEqual(
      resolveDiagramConnector(history.document, second),
    );
  });

  it("splits a cubic exactly at a junction, supports fork and convergence, and leaves crossings independent", () => {
    const curve: DiagramConnector = {
      ...line,
      id: "curve",
      route: {
        kind: "curved",
        knots: [],
        controls: [
          [
            [0, 100],
            [100, 100],
          ],
        ],
      },
    };
    const crossing: DiagramConnector = {
      ...line,
      id: "crossing",
      start: { kind: "free", point: [50, -10] },
      end: { kind: "free", point: [50, 100] },
    };
    const doc = document(curve, crossing);
    const path = resolveDiagramConnector(doc, curve).worldPath;
    const hit = closestDiagramPathPosition(path, [50, 75]);
    expect(hit.t).toBeCloseTo(0.5, 5);
    const split = applyDiagramCommand(doc, {
      kind: "junction",
      id: "curve",
      secondId: "after",
      junctionId: "fork",
      radius: 3,
      position: { segment: 0, t: 0.5 },
      branch: {
        id: "branch",
        side: "outgoing",
        endpoint: { kind: "free", point: [50, 150] },
        parentId: null,
        style,
        routeKind: "straight",
      },
    });
    const first = resolveDiagramConnector(split, connector(split, "curve")).worldPath;
    const after = resolveDiagramConnector(split, connector(split, "after")).worldPath;
    for (const t of [0, 0.2, 0.5, 0.8, 1]) {
      pointClose(
        diagramPathPoint(first, { segment: 0, t }),
        diagramPathPoint(path, { segment: 0, t: t / 2 }),
      );
      pointClose(
        diagramPathPoint(after, { segment: 0, t }),
        diagramPathPoint(path, { segment: 0, t: 0.5 + t / 2 }),
      );
    }
    expect(connector(split, "crossing")).toEqual(crossing);
    expect(connector(split, "branch").start).toEqual({
      kind: "port",
      itemId: "fork",
      portId: "center",
    });
    const converge = applyDiagramCommand(split, {
      kind: "connect",
      id: "incoming",
      parentId: null,
      start: { kind: "free", point: [30, 150] },
      end: { kind: "port", itemId: "fork", portId: "center" },
      routeKind: "straight",
      style,
    });
    const moved = applyDiagramCommand(converge, {
      kind: "transform",
      ids: ["fork"],
      delta: [1, 0, 0, 1, 20, 10],
    });
    pointClose(
      resolveDiagramConnector(moved, connector(moved, "incoming")).worldPath.segments.at(-1)!.to,
      [70, 85],
    );
    pointClose(resolveDiagramConnector(moved, connector(moved, "after")).worldPath.start, [70, 85]);
    expect(connector(moved, "crossing")).toEqual(crossing);
    expect(() =>
      applyDiagramCommand(doc, {
        kind: "junction",
        id: "curve",
        secondId: "crossing",
        junctionId: "bad",
        radius: 0,
        position: { segment: 0, t: 0.5 },
      }),
    ).toThrow();
  });

  it("splits inside a reflected group and keeps perimeter, free and junction anchors connected after a group transform", () => {
    const group: DiagramGroup = {
      kind: "group",
      id: "group",
      parentId: null,
      transform: [-1, 0.5, 0.4, 2, 120, 30],
      ports: [],
      labels: {},
    };
    const source = { ...box("source", 0, 0), parentId: group.id };
    const route: DiagramConnector = {
      ...line,
      parentId: group.id,
      start: { kind: "perimeter", itemId: source.id, perimeter: { segment: 2, t: 0.5 } },
      end: { kind: "free", point: [100, 30] },
      route: {
        kind: "curved",
        knots: [],
        controls: [
          [
            [50, 10],
            [80, 30],
          ],
        ],
      },
    };
    const doc = document(group, source, route);
    const original = resolveDiagramConnector(doc, route).worldPath;
    const split = applyDiagramCommand(doc, {
      kind: "junction",
      id: route.id,
      secondId: "second",
      junctionId: "junction",
      radius: 2,
      position: { segment: 0, t: 0.4 },
    });
    const junctionPoint = diagramPathPoint(original, { segment: 0, t: 0.4 });
    pointClose(
      resolveDiagramConnector(split, connector(split, route.id)).worldPath.segments.at(-1)!.to,
      junctionPoint,
    );
    const delta = [0, 1, -1, 0, 50, 20] as const;
    const moved = applyDiagramCommand(split, { kind: "transform", ids: [group.id], delta });
    const first = resolveDiagramConnector(moved, connector(moved, route.id)).worldPath;
    const second = resolveDiagramConnector(moved, connector(moved, "second")).worldPath;
    pointClose(first.start, transformDiagramPoint(delta, original.start));
    pointClose(first.segments.at(-1)!.to, transformDiagramPoint(delta, junctionPoint));
    pointClose(second.start, first.segments.at(-1)!.to);
    pointClose(
      second.segments.at(-1)!.to,
      transformDiagramPoint(delta, original.segments.at(-1)!.to),
    );
  });

  it("retains orthogonal path portions at an unmarked junction and rejects reversed cuts", () => {
    const routed: DiagramConnector = {
      ...line,
      route: {
        kind: "orthogonal",
        bends: [
          [20, 0],
          [20, 30],
          [80, 30],
          [80, 0],
        ],
      },
    };
    const doc = document(routed);
    const split = applyDiagramCommand(doc, {
      kind: "junction",
      id: "line",
      secondId: "after",
      junctionId: "join",
      radius: 0,
      position: { segment: 2, t: 0.5 },
      branch: {
        id: "in",
        parentId: null,
        routeKind: "orthogonal",
        style,
        side: "incoming",
        endpoint: { kind: "free", point: [50, 60] },
      },
    });
    expect(
      resolveDiagramConnector(split, connector(split, "line")).localPath.segments.map((s) => s.to),
    ).toEqual([
      [20, 0],
      [20, 30],
      [50, 30],
    ]);
    expect(
      resolveDiagramConnector(split, connector(split, "after")).localPath.segments.map((s) => s.to),
    ).toEqual([
      [80, 30],
      [80, 0],
      [100, 0],
    ]);
    expect(connector(split, "in").end).toEqual({ kind: "port", itemId: "join", portId: "center" });
    expect(split.items.find((item) => item.id === "join")).toMatchObject({
      geometry: { kind: "junction", radius: 0 },
      style: { strokeWidth: 0, fillColor: null },
    });
    const endpoint = { kind: "port", itemId: "join", portId: "center" } as const;
    expect(() =>
      applyDiagramCommand(split, {
        kind: "insert-on-connector",
        id: "line",
        secondId: "bad",
        entry: endpoint,
        exit: endpoint,
        entryPosition: { segment: 2, t: 0.5 },
        exitPosition: { segment: 0, t: 0.5 },
      }),
    ).toThrow();
  });
});
