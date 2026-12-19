import { readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { PageActivityIndex } from "./page-activity.js";
import {
  disposableProject,
  markdownRecord,
  MARKDOWN_ID,
  releaseTestResources,
} from "./test-support/host-fixtures.js";

afterEach(async () => {
  await releaseTestResources();
});

describe("page activity index", () => {
  it("rebuilds from canonical file times and keeps recorded saves across restarts", async () => {
    const fixture = await disposableProject();
    const { sectionId, pageId } = fixture;
    const otherId = (await fixture.hierarchy.createPage(sectionId, "Other")).createdId;
    await fixture.hierarchy.savePageContent(sectionId, otherId, [markdownRecord()], {
      [MARKDOWN_ID]: "text",
    });
    const pageDirectory = (id: string) => join(fixture.root, "sections", sectionId, "pages", id);
    const old = new Date("2026-01-02T03:04:05.000Z");
    const newer = new Date("2026-02-03T04:05:06.000Z");
    for (const name of ["page.json", "canvas.jsonl"]) {
      await utimes(join(pageDirectory(pageId), name), old, old);
      await utimes(join(pageDirectory(otherId), name), old, old);
    }
    await utimes(join(pageDirectory(otherId), "markdown"), old, old);
    await utimes(join(pageDirectory(otherId), "markdown", `${MARKDOWN_ID}.md`), newer, newer);

    const index = new PageActivityIndex(fixture.root);
    const hierarchy = await fixture.hierarchy.load();
    expect(await index.list(hierarchy)).toEqual([
      { pageId: otherId, modifiedAt: newer.toISOString(), editor: null },
      { pageId, modifiedAt: old.toISOString(), editor: null },
    ]);

    const saved = new Date("2026-03-04T05:06:07.000Z");
    index.record(pageId, "ada", saved);
    await index.settled();
    const restarted = new PageActivityIndex(fixture.root);
    expect((await restarted.list(hierarchy))[0]).toEqual({
      pageId,
      modifiedAt: saved.toISOString(),
      editor: "ada",
    });

    // An unreadable index is rebuilt from file times again.
    const path = join(fixture.root, ".squillpad-runtime", "page-activity.json");
    await writeFile(path, "{not json");
    const rebuilt = new PageActivityIndex(fixture.root);
    expect((await rebuilt.list(hierarchy))[1]).toEqual({
      pageId,
      modifiedAt: old.toISOString(),
      editor: null,
    });
    await rebuilt.settled();
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ version: 1 });
  });
});
