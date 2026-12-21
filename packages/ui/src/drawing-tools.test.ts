import { describe, expect, it } from "vitest";

import {
  validateCanvasRecords,
  type CanvasElement,
  type ProfileTablePreferences,
  type InkCanvasRecord,
  type ShapeStyle,
} from "@squillpad/core-model";

import {
  acceptsDrawingPointer,
  createCurvedArrowRecord,
  createShapeRecord,
  createTableRecord,
  elementContainsSelectionPoint,
  eraseElements,
  eraseInk,
  insertSpace,
  lassoSelectElements,
  lassoSelectInk,
  updateSelectedInkStyle,
  updateSelectedShapeStyle,
  updateSelectedTableGeometry,
  updateSelectedTableStyle,
} from "./drawing-tools";
import { selectCanvasLasso } from "./canvas-selection-gesture";
import { buildInkPlayback } from "./ink-replay";

const ID = "423e4567-e89b-42d3-a456-426614174003";
const SHAPE_STYLE: ShapeStyle = {
  strokeColor: "#111111",
  strokeWidth: 2,
  fillColor: null,
  opacity: 1,
};
const ink: InkCanvasRecord = {
  id: ID,
  kind: "ink",
  position: [0, 0],
  z: 0,
  points: [
    [0, 0],
    [50, 0],
    [100, 0],
  ],
  style: { color: "#111111", width: 4, opacity: 1, highlighter: false },
};
const markdown: CanvasElement = {
  id: "a23e4567-e89b-42d3-a456-426614174009",
  kind: "markdown",
  position: [20, 20],
  z: 1,
  width: 80,
  height: 50,
  source: "markdown/a23e4567-e89b-42d3-a456-426614174009.md",
};

describe("drawing tools", () => {
  it("accepts pen and generic mouse drawing while reserving touch for navigation", () => {
    expect(acceptsDrawingPointer("pen", 0, true, true)).toBe(true);
    expect(acceptsDrawingPointer("mouse", 0, true, true)).toBe(true);
    expect(acceptsDrawingPointer("touch", 0, true, true)).toBe(false);
    expect(acceptsDrawingPointer("touch", 0, true, false)).toBe(true);
    expect(acceptsDrawingPointer("pen", 5, true, true)).toBe(true);
  });

  it("creates semantic constrained arrows and circles", () => {
    const arrow = createShapeRecord(
      ID,
      0,
      "arrow",
      { x: 10, y: 10 },
      { x: 34, y: 18 },
      SHAPE_STYLE,
      true,
    );
    expect(arrow.geometry.kind).toBe("arrow");
    if (arrow.geometry.kind === "arrow") expect(arrow.geometry.end[1]).toBe(0);
    const ellipse = createShapeRecord(
      ID,
      0,
      "ellipse",
      { x: 0, y: 0 },
      { x: 30, y: 10 },
      SHAPE_STYLE,
      true,
    );
    expect(ellipse.geometry).toMatchObject({
      kind: "ellipse",
      width: 30,
      height: 30,
    });
  });

  it("whole-stroke erases through an atomic immutable result", () => {
    expect(
      eraseInk(
        [ink],
        [
          { x: 50, y: -10 },
          { x: 50, y: 10 },
        ],
        3,
        "stroke",
      ),
    ).toEqual([]);
    expect(eraseInk([ink], [{ x: 200, y: 0 }], 3, "stroke")).toEqual([ink]);
    expect(
      eraseInk(
        [ink],
        [
          { x: 200, y: 0 },
          { x: 220, y: 0 },
        ],
        3,
        "stroke",
      ),
    ).toEqual([ink]);
  });

  it("leaves locked objects to the eraser and the lasso", () => {
    const locked = { ...ink, locked: true };
    const crossing = [
      { x: 50, y: -10 },
      { x: 50, y: 10 },
    ];
    expect(eraseElements([locked], crossing, 3, "segment")).toEqual([locked]);
    expect(eraseElements([locked], crossing, 3, "stroke")).toEqual([locked]);
    const lasso = [
      { x: -10, y: -10 },
      { x: 120, y: -10 },
      { x: 120, y: 10 },
      { x: -10, y: 10 },
    ];
    expect(selectCanvasLasso([locked], lasso, new Set(), false)).toEqual(new Set());
    expect(selectCanvasLasso([ink], lasso, new Set(), false)).toEqual(new Set([ID]));
  });

  it("splits segment-erased ink into deterministic editable records", () => {
    const first = eraseInk(
      [ink],
      [
        { x: 50, y: -5 },
        { x: 50, y: 5 },
      ],
      5,
      "segment",
    );
    const second = eraseInk(
      [ink],
      [
        { x: 50, y: -5 },
        { x: 50, y: 5 },
      ],
      5,
      "segment",
    );
    expect(first).toEqual(second);
    expect(first).toHaveLength(2);
    expect(first.every((element) => element.kind === "ink")).toBe(true);
    expect(validateCanvasRecords(first).success).toBe(true);
  });

  it("replays every surviving piece of a recorded stroke using its current style and layer", () => {
    const layerId = "123e4567-e89b-42d3-a456-426614174001";
    const pieces = eraseElements(
      [{ ...ink, layerId, style: { ...ink.style, color: "#7d1166" } }],
      [
        { x: 50, y: -5 },
        { x: 50, y: 5 },
      ],
      5,
      "segment",
      new Set([ink.id]),
    );
    expect(pieces).toHaveLength(2);
    expect(pieces[1]).toMatchObject({
      inkReplaySourceId: ink.id,
      layerId,
      style: { color: "#7d1166" },
    });
    const take = {
      createdAt: 0,
      steps: [
        { elementId: "223e4567-e89b-42d3-a456-426614174002", durationMs: 500 },
        { elementId: ink.id, durationMs: 300 },
      ],
    };
    const playback = buildInkPlayback(take, pieces);
    expect([...playback!.strokes.keys()]).toEqual(pieces.map(({ id }) => id));
    expect(playback!.duration).toBe(300);
    expect(buildInkPlayback(take, [pieces[1]!])?.strokes.has(pieces[1]!.id)).toBe(true);
    expect(buildInkPlayback(take, [])).toBeUndefined();
  });

  it("lassos by detailed stroke geometry after bounds prefiltering", () => {
    expect(
      lassoSelectInk(
        [ink],
        [
          { x: 40, y: -10 },
          { x: 60, y: -10 },
          { x: 60, y: 10 },
          { x: 40, y: 10 },
        ],
      ),
    ).toEqual(new Set([ID]));
    expect(
      lassoSelectInk(
        [ink],
        [
          { x: 120, y: -10 },
          { x: 140, y: -10 },
          { x: 140, y: 10 },
        ],
      ),
    ).toEqual(new Set());
  });

  it("hits ink strokes, dots and highlighters without hitting empty ink bounds", () => {
    const loop: InkCanvasRecord = {
      ...ink,
      points: [
        [0, 0],
        [100, 0],
        [100, 100],
        [0, 100],
        [0, 0],
      ],
      style: { ...ink.style, smoothing: 0 },
    };
    expect(elementContainsSelectionPoint(loop, { x: 50, y: 50 }, 4)).toBe(false);
    expect(elementContainsSelectionPoint(loop, { x: 50, y: 5 }, 4)).toBe(true);
    expect(elementContainsSelectionPoint(loop, { x: 50, y: 8 }, 4)).toBe(false);
    const dot = {
      ...ink,
      position: [20, 30] as const,
      points: [[0, 0] as const],
    };
    expect(elementContainsSelectionPoint(dot, { x: 20, y: 30 })).toBe(true);
    expect(elementContainsSelectionPoint(dot, { x: 30, y: 30 }, 4)).toBe(false);
    const highlighter = {
      ...ink,
      style: { ...ink.style, highlighter: true, width: 30 },
    };
    expect(elementContainsSelectionPoint(highlighter, { x: 50, y: 12 })).toBe(true);
    expect(elementContainsSelectionPoint(highlighter, { x: 50, y: 22 }, 4)).toBe(false);
    expect(elementContainsSelectionPoint(ink, { x: 50, y: 5 }, 4)).toBe(true);
    expect(elementContainsSelectionPoint(ink, { x: 50, y: 5 }, 1)).toBe(false);
  });

  it.each(["rectangle", "ellipse"] as const)("hits only %s outlines regardless of fill", (kind) => {
    for (const fillColor of [null, "#111111"]) {
      const shape = createShapeRecord(
        ID,
        0,
        kind,
        { x: 10, y: 20 },
        { x: 110, y: 120 },
        {
          ...SHAPE_STYLE,
          fillColor,
          strokeWidth: 12,
        },
      );
      expect(elementContainsSelectionPoint(shape, { x: 60, y: 70 }, 4)).toBe(false);
      expect(elementContainsSelectionPoint(shape, { x: 60, y: 29 }, 0)).toBe(true);
      expect(elementContainsSelectionPoint(shape, { x: 60, y: 17 }, 4)).toBe(true);
      expect(elementContainsSelectionPoint(shape, { x: 60, y: 14 }, 4)).toBe(false);
      if (kind === "ellipse") {
        expect(elementContainsSelectionPoint(shape, { x: 12, y: 22 }, 4)).toBe(false);
      }
    }
  });

  it("hits diagonal line and arrow geometry instead of their bounding boxes", () => {
    const line = createShapeRecord(ID, 0, "line", { x: 0, y: 0 }, { x: 100, y: 100 }, SHAPE_STYLE);
    expect(elementContainsSelectionPoint(line, { x: 50, y: 50 }, 4)).toBe(true);
    expect(elementContainsSelectionPoint(line, { x: 10, y: 80 }, 4)).toBe(false);
    const arrow = createShapeRecord(
      ID,
      0,
      "arrow",
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      {
        ...SHAPE_STYLE,
        strokeWidth: 6,
      },
    );
    expect(elementContainsSelectionPoint(arrow, { x: 78, y: 10 })).toBe(true);
    expect(elementContainsSelectionPoint(arrow, { x: 50, y: 10 })).toBe(false);
    expect(
      lassoSelectElements(
        [arrow],
        [
          { x: 76, y: 8 },
          { x: 80, y: 8 },
          { x: 80, y: 12 },
          { x: 76, y: 12 },
        ],
      ),
    ).toEqual(new Set([arrow.id]));
  });

  it.each(["rectangle", "ellipse"] as const)(
    "lassos nested ink without selecting a surrounding filled %s",
    (kind) => {
      const shape = createShapeRecord(
        "shape",
        1,
        kind,
        { x: 0, y: 0 },
        { x: 200, y: 200 },
        {
          ...SHAPE_STYLE,
          fillColor: "#111111",
        },
      );
      const nestedInk = { ...ink, position: [50, 100] as const };
      const polygon = [
        { x: 40, y: 90 },
        { x: 160, y: 90 },
        { x: 160, y: 110 },
        { x: 40, y: 110 },
      ];
      expect(lassoSelectElements([shape, nestedInk], polygon)).toEqual(new Set([ink.id]));
      expect(
        lassoSelectElements(
          [shape],
          [
            { x: -10, y: -10 },
            { x: 210, y: -10 },
            { x: 210, y: 210 },
            { x: -10, y: 210 },
          ],
        ),
      ).toEqual(new Set([shape.id]));
      expect(
        lassoSelectElements(
          [shape],
          [
            { x: 90, y: -10 },
            { x: 110, y: -10 },
            { x: 110, y: 10 },
            { x: 90, y: 10 },
          ],
        ),
      ).toEqual(new Set([shape.id]));
    },
  );

  it("hits rotated boxes and triangles by their outlines rather than their bounds", () => {
    const rotated: CanvasElement = {
      id: ID,
      kind: "shape",
      position: [0, 0],
      z: 0,
      geometry: { kind: "rectangle", width: 100, height: 100, rotation: 45 },
      style: SHAPE_STYLE,
    };
    const top = { x: 50, y: 50 - 50 * Math.SQRT2 + 1 };
    expect(elementContainsSelectionPoint(rotated, top, 1)).toBe(true);
    expect(elementContainsSelectionPoint(rotated, { x: 0, y: 0 }, 1)).toBe(false);
    expect(
      lassoSelectElements(
        [rotated],
        [
          { x: -30, y: -30 },
          { x: 10, y: -30 },
          { x: 10, y: 10 },
          { x: -30, y: 10 },
        ],
      ).size,
    ).toBe(0);
    const triangle: CanvasElement = {
      id: ID,
      kind: "shape",
      position: [0, 0],
      z: 0,
      geometry: {
        kind: "triangle",
        vertices: [
          [0, 100],
          [50, 0],
          [100, 100],
        ],
      },
      style: { ...SHAPE_STYLE, fillColor: "#ffffff" },
    };
    expect(elementContainsSelectionPoint(triangle, { x: 75, y: 50 }, 1)).toBe(true);
    expect(elementContainsSelectionPoint(triangle, { x: 5, y: 5 }, 1)).toBe(false);
    expect(eraseElements([triangle], [{ x: 50, y: 70 }], 2, "stroke")).toEqual([]);
    expect(eraseElements([rotated], [{ x: 2, y: 2 }], 1, "stroke")).toHaveLength(1);
  });

  it("keeps Markdown interior selection intact", () => {
    expect(elementContainsSelectionPoint(markdown, { x: 50, y: 40 })).toBe(true);
    expect(elementContainsSelectionPoint(markdown, { x: 10, y: 40 }, 4)).toBe(false);
  });

  it("hits the native connector shaft and both markers without closing an open path", () => {
    const connector: CanvasElement = {
      id: ID,
      kind: "shape",
      position: [0, 0],
      z: 0,
      style: { ...SHAPE_STYLE, fillColor: "#abcdef" },
      geometry: {
        kind: "path",
        start: [0, 0],
        closed: false,
        segments: [
          { kind: "line", to: [100, 0] },
          { kind: "line", to: [100, 100] },
        ],
        startMarker: "diamond",
        endMarker: "triangle",
      },
    };
    expect(elementContainsSelectionPoint(connector, { x: 6, y: 3 })).toBe(true);
    expect(elementContainsSelectionPoint(connector, { x: 104, y: 91 })).toBe(true);
    expect(elementContainsSelectionPoint(connector, { x: 50, y: 50 })).toBe(false);
    expect(eraseElements([connector], [{ x: 104, y: 91 }], 0.5, "stroke")).toEqual([]);
  });

  it("lassos all semantic shapes and erases each shape geometry", () => {
    const shapes: readonly CanvasElement[] = [
      {
        kind: "shape",
        id: "623e4567-e89b-42d3-a456-426614174005",
        position: [0, 0],
        z: 0,
        geometry: { kind: "line", start: [0, 0], end: [40, 0] },
        style: SHAPE_STYLE,
      },
      {
        kind: "shape",
        id: "723e4567-e89b-42d3-a456-426614174006",
        position: [0, 20],
        z: 1,
        geometry: { kind: "arrow", start: [0, 0], end: [40, 0] },
        style: SHAPE_STYLE,
      },
      {
        kind: "shape",
        id: "823e4567-e89b-42d3-a456-426614174007",
        position: [60, 0],
        z: 2,
        geometry: { kind: "rectangle", width: 30, height: 20 },
        style: SHAPE_STYLE,
      },
      {
        kind: "shape",
        id: "923e4567-e89b-42d3-a456-426614174008",
        position: [110, 0],
        z: 3,
        geometry: { kind: "ellipse", width: 30, height: 20 },
        style: SHAPE_STYLE,
      },
    ];
    const lasso = [
      { x: -10, y: -10 },
      { x: 150, y: -10 },
      { x: 150, y: 40 },
      { x: -10, y: 40 },
    ];
    expect(lassoSelectElements(shapes, lasso)).toEqual(new Set(shapes.map((shape) => shape.id)));
    expect(lassoSelectInk(shapes, lasso)).toEqual(new Set(shapes.map((shape) => shape.id)));

    const eraserPaths = [
      [
        { x: 20, y: -10 },
        { x: 20, y: 10 },
      ],
      [
        { x: 20, y: 10 },
        { x: 20, y: 30 },
      ],
      [
        { x: 60, y: 0 },
        { x: 90, y: 0 },
      ],
      [
        { x: 125, y: -5 },
        { x: 125, y: 5 },
      ],
    ] as const;
    shapes.forEach((shape, index) => {
      expect(eraseElements([shape], eraserPaths[index]!, 1, "stroke")).toEqual([]);
    });
  });

  it("lassos Markdown boxes as part of the combined selection interface", () => {
    expect(
      lassoSelectElements(
        [markdown],
        [
          { x: 0, y: 0 },
          { x: 120, y: 0 },
          { x: 120, y: 90 },
          { x: 0, y: 90 },
        ],
      ),
    ).toEqual(new Set([markdown.id]));
  });

  it("keeps grouped text boxes out of mixed lasso selections", () => {
    const groupedMarkdown = { ...markdown, textGroupId: ID };
    const polygon = [
      { x: -20, y: -20 },
      { x: 140, y: -20 },
      { x: 140, y: 100 },
      { x: -20, y: 100 },
    ];

    expect(lassoSelectElements([groupedMarkdown, ink], polygon)).toEqual(new Set([ink.id]));
    expect(lassoSelectElements([groupedMarkdown], polygon)).toEqual(new Set([groupedMarkdown.id]));
  });

  it("inserts and removes space on the drag side of a cut through the drag start", () => {
    const above = { ...ink, id: "b23e4567-e89b-42d3-a456-426614174010" };
    const crossing = {
      ...ink,
      id: "c23e4567-e89b-42d3-a456-426614174011",
      position: [0, 18] as const,
    };
    const below = {
      ...ink,
      id: "d23e4567-e89b-42d3-a456-426614174012",
      position: [0, 40] as const,
    };
    const elements = [above, crossing, below];
    const down = insertSpace(elements, { x: 0, y: 20 }, { x: 0, y: 30 });
    expect(down[0]).toBe(above);
    expect(down[1]?.position).toEqual([0, 48]);
    expect(down[2]?.position).toEqual([0, 70]);
    // Removing collapses the swept band from y 10 to 20, so only objects reaching y 20 move.
    const compacted = insertSpace(elements, { x: 0, y: 10 }, { x: 0, y: 10 }, true);
    expect(compacted[0]).toBe(above);
    expect(compacted[1]?.position).toEqual([0, 8]);
    expect(compacted[2]?.position).toEqual([0, 30]);
    // Dragging up pushes the objects above the cut instead.
    const up = insertSpace(elements, { x: 0, y: 30 }, { x: 0, y: -10 });
    expect(up[0]?.position).toEqual([0, -10]);
    expect(up[2]).toBe(below);
  });

  it("inserts space horizontally and diagonally", () => {
    const left = {
      ...ink,
      id: "e23e4567-e89b-42d3-a456-426614174013",
      position: [-200, 0] as const,
    };
    const right = {
      ...ink,
      id: "f23e4567-e89b-42d3-a456-426614174014",
      position: [200, 0] as const,
    };
    const sideways = insertSpace([left, right], { x: 100, y: 0 }, { x: 25, y: 0 });
    expect(sideways[0]).toBe(left);
    expect(sideways[1]?.position).toEqual([225, 0]);
    const diagonal = insertSpace([left, right], { x: 100, y: 100 }, { x: 10, y: 10 });
    expect(diagonal[0]).toBe(left);
    expect(diagonal[1]?.position).toEqual([210, 10]);
    expect(insertSpace([left, right], { x: 0, y: 0 }, { x: 0, y: 0 })).toEqual([left, right]);
  });

  it("recolors and resizes only selected ink", () => {
    const other = { ...ink, id: "523e4567-e89b-42d3-a456-426614174004" };
    const elements: readonly CanvasElement[] = [ink, other];
    const recolored = updateSelectedInkStyle(elements, new Set([ID]), { color: "#ff0000" });
    expect((recolored[0] as InkCanvasRecord).style.color).toBe("#ff0000");
    expect(recolored[1]).toBe(other);
  });

  it("fills only closed shapes in a mixed selection while updating every stroke", () => {
    const shapes = (["line", "arrow", "rectangle", "ellipse"] as const).map((kind, index) =>
      createShapeRecord(
        `${ID.slice(0, -1)}${index}`,
        index,
        kind,
        { x: 0, y: 0 },
        { x: 30, y: 20 },
        SHAPE_STYLE,
      ),
    );
    const ids = new Set(shapes.map((shape) => shape.id));
    const filled = updateSelectedShapeStyle(shapes, ids, { fillColor: "#60a5fa" });
    expect(filled[0]).toBe(shapes[0]);
    expect(filled[1]).toBe(shapes[1]);
    expect(filled.slice(2)).toMatchObject([
      { style: { fillColor: "#60a5fa" } },
      { style: { fillColor: "#60a5fa" } },
    ]);
    const recolored = updateSelectedShapeStyle(shapes, ids, {
      strokeColor: "#60a5fa",
      fillColor: "#60a5fa",
    });
    expect(recolored).toMatchObject([
      { style: { strokeColor: "#60a5fa", fillColor: null } },
      { style: { strokeColor: "#60a5fa", fillColor: null } },
      { style: { strokeColor: "#60a5fa", fillColor: "#60a5fa" } },
      { style: { strokeColor: "#60a5fa", fillColor: "#60a5fa" } },
    ]);
  });

  it("updates only selected shape styles", () => {
    const shape = createShapeRecord(
      ID,
      0,
      "rectangle",
      { x: 0, y: 0 },
      { x: 30, y: 20 },
      SHAPE_STYLE,
    );
    const other = { ...shape, id: "523e4567-e89b-42d3-a456-426614174004" };
    const updated = updateSelectedShapeStyle([shape, other], new Set([ID]), {
      strokeColor: "#60a5fa",
      fillColor: "#60a5fa",
    });
    expect(updated[0]).toMatchObject({ style: { strokeColor: "#60a5fa", fillColor: "#60a5fa" } });
    expect(updated[1]).toBe(other);
  });
});

const TABLE_SETTINGS: ProfileTablePreferences = {
  strokeColor: "#60a5fa",
  strokeWidth: 2,
  fillColor: null,
  opacity: 1,
  rows: 2,
  columns: 3,
  gap: 0,
  border: "sharp",
  cornerRadius: 8,
};
const TABLE_ID = "523e4567-e89b-42d3-a456-426614174005";

describe("table tool", () => {
  it("creates a valid table from a drag in any direction", () => {
    const table = createTableRecord(
      TABLE_ID,
      0,
      { x: 300, y: 200 },
      { x: 0, y: 0 },
      TABLE_SETTINGS,
    );
    expect(table.position).toEqual([0, 0]);
    expect(table.geometry).toEqual({
      kind: "table",
      width: 300,
      height: 200,
      rows: 2,
      columns: 3,
      gap: 0,
    });
    expect(table.style).toEqual({
      strokeColor: "#60a5fa",
      strokeWidth: 2,
      fillColor: null,
      opacity: 1,
    });
    expect(validateCanvasRecords([table]).success).toBe(true);
  });

  it("makes square cells with Shift and drops rounded corners without a gap", () => {
    const square = createTableRecord(
      TABLE_ID,
      0,
      { x: 0, y: 0 },
      { x: 100, y: 300 },
      { ...TABLE_SETTINGS, gap: 10, border: "rounded" },
      true,
    );
    // Rows set the cell size: (300 - 10) / 2 = 145, so columns span 3 * 145 + 2 * 10.
    expect(square.geometry).toMatchObject({ width: 455, height: 300, cornerRadius: 8 });
    const sharp = createTableRecord(
      TABLE_ID,
      0,
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { ...TABLE_SETTINGS, border: "rounded" },
    );
    expect(sharp.geometry.cornerRadius).toBeUndefined();
  });

  it("selects tables by their borders and is never erased", () => {
    const table = createTableRecord(
      TABLE_ID,
      0,
      { x: 0, y: 0 },
      { x: 300, y: 200 },
      TABLE_SETTINGS,
    );
    expect(elementContainsSelectionPoint(table, { x: 100, y: 60 }, 2)).toBe(true);
    expect(elementContainsSelectionPoint(table, { x: 50, y: 50 }, 2)).toBe(false);
    const filled = { ...table, style: { ...table.style, fillColor: "#60a5fa" } };
    expect(elementContainsSelectionPoint(filled, { x: 50, y: 50 }, 2)).toBe(true);
    const separate = createTableRecord(
      TABLE_ID,
      0,
      { x: 0, y: 0 },
      { x: 320, y: 200 },
      { ...TABLE_SETTINGS, gap: 10 },
    );
    // The gap between the first two cells is empty canvas.
    expect(elementContainsSelectionPoint(separate, { x: 105, y: 50 }, 1)).toBe(false);
    expect(
      lassoSelectElements(
        [table],
        [
          { x: 90, y: 40 },
          { x: 110, y: 40 },
          { x: 110, y: 60 },
          { x: 90, y: 60 },
        ],
      ),
    ).toEqual(new Set([TABLE_ID]));
    // Crosses both the table's top border and the ink stroke.
    const crossing = [
      { x: -10, y: 0 },
      { x: 310, y: 0 },
    ];
    expect(eraseElements([table, ink], crossing, 20, "stroke")).toEqual([table]);
  });

  it("edits selected tables without changing other shapes", () => {
    const table = createTableRecord(TABLE_ID, 0, { x: 0, y: 0 }, { x: 40, y: 40 }, TABLE_SETTINGS);
    const rectangle = createShapeRecord(
      ID,
      1,
      "rectangle",
      { x: 0, y: 0 },
      { x: 40, y: 40 },
      SHAPE_STYLE,
    );
    const ids = new Set([TABLE_ID, ID]);
    const [restyled, untouched] = updateSelectedTableStyle([table, rectangle], ids, {
      strokeColor: "#f87171",
      strokeWidth: 10,
    });
    expect(untouched).toBe(rectangle);
    // Three columns of 10 + 4 px cells no longer fit in 40 px.
    expect(restyled).toMatchObject({
      style: { strokeColor: "#f87171", strokeWidth: 10 },
      geometry: { width: 42, height: 40 },
    });
    expect(updateSelectedShapeStyle([table], ids, { strokeColor: "#000000" })[0]).toBe(table);
    const [regridded] = updateSelectedTableGeometry([table], ids, {
      rows: 5,
      gap: 4,
      border: "rounded",
      cornerRadius: 3,
    });
    expect(regridded).toMatchObject({
      position: [0, 0],
      geometry: { rows: 5, columns: 3, gap: 4, cornerRadius: 3, width: 40, height: 46 },
    });
    const [flattened] = updateSelectedTableGeometry([regridded!], ids, { gap: 0 });
    expect(flattened).toMatchObject({ geometry: { gap: 0 } });
    expect((flattened as typeof table).geometry.cornerRadius).toBeUndefined();
    expect(validateCanvasRecords([regridded]).success).toBe(true);
    expect(validateCanvasRecords([flattened]).success).toBe(true);
  });
});

describe("curved arrow tool", () => {
  it("creates a valid arrow that curves through its bend", () => {
    const arrow = createCurvedArrowRecord(
      ID,
      0,
      { x: 0, y: 100 },
      { x: 200, y: 100 },
      { x: 100, y: 0 },
      { ...SHAPE_STYLE, fillColor: "#ffffff" },
    );
    expect(validateCanvasRecords([arrow]).success).toBe(true);
    expect(arrow.style.fillColor).toBeNull();
    // Hit-testing follows the curve rather than the straight chord.
    expect(elementContainsSelectionPoint(arrow, { x: 100, y: 0 }, 4)).toBe(true);
    expect(elementContainsSelectionPoint(arrow, { x: 100, y: 100 }, 4)).toBe(false);
  });

  it("previews straight until the bend and snaps with Shift", () => {
    const straight = createCurvedArrowRecord(
      ID,
      0,
      { x: 0, y: 0 },
      { x: 100, y: 8 },
      undefined,
      SHAPE_STYLE,
      true,
    );
    // Shift keeps the drag's length and snaps its direction to 45° steps.
    expect(straight.geometry).toEqual({ kind: "arrow", start: [0, 0], end: [100.319, 0] });
    const symmetric = createCurvedArrowRecord(
      ID,
      0,
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 20, y: 40 },
      SHAPE_STYLE,
      true,
    );
    expect(symmetric.geometry.kind === "arrow" && symmetric.geometry.via).toEqual([50, 40]);
  });
});
