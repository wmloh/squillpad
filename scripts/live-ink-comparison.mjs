// Compares live Yjs costs of packed ink points with the version 1 nested-array baseline.
// Usage: pnpm run build:shared && node --expose-gc scripts/live-ink-comparison.mjs [--json]
import { performance } from "node:perf_hooks";

// The same ESM module instance the synchronization build imports.
import * as Y from "yjs";

import {
  applyPageMutation,
  materializePageDocument,
} from "../packages/synchronization/dist/index.js";

const round = (value) => {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const id = (index) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;

function ink(index, count) {
  let state = index + 1;
  const noise = () => ((state = (state * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31) * 2 - 1;
  return {
    id: id(index),
    kind: "ink",
    position: [round((index % 40) * 60), round(Math.floor(index / 40) * 60)],
    z: index,
    points: Array.from({ length: count }, (_, point) => [
      round(point * 1.7 + Math.cos(point / 3) * 8 + noise() * 0.6),
      round(Math.sin(point / 4) * 14 + noise() * 0.6),
    ]),
    style: { color: "#1f6feb", width: 3, opacity: 1, highlighter: false },
  };
}

// The version 1 writer: every array and object becomes a nested shared type.
function nested(value) {
  if (Array.isArray(value)) return Y.Array.from(value.map(nested));
  if (typeof value === "object" && value !== null) {
    return new Y.Map(Object.entries(value).map(([key, item]) => [key, nested(item)]));
  }
  return value;
}

const writers = {
  legacy: {
    insert: (document, record) =>
      document.transact(() => document.getMap("objects").set(record.id, nested(record))),
    points: (document, record, points) =>
      document.transact(() =>
        document.getMap("objects").get(record.id).set("points", nested(points)),
      ),
  },
  packed: {
    insert: (document, record) =>
      applyPageMutation(document, { kind: "batch", operations: [{ type: "insert", record }] }),
    points: (document, record, points) =>
      applyPageMutation(document, {
        kind: "batch",
        operations: [{ type: "patch", id: record.id, set: { points } }],
      }),
  },
};

function updateBytes(document, edit) {
  let bytes = 0;
  const count = (update) => (bytes += update.length);
  document.on("update", count);
  edit();
  document.off("update", count);
  return bytes;
}

function heapUsed() {
  globalThis.gc?.();
  globalThis.gc?.();
  return process.memoryUsage().heapUsed;
}

function measure(variant, strokes, points) {
  const writer = writers[variant];
  const records = Array.from({ length: strokes }, (_, index) => ink(index, points));
  const before = heapUsed();
  const document = new Y.Doc();
  // Each insertion is its own update, as IndexedDB and the runtime journal receive it.
  let journalBytes = 0;
  for (const record of records)
    journalBytes += updateBytes(document, () => writer.insert(document, record));
  const heapBytes = heapUsed() - before;
  const snapshotBytes = Y.encodeStateAsUpdate(document).length;
  const target = records[0];
  const fresh = new Y.Doc();
  const oneInsert = updateBytes(fresh, () => writer.insert(fresh, target));
  const replace = updateBytes(fresh, () =>
    writer.points(fresh, target, ink(strokes + 1, points).points),
  );
  const move = updateBytes(fresh, () =>
    applyPageMutation(fresh, {
      kind: "batch",
      operations: [{ type: "patch", id: target.id, set: { position: [1, 2] } }],
    }),
  );
  const replica = new Y.Doc();
  const started = performance.now();
  Y.applyUpdate(replica, Y.encodeStateAsUpdate(document));
  const loaded = materializePageDocument(replica);
  const loadMs = performance.now() - started;
  if (loaded.canvas.length !== strokes) throw new Error("Materialized page lost strokes");
  return {
    variant,
    strokes,
    points,
    insertUpdateBytes: oneInsert,
    pointReplacementBytes: replace,
    moveUpdateBytes: move,
    snapshotBytes,
    journalBytes,
    heapBytes,
    loadMs: Math.round(loadMs * 10) / 10,
  };
}

const workloads = [
  [1000, 2],
  [1000, 10],
  [1000, 100],
  [100, 1000],
  [10000, 10],
];
const results = [];
for (const [strokes, points] of workloads) {
  for (const variant of ["legacy", "packed"]) results.push(measure(variant, strokes, points));
}

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ node: process.version, gc: typeof gc === "function", results }));
} else {
  if (typeof gc !== "function") console.log("Run with --expose-gc for stable heap figures.");
  console.table(results);
}
