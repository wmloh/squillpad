import { describe, expect, it } from "vitest";
import type { InkPoint } from "@squillpad/core-model";

import { recognizeInkShape } from "./ink-shape-recognition";

function rectangle(): InkPoint[] {
  return [
    [0, 0],
    [41, -2],
    [100, 2],
    [103, 40],
    [100, 80],
    [54, 83],
    [-2, 80],
    [1, 37],
    [2, 2],
  ];
}

function ellipse(start = 0, direction = 1): InkPoint[] {
  return Array.from({ length: 65 }, (_, index) => {
    const angle = start + (direction * index * Math.PI) / 32;
    const jitter =
      index === 0 || index === 64 ? 0 : Math.sin(index * 1.7) * 1.5;
    return [
      80 + (80 + jitter) * Math.cos(angle),
      40 + (40 + jitter) * Math.sin(angle),
    ];
  });
}

describe("single-stroke shape recognition", () => {
  it.each([false, true])(
    "recognizes a rough rectangle in either direction (reversed: %s)",
    (reverse) => {
      const points = rectangle();
      expect(recognizeInkShape(reverse ? points.reverse() : points)?.kind).toBe(
        "rectangle",
      );
    },
  );

  it("recognizes a rectangle starting midway along an edge with a small closure gap", () => {
    expect(
      recognizeInkShape([
        [50, 0],
        [100, 0],
        [100, 80],
        [0, 80],
        [0, 0],
        [47, 2],
      ])?.kind,
    ).toBe("rectangle");
  });

  it.each([
    [0, 1],
    [1.3, -1],
    [Math.PI / 2, 1],
  ])(
    "recognizes a rough ellipse from angle %s in direction %s",
    (start, direction) => {
      expect(recognizeInkShape(ellipse(start, direction))?.kind).toBe(
        "ellipse",
      );
    },
  );

  it("recognizes circles as ellipses", () => {
    expect(recognizeInkShape(ellipse().map(([x, y]) => [x, y * 2]))?.kind).toBe(
      "ellipse",
    );
  });

  it.each([0, Math.PI / 2, 0.7, 2.4])(
    "fits rough lines at angle %s",
    (angle) => {
      const points: InkPoint[] = Array.from({ length: 20 }, (_, index) => {
        const along = index * 6;
        const jitter = Math.sin(index * 2) * 1.1;
        return [
          along * Math.cos(angle) - jitter * Math.sin(angle),
          along * Math.sin(angle) + jitter * Math.cos(angle),
        ];
      });
      expect(recognizeInkShape(points)?.kind).toBe("line");
      expect(recognizeInkShape([...points].reverse())?.kind).toBe("line");
    },
  );

  it.each([0.25, 1, 4])(
    "uses screen-size thresholds consistently at zoom %s",
    (zoom) => {
      const points = rectangle().map(
        ([x, y]): InkPoint => [x / zoom + 300, y / zoom - 200],
      );
      expect(recognizeInkShape(points, zoom)?.kind).toBe("rectangle");
      expect(
        recognizeInkShape(
          [
            [0, 0],
            [10 / zoom, 0],
          ],
          zoom,
        ),
      ).toBeUndefined();
    },
  );

  it("ignores duplicate samples and uneven sampling without mutating ink", () => {
    const points = rectangle();
    const original = structuredClone(points);
    const uneven = points.flatMap((point, index) =>
      Array.from({ length: index === 2 ? 100 : 1 }, () => point),
    );
    expect(recognizeInkShape(uneven)?.kind).toBe("rectangle");
    expect(points).toEqual(original);
  });

  it.each([
    {
      name: "dot",
      points: [
        [1, 1],
        [1, 1],
      ],
    },
    {
      name: "tiny loop",
      points: [
        [0, 0],
        [3, 0],
        [3, 3],
        [0, 3],
        [0, 0],
      ],
    },
    {
      name: "open rectangle",
      points: [
        [0, 0],
        [100, 0],
        [100, 80],
        [0, 80],
      ],
    },
    {
      name: "scribble",
      points: [
        [0, 0],
        [100, 80],
        [0, 80],
        [100, 0],
        [0, 0],
      ],
    },
    {
      name: "backtracking",
      points: [
        [0, 0],
        [100, 0],
        [20, 0],
        [90, 0],
      ],
    },
    {
      name: "arrow",
      points: [
        [0, 0],
        [100, 0],
        [75, -20],
        [100, 0],
        [75, 20],
      ],
    },
    {
      name: "invalid coordinate",
      points: [
        [0, 0],
        [Infinity, 20],
      ],
    },
  ])("leaves $name as ink", ({ points }) => {
    expect(
      recognizeInkShape(points.map(([x, y]): InkPoint => [x!, y!])),
    ).toBeUndefined();
  });

  it("rejects multiple laps around an ellipse", () => {
    const points = ellipse();
    expect(recognizeInkShape([...points, ...points.slice(1)])).toBeUndefined();
  });

  it.each([
    ["a cursive word", cursive()],
    ["a spiral", spiral()],
    ["a figure eight", figureEight()],
  ])("leaves handwriting-like %s as ink", (_name, points) => {
    expect(recognizeInkShape(points)).toBeUndefined();
  });
});

function rotate(points: readonly InkPoint[], degrees: number): InkPoint[] {
  const angle = (degrees * Math.PI) / 180;
  return points.map(([x, y]) => [
    x * Math.cos(angle) - y * Math.sin(angle),
    x * Math.sin(angle) + y * Math.cos(angle),
  ]);
}

/** A rectangle traced through many samples, with deterministic wobble. */
function tracedRectangle(width: number, height: number, wobble = 0, turns = 1): InkPoint[] {
  const corners: InkPoint[] = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ];
  const perimeter = 2 * (width + height);
  const count = Math.round(120 * turns);
  return Array.from({ length: count + 1 }, (_, index) => {
    let along = ((index / 120) * perimeter) % perimeter;
    let corner = 0;
    const sides = [width, height, width, height];
    while (along > sides[corner]!) along -= sides[corner++]!;
    const [x0, y0] = corners[corner]!;
    const [x1, y1] = corners[(corner + 1) % 4]!;
    const ratio = along / sides[corner]!;
    const noise = Math.sin(index * 2.3) * wobble;
    return [x0 + (x1 - x0) * ratio + noise, y0 + (y1 - y0) * ratio - noise];
  });
}

function loop(radiusX: number, radiusY: number, turns: number, wobble = 0): InkPoint[] {
  const count = Math.round(64 * turns);
  return Array.from({ length: count + 1 }, (_, index) => {
    const angle = (index / 64) * Math.PI * 2;
    const noise = Math.sin(index * 1.9) * wobble;
    return [(radiusX + noise) * Math.cos(angle), (radiusY + noise) * Math.sin(angle)];
  });
}

function tracedTriangle(vertices: readonly InkPoint[], wobble = 0, turns = 1): InkPoint[] {
  const points: InkPoint[] = [];
  const steps = Math.round(30 * 3 * turns);
  for (let index = 0; index <= steps; index++) {
    const side = Math.floor(index / 30) % 3;
    const ratio = (index % 30) / 30;
    const [x0, y0] = vertices[side]!;
    const [x1, y1] = vertices[(side + 1) % 3]!;
    const noise = Math.sin(index * 2.1) * wobble;
    points.push([x0 + (x1 - x0) * ratio + noise, y0 + (y1 - y0) * ratio + noise]);
  }
  return points;
}

function cursive(): InkPoint[] {
  return Array.from({ length: 120 }, (_, index) => {
    const t = index / 10;
    return [t * 18 + 14 * Math.sin(t * Math.PI * 2), 30 - 26 * Math.cos(t * Math.PI * 2)];
  });
}

function spiral(): InkPoint[] {
  return Array.from({ length: 160 }, (_, index) => {
    const angle = (index / 40) * Math.PI * 2;
    const radius = 20 + index * 0.6;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
}

function figureEight(): InkPoint[] {
  return Array.from({ length: 97 }, (_, index) => {
    const t = (index / 96) * Math.PI * 2;
    return [80 * Math.sin(t), 50 * Math.sin(t) * Math.cos(t)];
  });
}

describe("tolerant and rotated shape fitting", () => {
  it.each([
    ["overlapping its start", tracedRectangle(160, 100, 0, 1.15)],
    ["left slightly open", tracedRectangle(160, 100, 0, 0.93)],
    ["wobbly", tracedRectangle(160, 100, 3)],
    ["overshooting by 25 px", [...rectangle(), [27, 1]] as InkPoint[]],
  ])("recognizes a rectangle %s", (_name, points) => {
    expect(recognizeInkShape(points)).toMatchObject({ kind: "rectangle", rotation: 0 });
  });

  it.each([
    ["drawn 15% past its start", loop(80, 50, 1.15, 1.5)],
    ["left 10% open", loop(80, 50, 0.9, 1.5)],
    ["wobbly", loop(80, 50, 1, 3)],
  ])("recognizes an ellipse %s", (_name, points) => {
    expect(recognizeInkShape(points)).toMatchObject({ kind: "ellipse", rotation: 0 });
  });

  it.each([15, 30, -40])("fits a rectangle tilted %s degrees", (degrees) => {
    const shape = recognizeInkShape(rotate(tracedRectangle(160, 100, 1.5), degrees));
    expect(shape?.kind).toBe("rectangle");
    if (shape?.kind !== "rectangle") return;
    expect(shape.rotation).toBeCloseTo(degrees, -0.5);
    expect(shape.width).toBeCloseTo(160, -1);
    expect(shape.height).toBeCloseTo(100, -1);
  });

  it("fits a tilted ellipse along its axes", () => {
    const shape = recognizeInkShape(rotate(loop(90, 40, 1.05, 1), 35));
    expect(shape).toMatchObject({ kind: "ellipse" });
    if (shape?.kind !== "ellipse") return;
    expect(shape.rotation).toBeCloseTo(35, -0.5);
    expect(shape.width / shape.height).toBeCloseTo(90 / 40, 0);
  });

  it("snaps near-level boxes and near-equal sides to aligned squares and circles", () => {
    expect(recognizeInkShape(rotate(tracedRectangle(160, 100), 4))).toMatchObject({
      kind: "rectangle",
      rotation: 0,
    });
    const square = recognizeInkShape(tracedRectangle(100, 94));
    expect(square?.kind === "rectangle" && square.width === square.height).toBe(true);
    const circle = recognizeInkShape(rotate(loop(80, 75, 1), 30));
    expect(circle).toMatchObject({ kind: "ellipse", rotation: 0 });
    if (circle?.kind === "ellipse") expect(circle.width).toBe(circle.height);
    const tiltedSquare = recognizeInkShape(rotate(tracedRectangle(100, 100), 25));
    expect(tiltedSquare).toMatchObject({ kind: "rectangle" });
    if (tiltedSquare?.kind === "rectangle") expect(tiltedSquare.rotation).toBeCloseTo(25, -0.5);
  });

  it.each([
    ["right", [[0, 0], [100, 80], [0, 80]], 0, 1],
    ["equilateral and wobbly", [[0, 120], [70, 0], [140, 120]], 2, 1],
    ["tilted and overlapping", rotate([[0, 120], [60, 0], [150, 110]], 25), 0, 1.12],
    ["left open", [[0, 120], [70, 0], [140, 120]], 0, 0.94],
  ] as const)("recognizes a %s triangle", (_name, vertices, wobble, turns) => {
    const shape = recognizeInkShape(tracedTriangle(vertices as InkPoint[], wobble, turns));
    expect(shape?.kind).toBe("triangle");
  });

  it("does not mistake a rectangle or circle for a triangle", () => {
    expect(recognizeInkShape(tracedRectangle(120, 120))?.kind).toBe("rectangle");
    expect(recognizeInkShape(loop(60, 60, 1))?.kind).toBe("ellipse");
  });
});
