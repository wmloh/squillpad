import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  DEFAULT_LAYER,
  STARTER_TEMPLATES,
  type CanvasLayer,
  type CanvasRecord,
  type CanvasRecordEncoding,
} from "@squillpad/core-model";
import { afterEach, describe, expect, it } from "vitest";

import {
  ProjectHierarchyService,
  createProject,
  openProject,
  validatePageContent,
} from "./index.js";
import { removeTemporaryDirectories, temporaryProjectRoot } from "./test-support.js";

const NOTE_ID = "423e4567-e89b-42d3-a456-426614174003";
const IMAGE_ID = "623e4567-e89b-42d3-a456-426614174005";
const LAYER_ID = "723e4567-e89b-42d3-a456-426614174006";
const IMAGE_BYTES = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 7]);

afterEach(removeTemporaryDirectories);

async function setup(encoding?: CanvasRecordEncoding) {
  const projectRoot = await temporaryProjectRoot("squillpad-templates-");
  let session = await createProject(projectRoot, { starterPageTitle: "Source" });
  if (encoding !== undefined) {
    await session.close();
    session = await openProject(projectRoot, { canvasRecordEncoding: encoding });
  }
  const hierarchy = new ProjectHierarchyService(session);
  const initial = await hierarchy.load();
  const sectionId = initial.sections[0]!.manifest.id;
  const pageId = initial.sections[0]!.pages[0]!.id;
  const asset = await session.saveImageAsset(sectionId, pageId, IMAGE_BYTES);
  const layers: CanvasLayer[] = [
    DEFAULT_LAYER,
    { id: LAYER_ID, name: "Ink", visible: true, locked: false, order: 1 },
  ];
  const canvas: CanvasRecord[] = [
    {
      id: NOTE_ID,
      kind: "markdown",
      position: [40, 60],
      z: 0,
      width: 300,
      height: 120,
      source: `markdown/${NOTE_ID}.md`,
    },
    {
      id: IMAGE_ID,
      kind: "image",
      position: [400, 60],
      z: 1,
      width: 64,
      height: 64,
      asset,
      layerId: LAYER_ID,
    },
  ];
  const markdown = { [NOTE_ID]: "# {{title}}\n\nDate: {{date}}" };
  return { projectRoot, session, hierarchy, sectionId, pageId, asset, layers, canvas, markdown };
}

describe("project templates", () => {
  it("stores a template with its Markdown and copied assets, then lists, renames and deletes it", async () => {
    const { projectRoot, session, hierarchy, sectionId, pageId, asset, layers, canvas, markdown } =
      await setup("compact");
    const manifest = await hierarchy.templates.save({
      name: "  Weekly   review ",
      scope: "page",
      layers,
      canvas,
      markdown,
      source: { sectionId, pageId },
    });
    expect(manifest).toMatchObject({ name: "Weekly review", scope: "page" });
    const directory = join(projectRoot, "templates", manifest.id);
    expect((await readdir(directory)).sort()).toEqual([
      "assets",
      "canvas.jsonl",
      "markdown",
      "template.json",
    ]);
    expect(await readFile(join(directory, "markdown", `${NOTE_ID}.md`), "utf8")).toBe(
      markdown[NOTE_ID],
    );
    const canvasSource = await readFile(join(directory, "canvas.jsonl"), "utf8");
    const [, noteLine, imageLine] = canvasSource.trimEnd().split("\n");
    expect(JSON.parse(noteLine!)).toMatchObject({ v: 1, kind: "markdown" });
    expect(JSON.parse(imageLine!)).not.toHaveProperty("v");
    expect(await hierarchy.templates.loadAsset(manifest.id, asset)).toEqual(IMAGE_BYTES);
    expect(await hierarchy.templates.load(manifest.id)).toMatchObject({ layers, canvas, markdown });
    // Staging directories are gone once the template is in place.
    expect(await readdir(join(projectRoot, ".squillpad-runtime", "template-staging"))).toEqual([]);

    await expect(
      hierarchy.templates.save({
        name: "weekly REVIEW",
        scope: "selection",
        canvas: [],
        markdown: {},
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    const renamed = await hierarchy.templates.rename(manifest.id, "Retro");
    expect(renamed).toMatchObject({
      id: manifest.id,
      name: "Retro",
      createdAt: manifest.createdAt,
    });
    expect((await hierarchy.templates.list()).map((entry) => entry.name)).toEqual(["Retro"]);

    await hierarchy.templates.delete(manifest.id);
    expect(await hierarchy.templates.list()).toEqual([]);
    await expect(hierarchy.templates.load(manifest.id)).rejects.toMatchObject({
      code: "not-found",
    });
    await session.close();
  });

  it("replaces a template in place, keeping its ID and creation time", async () => {
    const { session, hierarchy, sectionId, pageId, layers, canvas, markdown } = await setup();
    const original = await hierarchy.templates.save({
      name: "Board",
      scope: "selection",
      layers,
      canvas,
      markdown,
      source: { sectionId, pageId },
    });
    const replaced = await hierarchy.templates.save({
      name: "Board v2",
      scope: "selection",
      canvas: [canvas[0]!],
      markdown: { [NOTE_ID]: "Replaced" },
      replaceId: original.id,
    });
    expect(replaced).toMatchObject({ id: original.id, createdAt: original.createdAt });
    const loaded = await hierarchy.templates.load(original.id);
    expect(loaded.canvas).toHaveLength(1);
    expect(loaded.markdown).toEqual({ [NOTE_ID]: "Replaced" });
    expect(await hierarchy.templates.list()).toHaveLength(1);
    await expect(
      hierarchy.templates.save({
        name: "Missing source",
        scope: "selection",
        canvas,
        markdown,
        layers,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await session.close();
  });

  it("creates a page from a template at its original coordinates with values substituted", async () => {
    const { session, hierarchy, sectionId, pageId, asset, layers, canvas, markdown } =
      await setup();
    const template = await hierarchy.templates.save({
      name: "Meeting",
      scope: "page",
      layers,
      canvas,
      markdown,
      source: { sectionId, pageId },
    });
    const created = await hierarchy.createPage(sectionId, "", 0, {
      templateId: template.id,
      date: "2026-12-14",
    });
    const page = await session.loadPage(sectionId, created.createdId);
    expect(page.manifest.title).toBe("Meeting");
    expect(page.canvas).toEqual(canvas);
    expect(page.layers).toEqual(layers);
    expect(page.markdown[NOTE_ID]).toBe("# Meeting\n\nDate: 2026-12-14");
    expect(await session.loadImageAsset(sectionId, created.createdId, asset)).toEqual(IMAGE_BYTES);
    await expect(
      hierarchy.createPage(sectionId, "Gone", 0, {
        templateId: "823e4567-e89b-42d3-a456-426614174007",
        date: "2026-12-14",
      }),
    ).rejects.toMatchObject({ code: "not-found" });
    await session.close();
  });

  it("offers valid read-only starters and creates pages from them", async () => {
    const { session, hierarchy, sectionId } = await setup();
    const catalog = await hierarchy.templates.catalog();
    expect(catalog.map((template) => [template.name, template.builtIn])).toEqual([
      ["Kanban board", true],
      ["Meeting notes", true],
      ["Cornell notes", true],
    ]);
    for (const starter of STARTER_TEMPLATES) {
      expect(validatePageContent(starter).success, starter.manifest.name).toBe(true);
    }
    const kanban = STARTER_TEMPLATES[0]!;
    for (const attempt of [
      hierarchy.templates.rename(kanban.manifest.id, "Mine"),
      hierarchy.templates.delete(kanban.manifest.id),
      hierarchy.templates.save({
        name: "Kanban board",
        scope: "page",
        canvas: [],
        markdown: {},
        replaceId: kanban.manifest.id,
      }),
    ]) {
      await expect(attempt).rejects.toMatchObject({ code: "conflict" });
    }
    // A project template may reuse a starter's name.
    await hierarchy.templates.save({
      name: "Kanban board",
      scope: "page",
      canvas: [],
      markdown: {},
    });
    expect((await hierarchy.templates.catalog()).length).toBe(4);

    const created = await hierarchy.createPage(sectionId, "Launch", 0, {
      templateId: kanban.manifest.id,
      date: "2026-12-14",
    });
    const page = await session.loadPage(sectionId, created.createdId);
    expect(page.canvas).toEqual(kanban.canvas);
    expect(Object.values(page.markdown)).toEqual(["# Launch\n\nStarted 2026-12-14\n"]);
    await session.close();
  });
});
