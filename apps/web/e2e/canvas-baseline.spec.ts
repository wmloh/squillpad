import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { join, resolve } from "node:path";

import { summarizePerformanceSamples } from "../../../packages/ui/src/performance-instrumentation";
import type { SyntheticStressPageOptions } from "../../../packages/ui/src/performance-fixture";
import { browserUpdatePayload, installCanvasBaselineProbe } from "./canvas-baseline-browser";
import {
  canonicalPage,
  canvasOf,
  expect,
  gotoStarterPage,
  HOST,
  pageApiPath,
  reopenHost,
  settleFrames,
  test,
  type Page,
} from "./support";

const enabled = process.env.SQUILLPAD_CANVAS_BASELINE === "1";
const output = resolve(
  process.env.SQUILLPAD_CANVAS_BASELINE_OUTPUT ?? "test-results/canvas-baseline",
);
const warmup = 2;
const samples = 8;
const fhd = { width: 1920, height: 1080 };
const qhd = { width: 2560, height: 1440 };
const uwqhd = { width: 3440, height: 1440 };
const zeros = { strokeCount: 0, markdownCount: 0, shapeCount: 0 };
const ink = { ...zeros, visibleStrokes: 10, pointsPerStroke: 10, offscreen: true };
const assets = { ...zeros, shapeCount: 4, markdownCount: 4 };
const workloads: readonly {
  name: string;
  viewport: typeof fhd;
  fixture: SyntheticStressPageOptions;
  assets?: "repeated" | "unique";
}[] = [
  { name: "empty", viewport: fhd, fixture: zeros },
  ...[100, 1_000, 10_000].map((strokeCount) => ({
    name: `ink-${strokeCount}-x-10`,
    viewport: fhd,
    fixture: { ...ink, strokeCount },
  })),
  ...[100, 1_000].map((pointsPerStroke) => ({
    name: `ink-100-x-${pointsPerStroke}`,
    viewport: fhd,
    fixture: { ...ink, strokeCount: 100, pointsPerStroke },
  })),
  ...[100, 1_000].map((markdownCount) => ({
    name: `markdown-${markdownCount}`,
    viewport: qhd,
    fixture: { ...zeros, markdownCount, offscreen: true },
  })),
  {
    name: "mixed",
    viewport: qhd,
    fixture: {
      strokeCount: 80,
      pointsPerStroke: 32,
      markdownCount: 40,
      shapeCount: 30,
      boardCount: 3,
    },
  },
  { name: "images-repeated", viewport: uwqhd, fixture: assets, assets: "repeated" },
  { name: "images-unique", viewport: uwqhd, fixture: assets, assets: "unique" },
];

test.skip(!enabled, "Run only when collecting canvas baselines");
test.describe.configure({ timeout: 180_000 });

for (const { name, viewport, ...seed } of workloads) {
  test(name, async ({ browser, page, request }, testInfo) => {
    // Creating and verifying a large set of durable Markdown files takes longer on NTFS.
    const slowWindowsMarkdown = process.platform === "win32" && seed.fixture.markdownCount >= 1_000;
    if (slowWindowsMarkdown) test.setTimeout(600_000);
    const storageTimeout = slowWindowsMarkdown ? 120_000 : 30_000;
    const stageTimeout = slowWindowsMarkdown ? 60_000 : 20_000;
    await page.setViewportSize(viewport);
    await page.addInitScript(installCanvasBaselineProbe);
    if (seed.assets !== undefined)
      await page.addInitScript(() => performance.setResourceTimingBufferSize(4096));
    const endpoint = `${HOST}/e2e/canvas-baseline`;
    const seeded = await request.post(endpoint, { data: seed, timeout: storageTimeout });
    await expect(seeded).toBeOK();
    const network = captureNetwork(page);
    const cdp = await page.context().newCDPSession(page);
    const heap = async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      return (await cdp.send("Runtime.getHeapUsage")).usedSize;
    };
    const emptyPageHeapBytes = await heap();
    await gotoStarterPage(page);
    await expect(canvasOf(page)).toBeVisible({ timeout: slowWindowsMarkdown ? 120_000 : 45_000 });
    await expect(
      page.getByRole("button", { name: "Save status: Saved", exact: true }),
    ).toBeVisible();
    if (seed.fixture.offscreen) await setOriginCamera(page);
    await page.getByRole("button", { name: "Pen", exact: true }).click();
    const box = (await canvasOf(page).boundingBox())!;
    const initial = await canonicalPage(page);
    if (seed.assets !== undefined) {
      const images = page.locator(".canvas-element.kind-image img");
      await expect(images).toHaveCount(8);
      await images.evaluateAll((elements) =>
        Promise.all(elements.map((image) => (image as HTMLImageElement).decode())),
      );
    }
    const baseVisible = await page.locator("[data-canvas-element-id]").count();
    if (seed.fixture.visibleStrokes !== undefined)
      expect(baseVisible).toBe(seed.fixture.visibleStrokes);
    await settleFrames(page);
    const initialHttp = await network.httpBytes(pageApiPath(page));
    if (seed.assets !== undefined) {
      initialHttp.assetHttp = await page.evaluate(
        (path) =>
          performance
            .getEntriesByType("resource")
            .filter((entry) => new URL(entry.name).pathname.startsWith(path + "/assets/"))
            .reduce((sum, entry) => sum + (entry as PerformanceResourceTiming).decodedBodySize, 0),
        pageApiPath(page),
      );
    }
    const initialNetwork = network.reset();
    const initialBrowser = {
      indexedDb: await page.evaluate(browserUpdatePayload),
      heapUsed: await heap(),
    };
    const opened = await request.get(endpoint, { timeout: storageTimeout });
    await expect(opened).toBeOK();
    const initialStorage = await opened.json();
    expect(initialStorage.hostRuntime.snapshot).toBeGreaterThan(0);
    expect(initialStorage.hostRuntime.uncompactJournal).toBe(0);
    expect(initialHttp.assetHttp).toBe(initialStorage.pages[0].assets);

    const insertions = [];
    const ids: string[] = [];
    for (let i = 0; i < warmup + samples; i += 1) {
      const x = Math.round(box.x + box.width * 0.55);
      const y = Math.round(box.y + box.height * 0.55);
      await page.mouse.move(x, y);
      await page.evaluate(() => window.canvasBaseline!.arm());
      await page.mouse.down();
      await page.mouse.move(x + 24, y + 13);
      await page.waitForFunction(() => window.canvasBaseline!.sample.previewFrameMs !== undefined);
      await page.mouse.move(x + 49, y + 7);
      network.reset();
      await page.mouse.up();
      await page.waitForFunction(
        () => {
          const { work, stages, insertedId } = window.canvasBaseline!.sample;
          return work && insertedId && stages.host && stages.disk && stages.browser;
        },
        undefined,
        { timeout: stageTimeout },
      );
      const sample = await page.evaluate(() => {
        const result = window.canvasBaseline!.sample;
        globalThis.__squillpadCanvasMeasurement = undefined;
        return result;
      });
      const { browser: retained, disk, host } = sample.stages;
      expect([retained!.version, host!.version, disk!.version]).toEqual([i + 1, i + 1, i + 1]);
      ids.push(sample.insertedId!);
      const traffic = network.reset();
      if (i >= warmup) {
        insertions.push({
          id: sample.insertedId!,
          previewFrameMs: sample.previewFrameMs!,
          commitFrameMs: sample.commitFrameMs!,
          browserRetentionMs: retained!.ms,
          hostAcknowledgementMs: host!.ms,
          durableConfirmationMs: disk!.ms,
          work: sample.work!,
          network: traffic,
        });
      }
    }

    const after = await request.get(endpoint, { timeout: storageTimeout });
    await expect(after).toBeOK();
    const finalStorage = await after.json();
    expect(Object.keys(finalStorage.canonicalWrites)).toEqual(ids);
    expect(finalStorage.hostRuntime.snapshot).toBe(initialStorage.hostRuntime.snapshot);
    expect(finalStorage.hostRuntime.uncompactJournal).toBeGreaterThan(0);
    const values = insertions.map(({ id, ...sample }) => {
      return { ...sample, canonicalWriteMs: finalStorage.canonicalWrites[id] as number };
    });
    for (const value of values) {
      expect(value.network.sentYjsUpdate).toBeGreaterThan(0);
      expect(value.network.sentYjsUpdate).toBeLessThan(512);
      const work = value.work;
      for (const [counter, budget] of Object.entries({
        "history.recordsSerialized": 0,
        "history.pointsSerialized": 0,
        "synchronization.recordsReconciled": 1,
        "synchronization.pointsEncoded": 3,
        "synchronization.pointsSerializedForComparison": 0,
        "synchronization.pointsDecodedForComparison": 0,
        "projection.recordsDecoded": 1,
        "projection.pointsDecoded": 3,
        "projection.recordsOrdered": 1,
        "indexing.recordsIndexed": 1,
        "indexing.rebuilds": 0,
        "rendering.inkPathCacheMisses": 1,
        "rendering.pointsMappedToPaths": 3,
      })) {
        expect(work[counter] ?? 0, counter).toBeLessThanOrEqual(budget);
      }
    }
    const finalBrowser = {
      indexedDb: await page.evaluate(browserUpdatePayload),
      heapUsed: await heap(),
    };
    const stored = await canonicalPage(page);
    expect({ ...stored, canvas: stored.canvas.filter(({ id }) => !ids.includes(id)) }).toEqual(
      initial,
    );
    expect(stored.canvas.filter(({ id }) => ids.includes(id)).map(({ id }) => id)).toEqual(ids);

    if (name === "mixed") {
      await reopenHost(request);
      await page.reload();
      await expect(canvasOf(page)).toBeVisible({ timeout: 45_000 });
      await expect(page.locator(`[data-canvas-element-id="${ids.at(-1)}"]`)).toBeVisible();
      expect(await canonicalPage(page)).toEqual(stored);
    }

    const stages = [
      "previewFrameMs",
      "commitFrameMs",
      "browserRetentionMs",
      "hostAcknowledgementMs",
      "canonicalWriteMs",
      "durableConfirmationMs",
    ] as const;
    const timings = Object.fromEntries(
      stages.map((stage) => [
        stage,
        summarizePerformanceSamples(values.map((sample) => sample[stage])),
      ]),
    );
    delete initialStorage.canonicalWrites;
    delete finalStorage.canonicalWrites;
    const result = {
      workload: name,
      viewport,
      seed: { version: 1, ...seed },
      warmup,
      samples,
      baseVisible,
      environment: {
        browser: browser.version(),
        mode: "headless Chromium, Vite development build, LAN-sharing autosave",
        canonicalFormat: "compact",
        revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        node: process.version,
        platform: platform(),
        release: release(),
        arch: arch(),
        cpu: cpus()[0]?.model,
        logicalCpus: cpus().length,
        totalMemory: totalmem(),
      },
      timings,
      values,
      storage: {
        initial: initialStorage,
        final: finalStorage,
        lastInsertionCanvasReplacementBytes: finalStorage.pages[0].canvas,
        browser: {
          initial: initialBrowser,
          final: finalBrowser,
          heapGrowthDuringOpen: initialBrowser.heapUsed - emptyPageHeapBytes,
          heapGrowthAfterOpen: finalBrowser.heapUsed - initialBrowser.heapUsed,
        },
        networkOpen: { ...initialNetwork, ...initialHttp },
      },
    };
    await mkdir(output, { recursive: true });
    await writeFile(
      join(output, `${name}-${testInfo.repeatEachIndex}.json`),
      JSON.stringify(result, null, 2) + "\n",
      { flag: "wx" },
    );
  });
}

async function setOriginCamera(page: Page) {
  const canvas = canvasOf(page);
  const delta = await page.locator(".canvas-world").evaluate((world) => {
    const zoom = new DOMMatrixReadOnly(getComputedStyle(world).transform).a;
    return Math.log(zoom) / 0.0015;
  });
  if (Math.abs(delta) > 0.01) {
    const box = (await canvas.boundingBox())!;
    await canvas.dispatchEvent("wheel", {
      clientX: box.x + 100,
      clientY: box.y + 100,
      deltaY: delta,
    });
  }
  await expect
    .poll(() =>
      page
        .locator(".canvas-world")
        .evaluate((world) => new DOMMatrixReadOnly(getComputedStyle(world).transform).a),
    )
    .toBeCloseTo(1, 4);
  const translation = await page.locator(".canvas-world").evaluate((world) => {
    const { e, f } = new DOMMatrixReadOnly(getComputedStyle(world).transform);
    return { deltaX: e, deltaY: f };
  });
  await canvas.focus();
  await page.keyboard.down("Space");
  await canvas.dispatchEvent("wheel", translation);
  await page.keyboard.up("Space");
  await expect
    .poll(() =>
      page.locator(".canvas-world").evaluate((world) => {
        const { e, f } = new DOMMatrixReadOnly(getComputedStyle(world).transform);
        return Math.max(Math.abs(e), Math.abs(f));
      }),
    )
    .toBeLessThan(0.1);
}

function captureNetwork(page: Page) {
  const fresh = () => ({
    sentWebSocket: 0,
    receivedWebSocket: 0,
    sentYjsUpdate: 0,
    receivedYjsUpdate: 0,
  });
  let traffic = fresh();
  const responses: { url: string; size: Promise<number> }[] = [];
  page.on("response", (response) => {
    const url = new URL(response.url()).pathname;
    if (url.startsWith("/api/pages/") && response.status() === 200) {
      responses.push({ url, size: response.body().then((body) => body.length) });
    }
  });
  page.on("websocket", (socket) => {
    if (!new URL(socket.url()).pathname.startsWith("/sync/")) return;
    socket.on("framesent", ({ payload }) => {
      traffic.sentWebSocket += Buffer.byteLength(payload);
      if (typeof payload !== "string" && payload[0] === 0 && payload[1] === 2)
        traffic.sentYjsUpdate += payload.length;
    });
    socket.on("framereceived", ({ payload }) => {
      traffic.receivedWebSocket += Buffer.byteLength(payload);
      if (typeof payload !== "string" && payload[0] === 0 && payload[1] === 2)
        traffic.receivedYjsUpdate += payload.length;
    });
  });
  return {
    reset() {
      const value = traffic;
      traffic = fresh();
      return value;
    },
    async httpBytes(pagePath: string) {
      const bytes = async (predicate: (url: string) => boolean) => {
        const sizes = await Promise.all(
          responses.filter(({ url }) => predicate(url)).map(({ size }) => size),
        );
        return sizes.reduce((sum, size) => sum + size, 0);
      };
      return {
        canonicalHttp: await bytes((url) => url === pagePath),
        assetHttp: await bytes((url) => url.startsWith(`${pagePath}/assets/`)),
      };
    },
  };
}
