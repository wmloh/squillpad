import { describe, expect, it } from "vitest";

import {
  diagramCatalogEntry,
  elementBounds,
  instantiateDiagramPreset,
  materializeNativeDiagram,
  type CanvasElement,
} from "@squillpad/core-model";

import { applyGeometryPreviews, parseGeometryPreview } from "./geometry-preview";

const MARKDOWN_ID = "323e4567-e89b-42d3-a456-426614174002";
const markdown: CanvasElement = {
  id: MARKDOWN_ID,
  kind: "markdown",
  position: [10, 20],
  z: 0,
  width: 320,
  height: 160,
  source: `markdown/${MARKDOWN_ID}.md`,
};

describe("geometry previews", () => {
  it("projects movement and resize without mutating canonical elements", () => {
    const moved = applyGeometryPreviews(
      [markdown],
      [
        { kind: "move", elementIds: [MARKDOWN_ID], delta: { x: 5, y: -2 } },
        {
          kind: "resize",
          elementId: MARKDOWN_ID,
          bounds: { x: 15, y: 18, width: 400, height: 200 },
        },
      ],
    );

    expect(moved[0]).toMatchObject({
      position: [15, 18],
      width: 400,
      height: 200,
    });
    expect(markdown).toMatchObject({ position: [10, 20], width: 320, height: 160 });
  });

  it("keeps locked objects in place under move and inserted-space previews", () => {
    const locked = { ...markdown, locked: true };
    expect(
      applyGeometryPreviews(
        [locked],
        [
          { kind: "move", elementIds: [MARKDOWN_ID], delta: { x: 5, y: -2 } },
          { kind: "space", origin: { x: 0, y: 0 }, vector: { x: 0, y: 40 }, remove: false },
        ],
      ),
    ).toEqual([locked]);
  });

  it("keeps a moving selection together at a bounded page edge", () => {
    const second = { ...markdown, id: "second", position: [400, 50] as const };
    const moved = applyGeometryPreviews(
      [markdown, second],
      [{ kind: "move", elementIds: [MARKDOWN_ID, second.id], delta: { x: 240, y: -100 } }],
      { size: { width: 800, height: 600 } },
    );
    expect(moved.map((element) => element.position)).toEqual([
      [90, 0],
      [480, 30],
    ]);
  });

  it("clamps scroll-page moves at the top and sides but not the bottom", () => {
    const layout = { size: { width: 800, height: 600 }, flow: "scroll" as const };
    const move = (delta: { x: number; y: number }) =>
      applyGeometryPreviews(
        [markdown],
        [{ kind: "move", elementIds: [MARKDOWN_ID], delta }],
        layout,
      )[0]?.position;
    expect(move({ x: 0, y: 5000 })).toEqual([markdown.position[0], markdown.position[1] + 5000]);
    expect(move({ x: 2000, y: -1000 })?.[1]).toBe(0);
  });

  it("keeps the opposite resize edge anchored when a resize hits the page edge", () => {
    const [block] = applyGeometryPreviews(
      [markdown],
      [
        {
          kind: "resize",
          elementId: MARKDOWN_ID,
          bounds: { x: 10, y: 20, width: 1600, height: 160 },
        },
      ],
      { size: { width: 800, height: 600 } },
    );
    expect(block?.position).toEqual(markdown.position);
    expect(block?.kind === "markdown" && block.position[0] + block.width).toBeCloseTo(800, 1);
  });

  it("keeps diagram scaling anchored and bounded, and ignores a stale or remote preview", () => {
    let index = 0;
    const records = materializeNativeDiagram(
      {
        version: 1,
        items: instantiateDiagramPreset(diagramCatalogEntry("flow-process")!).items,
      },
      [100, 100],
      { groupId: "diagram", revision: "revision", z: 0, createId: () => `part-${index++}` },
    );
    const before = elementBounds(records[0]!);
    const preview = {
      kind: "diagram-scale",
      groupId: "diagram",
      revision: "revision",
      anchor: { x: before.x, y: before.y },
      scale: 10,
    } as const;
    const result = applyGeometryPreviews(records, [preview], { size: { width: 400, height: 600 } });
    const after = elementBounds(result[0]!);
    expect(after.x).toBeCloseTo(before.x, 2);
    expect(after.y).toBeCloseTo(before.y, 2);
    expect(after.x + after.width).toBeCloseTo(400, 0);
    expect(after.width / after.height).toBeCloseTo(before.width / before.height, 2);
    expect(parseGeometryPreview(preview)).toBeUndefined();
    expect(applyGeometryPreviews(records, [{ ...preview, revision: "stale" }])).toEqual(records);
  });

  it("rejects malformed awareness payloads", () => {
    expect(
      parseGeometryPreview({
        kind: "move",
        elementIds: [MARKDOWN_ID],
        delta: { x: 3, y: 4 },
      }),
    ).toEqual({
      kind: "move",
      elementIds: [MARKDOWN_ID],
      delta: { x: 3, y: 4 },
    });
    expect(parseGeometryPreview({ kind: "resize", elementId: MARKDOWN_ID, bounds: {} })).toBe(
      undefined,
    );
    expect(
      parseGeometryPreview({
        kind: "text-group-move",
        elementId: MARKDOWN_ID,
        deltaY: 18,
      }),
    ).toEqual({ kind: "text-group-move", elementId: MARKDOWN_ID, deltaY: 18 });
    expect(
      parseGeometryPreview({ kind: "text-group-move", elementId: MARKDOWN_ID, deltaY: "18" }),
    ).toBe(undefined);
    const rotated = {
      kind: "shape",
      elementId: MARKDOWN_ID,
      position: [4, 5],
      geometry: { kind: "rectangle", width: 40, height: 20, rotation: 30 },
    };
    expect(parseGeometryPreview(rotated)).toEqual(rotated);
    expect(
      parseGeometryPreview({ ...rotated, geometry: { kind: "triangle", vertices: [[0, 0]] } }),
    ).toBe(undefined);
    expect(applyGeometryPreviews([markdown], [parseGeometryPreview(rotated)!])).toEqual([markdown]);
    const space = {
      kind: "space",
      origin: { x: 10, y: 120 },
      vector: { x: 16, y: -24 },
      remove: true,
    } as const;
    expect(parseGeometryPreview(space)).toEqual(space);
    expect(parseGeometryPreview({ ...space, remove: "yes" })).toBe(undefined);
    expect(parseGeometryPreview({ kind: "vertical-space", cutY: 120, distance: -24 })).toBe(
      undefined,
    );
  });
});
