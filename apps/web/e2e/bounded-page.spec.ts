import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import type { WebSocketRoute } from "@playwright/test";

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
const pageControls = (page: Page) => page.locator(".canvas-page-control");
const addAtEnd = (page: Page) =>
  page.getByRole("button", { name: "Hold to add a page at the end", exact: true });

/** Pans the bounded canvas until a page control sits in the middle third of the viewport. */
async function reveal(page: Page, control: Locator) {
  const view = (await boundedCanvas(page).boundingBox())!;
  const box = (await control.boundingBox())!;
  const offset = box.y + box.height / 2 - (view.y + view.height / 2);
  if (Math.abs(offset) < view.height / 3) return;
  await page.mouse.move(view.x + 40, view.y + view.height / 2);
  await page.keyboard.down("Space");
  await page.mouse.wheel(0, offset);
  await page.keyboard.up("Space");
  await settleFrames(page);
}

/** Presses a hold-to-confirm control with the mouse for `ms` milliseconds. */
async function hold(page: Page, control: Locator, ms = 1150) {
  await reveal(page, control);
  const box = (await control.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

/** Replaces the selected page's stored content through the host, as an external edit. */
async function storeContent(page: Page, canvas: readonly unknown[], pageSlots: readonly string[]) {
  const response = await page.request.put(pageApiPath(page), {
    data: { canvas, markdown: {}, pageSlots },
  });
  expect(response).toBeOK();
}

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

test("adds, removes and undoes discrete pages with hold controls at FHD", async ({ page }) => {
  await gotoStarterPage(page);
  await openNavigation(page);
  const trigger = page.getByRole("button", { name: "New bounded page", exact: true });
  await createBoundedPage(page, trigger, "A4 portrait", "Discrete pages");
  const { manifest } = await (await page.request.get(pageApiPath(page))).json();
  expect(manifest.canvasFlow).toBe("pages");
  await expect(boundary(page)).toHaveCount(1);
  await expect(page.locator(".canvas-page-remove")).toHaveCount(0);

  // An early release rewinds the ring without adding a page.
  await hold(page, addAtEnd(page), 300);
  await expect(addAtEnd(page)).toHaveAttribute("data-hold-progress", "0");
  await expect(boundary(page)).toHaveCount(1);
  await hold(page, addAtEnd(page));
  await expect(boundary(page)).toHaveCount(2);
  await expectSaved(page, ({ pageSlots }) => pageSlots?.length === 2);

  const rect = (await boundary(page).first().boundingBox())!;
  await chooseRectangle(page);
  await drag(page, rect.x + 60, rect.y + 60, 80, 60);
  await expectSaved(page, ({ canvas }) => canvas.length === 1);
  const stride = 1123 + 48;
  const drawn = await canonicalPage(page);
  const shape = drawn.canvas[0]!;
  const top = Math.round(shape.position[1]) + stride;
  const near = (y: number | undefined, expected: number) =>
    y !== undefined && Math.abs(y - expected) < 0.01;
  await storeContent(page, [{ ...shape, position: [shape.position[0], top] }], drawn.pageSlots!);
  await expectSaved(page, ({ canvas }) => near(canvas[0]?.position[1], top));

  await hold(
    page,
    page.getByRole("button", { name: "Hold to add a page between pages 1 and 2", exact: true }),
  );
  await expect(boundary(page)).toHaveCount(3);
  await expectSaved(
    page,
    ({ canvas, pageSlots }) =>
      pageSlots?.length === 3 &&
      pageSlots.includes(drawn.pageSlots![1]!) &&
      near(canvas[0]?.position[1], top + stride),
  );
  await expect(page.locator(".canvas-page-remove")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "Hold to remove empty page 3", exact: true }),
  ).toHaveCount(0);

  await boundedCanvas(page).focus();
  await page.keyboard.press("Control+z");
  await expect(boundary(page)).toHaveCount(2);
  await expectSaved(
    page,
    ({ canvas, pageSlots }) =>
      JSON.stringify(pageSlots) === JSON.stringify(drawn.pageSlots) &&
      near(canvas[0]?.position[1], top),
  );

  await hold(page, page.getByRole("button", { name: "Hold to remove empty page 1", exact: true }));
  await expect(boundary(page)).toHaveCount(1);
  await expect(page.locator(".canvas-page-remove")).toHaveCount(0);
  await expectSaved(
    page,
    ({ canvas, pageSlots }) =>
      pageSlots?.length === 1 && near(canvas[0]?.position[1], top - stride),
  );
});

test("downloads all discrete pages at their preset size, including empty pages, at FHD", async ({
  page,
}, info) => {
  await gotoStarterPage(page);
  const actions = page.getByLabel("Page actions", { exact: true });
  const pdfAction = page.getByRole("button", { name: "Export PDF", exact: true });
  const menu = page.getByRole("group", { name: "Import and export" });
  await actions.click();
  await expect(menu).toBeVisible();
  await expect(pdfAction).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await openNavigation(page);
  const trigger = page.getByRole("button", { name: "New bounded page", exact: true });
  await createBoundedPage(page, trigger, "Letter landscape", "Discrete pages");
  const rect = (await boundary(page).boundingBox())!;
  await chooseRectangle(page);
  await drag(page, rect.x + 40, rect.y + 40, 100, 100);
  await expectSaved(page, ({ canvas }) => canvas.length === 1);
  const saved = await canonicalPage(page);
  const shape = saved.canvas[0]!;
  expect(shape.kind).toBe("shape");
  if (shape.kind !== "shape") throw new Error("Expected a rectangle");
  const red = { ...shape, position: [40, 40], style: { ...shape.style, fillColor: "#ff0000" } };
  const blue = {
    ...red,
    id: randomUUID(),
    position: [40, 40 + (816 + 48) * 2],
    style: { ...red.style, fillColor: "#0000ff" },
  };
  await storeContent(page, [red, blue], [...saved.pageSlots!, randomUUID(), randomUUID()]);
  await page.reload();
  await expect(boundary(page)).toHaveCount(3);
  await actions.click();
  await expect(pdfAction).toBeVisible();
  await pdfAction.focus();
  await expect(pdfAction).toBeFocused();
  await menu.screenshot({ path: info.outputPath("pdf-light.png"), animations: "disabled" });
  await page.mouse.click(10, 10);
  await expect(menu).toBeHidden();
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await actions.click();
  await expect(pdfAction).toBeVisible();
  await menu.screenshot({ path: info.outputPath("pdf-dark.png"), animations: "disabled" });
  // PDF exports the entire stack even if the image export region is the visible viewport.
  await menu.getByRole("combobox", { name: "Export region" }).click();
  await page.getByRole("option", { name: "Visible viewport" }).click();
  const downloading = page.waitForEvent("download");
  await pdfAction.click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^page-.*\.pdf$/u);
  await expect(menu).toBeHidden();
  const bytes = await readFile(await download.path());
  const pdf = bytes.toString("latin1");
  expect(pdf).toContain("/Count 3 /Kids [3 0 R 6 0 R 9 0 R]");
  expect(pdf.match(/\/MediaBox \[0 0 792 612\]/gu)).toHaveLength(3);
  const streams = [...pdf.matchAll(/\/Subtype \/Image.*?\/Length (\d+) >>\nstream\n/gu)];
  expect(streams).toHaveLength(3);
  for (const [index, stream] of streams.entries()) {
    expect(stream[0]).toContain("/Width 1056 /Height 816");
    const start = stream.index + stream[0].length;
    const pixels = inflateSync(bytes.subarray(start, start + Number(stream[1])));
    expect(pixels.length).toBe(1056 * 816 * 3);
    const pixel = (60 * 1056 + 60) * 3;
    expect([...pixels.subarray(pixel, pixel + 3)]).toEqual(
      [
        [255, 0, 0],
        [8, 9, 9],
        [0, 0, 255],
      ][index],
    );
  }
});

test.describe("QHD discrete pages", () => {
  test.use({ viewport: { width: 2560, height: 1440 } });

  test("keeps ink and shapes on the page where the gesture started", async ({ page }) => {
    await page.goto("/");
    const trigger = page
      .locator(".notebook-home")
      .getByRole("button", { name: "New bounded page" });
    await createBoundedPage(page, trigger, "Letter landscape", "Discrete pages");
    const { pageSlots } = await canonicalPage(page);
    await storeContent(page, [], [...pageSlots!, randomUUID()]);
    await page.reload();
    await expect(boundary(page)).toHaveCount(2);
    const view = (await boundedCanvas(page).boundingBox())!;
    await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
    await page.mouse.wheel(0, 700);
    await expect
      .poll(async () => (await boundary(page).nth(1).boundingBox())!.y + 200)
      .toBeLessThan(view.y + view.height);
    await settleFrames(page);
    const first = (await boundary(page).first().boundingBox())!;
    const second = (await boundary(page).nth(1).boundingBox())!;
    const zoom = first.width / 1056;

    await page.getByRole("button", { name: "Pen", exact: true }).click();
    await drag(page, first.x + 200, first.y + first.height - 40, 60, second.y - first.y);
    await chooseRectangle(page);
    await drag(page, second.x + 300, second.y + 40, 120, -(second.y - first.y) / 2);
    await expectSaved(page, ({ canvas }) => canvas.length === 2);
    const ink = (await page.locator(".kind-ink").boundingBox())!;
    expect(ink.y + ink.height).toBeLessThanOrEqual(first.y + first.height + 2 * zoom);
    const shape = (await page.locator(".kind-shape").boundingBox())!;
    expect(shape.y).toBeGreaterThanOrEqual(second.y - 2 * zoom);
    expect(shape.y + shape.height).toBeLessThanOrEqual(second.y + second.height);
  });
});

test.describe("UWQHD discrete pages", () => {
  test.use({ viewport: { width: 3440, height: 1440 } });

  test("synchronizes added pages and hides page controls for read-only viewers", async ({
    page: left,
    browser,
  }) => {
    await gotoStarterPage(left);
    await openNavigation(left);
    await createBoundedPage(
      left,
      left.getByRole("button", { name: "New bounded page", exact: true }),
      "A4 landscape",
      "Discrete pages",
    );
    await expectSaved(left);

    const context = await browser.newContext();
    const right = await context.newPage();
    try {
      // Present the second browser as a LAN client so a stopped host makes it read-only.
      await right.route("**/api/auth/status", async (route) => {
        const response = await route.fetch();
        const status = (await response.json()) as Record<string, unknown>;
        await route.fulfill({
          response,
          status: 200,
          json: {
            ...status,
            authenticated: true,
            hostAuthorized: false,
            username: "reader",
            profileSettingsAvailable: false,
          },
        });
      });
      const sockets = new Set<WebSocketRoute>();
      await right.routeWebSocket("**/sync/**", (socket) => {
        sockets.add(socket);
        const server = socket.connectToServer();
        socket.onMessage((frame) => server.send(frame));
        server.onMessage((frame) => socket.send(frame));
      });
      await right.goto(left.url());
      await expect(boundedCanvas(right)).toBeVisible();
      await expect(addAtEnd(right)).toBeVisible();

      await hold(left, addAtEnd(left));
      await expect(boundary(left)).toHaveCount(2);
      await expect(boundary(right)).toHaveCount(2);
      await expect(right.locator(".canvas-page-remove")).toHaveCount(2);

      for (const socket of sockets) await socket.close({ code: 4401, reason: "Host stopped" });
      await expect(right.getByLabel("Read-only bounded page canvas")).toBeVisible();
      await expect(boundary(right)).toHaveCount(2);
      await expect(pageControls(right)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
