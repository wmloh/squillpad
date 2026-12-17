// Synthetic world-space samples for repeatable fidelity comparisons.
import { canonicalCoordinate } from "../packages/core-model/dist/index.js";

function trace(count, pointAt, jitter = 0) {
  return Array.from({ length: count }, (_, index) => {
    const [x, y] = pointAt(index / (count - 1));
    return [
      canonicalCoordinate(x + jitter * Math.sin(index * 1.71)),
      canonicalCoordinate(y + jitter * Math.sin(index * 2.39)),
    ];
  });
}

function waypoints(vertices, samplesPerEdge, jitter = 0) {
  return vertices.slice(1).flatMap(([x, y], edge) => {
    const [startX, startY] = vertices[edge];
    const points = trace(
      samplesPerEdge + 1,
      (t) => [startX + (x - startX) * t, startY + (y - startY) * t],
      jitter,
    );
    points[points.length - 1] = [x, y];
    return edge === 0 ? points : points.slice(1);
  });
}

function fixture(name, samples, style = {}) {
  return {
    name,
    samples,
    style: {
      width: 2,
      color: "#38245f",
      highlighter: false,
      opacity: 1,
      smoothing: 0.65,
      ...style,
    },
  };
}

const highlighter = { width: 18, color: "#ffc400", highlighter: true, opacity: 0.35 };

export const fidelityCorpus = [
  fixture(
    "handwriting-print",
    waypoints(
      [
        [0, 21],
        [4, 6],
        [8, 1],
        [10, 20],
        [13, 14],
        [20, 14],
        [19, 20],
        [24, 12],
        [27, 14],
        [29, 20],
        [34, 13],
      ],
      11,
      0.045,
    ),
  ),
  fixture(
    "handwriting-cursive",
    trace(
      223,
      (t) => [
        84 * t + 5 * Math.sin(12 * Math.PI * t),
        7 * Math.sin(12 * Math.PI * t) - 4 * Math.sin(24 * Math.PI * t) + 4 * t,
      ],
      0.07,
    ),
  ),
  fixture(
    "handwriting-tight-return",
    waypoints(
      [
        [0, 9],
        [3, 1],
        [6, 0],
        [7, 0.5],
        [7.1, 1.4],
        [6.6, 1.9],
        [2, 4],
        [0, 8],
        [0.8, 10],
        [4, 9],
      ],
      8,
      0.025,
    ),
  ),
  fixture(
    "corners-right",
    waypoints(
      [
        [0, 0],
        [32, 0],
        [32, 24],
        [55, 24],
        [55, 4],
      ],
      27,
    ),
  ),
  fixture(
    "corners-acute",
    waypoints(
      [
        [0, 0],
        [20, 13],
        [3, 2.8],
        [38, 4],
        [22, 0.6],
      ],
      29,
      0.04,
    ),
  ),
  fixture(
    "loop-closed",
    trace(155, (t) => [14 * Math.cos(t * 2 * Math.PI), 9 * Math.sin(t * 2 * Math.PI)]),
  ),
  fixture(
    "loop-crossing",
    trace(249, (t) => [20 * Math.sin(t * 2 * Math.PI), 7 * Math.sin(t * 4 * Math.PI)]),
  ),
  fixture("dot-tap", [[0, 0]]),
  fixture("dot-drag", [
    [0, 0],
    [0.09, -0.05],
    [0.13, 0.11],
    [0.05, 0.09],
    [0.08, 0.05],
  ]),
  fixture(
    "slow-line-straight",
    trace(321, (t) => [122 * t, 24 * t]),
  ),
  fixture(
    "slow-line-wobble",
    trace(401, (t) => [115 * t, 2 * Math.sin(8 * Math.PI * t) + 12 * t], 0.08),
  ),
  fixture("highlighter-tap", [[0, 0]], highlighter),
  fixture(
    "highlighter-sweep",
    trace(220, (t) => [174 * t, 12 * t * t + 2 * Math.sin(3 * Math.PI * t)], 0.09),
    highlighter,
  ),
  fixture(
    "highlighter-turn",
    waypoints(
      [
        [0, 0],
        [44, 2],
        [49, 15],
        [62, 24],
        [115, 20],
      ],
      36,
      0.07,
    ),
    { ...highlighter, width: 28, smoothing: 0.85 },
  ),
];
