import {
  canvasOf,
  drag,
  expect,
  expectSaved,
  openNavigation,
  openNewPage,
  settleFrames,
  test,
  type Locator,
  type Page,
} from "./support";

const menuItem = (page: Page, name: string) =>
  page.getByRole("menu", { name: "Add to canvas" }).getByRole("menuitem", { name, exact: true });
const sourceTags = (page: Page) => page.locator(".page-workspace .canvas-source-tag");
const references = (page: Page) => page.locator(".page-workspace .canvas-tag-reference");
const backPill = (page: Page) => page.getByRole("button", { name: /^Back to / });

/** Right-clicks a canvas point, adds a source tag, and sets the page ID first when asked. */
async function addSourceTag(
  page: Page,
  canvas: Locator,
  point: { x: number; y: number },
  header: string,
  pageKey?: string,
  color?: string,
) {
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.click(bounds.x + point.x, bounds.y + point.y, { button: "right" });
  await menuItem(page, "Source tag…").click();
  if (pageKey !== undefined) {
    const keyDialog = page.getByRole("dialog", { name: "Set page ID" });
    await expect(keyDialog).toHaveAttribute("data-confirmation-phase", "open");
    await expect(keyDialog.getByText(/Source tags need a page ID/u)).toBeVisible();
    await keyDialog.getByRole("textbox", { name: "Page ID" }).fill(pageKey);
    await keyDialog.getByRole("button", { name: "Save" }).click();
  }
  const dialog = page.getByRole("dialog", { name: "Add source tag" });
  await expect(dialog).toHaveAttribute("data-confirmation-phase", "open");
  await expect(dialog.getByRole("textbox", { name: "Header (optional)" })).toBeFocused();
  await page.keyboard.type(header);
  if (color !== undefined) await dialog.getByRole("button", { name: color, exact: true }).click();
  await dialog.getByRole("button", { name: "Add" }).click();
  await expect(dialog).toHaveCount(0);
}

/** Right-clicks a canvas point and adds a reference, choosing suggestions for each typed part. */
async function addReference(
  page: Page,
  canvas: Locator,
  point: { x: number; y: number },
  steps: readonly { readonly type: string; readonly choose: string }[],
) {
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.click(bounds.x + point.x, bounds.y + point.y, { button: "right" });
  await menuItem(page, "Reference tag…").click();
  const dialog = page.getByRole("dialog", { name: "Add reference tag" });
  await expect(dialog).toHaveAttribute("data-confirmation-phase", "open");
  const target = dialog.getByRole("combobox", { name: "Target" });
  await expect(target).toBeFocused();
  for (const step of steps) {
    await page.keyboard.type(step.type);
    await dialog.getByRole("option", { name: new RegExp(`^${step.choose}`, "u") }).click();
  }
  await expect(dialog.getByText(/^Jumps to /u)).toBeVisible();
  await dialog.getByRole("button", { name: "Add" }).click();
  await expect(dialog).toHaveCount(0);
}

/** How far an element's centre is from the canvas centre, in screen pixels. */
async function offCentre(canvas: Locator, element: Locator) {
  const view = (await canvas.boundingBox())!;
  const box = (await element.boundingBox())!;
  return Math.hypot(
    box.x + box.width / 2 - (view.x + view.width / 2),
    box.y + box.height / 2 - (view.y + view.height / 2),
  );
}

test("creates tags and travels to a source tag and back on the same page at FHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;

  await addSourceTag(
    page,
    canvas,
    { x: bounds.width - 260, y: bounds.height - 120 },
    "Introduction",
    "guide",
    "Teal",
  );
  await expect(sourceTags(page)).toHaveCount(1);
  await expect(sourceTags(page)).toContainText("Introduction");
  await expect(sourceTags(page)).toHaveText("Introduction");
  await expect(sourceTags(page)).toHaveAttribute("title", /#introduction/u);
  await expect(sourceTags(page)).toHaveAttribute("data-tag-color", "teal");
  await expect(page.locator(".page-heading__page-key")).toHaveText("#guide");

  await addReference(page, canvas, { x: 80, y: 80 }, [{ type: "intro", choose: "introduction" }]);
  const pill = references(page);
  await expect(pill).toHaveAttribute("data-tag-status", "resolved");
  await expect(pill).toHaveAttribute("data-tag-color", "teal");
  await expect(pill.locator(".canvas-tag-reference__label")).toHaveText("Introduction");
  const before = (await pill.boundingBox())!;

  // Clicking the pill body selects it; only the go button travels.
  await pill.locator(".canvas-tag-reference__label").click();
  await expect(backPill(page)).toHaveCount(0);
  await pill.getByRole("button", { name: "Go to Introduction" }).click();
  await expect.poll(() => offCentre(canvas, sourceTags(page))).toBeLessThan(3);
  await expect(sourceTags(page)).toHaveClass(/is-arriving/u);
  await page.screenshot({ path: test.info().outputPath("canvas-tags-arrival-light.png") });

  await expect(backPill(page)).toBeVisible();
  await backPill(page).click();
  await expect
    .poll(async () => {
      const box = (await pill.boundingBox())!;
      return Math.hypot(box.x - before.x, box.y - before.y);
    })
    .toBeLessThan(2);
  await expect(backPill(page)).toHaveCount(0);

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await settleFrames(page);
  await page.screenshot({ path: test.info().outputPath("canvas-tags-dark.png") });
});

test("jumps across pages, returns with Alt+Left and confirms deleting a referenced tag at UWQHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  let canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;
  await addSourceTag(
    page,
    canvas,
    { x: bounds.width - 400, y: bounds.height - 200 },
    "Results",
    "report",
  );
  await expect(sourceTags(page)).toHaveCount(1);
  const sourcePage = page.locator(".page-list > li.is-active");

  canvas = await openNewPage(page);
  await addReference(page, canvas, { x: 120, y: 120 }, [
    { type: "rep", choose: "report/" },
    { type: "res", choose: "report/results" },
  ]);
  const before = (await references(page).boundingBox())!;
  await references(page).getByRole("button", { name: "Go to Results" }).click();

  // The source page opens already centred on the tag, then pulses it.
  await expect(sourceTags(page)).toHaveCount(1);
  await expect.poll(() => offCentre(canvasOf(page), sourceTags(page))).toBeLessThan(3);
  await expect(sourceTags(page)).toHaveClass(/is-arriving/u);
  await openNavigation(page);
  await expect(sourcePage).toHaveClass(/is-active/u);

  // Alt+Left returns to the reference's page and camera.
  await canvasOf(page).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(references(page)).toHaveCount(1);
  await expect
    .poll(async () => {
      const box = (await references(page).boundingBox())!;
      return Math.hypot(box.x - before.x, box.y - before.y);
    })
    .toBeLessThan(2);

  // Back on the source page, deleting the tag asks first because a reference remains.
  await references(page).getByRole("button", { name: "Go to Results" }).click();
  await expect(sourceTags(page)).toHaveCount(1);
  // The tag lists its references once the host has counted them.
  await expect(sourceTags(page)).toHaveAttribute("title", /· 1 reference$/u);
  await sourceTags(page).click();
  await page.keyboard.press("Delete");
  const confirm = page.getByRole("alertdialog", { name: "Delete source tag?" });
  await expect(confirm).toContainText("1 reference points here");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(sourceTags(page)).toHaveCount(1);
  await sourceTags(page).click();
  await page.keyboard.press("Delete");
  await page
    .getByRole("alertdialog", { name: "Delete source tag?" })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(sourceTags(page)).toHaveCount(0);

  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(references(page)).toHaveAttribute("data-tag-status", "missing-tag");
  await expect(references(page)).toHaveClass(/is-broken/u);
  await expect(references(page).getByRole("button")).toBeDisabled();
});

test("keeps a tag jump within a bounded page at QHD", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  await openNavigation(page);
  await page.locator(".new-navigation-button[title='New bounded page']").click();
  const picker = page.getByRole("dialog", { name: "New bounded page" });
  await picker.getByRole("combobox", { name: "Page size" }).click();
  await picker.getByRole("option", { name: /^A4 portrait / }).click();
  await picker.getByRole("button", { name: "Create page" }).click();
  const canvas = page.getByLabel("Bounded page canvas", { exact: true });
  const boundary = page.locator(".canvas-page-boundary");
  await expect(boundary).toBeVisible();
  await settleFrames(page);

  // A tag at the page's bottom edge and a reference near its top.
  const sheet = (await boundary.boundingBox())!;
  const view = (await canvas.boundingBox())!;
  await addSourceTag(
    page,
    canvas,
    { x: sheet.x - view.x + 40, y: sheet.y - view.y + sheet.height - 70 },
    "Appendix",
    "sheet",
  );
  await addReference(page, canvas, { x: sheet.x - view.x + 40, y: sheet.y - view.y + 40 }, [
    { type: "app", choose: "appendix" },
  ]);
  // Zoom in around the reference so the trip has to move the camera.
  await references(page).hover();
  await page.keyboard.down("Control");
  for (let step = 0; step < 6; step += 1) await page.mouse.wheel(0, -200);
  await page.keyboard.up("Control");
  await settleFrames(page);
  await references(page).getByRole("button", { name: "Go to Appendix" }).click();
  await expect(sourceTags(page)).toHaveClass(/is-arriving/u);

  // The tag ends in view, and the page edge never leaves more than the pan margin of empty space.
  const tag = (await sourceTags(page).boundingBox())!;
  const shown = (await canvas.boundingBox())!;
  expect(tag.y + tag.height).toBeLessThanOrEqual(shown.y + shown.height);
  expect(tag.y).toBeGreaterThanOrEqual(shown.y);
  const edge = (await boundary.boundingBox())!;
  expect(shown.y + shown.height - (edge.y + edge.height)).toBeLessThanOrEqual(48 + 2);
});

test("edits a source tag's ID, header, and color and keeps its references resolved at QHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;
  await addSourceTag(page, canvas, { x: bounds.width - 500, y: 300 }, "Introduction", "guide");
  await addReference(page, canvas, { x: 120, y: 120 }, [{ type: "intro", choose: "introduction" }]);
  const pill = references(page);
  await expect(pill).toHaveAttribute("data-tag-status", "resolved");

  await sourceTags(page).dblclick();
  const dialog = page.getByRole("dialog", { name: "Edit source tag" });
  await expect(dialog).toHaveAttribute("data-confirmation-phase", "open");
  await expect(dialog.getByRole("textbox", { name: "Header (optional)" })).toHaveValue(
    "Introduction",
  );
  const tagId = dialog.getByRole("textbox", { name: "Tag ID" });
  await expect(tagId).toHaveValue("introduction");
  await tagId.fill("overview");
  await expect(dialog.getByRole("button", { name: "Blue", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await dialog.getByRole("button", { name: "Purple", exact: true }).click();
  await expect(dialog.getByText("1 reference will be updated to the new ID.")).toBeVisible();
  await dialog.getByRole("textbox", { name: "Header (optional)" }).fill("Overview");
  await page.screenshot({ path: test.info().outputPath("canvas-tags-edit-light.png") });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);

  await expect(sourceTags(page)).toHaveAttribute("title", /#overview/u);
  await expect(sourceTags(page)).toHaveText("Overview");
  await expect(sourceTags(page)).toHaveAttribute("data-tag-color", "purple");
  await expect(pill).toHaveAttribute("data-tag-color", "purple");
  await expect(pill).toHaveAttribute("data-tag-target", "overview");
  await expect(pill).toHaveAttribute("data-tag-status", "resolved");
  await expect(pill.locator(".canvas-tag-reference__label")).toHaveText("Overview");

  // Header and color changes stay on the canvas and can be undone.
  await sourceTags(page).dblclick();
  await expect(dialog).toHaveAttribute("data-confirmation-phase", "open");
  await dialog.getByRole("textbox", { name: "Header (optional)" }).fill("");
  await dialog.getByRole("button", { name: "Orange", exact: true }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(sourceTags(page)).toHaveText("");
  await expect(sourceTags(page)).toHaveAttribute("title", /#overview/u);
  await expect(sourceTags(page)).toHaveAttribute("data-tag-color", "orange");
  await expect(pill).toHaveAttribute("data-tag-color", "orange");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(sourceTags(page)).toContainText("Overview");
  await expect(sourceTags(page)).toHaveAttribute("data-tag-color", "purple");
  await expect(pill).toHaveAttribute("data-tag-color", "purple");
  await expect(sourceTags(page)).toHaveAttribute("title", /#overview/u);

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await sourceTags(page).dblclick();
  await expect(dialog).toHaveAttribute("data-confirmation-phase", "open");
  await settleFrames(page);
  await page.screenshot({ path: test.info().outputPath("canvas-tags-edit-dark.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expectSaved(page);
  await page.reload();
  await expect(sourceTags(page)).toHaveAttribute("data-tag-color", "purple");
  await expect(pill).toHaveAttribute("data-tag-color", "purple");
});

test("resizes only source tag widths and matches Markdown headings at QHD", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;
  await addSourceTag(page, canvas, { x: 700, y: 300 }, "Tag header", "guide");
  await addReference(page, canvas, { x: 80, y: 80 }, [{ type: "tag", choose: "tag-header" }]);

  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 100, bounds.y + 300);
  await page.keyboard.insertText("## Tag header");
  await page.getByRole("button", { name: "Close Markdown editor", exact: true }).click();
  await page.getByRole("button", { name: "Select", exact: true }).click();

  const source = sourceTags(page);
  const header = source.locator(".canvas-source-tag__header");
  const heading = canvas.locator(".markdown-content h2");
  await expect(heading).toHaveText("Tag header");
  await expect(header).toHaveCSS("font-size", "24px");
  await expect(heading).toHaveCSS("font-size", "24px");

  await source.click();
  const element = canvas.locator(".kind-source-tag");
  const handles = element.locator(".canvas-resize-handle");
  await expect(handles).toHaveCount(2);
  const before = (await source.boundingBox())!;
  const east = (await element.locator(".canvas-resize-handle.is-e").boundingBox())!;
  await drag(page, east.x + east.width / 2, east.y + east.height / 2, 150, 40);
  const expanded = (await source.boundingBox())!;
  expect(expanded.width).toBeCloseTo(before.width + 150, 0);
  expect(expanded.x).toBeCloseTo(before.x, 0);
  expect(expanded.y).toBeCloseTo(before.y, 0);
  expect(expanded.height).toBeCloseTo(before.height, 0);

  const west = (await element.locator(".canvas-resize-handle.is-w").boundingBox())!;
  await drag(page, west.x + west.width / 2, west.y + west.height / 2, -80, 30);
  const widened = (await source.boundingBox())!;
  expect(widened.width).toBeCloseTo(expanded.width + 80, 0);
  expect(widened.x + widened.width).toBeCloseTo(expanded.x + expanded.width, 0);
  expect(widened.y).toBeCloseTo(expanded.y, 0);
  expect(widened.height).toBeCloseTo(expanded.height, 0);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  expect((await source.boundingBox())!.width).toBeCloseTo(expanded.width, 0);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  expect((await source.boundingBox())!.width).toBeCloseTo(widened.width, 0);
  await references(page).locator(".canvas-tag-reference__label").click();
  await expect(canvas.locator(".kind-tag-reference .canvas-resize-handle")).toHaveCount(0);

  await page.locator(".section-settings > summary").click();
  const fontSize = page.getByLabel("Rendered Markdown font size");
  await fontSize.fill("24");
  await expect(header).toHaveCSS("font-size", "36px");
  await expect(heading).toHaveCSS("font-size", "36px");
  await fontSize.fill("32");
  await expect(header).toHaveCSS("font-size", "48px");
  await expect(heading).toHaveCSS("font-size", "48px");
  await page.keyboard.press("Escape");
  await expectSaved(page, ({ canvas: records }) =>
    records.some(
      (record) => record.kind === "source-tag" && Math.abs((record.width ?? 0) - widened.width) < 1,
    ),
  );
  await page.screenshot({ path: test.info().outputPath("source-tag-resize-large-font.png") });
  await page.reload();
  await expect(source).toBeVisible();
  await expect(header).toHaveCSS("font-size", "48px");
  await expect(element).toHaveCSS("width", `${widened.width}px`);
});
