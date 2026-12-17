// Usage: pnpm run build:shared && node --import tsx scripts/ink-simplification-comparison.mjs
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { chromium } from "playwright";
import * as Y from "yjs";

import {
  elementBounds,
  insertElement,
  measureCanonicalCanvasRecordBytes,
} from "../packages/core-model/dist/index.js";
import { applyPageMutation } from "../packages/synchronization/dist/index.js";
import { observePageProjection } from "../packages/synchronization/dist/page-projection.js";
import { MAX_ZOOM, MIN_ZOOM } from "../packages/ui/src/canvas-camera.ts";
import {
  elementContainsSelectionPoint,
  eraseElements,
  lassoSelectElements,
} from "../packages/ui/src/drawing-tools.ts";
import {
  createInkRecord,
  decimateInkPoints,
  renderInkPath,
} from "../packages/ui/src/ink-engine.ts";
import { exportPageToSvg } from "../packages/ui/src/visual-export.ts";
import { fidelityCorpus } from "./ink-simplification-corpus.mjs";

const tolerances = [0, 0.001, 0.01875, 0.05, 0.1, 0.25, 0.5];
const zooms = [MIN_ZOOM, 1, 2, MAX_ZOOM];
const exportScales = [1, 4];
const roundCount = 50;
const warmupRounds = 15;
const id = (index) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
const distance = ([x, y], [px, py]) => Math.hypot(x - px, y - py);

function fixtureRecord(fixture, index, tolerance) {
  const record = createInkRecord(id(index), index, fixture.samples, fixture.style);
  return tolerance === 0
    ? record
    : { ...record, points: decimateInkPoints(record.points, tolerance) };
}

function measureCommits() {
  const timings = tolerances.map(() => []);
  const updateBytes = tolerances.map(() => []);
  for (let round = -warmupRounds; round < roundCount; round += 1) {
    for (let offset = 0; offset < tolerances.length; offset += 1) {
      const variant = (round + warmupRounds + offset) % tolerances.length;
      const document = new Y.Doc();
      // Keep the variable-length client ID field constant across isolated runs.
      document.clientID = 0x12345678;
      const projection = observePageProjection(document, () => {});
      let elements = [];
      let bytes = 0;
      document.on("update", (update) => (bytes = update.length));
      for (const step of fidelityCorpus.keys()) {
        const index = (step + round + warmupRounds) % fidelityCorpus.length;
        const started = performance.now();
        const record = fixtureRecord(fidelityCorpus[index], index, tolerances[variant]);
        elements = insertElement(elements, record);
        applyPageMutation(document, {
          kind: "batch",
          operations: [{ type: "insert", record: elements.at(-1) }],
        });
        const micros = (performance.now() - started) * 1000;
        if (round === 0) {
          const stored = projection.read().canvas.find((item) => item.id === record.id);
          assert.deepEqual(stored.points, record.points);
          updateBytes[variant][index] = bytes;
        }
        if (round >= 0) timings[variant].push(micros);
      }
      projection.dispose();
      document.destroy();
    }
  }
  return timings.map((samples, index) => {
    samples.sort((left, right) => left - right);
    const percentile = (p) => samples[Math.ceil(samples.length * p) - 1];
    return { p50Us: percentile(0.5), p95Us: percentile(0.95), updateBytes: updateBytes[index] };
  });
}

function pointSegmentDistance([x, y], [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

function directedDeviation(from, to) {
  let maximum = 0;
  const sampled = [from[0]];
  for (let index = 1; index < from.length; index += 1) {
    const [ax, ay] = from[index - 1];
    const [bx, by] = from[index];
    const steps = Math.max(1, Math.ceil(distance(from[index - 1], from[index]) / 0.25));
    for (let step = 1; step <= steps; step += 1) {
      sampled.push([ax + ((bx - ax) * step) / steps, ay + ((by - ay) * step) / steps]);
    }
  }
  for (const point of sampled) {
    let nearest = distance(point, to[0]);
    for (let index = 1; index < to.length; index += 1) {
      nearest = Math.min(nearest, pointSegmentDistance(point, to[index - 1], to[index]));
    }
    maximum = Math.max(maximum, nearest);
  }
  return maximum;
}

function worldPoint(record, [x, y]) {
  return [record.position[0] + x, record.position[1] + y];
}

function endpoints(record) {
  return [worldPoint(record, record.points[0]), worldPoint(record, record.points.at(-1))];
}

function probes(record, boundary, offsets) {
  const points = record.points.map((point) => worldPoint(record, point));
  const indices = new Set(
    [0, 0.12, 0.25, 0.4, 0.5, 0.65, 0.8, 0.95, 1].map((fraction) =>
      Math.round(fraction * (points.length - 1)),
    ),
  );
  const result = [];
  for (const index of indices) {
    const [x, y] = points[index];
    const [ax, ay] = points[Math.max(0, index - 1)];
    const [bx, by] = points[Math.min(index + 1, points.length - 1)];
    const length = Math.hypot(bx - ax, by - ay);
    const nx = length === 0 ? 0 : (ay - by) / length;
    const ny = length === 0 ? 1 : (bx - ax) / length;
    for (const side of [-1, 1]) {
      for (const offset of offsets) {
        const gap = side * (boundary + offset);
        result.push({ x: x + nx * gap, y: y + ny * gap, nx, ny, side });
      }
    }
  }
  return result;
}

function interactions(baseline, candidate) {
  const isChanged = (check) => (probe) => check(baseline, probe) !== check(candidate, probe);
  const width = baseline.style.width / 2;
  const offsets = [-0.5, -0.1, -0.02, 0.02, 0.1, 0.5];
  const click = Object.fromEntries(
    zooms.map((zoom) => {
      const tolerance = 4 / zoom;
      const points = probes(baseline, width + tolerance, offsets);
      const changed = points.filter(
        isChanged((record, point) => elementContainsSelectionPoint(record, point, tolerance)),
      ).length;
      return [zoom, changed];
    }),
  );
  const squareRadius = 0.25;
  const lassoProbes = probes(baseline, width + squareRadius, offsets);
  const lasso = lassoProbes.filter(
    isChanged((record, { x, y }) =>
      lassoSelectElements(
        [record],
        [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ].map(([dx, dy]) => ({
          x: x + dx * squareRadius,
          y: y + dy * squareRadius,
        })),
      ).has(record.id),
    ),
  ).length;
  const eraserRadius = 2;
  const paths = probes(baseline, eraserRadius + width, offsets).flatMap(
    ({ x, y, nx, ny, side }) => [
      [{ x, y }],
      [
        { x, y },
        { x: x + nx * side * 12, y: y + ny * side * 12 },
      ],
    ],
  );
  // Include through-stroke cuts in addition to boundary taps and grazing sweeps.
  for (const { x, y, nx, ny } of probes(baseline, 0, [0]).filter(({ side }) => side === 1)) {
    paths.push([
      { x: x - nx * (width + 8), y: y - ny * (width + 8) },
      { x: x + nx * (width + 8), y: y + ny * (width + 8) },
    ]);
  }
  let strokeErase = 0;
  let fragmentCount = 0;
  let fragmentEndpointMax = 0;
  for (const path of paths) {
    const erase = (record, mode) => eraseElements([record], path, eraserRadius, mode);
    if (erase(baseline, "stroke").length !== erase(candidate, "stroke").length) strokeErase += 1;
    const before = erase(baseline, "segment");
    const after = erase(candidate, "segment");
    if (before.length !== after.length) {
      fragmentCount += 1;
      continue;
    }
    before.forEach((fragment, index) => {
      const other = endpoints(after[index]);
      endpoints(fragment).forEach((point, end) => {
        fragmentEndpointMax = Math.max(fragmentEndpointMax, distance(point, other[end]));
      });
    });
  }
  return {
    selectionProbes: lassoProbes.length,
    eraserProbes: paths.length,
    click,
    lasso,
    strokeErase,
    fragmentCount,
    fragmentEndpointMax,
  };
}

function canvasSvg(record, region, zoom) {
  const bounds = elementBounds(record);
  const d = renderInkPath(record, bounds, 0.15 / Math.max(MIN_ZOOM, zoom));
  const width = Math.ceil(region.width * zoom);
  const height = Math.ceil(region.height * zoom);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><g transform="scale(${zoom}) translate(${bounds.x - region.x} ${bounds.y - region.y})"><path d="${d}" fill="${record.style.color}" opacity="${record.style.opacity}" shape-rendering="geometricPrecision"/></g></svg>`;
}

function renderCases(record, region) {
  return [
    ...zooms.map((zoom) => [`canvas@${zoom}`, canvasSvg(record, region, zoom)]),
    ...exportScales.map((scale) => [
      `export@${scale}`,
      exportPageToSvg({ elements: [record], region, scale, background: null }).svg,
    ]),
  ];
}

async function browserDifferences(page, baseline, candidate) {
  return page.evaluate(
    async ({ baseline, candidate }) => {
      async function pixels(svg) {
        const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        try {
          const image = new globalThis.Image();
          image.src = url;
          await image.decode();
          const canvas = new globalThis.OffscreenCanvas(image.width, image.height);
          const context = canvas.getContext("2d");
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height).data;
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      const differences = {};
      for (const [index, [label, svg]] of baseline.entries()) {
        const other = candidate[index][1];
        if (svg === other) {
          differences[label] = 0;
          continue;
        }
        const [left, right] = await Promise.all([pixels(svg), pixels(other)]);
        if (left.length !== right.length) throw new Error("Raster comparison frames must match");
        let difference = 0;
        let union = 0;
        for (let alpha = 3; alpha < left.length; alpha += 4) {
          difference += Math.abs(left[alpha] - right[alpha]);
          union += Math.max(left[alpha], right[alpha]);
        }
        differences[label] = union === 0 ? 0 : difference / union;
      }
      return differences;
    },
    { baseline, candidate },
  );
}

const commits = measureCommits();
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const results = [];
  for (const [variant, tolerance] of tolerances.entries()) {
    const { updateBytes, ...timing } = commits[variant];
    const strokes = [];
    for (const [index, fixture] of fidelityCorpus.entries()) {
      const baseline = fixtureRecord(fixture, index, 0);
      const candidate = tolerance === 0 ? baseline : fixtureRecord(fixture, index, tolerance);
      const bounds = elementBounds(baseline);
      const other = elementBounds(candidate);
      const region = {
        x: bounds.x - 12,
        y: bounds.y - 12,
        width: bounds.width + 24,
        height: bounds.height + 24,
      };
      const exportFrame = (record) => {
        const { width, height } = exportPageToSvg({ elements: [record] });
        return [width, height];
      };
      const candidateFrame = exportFrame(candidate);
      const centerlineMax =
        candidate.points.length === baseline.points.length
          ? 0
          : Math.max(
              directedDeviation(baseline.points, candidate.points),
              directedDeviation(candidate.points, baseline.points),
            );
      assert.deepEqual(endpoints(candidate), endpoints(baseline));
      assert.ok(
        centerlineMax <= tolerance + 1e-9,
        `Centerline exceeded tolerance for ${fixture.name}`,
      );
      strokes.push({
        name: fixture.name,
        points: candidate.points.length,
        canonicalBytes: measureCanonicalCanvasRecordBytes([candidate], "compact")[candidate.id],
        updateBytes: updateBytes[index],
        centerlineMax,
        boundsEdgeMax: Math.max(
          Math.abs(bounds.x - other.x),
          Math.abs(bounds.y - other.y),
          Math.abs(bounds.x + bounds.width - other.x - other.width),
          Math.abs(bounds.y + bounds.height - other.y - other.height),
        ),
        exportFrameChanged: exportFrame(baseline).some(
          (size, axis) => size !== candidateFrame[axis],
        ),
        ...interactions(baseline, candidate),
        rasterDifference: await browserDifferences(
          page,
          renderCases(baseline, region),
          renderCases(candidate, region),
        ),
      });
    }
    results.push({ tolerance, commits: timing, strokes });
  }
  console.log(
    JSON.stringify(
      {
        node: process.version,
        chromium: browser.version(),
        commitsPerTolerance: roundCount * fidelityCorpus.length,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
