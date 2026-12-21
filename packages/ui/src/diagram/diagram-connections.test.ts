import { describe, expect, it } from "vitest";
import {
  createDiagramAnchorResolver,
  DIAGRAM_IDENTITY,
  emptyDiagram,
  resolveDiagramConnector,
  type DiagramConnector,
  type DiagramNode,
} from "@squillpad/core-model";
import { snapConnectorPoint, tidyConnector } from "./diagram-connections";

describe("connector snapping", () => {
  it("snaps a near-right-angle bend to both neighboring segments", () => {
    expect(
      snapConnectorPoint(
        [97, 4],
        [
          [0, 0],
          [100, 80],
        ],
        8,
      ),
    ).toEqual([100, 0]);
    expect(snapConnectorPoint([30, 32], [[0, 0]], 8)).toEqual([31, 31]);
    expect(snapConnectorPoint([30, 50], [[0, 0]], 8)).toEqual([30, 50]);
  });

  it("removes a small legacy elbow jog and aligns its perimeter attachment", () => {
    const style = { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1, dash: [] };
    const box: DiagramNode = {
      kind: "node",
      id: "box",
      parentId: null,
      transform: [1, 0, 0, 1, 100, -20],
      geometry: { kind: "rectangle", width: 40, height: 40, radius: 0 },
      style,
      labels: {},
      ports: [],
    };
    const base = { ...emptyDiagram(), items: [box] };
    const { segment, t } = createDiagramAnchorResolver(base).nearestPerimeter(box.id, [100, 4]);
    const edge: DiagramConnector = {
      kind: "connector",
      id: "edge",
      parentId: null,
      transform: DIAGRAM_IDENTITY,
      start: { kind: "free", point: [0, 0] },
      end: { kind: "perimeter", itemId: box.id, perimeter: { segment, t } },
      route: {
        kind: "orthogonal",
        bends: [
          [50, 0],
          [50, 4],
        ],
      },
      style,
      startMarker: "none",
      endMarker: "arrow",
    };
    const document = { ...base, items: [box, edge] };
    const tidy = tidyConnector(document, edge, 1);
    expect(tidy.end).toMatchObject({ kind: "perimeter", itemId: box.id });
    expect(tidy.route).toEqual({ kind: "polyline", bends: [] });
    const path = resolveDiagramConnector(document, tidy).worldPath;
    expect(path.start).toEqual([0, 0]);
    expect(path.segments[0]!.to[0]).toBeCloseTo(100);
    expect(path.segments[0]!.to[1]).toBeCloseTo(0);
  });
});
