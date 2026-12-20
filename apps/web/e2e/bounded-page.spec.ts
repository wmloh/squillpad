import { randomUUID } from "node:crypto";

import {
  canonicalPage,
  chooseRectangle,
  drag,
  expect,
  expectSaved,
  gotoStarterPage,
  openNavigation,
  pageApiPath,
  pageElements,
  pasteImage,
  settleFrames,
  test,
  type Locator,
  type Page,
} from "./support";

const boundary = (page: Page) => page.locator(".canvas-page-boundary");
const boundedCanvas = (page: Page) => page.getByLabel("Bounded page canvas", { exact: true });
const picker = (page: Page) => page.getByRole("dialog", { name: "New bounded page" });

async function createBoundedPage(
  page: Page,
  trigger: Locator,
  preset: string,
  flow?: "Infinite scroll" | "Discrete pages",
) {
  await trigger.click();
  await picker(page).getByRole("combobox", { name: "Page size" }).click();
  await picker(page)
    .getByRole("option", { name: new RegExp(`^${preset} `, "u") })
    .click();
  if (flow !== undefined) {
    await picker(page).getByRole("checkbox", { name: "Unbounded vertically" }).check();
    await picker(page).getByRole("radio", { name: flow }).click();
  }
  await picker(page).getByRole("button", { name: "Create page" }).click();
  await expect(boundedCanvas(page)).toBeVisible();
  await expect(boundary(page)).toBeVisible();
  await settleFrames(page);
}

test("opens the sized-page picker and clamps a dragged object at FHD", async ({ page }) => {
  await gotoStarterPage(page);
  await openNavigation(page);
  const trigger = page.getByRole("button", { name: "New bounded page", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(picker(page)).toHaveAttribute("data-confirmation-phase", "open");
  await expect(picker(page).getByRole("button", { name: "Create page" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(picker(page)).toHaveAttribute("data-confirmation-phase", "open");
  await page.mouse.click(10, 10);
  await expect(picker(page)).toHaveCount(0);
  await createBoundedPage(page, trigger, "A4 portrait");
  await expect(page.getByRole("textbox", { name: "Page title" })).toBeFocused();

  const rect = (await boundary(page).boundingBox())!;
  await chooseRectangle(page);
  await drag(page, rect.x + rect.width - 145, rect.y + 140, 80, 65);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const shape = pageElements(page).first();
  const start = (await shape.boundingBox())!;
  await drag(page, start.x + 1, start.y + start.height / 4, 165, 0);
  await expect
    .poll(async () => {
      const result = (await shape.boundingBox())!;
      return Math.abs(rect.x + rect.width - result.x - result.width);
    })
    .toBeLessThan(1);
  await expectSaved(page, ({ canvas }) =>
    canvas.some(
      (record) =>
        record.kind === "shape" &&
        record.geometry.kind === "rectangle" &&
        Math.abs(record.position[0] + record.geometry.width - 794) < 0.01,
    ),
  );

  const saved = await canonicalPage(page);
  await page.reload();
  await expect(boundedCanvas(page)).toBeVisible();
  await expect(pageElements(page)).toHaveCount(1);
  expect(await canonicalPage(page)).toEqual(saved);
  const response = await page.request.get(pageApiPath(page));
  expect((await response.json()).manifest.canvasSize).toEqual({ width: 794, height: 1123 });
});

test("creates an infinite scroll page that grows below its preset height at FHD", async ({
  page,
}) => {
  await gotoStarterPage(page);
  await openNavigation(page);
  const trigger = page.getByRole("button", { name: "New bounded page", exact: true });
  await trigger.click();
  const unbounded = picker(page).getByRole("checkbox", { name: "Unbounded vertically" });
  const scroll = picker(page).getByRole("radio", { name: "Infinite scroll" });
  const pages = picker(page).getByRole("radio", { name: "Discrete pages" });
  await expect(unbounded).not.toBeChecked();
  await expect(scroll).toBeDisabled();
  await expect(pages).toBeDisabled();
  await expect(picker(page)).toHaveAttribute("data-confirmation-phase", "open");
  const closedHeight = (await picker(page).boundingBox())!.height;
  await unbounded.check();
  await expect(scroll).toBeEnabled();
  await pages.click();
  await expect(pages).toHaveAttribute("aria-checked", "true");
  await unbounded.uncheck();
  await expect(pages).toBeDisabled();
  expect((await picker(page).boundingBox())!.height).toBe(closedHeight);
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await createBoundedPage(page, trigger, "A4 portrait", "Infinite scroll");
  const response = await page.request.get(pageApiPath(page));
  const { manifest } = await response.json();
  expect(manifest.canvasSize).toEqual({ width: 794, height: 1123 });
  expect(manifest.canvasFlow).toBe("scroll");

  const rect = (await boundary(page).boundingBox())!;
  await chooseRectangle(page);
  await drag(page, rect.x + 40, rect.y + 40, 80, 65);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const shape = pageElements(page).first();
  let start = (await shape.boundingBox())!;
  await drag(page, start.x + 1, start.y + start.height / 4, -60, -60);
  await expectSaved(page, ({ canvas }) =>
    canvas.some(
      (record) => record.kind === "shape" && record.position[0] === 0 && record.position[1] === 0,
    ),
  );
  start = (await shape.boundingBox())!;
  const below = rect.y + rect.height + 24 - start.y;
  await drag(page, start.x + 1, start.y + start.height / 4, 0, below);
  await expectSaved(page, ({ canvas }) =>
    canvas.some((record) => record.kind === "shape" && record.position[1] > 1123),
  );
  await expect
    .poll(async () => (await boundary(page).boundingBox())!.height)
    .toBeGreaterThan(rect.height);
});

test.describe("QHD", () => {
  test.use({ viewport: { width: 2560, height: 1440 } });

  test("fits a pasted image and rejects oversized placement and host writes", async ({ page }) => {
    await page.goto("/");
    const trigger = page
      .locator(".notebook-home")
      .getByRole("button", { name: "New bounded page" });
    await createBoundedPage(page, trigger, "Letter landscape");
    const rect = (await boundary(page).boundingBox())!;
    await boundedCanvas(page).focus();
    await page.mouse.move(rect.x + rect.width - 5, rect.y + rect.height - 5);
    await pasteImage(page, { width: 120, height: 80 });
    await expectSaved(page, ({ canvas }) =>
      canvas.some(
        (record) =>
          record.kind === "image" &&
          record.position[0] + record.width === 1056 &&
          record.position[1] + record.height === 816,
      ),
    );
    const saved = await canonicalPage(page);
    await pasteImage(page, { width: 1200, height: 80 });
    await expect(page.getByText("The new objects are too large for this page.")).toBeVisible();
    await expect(pageElements(page)).toHaveCount(1);

    const outside = { ...saved.canvas[0], id: randomUUID(), position: [-10, 0] };
    const response = await page.request.put(pageApiPath(page), {
      data: { canvas: [outside], markdown: {} },
    });
    expect(response.status()).toBe(400);
    expect(await canonicalPage(page)).toEqual(saved);
  });
  test("pastes past the preset height and limits scroll camera travel to the page length", async ({
    page,
  }) => {
    await page.goto("/");
    const trigger = page
      .locator(".notebook-home")
      .getByRole("button", { name: "New bounded page" });
    await createBoundedPage(page, trigger, "Letter landscape", "Infinite scroll");
    const canvas = boundedCanvas(page);
    const view = (await canvas.boundingBox())!;
    const rect = (await boundary(page).boundingBox())!;
    await canvas.focus();
    await page.mouse.move(rect.x + rect.width - 5, rect.y + 20);
    await pasteImage(page, { width: 120, height: 1000 });
    await expectSaved(page, ({ canvas: records }) =>
      records.some(
        (record) =>
          record.kind === "image" && record.height === 1000 && record.position[0] + 120 === 1056,
      ),
    );
    const image = pageElements(page).first();

    await page.keyboard.down("Space");
    await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
    await page.mouse.wheel(0, 20_000);
    await expect
      .poll(async () => {
        const frame = (await boundary(page).boundingBox())!;
        return frame.y + frame.height - (view.y + view.height);
      })
      .toBeCloseTo(-48, 0);
    // The page continues about one viewport below its lowest content.
    const frame = (await boundary(page).boundingBox())!;
    const imageBox = (await image.boundingBox())!;
    expect(
      Math.abs(frame.y + frame.height - (imageBox.y + imageBox.height) - view.height),
    ).toBeLessThan(2);
    await page.mouse.wheel(0, -20_000);
    await expect
      .poll(async () => (await boundary(page).boundingBox())!.y - view.y)
      .toBeCloseTo(48, 0);
    await page.keyboard.up("Space");
  });
});

test.describe("UWQHD", () => {
  test.use({ viewport: { width: 3440, height: 1440 }, reducedMotion: "reduce" });

  test("limits camera travel in dark mode and retains infinite navigation on ordinary pages", async ({
    page,
  }) => {
    await gotoStarterPage(page);
    const original = page.url();
    await openNavigation(page);
    await page.getByRole("button", { name: "Switch to dark mode" }).click();
    await createBoundedPage(
      page,
      page.getByRole("button", { name: "New bounded page", exact: true }),
      "Widescreen",
    );
    const canvas = boundedCanvas(page);
    await canvas.focus();
    const rect = (await canvas.boundingBox())!;
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.wheel(0, -1800);
    await expect
      .poll(async () => (await boundary(page).boundingBox())!.width)
      .toBeGreaterThan(rect.width);
    await page.keyboard.down("Space");
    await page.mouse.wheel(-20_000, -20_000);
    await expect
      .poll(async () => (await boundary(page).boundingBox())!.x - rect.x)
      .toBeCloseTo(48, 0);
    await page.mouse.wheel(20_000, 20_000);
    await expect
      .poll(async () => {
        const frame = (await boundary(page).boundingBox())!;
        return frame.x + frame.width - (rect.x + rect.width);
      })
      .toBeCloseTo(-48, 0);
    await page.keyboard.up("Space");
    expect(await canvas.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
      await boundary(page).evaluate((element) => getComputedStyle(element).backgroundColor),
    );

    await page.goto(original);
    await expect(page.getByLabel("Infinite page canvas", { exact: true })).toBeVisible();
    await expect(boundary(page)).toHaveCount(0);
  });
});
