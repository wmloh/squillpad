// Compares ink point representations on one deterministic stroke corpus.
// Usage: node scripts/ink-codec-comparison.mjs [--json]
import { performance } from "node:perf_hooks";

import {
  decodeInkPointsBase64,
  encodeInkPointsBase64,
} from "../packages/core-model/src/ink-point-codec.ts";

const round = (value) => {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
};

function stroke(count, sample, seed = 1) {
  let state = seed;
  const noise = () => ((state = (state * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31) * 2 - 1;
  return Array.from({ length: count }, (_, index) => {
    const [x, y] = sample(index, noise);
    return [round(x), round(y)];
  });
}

const corpus = {
  tap: stroke(1, () => [0, 0]),
  "dot-2": stroke(2, (index) => [index * 0.4, index * 0.3]),
  "short-10": stroke(10, (index, noise) => [index * 2.1 + noise(), Math.sin(index / 2) * 6]),
  "sine-100": stroke(100, (index) => [index * 2, Math.sin(index / 10) * 40]),
  "handwriting-100": stroke(100, (index, noise) => [
    index * 1.7 + Math.cos(index / 3) * 8 + noise() * 0.6,
    Math.sin(index / 4) * 14 + noise() * 0.6,
  ]),
  "slow-line-300": stroke(300, (index, noise) => [index * 0.35 + noise() * 0.05, index * 0.12]),
  "long-1000": stroke(1000, (index, noise) => [
    Math.cos(index / 40) * (200 + index / 5) + noise() * 0.4,
    Math.sin(index / 40) * (200 + index / 5) + noise() * 0.4,
  ]),
  "negative-jumps-50": stroke(50, (index, noise) => [
    (index % 2 ? -1 : 1) * 1500 + noise() * 20,
    -index * 37.25,
  ]),
  "offset-start-100": stroke(100, (index, noise) => [
    -48_210.5 + index * 1.9 + noise() * 0.3,
    91_305.25 + Math.sin(index / 6) * 9,
  ]),
};

const toUnits = (value) => Math.round(value * 1000);

// Each variant stores its value under its own key so the key acts as the format marker.
const variants = {
  pairs: {
    key: "points",
    encode: (points) => points,
    decode: (value) => value,
  },
  flat: {
    key: "flatPoints",
    encode: (points) => points.flat(),
    decode: (value) => {
      const points = new Array(value.length / 2);
      for (let index = 0; index < points.length; index += 1) {
        points[index] = [value[index * 2], value[index * 2 + 1]];
      }
      return points;
    },
  },
  "integer-deltas": {
    key: "deltaPoints",
    encode: (points) => {
      const deltas = new Array(points.length * 2);
      let x = 0;
      let y = 0;
      points.forEach(([px, py], index) => {
        const ux = toUnits(px);
        const uy = toUnits(py);
        deltas[index * 2] = ux - x;
        deltas[index * 2 + 1] = uy - y;
        x = ux;
        y = uy;
      });
      return deltas;
    },
    decode: (value) => {
      const points = new Array(value.length / 2);
      let x = 0;
      let y = 0;
      for (let index = 0; index < points.length; index += 1) {
        x += value[index * 2];
        y += value[index * 2 + 1];
        points[index] = [x / 1000, y / 1000];
      }
      return points;
    },
  },
  "packed-base64": {
    key: "packedPoints",
    encode: (points) => encodeInkPointsBase64(points),
    decode: (value) => decodeInkPointsBase64(value),
  },
};

const recordBytes = (key, value) =>
  Buffer.byteLength(
    JSON.stringify({
      id: "123e4567-e89b-42d3-a456-426614174000",
      kind: "ink",
      [key]: value,
      position: [1204.5, -388.25],
      style: { color: "#1f2937", highlighter: false, opacity: 1, width: 2 },
      z: 4821,
    }) + "\n",
  );

function time(operation, minimumMs = 40) {
  for (let index = 0; index < 20; index += 1) operation();
  const samples = [];
  for (let run = 0; run < 7; run += 1) {
    let iterations = 0;
    const start = performance.now();
    let elapsed = 0;
    while (elapsed < minimumMs) {
      operation();
      iterations += 1;
      elapsed = performance.now() - start;
    }
    samples.push((elapsed * 1000) / iterations);
  }
  return samples.sort((left, right) => left - right)[3];
}

const results = {};
for (const [name, points] of Object.entries(corpus)) {
  results[name] = { points: points.length };
  const expected = JSON.stringify(points);
  for (const [variant, codec] of Object.entries(variants)) {
    const encoded = codec.encode(points);
    const text = JSON.stringify(encoded);
    if (JSON.stringify(codec.decode(JSON.parse(text))) !== expected) {
      throw new Error(`${variant} is lossy for ${name}`);
    }
    results[name][variant] = {
      recordBytes: recordBytes(codec.key, encoded),
      encodeMicros: time(() => JSON.stringify(codec.encode(points))),
      decodeMicros: time(() => codec.decode(JSON.parse(text))),
    };
  }
}

// Smallest stroke length at which each variant's record is smaller than paired JSON.
const breakEven = {};
for (const variant of Object.keys(variants).filter((name) => name !== "pairs")) {
  const codec = variants[variant];
  for (let count = 1; count <= 64; count += 1) {
    const points = corpus["handwriting-100"].slice(0, count);
    if (recordBytes(codec.key, codec.encode(points)) < recordBytes("points", points)) {
      breakEven[variant] = count;
      break;
    }
  }
}

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ node: process.version, results, breakEven }, null, 2));
} else {
  const names = Object.keys(variants);
  console.log(`Node ${process.version}. Record bytes (encode / decode µs, median of 7)`);
  console.log(["stroke", "points", ...names].join(" | "));
  for (const [name, row] of Object.entries(results)) {
    const cells = names.map((variant) => {
      const { recordBytes: size, encodeMicros, decodeMicros } = row[variant];
      return `${size} (${encodeMicros.toFixed(1)} / ${decodeMicros.toFixed(1)})`;
    });
    console.log([name, row.points, ...cells].join(" | "));
  }
  console.log("Break-even points vs pairs:", JSON.stringify(breakEven));
}
