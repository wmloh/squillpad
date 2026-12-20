import {
  expect,
  test as base,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import type { CanvasLayer, CanvasRecord } from "@squillpad/core-model";

export { expect };
export type { Locator, Page };

export const HOST = "http://127.0.0.1:4273";

export interface CanonicalPage {
  readonly canvas: readonly CanvasRecord[];
  readonly layers?: readonly CanvasLayer[];
  readonly pageSlots?: readonly string[];
  readonly markdown: Readonly<Record<string, string>>;
}

/**
 * Starts every case on its own disposable notebook with default host settings. Cases begin in
 * the light theme, saved as a browser preference, so they can compare it with dark; set
 * `lightThemeSeed` to false to see the application's own default.
 */
export const test = base.extend<{ notebook: void; lightThemeSeed: boolean }>({
  lightThemeSeed: [true, { option: true }],
  notebook: [
    async ({ request }, use) => {
      expect(await request.post(`${HOST}/e2e/reset`)).toBeOK();
      await use();
    },
    { auto: true },
  ],
  context: async ({ context, lightThemeSeed }, runContext) => {
    if (lightThemeSeed) {
      await context.addInitScript(() => {
        const key = "squillpad:application-preferences:v1";
        if (localStorage.getItem(key) === null) {
          localStorage.setItem(key, JSON.stringify({ theme: "light", pageBackground: "grid" }));
        }
      });
    }
    await runContext(context);
  },
});

/** Opens a themed dropdown (a `combobox` trigger) and picks the option with this exact name. */
export async function chooseOption(combobox: Locator, name: string): Promise<void> {
  await combobox.click();
  const listbox = combobox.locator("xpath=..").getByRole("listbox");
  await listbox.getByRole("option", { name, exact: true }).click();
  await expect(listbox).toHaveCount(0);
}

/** Elements on the selected page's canvas, excluding picture-in-picture reference views. */
export function pageElements(page: Page): Locator {
  return page.locator(
    ".page-workspace [data-canvas-element-id]:not(.picture-in-picture-layer [data-canvas-element-id])",
  );
}

export function canvasOf(page: Page): Locator {
  return page.getByLabel("Infinite page canvas", { exact: true });
}

/** Opens the navigation sidebar, which starts closed as an overlay on narrow screens. */
export async function openNavigation(page: Page): Promise<void> {
  const toggle = page.locator(".navigation-footer .navigation-toggle");
  await expect(toggle).toBeVisible();
  // After a viewport change, wait for the layout mode to follow before reading the toggle state.
  const overlay = await page.evaluate(() => matchMedia("(max-width: 900px)").matches);
  const layout = page.locator(".notebook-layout");
  if (overlay) await expect(layout).toHaveClass(/\bis-navigation-overlay\b/u);
  else await expect(layout).not.toHaveClass(/\bis-navigation-overlay\b/u);
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".navigation-lists")).toBeVisible();
}

/** Adds a page at the end of the current section, opens it and returns its empty canvas. */
export async function openNewPage(page: Page): Promise<Locator> {
  const pages = page.locator(".page-list > li > .page-select");
  const create = page.getByRole("button", { name: "New page", exact: true });
  await openNavigation(page);
  // A new section has no pages yet, so wait for the creation control rather than a page.
  await expect(create).toBeEnabled();
  const count = await pages.count();
  await create.click();
  await expect(pages).toHaveCount(count + 1);
  // Creating a page selects it and focuses its title. Docked navigation stays open, so choose the
  // page there to move focus off the title and let canvas shortcuts reach the canvas; an overlay
  // closes on creation instead.
  await expect(page.locator(".page-list > li").last()).toHaveClass(/is-active/u);
  const toggle = page.locator(".navigation-footer .navigation-toggle");
  if ((await toggle.getAttribute("aria-expanded")) === "true") await pages.last().click();
  await expect(canvasOf(page)).toBeVisible();
  await expect(pageElements(page)).toHaveCount(0);
  return canvasOf(page);
}

export async function drag(page: Page, x: number, y: number, dx: number, dy: number) {
  await stroke(page, [
    [x, y],
    [x + dx, y + dy],
  ]);
}

export async function stroke(page: Page, points: readonly (readonly [number, number])[]) {
  await page.mouse.move(...points[0]!);
  await page.mouse.down();
  for (const point of points.slice(1)) await page.mouse.move(...point, { steps: 8 });
  await page.mouse.up();
}

/** Opens a toolbar menu ("More tools" or "Edit") unless it is already open, and returns it. */
export async function openToolbarMenu(page: Page, name: "More tools" | "Edit"): Promise<Locator> {
  const menu = page.locator(
    `.canvas-toolbar ${name === "Edit" ? ".canvas-edit-menu" : ".canvas-more-tools-menu"}`,
  );
  // A menu closed by its last command stays open until its exit animation ends.
  await expect(menu).not.toHaveAttribute("data-menu-phase", "closing");
  if ((await menu.getAttribute("open")) === null) await menu.locator("> summary").click();
  await expect(menu).toHaveAttribute("data-menu-phase", "open");
  return menu;
}

/** Chooses Laser, Insert space or Picture in picture from the More tools menu. */
export async function chooseMoreTool(page: Page, name: string): Promise<void> {
  const menu = await openToolbarMenu(page, "More tools");
  await menu.getByRole("button", { name, exact: true }).click();
}

export function shapesMenuTrigger(page: Page): Locator {
  return page.locator(".canvas-toolbar .canvas-shape-menu > summary");
}

export async function chooseRectangle(page: Page) {
  await shapesMenuTrigger(page).click();
  await page.getByTitle("Rectangle tool", { exact: true }).click();
}

/** Dispatches a system-style paste of one generated image file at the page canvas. */
export async function pasteImage(
  page: Page,
  { type = "image/png", name = "pasted.png", width = 40, height = 24, color = "#3a7bd5" } = {},
) {
  await page.evaluate(
    async ({ type, name, width, height, color }) => {
      const source = document.createElement("canvas");
      source.width = width;
      source.height = height;
      const context = source.getContext("2d");
      if (context === null) throw new Error("Canvas context is unavailable");
      context.fillStyle = color;
      context.fillRect(0, 0, width, height);
      const blob = await new Promise<Blob>((resolve, reject) =>
        source.toBlob(
          (value) => (value === null ? reject(new Error("PNG encoding failed")) : resolve(value)),
          "image/png",
        ),
      );
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], name, { type }));
      document
        .querySelector<HTMLElement>(".page-workspace .spatial-canvas")
        ?.dispatchEvent(
          new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
        );
    },
    { type, name, width, height, color },
  );
}

/** The canonical page API path for the page the browser currently shows. */
export function pageApiPath(page: Page): string {
  const route = new URL(page.url()).hash.split("/");
  return `/api/pages/${route[4]}/${route[6]}`;
}

/** Reads the page's canonical files through the host, bypassing browser state. */
export async function canonicalPage(page: Page): Promise<CanonicalPage> {
  const response = await page.request.get(`${HOST}${pageApiPath(page)}`);
  expect(response).toBeOK();
  return (await response.json()) as CanonicalPage;
}

/**
 * Waits until the selected page reports a clean save and its canonical files hold every rendered
 * element, plus anything `expected` checks. A save error or pending edit never satisfies it.
 */
export async function expectSaved(
  page: Page,
  expected: (canonical: CanonicalPage) => boolean = () => true,
  { timeout = 10_000 } = {},
) {
  await expect(page.getByRole("button", { name: "Save status: Saved", exact: true })).toBeVisible({
    timeout,
  });
  await expect
    .poll(
      async () => {
        const rendered = await pageElements(page).evaluateAll((items) =>
          items.map((item) => item.getAttribute("data-canvas-element-id")),
        );
        const canonical = await canonicalPage(page);
        const stored = canonical.canvas.map((record) => record.id);
        return (
          rendered.length === stored.length &&
          rendered.every((id) => id !== null && stored.includes(id)) &&
          expected(canonical)
        );
      },
      { timeout, message: "Canonical page should match the saved canvas" },
    )
    .toBe(true);
}

/** Restarts the host from canonical files, discarding live rooms and runtime caches. */
export async function reopenHost(request: APIRequestContext) {
  expect(await request.get(`${HOST}/e2e/reopen`)).toBeOK();
}

/**
 * Loads the notebook on its starter page through the page route. A fresh tab otherwise opens on
 * Home, which shows no canvas.
 */
export async function gotoStarterPage(page: Page): Promise<void> {
  const response = await page.request.get("/api/hierarchy");
  expect(response).toBeOK();
  const hierarchy = (await response.json()) as {
    readonly notebook: { readonly projectId: string };
    readonly sections: readonly {
      readonly manifest: { readonly id: string };
      readonly pages: readonly { readonly id: string }[];
    }[];
  };
  const section = hierarchy.sections[0];
  const starter = section?.pages[0];
  if (section === undefined || starter === undefined) throw new Error("Missing starter page");
  await page.goto(
    `/#/projects/${hierarchy.notebook.projectId}/sections/${section.manifest.id}/pages/${starter.id}`,
  );
}

/** Opens `url` in a new browser context that has no cached pages or IndexedDB state. */
export async function openFreshClient(
  browser: Browser,
  url: string,
): Promise<{ readonly context: BrowserContext; readonly page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(url);
  await expect(page.locator(".page-workspace .spatial-canvas")).toBeVisible();
  return { context, page };
}

/** Lets the page finish the current task and paint twice, for checks that something did not happen. */
export async function settleFrames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}
