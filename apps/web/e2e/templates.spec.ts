import type { CanvasLayer, CanvasRecord, TemplateSummary } from "@squillpad/core-model";
import { randomUUID } from "node:crypto";

import {
  HOST,
  canonicalPage,
  canvasOf,
  chooseMoreTool,
  expect,
  expectSaved,
  openNavigation,
  openNewPage,
  openToolbarMenu,
  pageApiPath,
  pageElements,
  test,
  type Page,
} from "./support";

const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The project's own templates, leaving out the built-in starters. */
async function templates(page: Page): Promise<readonly TemplateSummary[]> {
  const response = await page.request.get(`${HOST}/api/templates`);
  expect(response).toBeOK();
  const listed = ((await response.json()) as { templates: TemplateSummary[] }).templates;
  return listed.filter((template) => template.builtIn !== true);
}

function templateDialog(page: Page) {
  return page.locator("dialog.template-dialog");
}

test("saves a selection as a template, inserts it as one undo step and manages the library at QHD", async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const box = (await canvas.boundingBox())!;
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(box.x + 200, box.y + 160);
  await page.keyboard.insertText("# {{title}}\n\nOn {{date}}");
  await page.getByRole("button", { name: "Close Markdown editor", exact: true }).click();
  await chooseMoreTool(page, "Board");
  await expect(pageElements(page)).toHaveCount(2);

  // Save both objects from the Edit menu as a shared template.
  await canvas.click({ position: { x: 20, y: box.height - 20 } });
  await page.keyboard.press("Control+a");
  const edit = await openToolbarMenu(page, "Edit");
  await edit.getByRole("button", { name: "Save as template…", exact: true }).click();
  const dialog = templateDialog(page);
  await expect(dialog).toHaveAttribute("data-confirmation-phase", "open");
  await expect(dialog.getByRole("heading")).toHaveText("Save selection as template");
  await expect(dialog.getByRole("button", { name: "Save template" })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Name" }).fill("Standup");
  await dialog.getByRole("button", { name: "Save template" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await templates(page)).map((template) => template.name)).toEqual(["Standup"]);
  const before = await canonicalPage(page);

  // Insert from the More tools menu: new IDs, placeholders filled, one undo step.
  await page.keyboard.press("Escape");
  await chooseMoreTool(page, "Template…");
  await expect(dialog).toHaveAttribute("data-confirmation-phase", "open");
  await expect(dialog.getByRole("button", { name: /Standup/u })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(dialog.locator(".template-dialog__preview img")).toBeVisible();
  await dialog.screenshot({ path: "test-results/template-picker.png" });
  await dialog.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(pageElements(page)).toHaveCount(4);
  await expect(page.locator(".canvas-element.kind-board")).toHaveCount(2);
  const title = await page.getByRole("textbox", { name: "Page title" }).inputValue();
  await expectSaved(page, (canonical) => {
    const added = canonical.canvas.filter(
      (record) => !before.canvas.some((original) => original.id === record.id),
    );
    const note = added.find((record) => record.kind === "markdown");
    return (
      added.length === 2 &&
      note !== undefined &&
      canonical.markdown[note.id] === `# ${title}\n\nOn ${today()}`
    );
  });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(pageElements(page)).toHaveCount(2);
  await expectSaved(page, (canonical) => canonical.canvas.length === 2);

  // Rename and delete from the picker; the read-only starters remain.
  await chooseMoreTool(page, "Template…");
  await dialog.getByRole("button", { name: "Rename", exact: true }).click();
  await dialog.getByRole("textbox", { name: "Template name" }).fill("Daily");
  await dialog.getByRole("button", { name: "Save name" }).click();
  await expect(dialog.locator(".template-dialog__title")).toHaveText([
    "Daily",
    "Kanban board",
    "Meeting notes",
    "Cornell notes",
  ]);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog.getByText("Delete “Daily” for everyone?")).toBeVisible();
  await dialog
    .locator(".template-dialog__confirm-delete")
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(dialog.locator(".template-dialog__title")).toHaveText([
    "Kanban board",
    "Meeting notes",
    "Cornell notes",
  ]);
  expect(await templates(page)).toEqual([]);

  // A starter cannot be renamed or deleted, and inserts like any template.
  const cornell = dialog.getByRole("button", { name: /Cornell notes/u });
  await expect(cornell).toContainText("Starter");
  await cornell.click();
  await expect(dialog.locator(".template-dialog__starter-note")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Rename", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await expect(dialog.locator(".template-dialog__preview img")).toBeVisible();
  await dialog.screenshot({ path: "test-results/template-starter.png" });
  await dialog.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(pageElements(page)).toHaveCount(9);
  await expectSaved(page, (canonical) =>
    Object.values(canonical.markdown).includes(`# ${title}\n\n${today()}\n`),
  );
  await page.screenshot({ path: "test-results/template-starter-inserted.png" });
  expect(errors).toEqual([]);
});

test("saves a page as a template and creates and fills pages from it with layers and images at FHD", async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await openNewPage(page);
  const upload = await page.request.put(`${HOST}${pageApiPath(page)}/assets`, {
    data: PNG_BYTES,
    headers: { "content-type": "image/png" },
  });
  expect(upload.status()).toBe(201);
  const { asset } = (await upload.json()) as { asset: string };
  const noteId = randomUUID();
  const layerId = randomUUID();
  const layers: CanvasLayer[] = [
    { id: "default", name: "Default", visible: true, locked: false, order: 0 },
    { id: layerId, name: "Ink", visible: true, locked: false, order: 1 },
  ];
  const canvas: CanvasRecord[] = [
    {
      id: noteId,
      kind: "markdown",
      position: [120, 80],
      z: 0,
      width: 320,
      height: 120,
      source: `markdown/${noteId}.md`,
    },
    {
      id: randomUUID(),
      kind: "image",
      position: [480, 80],
      z: 1,
      width: 64,
      height: 64,
      asset,
      layerId,
    },
  ];
  const put = await page.request.put(`${HOST}${pageApiPath(page)}`, {
    data: { layers, canvas, markdown: { [noteId]: "## {{title}}" } },
  });
  expect(put).toBeOK();
  await page.reload();
  await expect(pageElements(page)).toHaveCount(2);

  // The Page menu offers the whole page, named after it by default.
  await page.locator(`summary[aria-label="Page actions"]`).click();
  await page.getByRole("button", { name: "Save page as template…" }).click();
  const dialog = templateDialog(page);
  await expect(dialog.getByRole("heading")).toHaveText("Save page as template");
  const pageTitle = await page.getByRole("textbox", { name: "Page title" }).inputValue();
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(pageTitle);
  // Starters are never offered for replacement.
  await expect(dialog.getByRole("combobox", { name: "Save as" }).locator("option")).toHaveText([
    "New template",
  ]);
  await dialog.getByRole("textbox", { name: "Name" }).fill("Meeting");
  await dialog.screenshot({ path: "test-results/template-save.png" });
  await dialog.getByRole("button", { name: "Save template" }).click();
  await expect(dialog).toHaveCount(0);

  // The sidebar creates a page from it at the original coordinates, named after the template.
  await openNavigation(page);
  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await expect(page.locator(".notebook-app")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "New page from template", exact: true }).click();
  await expect(dialog).toHaveAttribute("data-confirmation-phase", "open");
  await expect(dialog.locator(".template-dialog__preview img")).toBeVisible();
  await page.screenshot({ path: "test-results/template-new-page-dark.png" });
  await dialog.getByRole("button", { name: "Create page", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Meeting");
  await expect(pageElements(page)).toHaveCount(2);
  const created = await canonicalPage(page);
  expect(created.canvas.map((record) => record.position)).toEqual([
    [120, 80],
    [480, 80],
  ]);
  expect(created.markdown[noteId]).toBe("## Meeting");
  expect((created as { layers?: CanvasLayer[] }).layers?.map((layer) => layer.name)).toEqual([
    "Default",
    "Ink",
  ]);
  expect(await page.request.get(`${HOST}${pageApiPath(page)}/${asset}`)).toBeOK();

  // The /template command places it below the edited block; the Ink layer is reused, not added.
  const box = (await canvasOf(page).boundingBox())!;
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(box.x + 120, box.y + box.height - 260);
  await page.keyboard.type("/templ");
  const list = page.locator(".markdown-editor-popover .cm-tooltip-autocomplete");
  await expect(list.locator("li[aria-selected]")).toContainText("Template");
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveAttribute("data-confirmation-phase", "open");
  // The command removed its own text and closed the editor, discarding the emptied text box.
  await expect(page.locator(".markdown-editor-popover")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(pageElements(page)).toHaveCount(4);
  await expect(page.locator(".canvas-element.is-selected")).toHaveCount(2);
  await expectSaved(page, (canonical) => {
    const page = canonical as typeof canonical & { layers?: CanvasLayer[] };
    const images = canonical.canvas.filter((record) => record.kind === "image");
    return (
      images.length === 2 &&
      images.every((record) => record.layerId === layerId) &&
      page.layers?.length === 2 &&
      Object.values(canonical.markdown).filter((source) => source === "## Meeting").length === 2
    );
  });

  // Home creates one too.
  await page.locator(".navigation-home__button").click();
  const pages = page.locator(".page-list > li");
  const count = await pages.count();
  await page.getByRole("button", { name: /From template/u }).click();
  await dialog.getByRole("button", { name: "Create page", exact: true }).click();
  await expect(pages).toHaveCount(count + 1);
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Meeting");
  expect(errors).toEqual([]);
});
