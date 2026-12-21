import { describe, expect, it } from "vitest";
import {
  applyDiagramCommand,
  materializeNativeDiagram,
  scaleNativeDiagram,
  elementBounds,
  nativeDiagramAdapter,
  reconstructNativeDiagram,
  validateCanvasRecords,
  validateCanvasLines,
  serializeCanvasJsonLines,
  captureCanvasStamp,
  stampElementsAt,
  duplicateElements,
  ungroupElements,
  detachNativeDiagramMember,
  diagramCatalogEntry,
  instantiateDiagramPreset,
  bringForward,
  canvasStackBlocks,
  assertDiagramDocument,
  commitDiagramCommands,
  composeDiagramTransforms,
  createDiagramHistory,
  DIAGRAM_IDENTITY,
  diagramSelectionRoots,
  diagramWorldTransforms,
  emptyDiagram,
  expandDiagramSelection,
  invertDiagramTransform,
  isDiagramDocument,
  planDiagramProjection,
  projectDiagram,
  reconstructDiagram,
  redoDiagram,
  remapDiagramIds,
  transformDiagramPoint,
  undoDiagram,
  type CanonicalPoint,
  type ShapeCanvasRecord,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramGroup,
  type DiagramLabel,
  type DiagramNode,
  type DiagramProjectionAdapter,
  type DiagramStyle,
  type DiagramTransform,
} from "./index.js";

const style: DiagramStyle = {
  strokeColor: "#223344",
  strokeWidth: 2,
  fillColor: "#ffffcc",
  opacity: 0.8,
  dash: [],
};
const label: DiagramLabel = {
  source: "Cross-attention\n$QK^T$",
  color: "#112233",
  fontSize: 14,
  minimumFontSize: 8,
  alignment: "center",
  wrap: true,
  fit: true,
  rotateWithItem: false,
  padding: 4,
};
const outer: DiagramGroup = {
  kind: "group",
  id: "outer",
  parentId: null,
  transform: [-2, 0, 0, 3, 90, 45],
  ports: [
    {
      id: "out",
      name: "Output",
      role: "output",
      location: { kind: "binding", itemId: "attention", portId: "out" },
    },
  ],
  labels: {},
};
const inner: DiagramGroup = {
  kind: "group",
  id: "inner",
  parentId: outer.id,
  transform: [0, 1, -1, 0, 5, 8],
  ports: [],
  labels: {},
};
const attention: DiagramNode = {
  kind: "node",
  id: "attention",
  parentId: inner.id,
  transform: [1, 0.25, 0, 1, 10, 20],
  geometry: { kind: "rectangle", width: 50, height: 20, radius: 3 },
  style,
  ports: [
    { id: "out", name: "Output", role: "output", location: { kind: "relative", point: [1, 0.5] } },
  ],
  labels: { inside: label },
};
const residual: DiagramNode = {
  ...attention,
  id: "residual",
  parentId: outer.id,
  transform: [1, 0, 0, 1, 115, 30],
  geometry: {
    kind: "polygon",
    points: [
      [0, 12],
      [12, 0],
      [24, 12],
      [12, 24],
    ],
  },
  ports: [
    {
      id: "out",
      name: "Branch",
      role: "either",
      location: { kind: "perimeter", perimeter: { segment: 1, t: 0.5 } },
    },
  ],
  labels: {},
};
const target: DiagramNode = {
  ...attention,
  id: "target",
  parentId: null,
  transform: [1, 0, 0, 1, 350, 50],
};
const internal: DiagramConnector = {
  kind: "connector",
  id: "internal",
  parentId: outer.id,
  transform: DIAGRAM_IDENTITY,
  start: { kind: "port", itemId: attention.id, portId: "out" },
  end: { kind: "perimeter", itemId: residual.id, perimeter: { segment: 0, t: 0.25 } },
  route: {
    kind: "orthogonal",
    bends: [
      [60, 40],
      [90, 40],
    ],
  },
  style,
  startMarker: "none",
  endMarker: "arrow",
  label: { text: label, t: 0.4, offset: [0, -8] },
};
const external: DiagramConnector = {
  ...internal,
  id: "external",
  parentId: null,
  start: { kind: "port", itemId: outer.id, portId: "out" },
  end: { kind: "port", itemId: target.id, portId: "out" },
  route: {
    kind: "curved",
    knots: [[210, 60]],
    controls: [
      [
        [100, 0],
        [130, 60],
      ],
      [
        [230, 60],
        [300, 0],
      ],
    ],
  },
};
const fixture: DiagramDocument = {
  version: 1,
  items: [attention, outer, internal, residual, inner, target, external],
};

function withItem(item: DiagramDocument["items"][number]): DiagramDocument {
  return { ...fixture, items: fixture.items.map((entry) => (entry.id === item.id ? item : entry)) };
}

function expectTransform(actual: DiagramTransform | undefined, expected: DiagramTransform): void {
  expect(actual).toHaveLength(6);
  expected.forEach((entry, index) => expect(actual?.[index]).toBeCloseTo(entry, 10));
}

describe("diagram document", () => {
  it("round-trips nested graph data as JSON, including editable math and topology", () => {
    const loaded: unknown = JSON.parse(JSON.stringify(fixture));
    assertDiagramDocument(loaded);
    expect(loaded).toEqual(fixture);
    expect(isDiagramDocument(emptyDiagram())).toBe(true);
  });

  it.each([
    ["unknown version", { ...fixture, version: 2 }],
    ["duplicate IDs", { ...fixture, items: [...fixture.items, target] }],
    ["missing parent", withItem({ ...attention, parentId: "missing" })],
    ["non-group parent", withItem({ ...attention, parentId: target.id })],
    ["cyclic group", withItem({ ...outer, parentId: inner.id })],
    ["duplicate port", withItem({ ...attention, ports: [...attention.ports, ...attention.ports] })],
    [
      "invalid group binding",
      withItem({
        ...outer,
        ports: [
          { ...outer.ports[0]!, location: { kind: "binding", itemId: target.id, portId: "out" } },
        ],
      }),
    ],
    [
      "dangling endpoint",
      withItem({ ...internal, start: { kind: "port", itemId: "missing", portId: "out" } }),
    ],
    [
      "missing port",
      withItem({ ...internal, start: { kind: "port", itemId: attention.id, portId: "missing" } }),
    ],
    [
      "invalid perimeter",
      withItem({
        ...internal,
        end: { kind: "perimeter", itemId: residual.id, perimeter: { segment: 4, t: 0.5 } },
      }),
    ],
    [
      "invalid route",
      withItem({ ...external, route: { kind: "curved", knots: [[1, 2]], controls: [] } }),
    ],
    ["singular transform", withItem({ ...attention, transform: [1, 0, 0, 0, 0, 0] })],
    ["nonfinite transform", withItem({ ...attention, transform: [1, 0, 0, 1, Infinity, 0] })],
    [
      "out-of-range composed geometry",
      withItem({ ...attention, geometry: { kind: "rectangle", width: 1e9, height: 2, radius: 0 } }),
    ],
    [
      "invalid geometry",
      withItem({
        ...attention,
        geometry: { kind: "rectangle", width: 20, height: 20, radius: 11 },
      }),
    ],
    ["invalid style", withItem({ ...attention, style: { ...style, fillColor: "url(remote)" } })],
    [
      "invalid label",
      withItem({ ...attention, labels: { inside: { ...label, source: "bad\u0000" } } }),
    ],
  ])("rejects %s", (_name, value) => {
    expect(isDiagramDocument(value)).toBe(false);
    expect(() => assertDiagramDocument(value)).toThrow();
  });

  it("limits nested group depth and rejects nested non-JSON data", () => {
    const groups = Array.from(
      { length: 34 },
      (_, index): DiagramGroup => ({
        ...inner,
        id: `g${index}`,
        parentId: index === 0 ? null : `g${index - 1}`,
      }),
    );
    expect(isDiagramDocument({ version: 1, items: groups })).toBe(false);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(isDiagramDocument({ version: 1, items: [{ ...attention, labels: cyclic }] })).toBe(
      false,
    );
  });
  it("accepts curved native geometry and a free endpoint, but rejects degenerate polygons", () => {
    const path: DiagramNode = {
      ...target,
      geometry: {
        kind: "path",
        start: [0, 0],
        segments: [{ kind: "quadratic", control: [10, -5], to: [20, 0] }],
        closed: false,
      },
    };
    const free: DiagramConnector = {
      ...external,
      end: { kind: "free", point: [280, 60] },
    };
    const updated = applyDiagramCommand(fixture, { kind: "replace", items: [path, free] });
    expect(isDiagramDocument(updated)).toBe(true);
    expect(
      isDiagramDocument(
        withItem({
          ...target,
          geometry: {
            kind: "polygon",
            points: [
              [0, 0],
              [1, 1],
              [2, 2],
            ],
          },
        }),
      ),
    ).toBe(false);
  });
});

describe("diagram commands and history", () => {
  it("maps nested points and inverse coordinates exactly through reflected, skewed geometry", () => {
    const world = diagramWorldTransforms(fixture).get(attention.id)!;
    const expected = composeDiagramTransforms(
      outer.transform,
      composeDiagramTransforms(inner.transform, attention.transform),
    );
    expectTransform(world, expected);
    const coordinate = transformDiagramPoint(
      invertDiagramTransform(world),
      transformDiagramPoint(world, [7, 4]),
    );
    expect(coordinate[0]).toBeCloseTo(7);
    expect(coordinate[1]).toBeCloseTo(4);
    const delta: DiagramTransform = [0, 1, 1, 0, -10, 22];
    expect(
      diagramSelectionRoots(fixture, [outer.id, inner.id, attention.id]).map((item) => item.id),
    ).toEqual([outer.id]);
    expect(expandDiagramSelection(fixture, [outer.id]).map((item) => item.id)).toEqual([
      attention.id,
      outer.id,
      internal.id,
      residual.id,
      inner.id,
    ]);
    const moved = applyDiagramCommand(fixture, {
      kind: "transform",
      ids: [outer.id, attention.id],
      delta,
    });
    expectTransform(
      diagramWorldTransforms(moved).get(attention.id),
      composeDiagramTransforms(delta, world),
    );
    expect(moved.items.find((item) => item.id === attention.id)).toBe(attention);
    const nested = applyDiagramCommand(fixture, {
      kind: "transform",
      ids: [attention.id],
      delta,
      labelScale: 2,
    });
    expectTransform(
      diagramWorldTransforms(nested).get(attention.id),
      composeDiagramTransforms(delta, world),
    );
    expect(nested.items.find((item) => item.id === attention.id)).toMatchObject({
      labels: { inside: { fontSize: 28 } },
    });
  });

  it("groups and ungroups without changing world geometry or route control positions", () => {
    const group: DiagramGroup = {
      ...inner,
      id: "new-group",
      parentId: outer.id,
      transform: [0.5, 1, -2, 0, 5, -2],
    };
    const grouped = applyDiagramCommand(fixture, {
      kind: "group",
      ids: [internal.id, residual.id, inner.id],
      group,
    });
    const ungrouped = applyDiagramCommand(grouped, { kind: "ungroup", id: group.id });
    for (const [id, transform] of diagramWorldTransforms(fixture)) {
      expectTransform(diagramWorldTransforms(grouped).get(id), transform);
      expectTransform(diagramWorldTransforms(ungrouped).get(id), transform);
    }
    expect(ungrouped.items.find((item) => item.id === internal.id)).toMatchObject({
      route: internal.route,
      start: internal.start,
      end: internal.end,
    });
    const outerUngrouped = applyDiagramCommand(fixture, { kind: "ungroup", id: outer.id });
    expect(outerUngrouped.items.find((item) => item.id === external.id)).toMatchObject({
      start: internal.start,
    });
  });

  it("copies internal edges and remaps bindings, without copying external links", () => {
    const newId = (id: string) => `copy-${id}`;
    const duplicate = applyDiagramCommand(fixture, {
      kind: "duplicate",
      ids: [outer.id],
      newId,
      delta: [1, 0, 0, 1, 25, 10],
    });
    expect(duplicate.items.map((item) => item.id)).toEqual([
      ...fixture.items.map((item) => item.id),
      "copy-attention",
      "copy-outer",
      "copy-internal",
      "copy-residual",
      "copy-inner",
    ]);
    expect(duplicate.items.find((item) => item.id === "copy-outer")).toMatchObject({
      ports: [{ location: { itemId: "copy-attention", portId: "out" } }],
    });
    expect(duplicate.items.find((item) => item.id === "copy-internal")).toMatchObject({
      start: { itemId: "copy-attention" },
      end: { itemId: "copy-residual" },
    });
    expect(duplicate.items.find((item) => item.id === external.id)).toBe(external);
    expect(() =>
      applyDiagramCommand(fixture, { kind: "duplicate", ids: [outer.id], newId: (id) => id }),
    ).toThrow();
    const remapped = remapDiagramIds(fixture, newId);
    expect(remapped.items.find((item) => item.id === "copy-external")).toMatchObject({
      start: { itemId: "copy-outer" },
      end: { itemId: "copy-target" },
    });
    expect(remapDiagramIds(remapped, (id) => id.slice(5))).toEqual(fixture);
  });

  it("atomically removes incident references and reverses a multi-command gesture", () => {
    const history = createDiagramHistory(fixture, 2);
    const edited = commitDiagramCommands(history, [
      { kind: "delete", ids: [attention.id] },
      { kind: "reorder", parentId: null, ids: [target.id, outer.id] },
    ]);
    expect(edited.document.items.map((item) => item.id)).toEqual([
      target.id,
      residual.id,
      inner.id,
      outer.id,
    ]);
    expect(edited.document.items.find((item) => item.id === outer.id)).toMatchObject({ ports: [] });
    const undone = undoDiagram(edited);
    expect(undone.document).toBe(fixture);
    expect(redoDiagram(undone).document).toBe(edited.document);
    expect(commitDiagramCommands(undone, []).future).toBe(undone.future);
    const branched = commitDiagramCommands(undone, [{ kind: "delete", ids: [external.id] }]);
    expect(branched.future).toEqual([]);
    expect(() =>
      commitDiagramCommands(history, [
        { kind: "delete", ids: [attention.id] },
        { kind: "delete", ids: ["missing"] },
      ]),
    ).toThrow();
    expect(history.document).toEqual(fixture);
  });
});

interface NativeFixture {
  readonly position: CanonicalPoint;
  readonly payload: string;
}

// A deterministic stand-in for the later canonical shape adapter, retaining every part's data.
const adapter: DiagramProjectionAdapter<NativeFixture> = {
  materialize: (part) => ({
    position: [part.transform[4], part.transform[5]],
    payload: JSON.stringify(part),
  }),
  position: (native) => native.position,
  translate: (native, [x, y]) => ({
    ...native,
    position: [native.position[0] + x, native.position[1] + y],
  }),
  matches: (actual, expected) =>
    actual.payload === expected.payload &&
    actual.position[0] === expected.position[0] &&
    actual.position[1] === expected.position[1],
};

describe("diagram projection contract", () => {
  it("plans stable semantic keys and reopens a translated group with its complete source", () => {
    const keys = planDiagramProjection(fixture).map((part) => part.partKey);
    expect(keys).toEqual([
      "internal:connector",
      "internal:annotation",
      "residual:geometry",
      "attention:geometry",
      "attention:label:inside",
      "target:geometry",
      "target:label:inside",
      "external:connector",
      "external:annotation",
    ]);
    const members = projectDiagram(fixture, [10, 20], adapter);
    expect(members.filter((member) => member.source)).toHaveLength(1);
    expect(projectDiagram(fixture, [10, 20], adapter)).toEqual(members);
    const relocated = members.map((member) => ({
      ...member,
      native: adapter.translate(member.native, [-50, 80]),
    }));
    expect(reconstructDiagram(relocated, adapter)).toEqual({
      document: fixture,
      origin: [-40, 100],
      projectionVersion: 2,
    });
    const edited = applyDiagramCommand(fixture, {
      kind: "replace",
      items: [{ ...attention, style: { ...style, fillColor: "#ff0000" } }],
    });
    expect(planDiagramProjection(edited).map((part) => part.partKey)).toEqual(keys);
    expect(
      planDiagramProjection(remapDiagramIds(fixture, (id) => `new-${id}`)).map(
        (part) => part.partKey,
      ),
    ).toEqual(keys.map((key) => `new-${key}`));
  });

  it("rejects incomplete, duplicated, reordered, corrupted and independently moved native parts", () => {
    const members = projectDiagram(fixture, [10, 20], adapter);
    const moved = { ...members[1]!, native: adapter.translate(members[1]!.native, [1, 0]) };
    const changed = { ...members[1]!, native: { ...members[1]!.native, payload: "changed" } };
    expect(() => reconstructDiagram(members.slice(1), adapter)).toThrow();
    expect(() => reconstructDiagram(members.slice(0, -1), adapter)).toThrow();
    expect(() =>
      reconstructDiagram([members[0]!, members[0]!, ...members.slice(2)], adapter),
    ).toThrow();
    expect(() =>
      reconstructDiagram([members[1]!, members[0]!, ...members.slice(2)], adapter),
    ).toThrow();
    expect(() => reconstructDiagram([members[0]!, moved, ...members.slice(2)], adapter)).toThrow();
    expect(() =>
      reconstructDiagram([members[0]!, changed, ...members.slice(2)], adapter),
    ).toThrow();
    expect(() => projectDiagram(emptyDiagram(), [0, 0], adapter)).toThrow();
  });
});

it("preserves complete native diagram groups through canonical records, copies and stamps", () => {
  let sequence = 0;
  const id = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
  const graph: DiagramDocument = {
    version: 1,
    items: instantiateDiagramPreset(diagramCatalogEntry("rectangle")!).items,
  };
  const doubled = applyDiagramCommand(graph, {
    kind: "duplicate",
    ids: graph.items.map((item) => item.id),
    newId: (key) => key + "-copy",
    delta: [1, 0, 0, 1, 100, 55],
  });
  const groupId = id();
  const records = materializeNativeDiagram(doubled, [100.123, 20.456], {
    groupId,
    revision: id(),
    z: 0,
    createId: id,
  });
  expect(records.length).toBeGreaterThan(1);
  const decoded = validateCanvasLines(
    serializeCanvasJsonLines(records)
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown),
  );
  expect(decoded.success).toBe(true);
  if (!decoded.success) throw new Error("Invalid canonical group");
  expect(reconstructNativeDiagram(decoded.data.canvas)).toMatchObject({
    document: doubled,
    origin: [100.123, 20.456],
  });
  expect(validateCanvasRecords(records.slice(0, -1)).success).toBe(false);
  expect(
    validateCanvasRecords(
      records.map((record, index) => (index ? record : { ...record, z: records[1]!.z })),
    ).success,
  ).toBe(false);
  const selection = new Set([records[0]!.id]);
  const copy = duplicateElements(records, selection, id);
  const copied = copy.elements.filter((record) => copy.duplicatedIds.has(record.id));
  expect(reconstructNativeDiagram(copied).document).toEqual(doubled);
  expect(copied[0]!.groupId).not.toBe(groupId);
  const stamp = captureCanvasStamp(records, selection, id())!;
  const placement = stampElementsAt(stamp, { x: 500, y: 400 }, false, id);
  expect(reconstructNativeDiagram(placement).document).toEqual(doubled);
  expect(placement[0]!.groupId).not.toBe(groupId);
  expect(validateCanvasRecords(placement).success).toBe(true);
  expect(
    records
      .map(detachNativeDiagramMember)
      .every((record) => record.groupId === undefined && !("diagram" in record)),
  ).toBe(true);
  expect(ungroupElements(records, selection)).toEqual(records);
  const ordered = bringForward(copy.elements, selection);
  expect(canvasStackBlocks(ordered).map((block) => block[0]!.groupId)).toEqual([
    copied[0]!.groupId,
    groupId,
  ]);
});

it("scales a complete diagram about a canvas anchor, including annotation frames and markers", () => {
  let sequence = 0;
  const id = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
  const small = { ...label, source: "Note", fontSize: 6, minimumFontSize: 4, padding: 1 };
  const graph = {
    ...fixture,
    items: fixture.items.map((item) =>
      item.id === target.id
        ? { ...target, labels: { ...target.labels, above: small } }
        : item.id === external.id
          ? {
              ...external,
              style: { ...style, dash: [6, 4] },
              label: { ...external.label!, text: small },
            }
          : item,
    ),
  };
  const records = materializeNativeDiagram(graph, [100, 200], {
    groupId: id(),
    revision: id(),
    z: 5,
    createId: id,
  });
  const original = reconstructNativeDiagram(records);
  const anchor: CanonicalPoint = [200, 300];
  for (const scale of [0.4, 2]) {
    const resized = scaleNativeDiagram(original, scale, anchor);
    expect(validateCanvasRecords(resized).success).toBe(true);
    expect(reconstructNativeDiagram(resized).members.map(({ id, z }) => ({ id, z }))).toEqual(
      records.map(({ id, z }) => ({ id, z })),
    );
    resized.forEach((record, index) => {
      const before = records[index]!;
      const bounds = elementBounds(before);
      const after = elementBounds(record);
      expect(after.x).toBeCloseTo(anchor[0] + (bounds.x - anchor[0]) * scale, 1);
      expect(after.y).toBeCloseTo(anchor[1] + (bounds.y - anchor[1]) * scale, 1);
      expect(after.width).toBeCloseTo(bounds.width * scale, 1);
      expect(after.height).toBeCloseTo(bounds.height * scale, 1);
      expect(record.style.strokeWidth).toBeCloseTo(before.style.strokeWidth * scale, 3);
      if (before.geometry.kind === "label" && record.geometry.kind === "label")
        expect(record.geometry.text.fontSize).toBeCloseTo(before.geometry.text.fontSize * scale, 3);
    });
  }
});

it("fits inside labels to non-rectangular outlines and still reopens version 1 groups", () => {
  let sequence = 0;
  const id = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
  const graph: DiagramDocument = {
    version: 1,
    items: [
      ...instantiateDiagramPreset(diagramCatalogEntry("ellipse")!, { label: "$\\sigma$" }).items,
      ...instantiateDiagramPreset(diagramCatalogEntry("rectangle")!, {
        label: "Box",
        transform: [1, 0, 0, 1, 200, 0],
      }).items,
    ],
  };
  const labels = (records: readonly ShapeCanvasRecord[]) =>
    records.flatMap((record) => (record.geometry.kind === "label" ? [record.geometry] : []));
  const current = materializeNativeDiagram(graph, [10, 20], {
    groupId: id(),
    revision: id(),
    z: 0,
    createId: id,
  });
  const [ellipse, rectangle] = labels(current);
  // The ellipse label fits within its sampled outline; an unrotated rectangle fills its frame.
  expect(ellipse!.region).toHaveLength(32);
  expect(ellipse!.region!.flat().every((value) => value >= 0 && value <= 1)).toBe(true);
  expect(rectangle!.region).toBeUndefined();
  expect(validateCanvasRecords(current).success).toBe(true);
  expect(reconstructNativeDiagram(current).projectionVersion).toBe(2);

  const groupId = id();
  const legacy = projectDiagram(graph, [10, 20], nativeDiagramAdapter(graph, 1), 1).map(
    (part, index) => ({
      kind: "shape" as const,
      ...part.native,
      id: id(),
      groupId,
      z: index,
      diagram: {
        partKey: part.partKey,
        ...(part.source ? { source: part.source, revision: id() } : {}),
      },
    }),
  );
  expect(labels(legacy).every((label) => label.region === undefined)).toBe(true);
  expect(validateCanvasRecords(legacy).success).toBe(true);
  expect(reconstructNativeDiagram(legacy)).toMatchObject({
    document: graph,
    origin: [10, 20],
    projectionVersion: 1,
  });
  const scaledLegacy = scaleNativeDiagram(reconstructNativeDiagram(legacy), 1.5, [10, 20]);
  expect(validateCanvasRecords(scaledLegacy).success).toBe(true);
  expect(reconstructNativeDiagram(scaledLegacy).projectionVersion).toBe(1);
  expect(labels(scaledLegacy).every((label) => label.region === undefined)).toBe(true);
  // A version 1 source cannot carry version 2 native parts.
  const mixed = legacy.map((record, index) => ({ ...record, geometry: current[index]!.geometry }));
  expect(() => reconstructNativeDiagram(mixed)).toThrow();
});
