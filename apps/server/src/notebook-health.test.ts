import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ORPHAN_IMAGE_GRACE_MS } from "@squillpad/storage";
import { afterEach, describe, expect, it } from "vitest";

import { NotebookHealthMonitor } from "./notebook-health.js";
import {
  disposableProject,
  eventually,
  onTestCleanup,
  releaseTestResources,
} from "./test-support/host-fixtures.js";

afterEach(releaseTestResources);

describe("NotebookHealthMonitor", () => {
  it("publishes once when a grace period ends instead of scanning periodically", async () => {
    const project = await disposableProject();
    const assets = join(
      project.root,
      "sections",
      project.sectionId,
      "pages",
      project.pageId,
      "assets",
    );
    await mkdir(assets, { recursive: true });
    const orphan = join(assets, `${"b".repeat(64)}.png`);
    await writeFile(orphan, Uint8Array.from([137, 80, 78, 71]));
    const almostDue = new Date(Date.now() - ORPHAN_IMAGE_GRACE_MS + 400);
    await utimes(orphan, almostDue, almostDue);

    const published: number[] = [];
    const health = new NotebookHealthMonitor(
      project.session,
      () => undefined,
      () => published.push(Date.now()),
    );
    onTestCleanup(() => health.close());
    expect((await health.summary()).issueCount).toBe(0);
    await eventually(() => published.length === 1);
    expect((await health.summary()).issueCount).toBe(1);
    // With no later deadline nothing else is scheduled.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(published).toHaveLength(1);
  });
});
