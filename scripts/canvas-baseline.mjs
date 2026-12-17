import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { summarizePerformanceSamples as summarize } from "../packages/ui/src/performance-instrumentation.ts";

const [mode, directory, referencePath] = process.argv.slice(2);
assert(
  ["capture", "check"].includes(mode) && directory && referencePath,
  "Usage: node scripts/canvas-baseline.mjs <capture|check> <run-directory> <reference.json>",
);
const candidate = await collect(directory);
if (mode === "capture") {
  await writeFile(referencePath, JSON.stringify(candidate, null, 2) + "\n", { flag: "wx" });
} else {
  const reference = JSON.parse(await readFile(referencePath, "utf8"));
  const referenceEnvironment = { ...reference.environment, revision: undefined };
  const candidateEnvironment = { ...candidate.environment, revision: undefined };
  assert.deepEqual(candidateEnvironment, referenceEnvironment, "Baseline environment differs");
  assert.deepEqual(
    Object.keys(candidate.workloads),
    Object.keys(reference.workloads),
    "Workloads differ",
  );
  const regressions = [];
  for (const [name, workload] of Object.entries(candidate.workloads)) {
    const baseline = reference.workloads[name];
    assert.deepEqual(
      workload.config,
      baseline.config,
      `Fixture or sample configuration differs for ${name}`,
    );
    for (const [stage, comparison] of Object.entries(workload.timings)) {
      for (const metric of ["median", "p95"]) {
        const limit = baseline.timings[stage][metric].limit;
        const result = comparison[metric].runs.median;
        if (result > limit)
          regressions.push(`${name} ${stage} ${metric}: ${result.toFixed(1)} > ${limit} ms`);
      }
    }
    for (const [counter, series] of Object.entries(workload.work)) {
      const previous = baseline.work[counter];
      if (previous === undefined) continue; // A newly instrumented pass needs its own baseline.
      for (const [index, maximum] of series.maxPerInsertion.entries()) {
        const limit = previous.maxPerInsertion[index];
        if (maximum > limit)
          regressions.push(`${name} ${counter}, insertion ${index + 1}: ${maximum} > ${limit}`);
      }
    }
  }
  if (regressions.length > 0) {
    process.exitCode = 1;
    for (const regression of regressions) console.error(regression);
  } else {
    console.log(`Baseline checks passed for ${Object.keys(candidate.workloads).length} workloads`);
  }
}

async function collect(directory) {
  const files = (await readdir(directory)).filter((name) => /-\d+\.json$/.test(name)).sort();
  const groups = new Map();
  let environment;
  for (const file of files) {
    const run = JSON.parse(await readFile(join(directory, file), "utf8"));
    environment ??= run.environment;
    assert.deepEqual(run.environment, environment, `Mismatched environment in ${file}`);
    assert.equal(run.values.length, run.samples, `Wrong sample count in ${file}`);
    const group = groups.get(run.workload) ?? [];
    group.push(run);
    groups.set(run.workload, group);
  }
  assert(environment !== undefined, "No benchmark results found");
  return {
    environment,
    workloads: Object.fromEntries(
      [...groups].map(([name, runs]) => {
        assert(runs.length >= 3, `At least three independent runs are required for ${name}`);
        return [name, summarizeWorkload(runs)];
      }),
    ),
  };
}

function configuration({ viewport, seed, warmup, samples, baseVisible }) {
  return { viewport, seed, warmup, samples, baseVisible };
}

function summarizeWorkload(runs) {
  const config = configuration(runs[0]);
  for (const run of runs.slice(1)) assert.deepEqual(configuration(run), config);
  const allSamples = runs.flatMap((run) => run.values);
  const timings = Object.fromEntries(
    Object.keys(runs[0].timings).map((stage) => {
      const stats = (metric) => {
        const observed = summarize(runs.map((run) => run.timings[stage][metric]));
        return { runs: observed, limit: Math.ceil(observed.max + observed.max - observed.min) };
      };
      return [
        stage,
        {
          pooled: summarize(allSamples.map((sample) => sample[stage])),
          median: stats("median"),
          p95: stats("p95"),
        },
      ];
    }),
  );
  const counters = new Set(allSamples.flatMap(({ work }) => Object.keys(work)));
  const work = Object.fromEntries(
    [...counters].sort().map((counter) => [
      counter,
      {
        pooled: summarize(allSamples.map((sample) => sample.work[counter] ?? 0)),
        maxPerInsertion: runs[0].values.map((_, i) =>
          Math.max(...runs.map((run) => run.values[i].work[counter] ?? 0)),
        ),
      },
    ]),
  );
  const traffic = Object.fromEntries(
    Object.keys(allSamples[0].network).map((key) => [
      key,
      summarize(allSamples.map((sample) => sample.network[key])),
    ]),
  );
  const storage = runs.map(({ storage: { initial, final, ...rest } }) => ({
    initial: storageCheckpoint(initial),
    final: storageCheckpoint(final),
    ...rest,
  }));
  return { config, runCount: runs.length, timings, work, insertionNetwork: traffic, storage };
}

function storageCheckpoint({ pages, ...metrics }) {
  return {
    ...metrics,
    pages: pages.map(({ manifest, canvas, markdown, assets, attribution }) => {
      const totalBytes = manifest + canvas + markdown + assets;
      const elements = Object.values(attribution.elements).reduce(
        (total, kind) => total + kind.count,
        0,
      );
      return {
        manifest,
        canvas,
        markdown,
        assets,
        totalBytes,
        elements,
        bytesPerElement: elements === 0 ? null : totalBytes / elements,
        elementAttribution: attribution.elements,
      };
    }),
  };
}
