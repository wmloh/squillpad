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
    const jitter = index === 0 || index === 64 ? 0 : Math.sin(index * 1.7) * 1.5;
    return [80 + (80 + jitter) * Math.cos(angle), 40 + (40 + jitter) * Math.sin(angle)];
  });
}

describe("single-stroke shape recognition", () => {
  it.each([false, true])(
    "recognizes a rough rectangle in either direction (reversed: %s)",
    (reverse) => {
      const points = rectangle();
      expect(recognizeInkShape(reverse ? points.reverse() : points)?.kind).toBe("rectangle");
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
  ])("recognizes a rough ellipse from angle %s in direction %s", (start, direction) => {
    expect(recognizeInkShape(ellipse(start, direction))?.kind).toBe("ellipse");
  });

  it("recognizes circles as ellipses", () => {
    expect(recognizeInkShape(ellipse().map(([x, y]) => [x, y * 2]))?.kind).toBe("ellipse");
  });

  it.each([0, Math.PI / 2, 0.7, 2.4])("fits rough lines at angle %s", (angle) => {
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
  });

  it.each([0.25, 1, 4])("uses screen-size thresholds consistently at zoom %s", (zoom) => {
    const points = rectangle().map(([x, y]): InkPoint => [x / zoom + 300, y / zoom - 200]);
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
  });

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
    expect(recognizeInkShape(points.map(([x, y]): InkPoint => [x!, y!]))).toBeUndefined();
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
    [
      "right",
      [
        [0, 0],
        [100, 80],
        [0, 80],
      ],
      0,
      1,
    ],
    [
      "equilateral and wobbly",
      [
        [0, 120],
        [70, 0],
        [140, 120],
      ],
      2,
      1,
    ],
    [
      "tilted and overlapping",
      rotate(
        [
          [0, 120],
          [60, 0],
          [150, 110],
        ],
        25,
      ),
      0,
      1.12,
    ],
    [
      "left open",
      [
        [0, 120],
        [70, 0],
        [140, 120],
      ],
      0,
      0.94,
    ],
  ] as const)("recognizes a %s triangle", (_name, vertices, wobble, turns) => {
    const shape = recognizeInkShape(tracedTriangle(vertices as InkPoint[], wobble, turns));
    expect(shape?.kind).toBe("triangle");
  });

  it("does not mistake a rectangle or circle for a triangle", () => {
    expect(recognizeInkShape(tracedRectangle(120, 120))?.kind).toBe("rectangle");
    expect(recognizeInkShape(loop(60, 60, 1))?.kind).toBe("ellipse");
  });
});

describe("hand-drawn outlines", () => {
  const rectangle: InkPoint[] = [
    [38, 5],
    [53, 2],
    [69, 9],
    [93, 11],
    [118, 5],
    [140, 8],
    [151, 15],
    [160, 31],
    [157, 48],
    [150, 62],
    [148, 83],
    [142, 94],
    [130, 99],
    [105, 96],
    [86, 86],
    [65, 86],
    [42, 89],
    [26, 92],
    [13, 84],
    [9, 72],
    [16, 54],
    [6, 33],
    [9, 21],
    [14, 12],
    [25, 8],
    [43, 10],
    [57, 8],
  ];
  const triangle: InkPoint[] = [
    [15, 116],
    [21, 105],
    [33, 93],
    [39, 78],
    [54, 65],
    [57, 56],
    [67, 42],
    [75, 25],
    [84, 13],
    [90, 12],
    [97, 17],
    [104, 31],
    [117, 44],
    [122, 58],
    [138, 75],
    [143, 87],
    [156, 102],
    [157, 109],
    [149, 114],
    [130, 112],
    [113, 118],
    [87, 118],
    [66, 123],
    [53, 120],
    [38, 122],
  ];
  const line: InkPoint[] = [
    [4, 16],
    [12, 11],
    [26, 6],
    [41, 9],
    [55, 21],
    [66, 29],
    [80, 27],
    [96, 38],
    [112, 29],
    [127, 24],
    [142, 33],
  ];
  const oval: InkPoint[] = [
    [155, 52],
    [152, 61],
    [144, 72],
    [124, 81],
    [102, 81],
    [88, 90],
    [65, 83],
    [47, 85],
    [27, 77],
    [9, 66],
    [3, 54],
    [7, 48],
    [12, 38],
    [21, 26],
    [37, 23],
    [55, 18],
    [68, 20],
    [92, 13],
    [116, 19],
    [134, 22],
    [146, 33],
    [154, 42],
  ];

  it.each([
    ["rectangle", rectangle],
    ["triangle", triangle],
    ["line", line],
    ["ellipse", oval],
  ] as const)("recognizes a wobbly %s in either direction", (kind, points) => {
    expect(recognizeInkShape(points)?.kind).toBe(kind);
    expect(recognizeInkShape([...points].reverse())?.kind).toBe(kind);
  });

  it("leaves a wobbly check mark as ink", () => {
    expect(
      recognizeInkShape([
        [0, 35],
        [8, 38],
        [17, 48],
        [28, 62],
        [34, 65],
        [41, 54],
        [54, 40],
        [68, 31],
        [82, 17],
        [100, 5],
      ]),
    ).toBeUndefined();
  });

  it.each([
    [
      "a large gap across a corner",
      [
        [38, 69],
        [53, 60],
        [61, 41],
        [79, 21],
        [91, 10],
        [99, 12],
        [113, 22],
        [128, 42],
        [138, 66],
        [158, 84],
        [173, 105],
        [169, 114],
        [155, 119],
        [128, 126],
        [101, 123],
        [77, 133],
        [48, 129],
      ],
    ],
    [
      "strongly bowed sides and rounded corners",
      [
        [13, 107],
        [28, 92],
        [52, 79],
        [59, 65],
        [74, 53],
        [79, 32],
        [83, 19],
        [94, 12],
        [104, 17],
        [119, 34],
        [131, 39],
        [147, 52],
        [157, 71],
        [166, 85],
        [176, 103],
        [171, 115],
        [152, 121],
        [130, 113],
        [105, 106],
        [74, 111],
        [54, 119],
        [30, 120],
        [15, 114],
      ],
    ],
    [
      "a long narrow tip",
      [
        [8, 38],
        [24, 30],
        [35, 33],
        [53, 24],
        [83, 25],
        [113, 16],
        [147, 11],
        [175, 7],
        [196, 7],
        [174, 18],
        [152, 26],
        [130, 32],
        [100, 45],
        [76, 54],
        [53, 60],
        [31, 51],
        [12, 45],
      ],
    ],
  ] as const)("recognizes a rough triangle with %s", (_name, points) => {
    expect(recognizeInkShape(points)?.kind).toBe("triangle");
    expect(recognizeInkShape([...points].reverse())?.kind).toBe("triangle");
  });

  it("leaves two wobbly sides of an open triangle as ink", () => {
    expect(
      recognizeInkShape([
        [8, 115],
        [31, 82],
        [54, 60],
        [66, 36],
        [86, 12],
        [92, 11],
        [112, 33],
        [123, 50],
        [138, 80],
        [163, 104],
        [170, 118],
      ]),
    ).toBeUndefined();
  });
});
