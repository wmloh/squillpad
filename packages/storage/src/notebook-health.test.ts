import { mkdir, readFile, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { DEFAULT_LAYERS, type CanvasRecord } from "@squillpad/core-model";
import { afterEach, describe, expect, it } from "vitest";

import { ORPHAN_IMAGE_GRACE_MS, cleanupOrphanImageAssets } from "./diagnostics.js";
import { ProjectHierarchyService } from "./hierarchy.js";
import { createProject, openProject } from "./project-lifecycle.js";
import { removeTemporaryDirectories, temporaryProjectRoot } from "./test-support.js";

const INK_ID = "a23e4567-e89b-42d3-a456-426614174001";
const SHAPE_ID = "a23e4567-e89b-42d3-a456-426614174002";
const MARKDOWN_ID = "a23e4567-e89b-42d3-a456-426614174003";
const BOARD_ID = "a23e4567-e89b-42d3-a456-426614174004";
const COLUMN_ID = "a23e4567-e89b-42d3-a456-426614174005";
const CARD_ID = "a23e4567-e89b-42d3-a456-426614174006";
const SHARED_IMAGE_ID = "a23e4567-e89b-42d3-a456-426614174007";
const MISSING_IMAGE_ID = "a23e4567-e89b-42d3-a456-426614174008";
const UNKNOWN_PAGE_ID = "a23e4567-e89b-42d3-a456-426614174009";
const MISSING_ASSET = `assets/${"e".repeat(64)}.png`;
const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const OLD_ORPHAN = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 4]);
const LIVE_ORPHAN = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 5]);
const NEW_ORPHAN = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 6]);

afterEach(removeTemporaryDirectories);

function image(id: string, asset: string, z: number): CanvasRecord {
  return { kind: "image", id, position: [0, 0], z, width: 10, height: 10, asset };
}

describe("notebook health report", () => {
  it("measures pages, counts shared images once and finds problems without exposing paths", async () => {
    const projectRoot = await temporaryProjectRoot("squillpad-health-");
    const starter = await createProject(projectRoot, {
      starterSectionTitle: "Notes",
      starterPageTitle: "Alpha",
    });
    await starter.close();
    const session = await openProject(projectRoot, { canvasRecordEncoding: "compact" });
    const hierarchy = new ProjectHierarchyService(session);
    const initial = await hierarchy.load();
    const sectionId = initial.sections[0]!.manifest.id;
    const alphaId = initial.sections[0]!.pages[0]!.id;
    const created = async (title: string) =>
      (await hierarchy.createPage(sectionId, title)).createdId;
    const betaId = await created("Beta");
    const gammaId = await created("Gamma");
    const doomedId = await created("Doomed");
    const pageDirectory = (pageId: string) =>
      join(projectRoot, "sections", sectionId, "pages", pageId);

    const sharedAsset = await hierarchy.saveImageAsset(sectionId, alphaId, PNG);
    await hierarchy.savePageContent(
      sectionId,
      alphaId,
      [
        {
          kind: "ink",
          id: INK_ID,
          position: [0, 0],
          z: 1,
          points: [
            [0, 0],
            [4, 4],
          ],
          style: { color: "#1f2937", width: 2, opacity: 1, highlighter: false },
        },
        {
          kind: "shape",
          id: SHAPE_ID,
          position: [0, 0],
          z: 2,
          geometry: { kind: "rectangle", width: 40, height: 20 },
          style: { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1 },
        },
        {
          kind: "markdown",
          id: MARKDOWN_ID,
          position: [0, 0],
          z: 3,
          width: 200,
          height: 100,
          source: `markdown/${MARKDOWN_ID}.md`,
        },
        {
          kind: "board",
          id: BOARD_ID,
          position: [0, 0],
          z: 4,
          title: "Board",
          columns: { [COLUMN_ID]: { name: "To do", order: "a" } },
          cards: {
            [CARD_ID]: {
              columnId: COLUMN_ID,
              order: "a",
              title: "Card",
              pageId: UNKNOWN_PAGE_ID,
              notes: true,
            },
          },
        },
        image(SHARED_IMAGE_ID, sharedAsset, 5),
        image(MISSING_IMAGE_ID, MISSING_ASSET, 6),
      ],
      {
        [MARKDOWN_ID]: "See [[Beta]], [[Nowhere]] and [[Doomed]]. `[[Code]]`\n",
        [CARD_ID]: "Notes link [[Beta]].\n",
      },
      DEFAULT_LAYERS,
    );
    const canvasPath = join(pageDirectory(alphaId), "canvas.jsonl");
    const canvasLines = (await readFile(canvasPath, "utf8")).trimEnd().split("\n");
    expect(JSON.parse(canvasLines[1]!)).toMatchObject({ v: 1, kind: "ink" });
    expect(JSON.parse(canvasLines[3]!)).toMatchObject({ v: 1, kind: "markdown" });
    expect(JSON.parse(canvasLines[4]!)).not.toHaveProperty("v");
    canvasLines[1] = `  ${canvasLines[1]}`;
    const editedCanvas = canvasLines.join("\r\n");
    await writeFile(canvasPath, editedCanvas);
    for (const pageId of [betaId, doomedId]) {
      expect(await hierarchy.saveImageAsset(sectionId, pageId, PNG)).toBe(sharedAsset);
      await hierarchy.savePageContent(
        sectionId,
        pageId,
        [image(SHARED_IMAGE_ID, sharedAsset, 1)],
        {},
      );
    }
    const oldOrphan = await hierarchy.saveImageAsset(sectionId, betaId, OLD_ORPHAN);
    const liveOrphan = await hierarchy.saveImageAsset(sectionId, betaId, LIVE_ORPHAN);
    await hierarchy.saveImageAsset(sectionId, betaId, NEW_ORPHAN);
    const now = Date.now();
    const old = new Date(now - 2 * ORPHAN_IMAGE_GRACE_MS);
    for (const asset of [oldOrphan, liveOrphan]) {
      await utimes(join(pageDirectory(betaId), asset), old, old);
    }
    await hierarchy.updatePageArchived(sectionId, gammaId, true);
    await hierarchy.deletePage(sectionId, doomedId, true);
    const journalDirectory = join(
      projectRoot,
      ".squillpad-runtime/recovery",
      `${now - 120_000}-b23e4567-e89b-42d3-a456-426614174000`,
    );
    await mkdir(journalDirectory, { recursive: true });
    await writeFile(
      join(journalDirectory, "journal.json"),
      JSON.stringify({ operation: "page-save", createdAt: new Date(now - 120_000).toISOString() }),
    );
    const liveImageAssets = new Map([[betaId, new Set([liveOrphan])]]);

    const report = await session.notebookHealth({
      liveImageAssets,
      failedSavePageIds: new Set([betaId]),
      now,
    });

    expect(report.pages.map((page) => [page.title, page.location])).toEqual([
      ["Alpha", "live"],
      ["Beta", "live"],
      ["Gamma", "archived"],
      ["Doomed", "trash"],
    ]);
    const alpha = report.pages[0]!;
    expect(alpha.elements).toMatchObject({
      strokes: { count: 1 },
      shapes: { count: 1 },
      markdown: { count: 1 },
      boards: { count: 1 },
      images: { count: 2 },
    });
    expect(alpha.elements.images.bytes).toBeGreaterThan(PNG.byteLength);
    expect(alpha.elements.strokes.bytes).toBe(Buffer.byteLength(canvasLines[1] + "\r\n"));
    expect(alpha.elements.markdown.bytes).toBe(
      Buffer.byteLength(canvasLines[3]! + "\r\n") +
        (await stat(join(pageDirectory(alphaId), "markdown", `${MARKDOWN_ID}.md`))).size,
    );
    expect(alpha.elements.boards.bytes).toBeGreaterThan(
      Buffer.byteLength("Notes link [[Beta]].\n"),
    );
    expect(alpha.sharedImageCount).toBe(1);
    expect(report.pages[1]!.sharedImageCount).toBe(1);
    const elementBytes = Object.values(alpha.elements).reduce((sum, usage) => sum + usage.bytes, 0);
    const manifestBytes = (await stat(join(pageDirectory(alphaId), "page.json"))).size;
    expect(alpha.bytes).toBe(
      elementBytes + manifestBytes + Buffer.byteLength(canvasLines[0]! + "\r\n"),
    );

    const notebookPages = report.pages.filter((page) => page.location !== "trash");
    expect(report.totals).toMatchObject({
      sections: 1,
      pages: 3,
      archivedPages: 1,
      sharedImages: 1,
      sharedImageDuplicateBytes: PNG.byteLength,
      bytes: notebookPages.reduce((sum, page) => sum + page.bytes, 0) - PNG.byteLength,
    });
    expect(report.totals.elements.images.count).toBe(3);

    const summary = report.issues.map((issue) =>
      issue.kind === "recovery-journal"
        ? [issue.kind, issue.operation]
        : issue.kind === "broken-link"
          ? [issue.kind, issue.pageTitle, issue.target ?? issue.cardId, issue.reason]
          : issue.kind === "orphan-images"
            ? [issue.kind, issue.pageTitle, issue.count, issue.bytes]
            : [issue.kind, issue.pageTitle],
    );
    expect(summary).toEqual([
      ["missing-image", "Alpha"],
      ["broken-link", "Alpha", CARD_ID, "missing"],
      ["broken-link", "Alpha", "Nowhere", "missing"],
      ["broken-link", "Alpha", "Doomed", "trashed"],
      ["orphan-images", "Beta", 1, OLD_ORPHAN.byteLength],
      ["failed-save", "Beta"],
      ["recovery-journal", "page save"],
    ]);
    expect(JSON.stringify(report)).not.toContain(projectRoot);

    // Cleanup removes exactly the orphan the report counted.
    expect(
      await cleanupOrphanImageAssets(projectRoot, {
        liveImageAssets,
        modifiedBefore: now - ORPHAN_IMAGE_GRACE_MS,
      }),
    ).toEqual({ removedBytes: OLD_ORPHAN.byteLength, removedFileCount: 1 });
    const remaining = await readdir(join(pageDirectory(betaId), "assets"));
    expect(remaining).toHaveLength(3);
    expect(remaining).not.toContain(oldOrphan.slice("assets/".length));
    expect(remaining).toContain(liveOrphan.slice("assets/".length));
    await session.close();
  });
});
