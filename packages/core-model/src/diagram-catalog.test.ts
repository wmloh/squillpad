import { describe, expect, it } from "vitest";
import {
  applyDiagramCommand,
  captureDiagramModule,
  assertDiagramModuleDefinition,
  diagramModuleCatalogEntry,
  diagramTranslation,
  type DiagramConnector,
  type DiagramGroup,
  assertDiagramDocument,
  createDiagramAnchorResolver,
  createDiagramMatrixSpec,
  createDiagramTensor,
  createDiagramMatrix,
  DIAGRAM_AUTHORING_SCALE,
  DIAGRAM_CATALOG,
  DIAGRAM_CATALOG_CATEGORIES,
  diagramCatalogByCategory,
  diagramCatalogEntry,
  diagramMaskActive,
  diagramMatrixCellFill,
  diagramPathLength,
  diagramPresetConnection,
  emptyDiagram,
  instantiateDiagramPreset,
  labelLayoutBounds,
  nativeDiagramAdapter,
  projectDiagram,
  planDiagramProjection,
  resizeDiagramMatrix,
  resolveDiagramConnector,
  searchDiagramCatalog,
  updateDiagramMatrixCells,
  type DiagramCatalogEntry,
  type DiagramDocument,
  type DiagramItem,
  type DiagramNode,
  type DiagramPresetValues,
} from "./index.js";

function entry(id: string): DiagramCatalogEntry {
  const result = diagramCatalogEntry(id);
  if (!result) throw new Error(`Missing catalog entry ${id}`);
  return result;
}

function document(...items: DiagramItem[]): DiagramDocument {
  return { ...emptyDiagram(), items };
}

/** Every connector resolves to a finite path with positive length. */
function expectResolvableConnectors(doc: DiagramDocument): void {
  const resolver = createDiagramAnchorResolver(doc);
  for (const item of doc.items) {
    if (item.kind !== "connector") continue;
    const path = resolveDiagramConnector(doc, item, resolver).worldPath;
    expect(diagramPathLength(path), item.id).toBeGreaterThan(0);
  }
}

function boundaryValues(target: DiagramCatalogEntry): DiagramPresetValues[] {
  return target.parameters.flatMap((parameter): DiagramPresetValues[] => {
    switch (parameter.kind) {
      case "integer":
      case "number":
        return [{ [parameter.key]: parameter.minimum }, { [parameter.key]: parameter.maximum }];
      case "boolean":
        return [{ [parameter.key]: !parameter.default }];
      case "choice":
        return parameter.choices.map((choice) => ({ [parameter.key]: choice.value }));
      case "text":
        return [{ [parameter.key]: "" }, { [parameter.key]: "$\\alpha$ label" }];
    }
  });
}

describe("diagram catalog", () => {
  it("instantiates every preset as a valid independent fragment across parameter boundaries", () => {
    const ids = new Set(DIAGRAM_CATALOG.map((target) => target.id));
    expect(ids.size).toBe(DIAGRAM_CATALOG.length);
    for (const category of DIAGRAM_CATALOG_CATEGORIES) {
      const count = diagramCatalogByCategory(category.id).length;
      if (category.id === "custom") expect(count).toBe(0);
      else expect(count, category.id).toBeGreaterThan(0);
    }
    for (const target of DIAGRAM_CATALOG) {
      for (const parameters of [{}, ...boundaryValues(target)]) {
        const fragment = instantiateDiagramPreset(target, { parameters });
        const doc = document(...fragment.items);
        assertDiagramDocument(doc);
        expectResolvableConnectors(doc);
        const root = doc.items.find((item) => item.id === fragment.rootId)!;
        expect(root.parentId, target.id).toBeNull();
        expect(fragment.size.width, target.id).toBeGreaterThan(0);
        if (target.kind === "module") {
          expect(root.kind, target.id).not.toBe("connector");
          if (root.kind !== "connector") expect(root.ports.length, target.id).toBeGreaterThan(0);
        } else {
          expect(root.kind).toBe("connector");
          expect(target.connector).toBeDefined();
        }
      }
    }
  });

  it("leaves room for at least one line of every default label at its minimum size", () => {
    for (const entry of DIAGRAM_CATALOG.filter((entry) => entry.kind === "module")) {
      const { items } = instantiateDiagramPreset(entry);
      const document = { version: 1 as const, items };
      for (const { native, partKey } of projectDiagram(
        document,
        [0, 0],
        nativeDiagramAdapter(document),
      )) {
        if (native.geometry.kind !== "label") continue;
        const { height } = labelLayoutBounds(native.geometry);
        expect(height, partKey).toBeGreaterThanOrEqual(native.geometry.text.minimumFontSize * 1.25);
      }
    }
  });

  it("authors clean, proportionally larger content without scaling transforms", () => {
    const half = (value: number) => expect(value * 2).toBeCloseTo(Math.round(value * 2), 6);
    for (const preset of DIAGRAM_CATALOG) {
      const { items } = instantiateDiagramPreset(preset, { scale: DIAGRAM_AUTHORING_SCALE });
      for (const item of items) {
        expect(item.transform.slice(0, 4).map(Math.abs).sort()).toEqual([0, 0, 1, 1]);
        if (item.kind !== "group") half(item.style.strokeWidth);
        if (item.kind === "connector") continue;
        for (const label of Object.values(item.labels)) {
          half(label.fontSize);
          half(label.minimumFontSize);
          half(label.padding);
        }
        if (item.kind === "node" && item.geometry.kind === "rectangle") {
          half(item.geometry.width);
          half(item.geometry.height);
        }
      }
    }
    const { items } = instantiateDiagramPreset(entry("rectangle"), {
      scale: DIAGRAM_AUTHORING_SCALE,
    });
    expect(items[0]).toMatchObject({
      geometry: { width: 180, height: 90 },
      style: { strokeWidth: 2 },
    });
  });

  it("applies placement, identity, size, label, style and palette options", () => {
    const process = instantiateDiagramPreset(entry("flow-process"), {
      newId: (key) => `n7-${key}`,
      parentId: "outer",
      transform: [1, 0, 0, 1, 30, 40],
      width: 200,
      height: 80,
      label: "Train $\\theta$",
      style: { strokeWidth: 3 },
      palette: { fill: "#abcdef", text: "#010203" },
    });
    const node = process.items[0] as DiagramNode;
    expect(process.rootId).toBe("n7-shape");
    expect(node).toMatchObject({
      parentId: "outer",
      transform: [1, 0, 0, 1, 30, 40],
      geometry: { kind: "rectangle", width: 200, height: 80 },
      style: { strokeWidth: 3, fillColor: "#abcdef" },
      labels: { inside: { source: "Train $\\theta$", color: "#010203" } },
    });
    expect(process.size).toEqual({ width: 200, height: 80 });
    expect(instantiateDiagramPreset(entry("op-add"), { label: "" }).items[0]).toMatchObject({
      labels: {},
    });
    expect(() =>
      instantiateDiagramPreset(entry("ml-mixture-of-experts"), { newId: () => "same" }),
    ).toThrow(/collision/u);
    expect(() =>
      instantiateDiagramPreset(entry("regular-polygon"), { parameters: { sides: 2 } }),
    ).toThrow(/sides/u);
    expect(() =>
      instantiateDiagramPreset(entry("rectangle"), { parameters: { unknown: 1 } }),
    ).toThrow(/Unknown/u);
    expect(() =>
      instantiateDiagramPreset(entry("rectangle"), { palette: { fill: "red" } }),
    ).toThrow();
  });

  it("searches names, keywords and descriptions with ranked prefix matches", () => {
    const ids = (query: string) => searchDiagramCatalog(query).map((target) => target.id);
    expect(ids("")).toHaveLength(DIAGRAM_CATALOG.length);
    expect(ids("Attention")[0]).toBe("ml-attention");
    expect(ids("causal mask")).toContain("data-attention-mask");
    expect(ids("db")).toEqual([]);
    expect(ids("datab")).toEqual(expect.arrayContaining(["cylinder", "flow-database"]));
    expect(ids("moe")).toEqual(expect.arrayContaining(["ml-router", "ml-mixture-of-experts"]));
    expect(ids("résidual")).toContain("ml-residual");
    expect(ids("elbow")[0]).toBe("connector-elbow");
    expect(ids("ice")).toContain("icon-snowflake");
    expect(ids("fire")).toContain("icon-flame");
    expect(ids("trainable")).toContain("icon-flame");
    expect(ids("frozen")).toContain("icon-snowflake");
    expect(ids("gpu")).toContain("icon-chip");
    expect(ids("zzz nothing")).toEqual([]);
    const custom = { ...entry("rectangle"), id: "project-unet", name: "My U-Net level" };
    expect(searchDiagramCatalog("u-net level", [custom, ...DIAGRAM_CATALOG])[0]).toBe(custom);
  });

  it("styles connections from connector presets", () => {
    const fragment = instantiateDiagramPreset(entry("flow-process"), {
      newId: (key) => `a-${key}`,
    });
    const other = instantiateDiagramPreset(entry("flow-decision"), {
      newId: (key) => `b-${key}`,
      transform: [1, 0, 0, 1, 200, 0],
    });
    const doc = applyDiagramCommand(document(...fragment.items, ...other.items), {
      kind: "connect",
      ...diagramPresetConnection(entry("connector-dashed"), {
        id: "edge",
        parentId: null,
        start: { kind: "port", itemId: "a-shape", portId: "right" },
        end: { kind: "port", itemId: "b-shape", portId: "left" },
      }),
    });
    expect(doc.items.at(-1)).toMatchObject({
      kind: "connector",
      endMarker: "arrow",
      style: { dash: [6, 4] },
    });
    expect(() =>
      diagramPresetConnection(entry("rectangle"), {
        id: "x",
        parentId: null,
        start: { kind: "free", point: [0, 0] },
        end: { kind: "free", point: [1, 1] },
      }),
    ).toThrow();
  });
});

describe("diagram matrices", () => {
  it("evaluates mask patterns", () => {
    const grid = (pattern: Parameters<typeof diagramMaskActive>[0]["pattern"], size = 0) =>
      Array.from({ length: 4 }, (_, row) =>
        Array.from({ length: 4 }, (_, column) =>
          Number(
            diagramMaskActive({ pattern, size, activeFill: null, inactiveFill: null }, row, column),
          ),
        ).join(""),
      );
    expect(grid("causal")).toEqual(["1000", "1100", "1110", "1111"]);
    expect(grid("upper")).toEqual(["1111", "0111", "0011", "0001"]);
    expect(grid("diagonal")).toEqual(["1000", "0100", "0010", "0001"]);
    expect(grid("band", 1)).toEqual(["1100", "1110", "0111", "0011"]);
    expect(grid("block", 2)).toEqual(["1100", "1100", "0011", "0011"]);
    expect(grid("prefix", 2)).toEqual(["1100", "1100", "1110", "1111"]);
  });

  it("layers fills and edits regions, rows, columns and cells", () => {
    let spec = createDiagramMatrixSpec({
      rows: 3,
      columns: 3,
      rowFills: [undefined, "#111111"],
      columnFills: [undefined, undefined, "#222222"],
      mask: { pattern: "diagonal", size: 0, activeFill: "#333333", inactiveFill: null },
      heatmap: { low: "#000000", high: "#ffffff", values: [[0, 0.5, 1]] },
    });
    expect(diagramMatrixCellFill(spec, 0, 1)).toBe("#808080");
    expect(diagramMatrixCellFill(spec, 1, 0)).toBe("#111111");
    expect(diagramMatrixCellFill(spec, 1, 2)).toBe("#222222");
    expect(diagramMatrixCellFill(spec, 1, 1)).toBe("#333333");
    spec = updateDiagramMatrixCells(
      spec,
      { kind: "range", rows: [2, 1], columns: [0, 1] },
      { fill: null, text: "$x$" },
    );
    spec = updateDiagramMatrixCells(
      spec,
      { kind: "cell", row: 2, column: 0 },
      { textColor: "#444444" },
    );
    expect(spec.cells).toHaveLength(4);
    expect(spec.cells.find((cell) => cell.row === 2 && cell.column === 0)).toEqual({
      row: 2,
      column: 0,
      fill: null,
      text: "$x$",
      textColor: "#444444",
    });
    expect(diagramMatrixCellFill(spec, 1, 1)).toBeNull();
    spec = updateDiagramMatrixCells(spec, { kind: "row", row: 1 }, "clear");
    expect(spec.cells).toHaveLength(2);
    const resized = resizeDiagramMatrix({ ...spec, rowLabels: ["a", "b", "c"] }, 2, 2);
    expect(resized.cells).toEqual([]);
    expect(resized.rowLabels).toEqual(["a", "b"]);
    expect(resized.columnFills).toEqual([undefined, undefined]);
    expect(() => resizeDiagramMatrix(spec, 0, 2)).toThrow();
    expect(() => createDiagramMatrixSpec({ rows: 64, columns: 64 })).toThrow(/too many/u);
    expect(() =>
      createDiagramMatrixSpec({
        cells: [
          { row: 0, column: 0 },
          { row: 0, column: 0 },
        ],
      }),
    ).toThrow(/duplicate/u);
  });

  it("builds labeled grids and tensor stacks with resolvable edge ports", () => {
    const spec = updateDiagramMatrixCells(
      createDiagramMatrixSpec({
        rows: 2,
        columns: 3,
        rowLabels: ["$q_1$", "$q_2$"],
        columnLabels: ["$k_1$", "", "$k_3$"],
        rowAxisLabel: "Queries",
        columnAxisLabel: "Keys",
        title: "Scores",
      }),
      { kind: "cell", row: 1, column: 2 },
      { text: "0.9" },
    );
    const matrix = createDiagramMatrix(spec, { newId: (key) => `m-${key}` });
    const doc = document(...matrix.items);
    const nodes = doc.items.filter((item): item is DiagramNode => item.kind === "node");
    expect(nodes.filter((node) => node.geometry.kind === "rectangle")).toHaveLength(6);
    // Two row labels, two non-empty column labels and two axis labels.
    expect(nodes.filter((node) => node.geometry.kind === "text")).toHaveLength(6);
    expect(doc.items.find((item) => item.id === "m-matrix-c1-2")).toMatchObject({
      labels: { inside: { source: "0.9" } },
    });
    expect(doc.items.find((item) => item.id === "m-matrix")).toMatchObject({
      labels: { above: { source: "Scores" } },
    });
    const resolver = createDiagramAnchorResolver(doc);
    const left = resolver.resolvePort("m-matrix", "left").point;
    const cell = resolver.bounds("m-matrix-c0-0", resolver.transforms.get("m-matrix-c0-0"));
    expect(left[0]).toBeCloseTo(cell.left);

    const tensor = createDiagramTensor(
      {
        matrix: createDiagramMatrixSpec({ rows: 2, columns: 2 }),
        depth: 3,
        offset: [-6, 6],
        backPlanes: "outline",
      },
      { newId: (key) => `t-${key}` },
    );
    const tensorDoc = document(...tensor.items);
    const planes = tensorDoc.items.filter(
      (item) => item.kind === "group" && item.parentId === "t-tensor",
    );
    expect(planes.map((plane) => plane.id)).toEqual(["t-tensor-p2", "t-tensor-p1", "t-tensor-p0"]);
    const tensorResolver = createDiagramAnchorResolver(tensorDoc);
    const front = tensorResolver.bounds(
      "t-tensor-p0",
      tensorResolver.transforms.get("t-tensor-p0"),
    );
    expect(tensorResolver.resolvePort("t-tensor", "top").point[1]).toBeCloseTo(front.top);
    expect(tensorResolver.bounds("t-tensor").left).toBeGreaterThanOrEqual(0);
  });
});

describe("composite ML presets", () => {
  it("keeps instances independently editable and combines them into novel modules", () => {
    const first = instantiateDiagramPreset(entry("ml-encoder-layer"), {
      newId: (key) => `a-${key}`,
    });
    const second = instantiateDiagramPreset(entry("ml-residual"), {
      newId: (key) => `b-${key}`,
      transform: [1, 0, 0, 1, 0, -300],
      parameters: { sublayer: "Cross-Attention", norm: "post" },
    });
    const moe = instantiateDiagramPreset(entry("ml-mixture-of-experts"), {
      newId: (key) => `c-${key}`,
      transform: [1, 0, 0, 1, 300, 0],
      parameters: { experts: 3, active: 1 },
    });
    let doc = document(...first.items, ...second.items, ...moe.items);
    const shared = new Set(first.items.map((item) => item.id));
    expect(second.items.some((item) => shared.has(item.id))).toBe(false);

    // Wire the composites through their external ports into one novel module.
    doc = applyDiagramCommand(doc, {
      kind: "connect",
      id: "encoder-to-residual",
      parentId: null,
      start: { kind: "port", itemId: first.rootId, portId: "output" },
      end: { kind: "port", itemId: second.rootId, portId: "input" },
      routeKind: "straight",
      style: { strokeColor: "#000000", strokeWidth: 1, fillColor: null, opacity: 1, dash: [] },
    });
    doc = applyDiagramCommand(doc, {
      kind: "connect",
      id: "residual-to-moe",
      parentId: null,
      start: { kind: "port", itemId: second.rootId, portId: "output" },
      end: { kind: "port", itemId: moe.rootId, portId: "input" },
      routeKind: "orthogonal",
      style: { strokeColor: "#000000", strokeWidth: 1, fillColor: null, opacity: 1, dash: [] },
    });
    doc = applyDiagramCommand(doc, {
      kind: "group",
      ids: [first.rootId, second.rootId, moe.rootId, "encoder-to-residual", "residual-to-moe"],
      group: {
        kind: "group",
        id: "novel",
        parentId: null,
        transform: [1, 0, 0, 1, 0, 0],
        labels: {},
        ports: [
          {
            id: "in",
            name: "In",
            role: "input",
            location: { kind: "binding", itemId: first.rootId, portId: "input" },
          },
          {
            id: "out",
            name: "Out",
            role: "output",
            location: { kind: "binding", itemId: moe.rootId, portId: "output" },
          },
        ],
      },
    });
    expectResolvableConnectors(doc);

    // Edit one instance's internals; a second instance of the same preset is untouched.
    const copy = instantiateDiagramPreset(entry("ml-encoder-layer"), {
      newId: (key) => `d-${key}`,
      transform: [1, 0, 0, 1, -400, 0],
    });
    doc = applyDiagramCommand(doc, { kind: "insert", items: copy.items });
    const attention = doc.items.find((item) => item.id === "a-attention") as DiagramNode;
    doc = applyDiagramCommand(doc, {
      kind: "replace",
      items: [
        {
          ...attention,
          geometry: { kind: "rectangle", width: 220, height: 50, radius: 6 },
          labels: { inside: { ...attention.labels.inside!, source: "Grouped-Query Attention" } },
        },
      ],
    });
    doc = applyDiagramCommand(doc, { kind: "delete", ids: ["a-ffn"] });
    doc = applyDiagramCommand(doc, { kind: "ungroup", id: second.rootId });
    const untouched = copy.items.map((item) => item.id);
    expect(doc.items.filter((item) => untouched.includes(item.id))).toEqual(copy.items);
    expect(doc.items.some((item) => item.id === "a-ffn" || item.id === "a-flow-2")).toBe(false);
    expect(doc.items.find((item) => item.id === "b-sublayer")?.parentId).toBe("novel");
    expectResolvableConnectors(doc);

    // Duplicating a composite remaps all of its internal links.
    doc = applyDiagramCommand(doc, {
      kind: "duplicate",
      ids: [moe.rootId],
      newId: (id) => `${id}-copy`,
      delta: [1, 0, 0, 1, 0, 200],
    });
    const copied = doc.items.filter((item) => item.id.endsWith("-copy"));
    expect(copied.length).toBe(moe.items.length);
    expectResolvableConnectors(doc);
    expect(planDiagramProjection(doc).length).toBeGreaterThan(doc.items.length);
  });

  it("assembles the encoder-decoder from nested encoder and decoder layers", () => {
    const fragment = instantiateDiagramPreset(entry("ml-encoder-decoder"), {
      parameters: { layers: 12 },
    });
    const doc = document(...fragment.items);
    const groups = doc.items.filter(
      (item) => item.kind === "group" && item.parentId === fragment.rootId,
    );
    expect(groups.map((group) => group.id)).toEqual([
      "ml-encoder-decoder-enc-layer",
      "ml-encoder-decoder-dec-layer",
    ]);
    expect(doc.items.find((item) => item.id === "ml-encoder-decoder-enc-repeat")).toMatchObject({
      labels: { inside: { source: "12×" } },
    });
    const resolver = createDiagramAnchorResolver(doc);
    const memory = doc.items.find((item) => item.id === "ml-encoder-decoder-memory")!;
    if (memory.kind !== "connector") throw new Error("memory is not a connector");
    const path = resolveDiagramConnector(doc, memory, resolver).worldPath;
    const end = path.segments.at(-1)!.to;
    const target = resolver.resolvePort("ml-encoder-decoder-dec-layer", "memory").point;
    expect(end[0]).toBeCloseTo(target[0]);
    expect(end[1]).toBeCloseTo(target[1]);
    // Orthogonal routes leave the encoder upward and enter the decoder horizontally.
    expect(path.segments[0]!.to[0]).toBeCloseTo(path.start[0]);
    expect(path.segments.at(-2)!.to[1]).toBeCloseTo(end[1]);
  });
});

it("captures internal links and bound external ports in independent reusable compositions", () => {
  const a = instantiateDiagramPreset(entry("rectangle"), {
    newId: () => "a",
    transform: diagramTranslation(50, 100),
    label: "Query",
  });
  const b = instantiateDiagramPreset(entry("rectangle"), {
    newId: () => "b",
    transform: diagramTranslation(280, 100),
    label: "Key",
  });
  const c = instantiateDiagramPreset(entry("rectangle"), {
    newId: () => "c",
    transform: diagramTranslation(500, 100),
  });
  const first = a.items[0] as DiagramNode;
  const second = b.items[0] as DiagramNode;
  const connector = (id: string, start: DiagramNode, end: DiagramNode): DiagramConnector => ({
    kind: "connector",
    id,
    parentId: null,
    transform: [1, 0, 0, 1, 0, 0],
    start: { kind: "port", itemId: start.id, portId: start.ports[0]!.id },
    end: { kind: "port", itemId: end.id, portId: end.ports[0]!.id },
    route: { kind: "straight" },
    style: first.style,
    startMarker: "none",
    endMarker: "arrow",
  });
  let n = 0;
  const graph = captureDiagramModule(
    document(
      ...a.items,
      ...b.items,
      ...c.items,
      connector("internal", first, second),
      connector("external", second, c.items[0] as DiagramNode),
    ),
    [a.rootId, b.rootId],
    () => `local-${++n}`,
  );
  const group = graph.items.find((item) => item.parentId === null) as DiagramGroup;
  expect(group.ports.every((port) => port.location.kind === "binding")).toBe(true);
  expect(group.ports).toHaveLength(first.ports.length + second.ports.length);
  expect(graph.items.filter((item) => item.kind === "connector")).toHaveLength(1);
  const definition = {
    version: 1 as const,
    id: "123e4567-e89b-42d3-a456-426614174001",
    revision: "123e4567-e89b-42d3-a456-426614174002",
    name: "QK projection",
    document: graph,
  };
  assertDiagramModuleDefinition(definition);
  const preset = diagramModuleCatalogEntry(definition);
  expect(searchDiagramCatalog("qk projection", [preset])).toEqual([preset]);
  const instance = instantiateDiagramPreset(preset, { newId: (key) => `instance-${key}` });
  const placed = document(...instance.items);
  assertDiagramDocument(placed);
  expectResolvableConnectors(placed);
  expect(
    instance.items.every((item) => !graph.items.some((original) => original.id === item.id)),
  ).toBe(true);
  const copiedNode = instance.items.find((item) => item.kind === "node") as DiagramNode;
  expect(copiedNode.style).not.toBe(
    (graph.items.find((item) => item.kind === "node") as DiagramNode).style,
  );
  const localPort = group.ports[0]!;
  const instanceRoot = instance.items.find((item) => item.id === instance.rootId) as DiagramGroup;
  expect(
    createDiagramAnchorResolver(placed).resolvePort(instanceRoot.id, localPort.id).point,
  ).toEqual(createDiagramAnchorResolver(graph).resolvePort(group.id, localPort.id).point);
});
