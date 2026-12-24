import { describe, expect, it } from "vitest";

import {
  applyDiagramCommand,
  assertDiagramDocument,
  availableDiagramColors,
  captureDiagramModule,
  diagramCatalogEntry,
  emptyDiagram,
  instantiateDiagramPreset,
  isDiagramDocument,
  planDiagramProjection,
  nativeDiagramAdapter,
  setDiagramFill,
  type DiagramCommand,
  type DiagramDocument,
  type DiagramGroup,
  type DiagramNode,
} from "./index.js";

let sequence = 0;
const newId = () => `id-${++sequence}`;

function place(id: string, document: DiagramDocument = emptyDiagram(), parameters = {}) {
  const preset = instantiateDiagramPreset(diagramCatalogEntry(id)!, { newId, parameters });
  return {
    root: preset.rootId,
    document: applyDiagramCommand(document, { kind: "insert", items: preset.items }),
  };
}
const run = (document: DiagramDocument, ...commands: DiagramCommand[]) =>
  commands.reduce(applyDiagramCommand, document);
const group = (document: DiagramDocument, id: string) =>
  document.items.find((item) => item.id === id) as DiagramGroup;
const cells = (document: DiagramDocument, parent: string) =>
  document.items.filter(
    (item): item is DiagramNode => item.kind === "node" && item.parentId === parent,
  );
const cell = (document: DiagramDocument, parent: string, row: number, column: number) =>
  cells(document, parent)[row * 6 + column]!;

const accent = {
  kind: "set-color",
  owner: null,
  variable: { name: "accent", color: "#112233" },
} as const;

describe("diagram color variables", () => {
  it("recolors a mask triangle and follows a diagram variable", () => {
    const { root, document } = place("data-attention-mask");
    expect(group(document, root).colors?.map((color) => color.name)).toEqual(
      expect.arrayContaining(["tril", "triu", "stroke", "text"]),
    );
    let next = run(document, {
      kind: "set-color",
      owner: root,
      variable: { name: "triu", color: "#ff0000" },
    });
    expect(cell(next, root, 0, 5).style.fillColor).toBe("#ff0000");
    expect(cell(next, root, 5, 0).style).toEqual(cell(document, root, 5, 0).style);

    next = run(
      next,
      accent,
      {
        kind: "set-color",
        owner: root,
        variable: { name: "triu", color: "#ff0000", global: "accent" },
      },
      { ...accent, variable: { name: "accent", color: "#445566" } },
      { kind: "rename-color", owner: null, name: "accent", to: "brand" },
    );
    expect(cell(next, root, 0, 5).style.fillColor).toBe("#445566");
    expect(group(next, root).colors).toContainEqual({
      name: "triu",
      color: "#445566",
      global: "brand",
    });

    // Removing the target keeps the last color and unlinks.
    next = run(next, { kind: "remove-color", owner: null, name: "brand" });
    expect(next.colors).toBeUndefined();
    expect(group(next, root).colors).toContainEqual({ name: "triu", color: "#445566" });
  });

  it("keeps same-named variables of separate modules independent", () => {
    const first = place("data-attention-mask");
    const second = place("data-attention-mask", first.document);
    const next = run(second.document, {
      kind: "set-color",
      owner: first.root,
      variable: { name: "triu", color: "#ff0000" },
    });
    expect(cell(next, first.root, 0, 5).style.fillColor).toBe("#ff0000");
    expect(cell(next, second.root, 0, 5).style.fillColor).not.toBe("#ff0000");
  });

  it("renames, removes and releases module variables without changing colors", () => {
    const { root, document } = place("data-attention-mask");
    const before = cell(document, root, 0, 5).style.fillColor;
    const renamed = run(document, {
      kind: "rename-color",
      owner: root,
      name: "triu",
      to: "future",
    });
    expect(cell(renamed, root, 0, 5).style).toMatchObject({
      fillColor: before,
      fillVariable: "future",
    });
    const removed = run(renamed, { kind: "remove-color", owner: root, name: "future" });
    expect(cell(removed, root, 0, 5).style.fillColor).toBe(before);
    expect(cell(removed, root, 0, 5).style.fillVariable).toBeUndefined();
    expect(() =>
      run(document, { kind: "rename-color", owner: root, name: "triu", to: "tril" }),
    ).toThrow(/exists/);

    const linked = run(document, accent, {
      kind: "set-color",
      owner: root,
      variable: { name: "triu", color: "#000000", global: "accent" },
    });
    const id = cell(linked, root, 0, 5).id;
    const lower = cell(linked, root, 5, 0);
    const loose = run(linked, { kind: "ungroup", id: root });
    const find = (id: string) => loose.items.find((item) => item.id === id) as DiagramNode;
    expect(find(id).style).toMatchObject({ fillColor: "#112233", fillVariable: "global:accent" });
    expect(find(lower.id).style.fillColor).toBe(lower.style.fillColor);
    expect(find(lower.id).style.fillVariable).toBeUndefined();
  });

  it("captures self-contained modules and keeps variables out of native shapes", () => {
    const { root, document } = place("data-attention-mask");
    const linked = run(document, accent, {
      kind: "set-color",
      owner: root,
      variable: { name: "triu", color: "#000000", global: "accent" },
    });
    const captured = captureDiagramModule(linked, [root], newId);
    expect(captured.colors).toBeUndefined();
    expect(
      captured.items.flatMap((item) => (item.kind === "group" ? item.colors : [])),
    ).toContainEqual({ name: "triu", color: "#112233" });
    const adapter = nativeDiagramAdapter(linked);
    const native = planDiagramProjection(linked).map((part) => adapter.materialize(part, linked));
    expect(JSON.stringify(native)).not.toContain("Variable");
  });

  it("lists nearest module variables before diagram variables", () => {
    const { root, document } = place("data-attention-mask", run(emptyDiagram(), accent));
    const options = availableDiagramColors(document, root);
    expect(options.map((option) => option.reference)).toContain("triu");
    expect(options.at(-1)).toMatchObject({ reference: "global:accent", owner: null });
  });

  it("names composite roles and accepts the largest matrix", () => {
    const encoder = place("ml-encoder-layer");
    expect(group(encoder.document, encoder.root).colors?.map((color) => color.name)).toEqual(
      expect.arrayContaining(["attention", "feed-forward", "normalization"]),
    );
    const large = place("data-attention-mask", emptyDiagram(), { rows: 60 });
    assertDiagramDocument(large.document);
  });

  it("rejects malformed variables and drops dangling references on edit", () => {
    const color = { name: "a", color: "#112233" };
    for (const colors of [
      [color, color],
      [{ name: "1a", color: "#112233" }],
      [{ name: "a", color: "red" }],
      [{ ...color, global: "b" }],
    ])
      expect(isDiagramDocument({ ...emptyDiagram(), colors })).toBe(false);
    const { root, document } = place("rectangle");
    const node = document.items.find((item) => item.id === root) as DiagramNode;
    const next = run(document, {
      kind: "replace",
      items: [
        { ...node, style: setDiagramFill(node.style, { color: "#abcdef", variable: "missing" }) },
      ],
    });
    expect((next.items[0] as DiagramNode).style).toEqual({ ...node.style, fillColor: "#abcdef" });
  });
});
