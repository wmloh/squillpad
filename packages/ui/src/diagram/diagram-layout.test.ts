import { expect, it } from "vitest";
import {
  createDiagramMatrixSpec,
  createDiagramMatrix,
  createDiagramHistory,
  commitDiagramCommands,
  undoDiagram,
  diagramTranslation,
  diagramWorldTransforms,
  emptyDiagram,
  diagramCatalogEntry,
  instantiateDiagramPreset,
  type DiagramDocument,
} from "@squillpad/core-model";
import { snap, arrange } from "./diagram-layout";
import { previewDrag } from "./DiagramGestures";
import { matrixEdit, matrixGrid } from "./MatrixFields";

it("prioritizes coincident ports over edge and grid guides at the current zoom", () => {
  const options = { grid: true, align: true, ports: true };
  const b = { left: 5, top: 6, right: 25, bottom: 26 };
  expect(snap([13, 13], options, 1, [b], [[21, 22]], b, [[5, 6]])).toEqual({
    point: [16, 16],
    guide: { x: 21, y: 22 },
  });
  expect(snap([13, 13], { ...options, ports: false }, 1, [b], [], b)).toEqual({
    point: [10, 10],
    guide: { x: 15, y: 16 },
  });
  expect(snap([13, 13], options, 4, [b], [[21, 22]], b, [[5, 6]]).point).toEqual([15, 14]);
  expect(
    snap([13, 13], { grid: false, align: false, ports: false }, 1, [b], [[13, 13]], b).point,
  ).toEqual([13, 13]);
});

it("distributes unequal widths and matches dimensions in a mirrored parent", () => {
  const items = [0, 60, 90].map(
    (x, i) =>
      instantiateDiagramPreset(diagramCatalogEntry("rectangle")!, {
        newId: () => String(i),
        transform: diagramTranslation(x, 0),
        parentId: "parent",
      }).items[0]!,
  );
  const doc: DiagramDocument = {
    ...emptyDiagram(),
    items: [
      {
        id: "parent",
        kind: "group",
        parentId: null,
        transform: [-1, 0, 0, 1, 100, 0],
        labels: {},
        ports: [],
      },
      ...items,
    ],
  };
  const boxes = new Map(
    items.map((item, i) => [
      item.id,
      { left: [80, 10, 0][i]!, right: [100, 40, 10][i]!, top: 0, bottom: 10 },
    ]),
  );
  const world = diagramWorldTransforms(doc);
  const apply = (mode: "Space X" | "Equal width") =>
    diagramWorldTransforms(
      commitDiagramCommands(createDiagramHistory(doc), [arrange(items, boxes, world, mode)])
        .document,
    );
  expect(apply("Space X").get("1")![4]).toBe(60);
  expect(apply("Equal width").get("2")![0]).toBe(-3);
});

it("scales typography only for a proportional resize and rotates about the selection center", () => {
  const drag = {
    ids: ["a"],
    pointerId: 1,
    start: [20, 10] as const,
    box: { left: 0, right: 20, top: 0, bottom: 10 },
    handle: "resize",
  };
  const free = (point: readonly [number, number]) => ({ point, guide: {} });
  expect(previewDrag(drag, [40, 10], false, free).command).toEqual({
    kind: "transform",
    ids: ["a"],
    delta: [2, 0, -0, 1, 0, 0],
  });
  expect(previewDrag(drag, [40, 10], true, free).command).toMatchObject({
    labelScale: 2,
    delta: [2, 0, -0, 2, 0, 0],
  });
  const delta = previewDrag(
    { ...drag, handle: "rotate", start: [10, 0] },
    [15, 5],
    true,
    free,
  ).delta!;
  expect(delta[1]).toBeCloseTo(1);
  expect(delta[4]).toBeCloseTo(15);
  expect(delta[5]).toBeCloseTo(-5);
});

it("keeps surviving cell identities, text, fills and ports across atomic matrix edits and reload", () => {
  const { items } = createDiagramMatrix(
    createDiagramMatrixSpec({
      rows: 2,
      columns: 2,
      cells: [{ row: 1, column: 0, text: "K", fill: "#123456" }],
    }),
  );
  const doc = { ...emptyDiagram(), items };
  const group = items[0]!;
  if (group.kind !== "group") throw Error("Missing matrix");
  const grid = matrixGrid(doc, group)!;
  const next = commitDiagramCommands(
    createDiagramHistory(doc),
    matrixEdit(group, grid, { rows: 3, columns: 1, gap: 3, rowAxisLabel: "Keys" }),
  );
  const restored = matrixGrid(structuredClone(next.document), group)!;
  expect(restored.nodes.get("matrix-c1-0")).toMatchObject({
    id: grid.nodes.get("matrix-c1-0")!.id,
    labels: { inside: { source: "K" } },
    style: { fillColor: "#123456" },
  });
  expect(restored).toMatchObject({ rows: 3, columns: 1, gap: 3, rowAxisLabel: "Keys" });
  const updated = next.document.items[0]!;
  if (updated.kind !== "group") throw Error("Missing matrix");
  expect(updated.ports.find((p) => p.id === "bottom")?.location).toEqual({
    kind: "point",
    point: [29.6, 78],
  });
  expect(undoDiagram(next).document).toEqual(doc);
});
