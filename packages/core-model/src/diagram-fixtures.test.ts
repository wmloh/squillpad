import { describe, expect, it } from "vitest";
import {
  applyDiagramCommand,
  commitDiagramCommands,
  createDiagramAnchorResolver,
  createDiagramHistory,
  diagramAcceptanceFixtures,
  diagramCatalogEntry,
  diagramWorldTransforms,
  diffusionUNetFixture,
  instantiateDiagramPreset,
  materializeNativeDiagram,
  mixtureOfExpertsFixture,
  reconstructNativeDiagram,
  redoDiagram,
  remapDiagramIds,
  resolveDiagramColors,
  resolveDiagramConnector,
  suggestDiagramModuleInsertion,
  undoDiagram,
  type CanonicalPoint,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramNode,
} from "./index.js";

const connectors = (document: DiagramDocument) =>
  document.items.filter((item): item is DiagramConnector => item.kind === "connector");
const nodes = (document: DiagramDocument) =>
  document.items.filter((item): item is DiagramNode => item.kind === "node");
const endpoints = (document: DiagramDocument) =>
  connectors(document).flatMap((item) => [item.start, item.end]);
const labels = (document: DiagramDocument) =>
  document.items.flatMap((item) =>
    item.kind === "connector"
      ? item.label
        ? [item.label.text.source]
        : []
      : Object.values(item.labels).map((label) => label.source),
  );
const routeKinds = (document: DiagramDocument) =>
  new Set(connectors(document).map((item) => item.route.kind));
const junctions = (document: DiagramDocument) =>
  nodes(document).filter((item) => item.geometry.kind === "junction");
const incident = (document: DiagramDocument, id: string) =>
  endpoints(document).filter((endpoint) => endpoint.kind !== "free" && endpoint.itemId === id)
    .length;

function materialize(document: DiagramDocument, origin: readonly [number, number]) {
  let next = 0;
  return materializeNativeDiagram(document, origin, {
    groupId: "group",
    revision: "revision",
    z: 0,
    createId: () => `native-${next++}`,
  });
}

describe("diagram acceptance fixtures", () => {
  const fixtures = diagramAcceptanceFixtures();

  it("are deterministic, distinct and spread over every display target", () => {
    expect(diagramAcceptanceFixtures()).toEqual(fixtures);
    expect(new Set(fixtures.map((fixture) => fixture.display))).toEqual(
      new Set(["FHD", "QHD", "UWQHD"]),
    );
    const ids = fixtures.flatMap((fixture) => fixture.document.items.map((item) => item.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(fixtures.map((fixture) => [fixture.name, fixture] as const))(
    "%s round-trips through its native projection and remaps independently",
    (_name, { document }) => {
      expect(resolveDiagramColors(document)).toBe(document);
      const members = materialize(document, [100.5, -40]);
      expect(members.filter((member) => member.diagram.source)).toHaveLength(1);
      const rebuilt = reconstructNativeDiagram(
        JSON.parse(JSON.stringify(members)) as typeof members,
      );
      expect(rebuilt.document).toEqual(document);
      expect(rebuilt.origin).toEqual([100.5, -40]);
      expect(materialize(document, [100.5, -40]).map((member) => member.diagram.partKey)).toEqual(
        members.map((member) => member.diagram.partKey),
      );
      const copy = remapDiagramIds(document, (id) => `copy-${id}`);
      expect(copy.items.some((item) => document.items.some(({ id }) => id === item.id))).toBe(
        false,
      );
      expect(materialize(copy, [0, 0])).toHaveLength(members.length);
    },
  );

  it("exercise the vocabulary assigned to each figure", () => {
    const [transformer, attention, unet, experts, fusion, flowchart] = fixtures.map(
      (fixture) => fixture.document,
    );
    const math = (document: DiagramDocument) =>
      labels(document).filter((text) => text.includes("$"));

    // Encoder-decoder: nested encoder and decoder groups, captions and a labeled memory arrow.
    const groups = transformer!.items.filter((item) => item.kind === "group");
    expect(groups.length).toBeGreaterThanOrEqual(3);
    expect(math(transformer!).length).toBeGreaterThanOrEqual(3);
    const memory = connectors(transformer!).find((item) => item.id === "ed-model-memory")!;
    expect(memory).toMatchObject({ endMarker: "arrow", end: { portId: "memory" } });
    expect(memory.label?.text.source).toBe("$K, V$");

    // Masked attention: fan-out and fan-in, perimeter anchors, mask, tensor and annotations.
    const ids = fixtures[1]!.ids;
    expect(incident(attention!, ids.fan!)).toBe(4);
    expect(incident(attention!, ids.attention!)).toBe(5);
    expect(endpoints(attention!).filter((endpoint) => endpoint.kind === "perimeter")).toHaveLength(
      2,
    );
    expect(routeKinds(attention!)).toEqual(new Set(["straight", "curved", "orthogonal"]));
    expect(connectors(attention!).filter((item) => item.label).length).toBeGreaterThanOrEqual(3);
    expect(
      nodes(attention!).filter((item) => item.geometry.kind === "rectangle").length,
    ).toBeGreaterThan(60);

    // U-Net: mirrored up path, nonuniform and proportional transforms, long manual skips.
    const world = diagramWorldTransforms(unet!);
    const roots = fixtures[2]!.ids;
    const determinant = (id: string) => {
      const [a, b, c, d] = world.get(id)!;
      return a * d - b * c;
    };
    expect(determinant(roots.dec1!)).toBeLessThan(0);
    expect(determinant(roots.dec2!)).toBeLessThan(0);
    expect(world.get(roots.enc2!)![0]).not.toBeCloseTo(world.get(roots.enc2!)![3]);
    expect(world.get(roots.mid!)![0]).toBe(world.get(roots.mid!)![3]);
    for (const skip of connectors(unet!).filter((item) => item.id.includes("skip")))
      expect(skip.route).toMatchObject({ kind: "orthogonal", bends: { length: 4 } });
    expect(endpoints(unet!).some((endpoint) => endpoint.kind === "free")).toBe(true);

    // Experts: a marked dispatch fork, an unmarked convergence and a gate that only crosses.
    const [dispatch, combine] = junctions(experts!);
    expect(dispatch!.geometry).toMatchObject({ radius: 5 });
    expect(combine!.geometry).toMatchObject({ radius: 0 });
    expect(incident(experts!, dispatch!.id)).toBe(5);
    expect(incident(experts!, combine!.id)).toBe(5);
    expect(nodes(experts!).filter((item) => item.style.dash.length > 0)).toHaveLength(2);

    // Fusion: custom polygon, independent equation text and a curved residual branch.
    expect(nodes(fusion!).filter((item) => item.geometry.kind === "polygon")).toHaveLength(1);
    expect(nodes(fusion!).some((item) => item.geometry.kind === "text")).toBe(true);
    expect(incident(fusion!, fixtures[4]!.ids.residual!)).toBe(3);
    expect(routeKinds(fusion!).has("curved")).toBe(true);

    // Flowchart: branch labels, a perimeter override and a free endpoint.
    expect(labels(flowchart!)).toEqual(expect.arrayContaining(["yes", "no", "log metrics"]));
    expect(endpoints(flowchart!).map((endpoint) => endpoint.kind)).toEqual(
      expect.arrayContaining(["perimeter", "free"]),
    );
  });

  it("splits a long U-Net skip without losing its waypoints, then undoes it", () => {
    const { document } = diffusionUNetFixture();
    const skip = connectors(document).find((item) => item.id === "unet-skip-1")!;
    const path = resolveDiagramConnector(document, skip).worldPath;
    // Find the long top run of the skip and cut a normalization block into its middle.
    const points = [path.start, ...path.segments.map((segment) => segment.to)];
    const run = path.segments.findIndex(
      (segment, index) => segment.to[1] === 60 && points[index]![1] === 60,
    );
    expect(run).toBeGreaterThan(0);
    const norm = instantiateDiagramPreset(diagramCatalogEntry("ml-norm")!, {
      newId: (key) => `inserted-${key}`,
      transform: [1, 0, 0, 1, 460, 40],
    });
    const preview = { ...document, items: [...document.items, ...norm.items] };
    const proposal = suggestDiagramModuleInsertion(
      preview,
      skip.id,
      norm.rootId,
      { segment: run, t: 0.4 },
      { segment: run, t: 0.6 },
    );
    const history = commitDiagramCommands(createDiagramHistory(document), [
      {
        kind: "insert-on-connector",
        id: skip.id,
        secondId: "skip-tail",
        items: norm.items,
        ...proposal,
      },
    ]);
    const first = connectors(history.document).find((item) => item.id === skip.id)!;
    const second = connectors(history.document).find((item) => item.id === "skip-tail")!;
    expect(first.start).toEqual(skip.start);
    expect(second.end).toEqual(skip.end);
    expect(second.endMarker).toBe("arrow");
    expect([first.style.dash, second.style.dash]).toEqual([
      [6, 4],
      [6, 4],
    ]);
    // Waypoints outside the inserted module remain on the side they were on.
    const bends = [first.route, second.route].flatMap((route) =>
      route.kind === "orthogonal" ? route.bends : [],
    );
    expect(bends).toEqual(
      expect.arrayContaining([
        [140, 130],
        [140, 60],
        [930, 60],
        [930, 130],
      ]),
    );
    expect(undoDiagram(history).document).toEqual(document);
    expect(redoDiagram(undoDiagram(history)).document).toEqual(history.document);
  });

  it("duplicates an expert with internal links only and leaves crossings unconnected", () => {
    const { document, ids } = mixtureOfExpertsFixture();
    const expert = ids["expert-1"]!;
    const duplicated = applyDiagramCommand(document, {
      kind: "duplicate",
      ids: [expert],
      newId: (id) => `dup-${id}`,
      delta: [1, 0, 0, 1, 0, 420],
    });
    const added = duplicated.items.filter((item) => item.id.startsWith("dup-"));
    expect(added.map((item) => item.kind)).toEqual(["node"]);
    expect(incident(duplicated, expert)).toBe(incident(document, expert));
    // The gate's path crosses a fan-out connector, yet it stays a separate connection.
    const resolver = createDiagramAnchorResolver(document);
    const polyline = (id: string) => {
      const path = resolveDiagramConnector(
        document,
        connectors(document).find((item) => item.id === id)!,
        resolver,
      ).worldPath;
      return [path.start, ...path.segments.map((segment) => segment.to)];
    };
    const gate = polyline("moe-gate");
    const fan = polyline("moe-out-0");
    const crosses = (
      [ax, ay]: CanonicalPoint,
      [bx, by]: CanonicalPoint,
      [cx, cy]: CanonicalPoint,
      [dx, dy]: CanonicalPoint,
    ) => {
      const side = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
        Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
      return (
        side(ax, ay, bx, by, cx, cy) * side(ax, ay, bx, by, dx, dy) < 0 &&
        side(cx, cy, dx, dy, ax, ay) * side(cx, cy, dx, dy, bx, by) < 0
      );
    };
    const crossing = gate
      .slice(1)
      .some((end, i) => fan.slice(1).some((other, j) => crosses(gate[i]!, end, fan[j]!, other)));
    expect(crossing).toBe(true);
    expect(junctions(document)).toHaveLength(2);
    const gateItem = connectors(document).find((item) => item.id === "moe-gate")!;
    expect([gateItem.start, gateItem.end].every((end) => end.kind === "port")).toBe(true);
    expect(endpoints(document).filter((end) => end.kind === "free")).toHaveLength(0);
  });
});
