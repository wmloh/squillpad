import type { WebSocketRoute } from "@playwright/test";
import {
  gotoStarterPage,
  canonicalPage,
  chooseRectangle,
  drag,
  expect,
  expectSaved,
  openFreshClient,
  openNewPage,
  openToolbarMenu,
  pasteImage,
  reopenHost,
  settleFrames,
  shapesMenuTrigger,
  test,
  type Page,
} from "./support";

/** Held past the 500 ms radial toolbar long-press threshold; the duration is the behavior. */
const LONG_PRESS_MS = 550;

test("mixed content shares layers, gestures, history and canonical reopening", async ({
  browser,
  page,
}) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await gotoStarterPage(page);
  const canvas = page.getByLabel("Infinite page canvas");
  await expect(canvas).toBeVisible();
  const bounds = (await canvas.boundingBox())!;
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 150, bounds.y + 130);
  const editor = page.locator(".cm-content");
  await expect(editor).toBeVisible();
  await page.keyboard.insertText("# Mixed canvas\n\nInk belongs over this text.");
  await page.keyboard.press("Control+a");
  await expect(page.locator(".canvas-element.is-selected")).toHaveCount(1);
  await page.keyboard.press("End");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(canvas).toBeFocused();
  const markdown = page.locator("[data-canvas-element-id].kind-markdown");
  await expect(markdown).toContainText("Ink belongs over this text.");
  await page.keyboard.press("Control+z");
  await expect(markdown).toHaveCount(1);
  await expect(markdown).not.toContainText("Ink belongs over this text.");
  await page.keyboard.press("Control+Shift+z");
  await expect(markdown).toContainText("Ink belongs over this text.");
  const box = (await markdown.boundingBox())!;
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  await drag(page, box.x + 40, box.y + 35, 180, 15);
  const ink = page.locator("[data-canvas-element-id].kind-ink");
  await expect(ink).toHaveCount(1);
  await expect(editor).toHaveCount(0);
  await canvas.focus();
  await page.keyboard.press("Control+z");
  await expect(ink).toHaveCount(0);
  await page.keyboard.press("Control+Shift+z");
  await expect(ink).toHaveCount(1);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await ink.click();
  await (await openToolbarMenu(page, "Edit")).getByTitle("Send to back", { exact: true }).click();
  expect(Number(await ink.evaluate((el) => (el as HTMLElement).style.zIndex))).toBeLessThan(
    Number(await markdown.evaluate((el) => (el as HTMLElement).style.zIndex)),
  );
  await expect(page.locator(".canvas-selection-overlay")).toHaveCount(1);
  await (await openToolbarMenu(page, "Edit")).getByTitle("Bring to front", { exact: true }).click();
  const inkGeometry = await ink.getAttribute("style");
  const markdownBox = (await markdown.boundingBox())!;
  await page.mouse.click(
    markdownBox.x + markdownBox.width / 2,
    markdownBox.y + markdownBox.height - 12,
  );
  const handle = (await page.getByLabel("Resize markdown element", { exact: true }).boundingBox())!;
  await drag(page, handle.x + handle.width / 2, handle.y + handle.height / 2, 60, 0);
  expect(await ink.getAttribute("style")).toBe(inkGeometry);
  await canvas.focus();
  await page.keyboard.press("Control+z");
  expect(await ink.getAttribute("style")).toBe(inkGeometry);
  await canvas.focus();
  await page.keyboard.press("Control+a");
  const before = await page.locator("[data-canvas-element-id]").evaluateAll((items) =>
    items.map((item) => ({
      id: item.getAttribute("data-canvas-element-id"),
      left: (item as HTMLElement).style.left,
      top: (item as HTMLElement).style.top,
    })),
  );
  const ib = (await ink.boundingBox())!;
  await drag(page, ib.x + ib.width / 2, ib.y + ib.height / 2, 60, 50);
  const moved = await page.locator("[data-canvas-element-id]").evaluateAll((items) =>
    items.map((item) => ({
      id: item.getAttribute("data-canvas-element-id"),
      left: (item as HTMLElement).style.left,
      top: (item as HTMLElement).style.top,
    })),
  );
  expect(moved).not.toEqual(before);
  await page.keyboard.press("Control+z");
  expect(
    await page.locator("[data-canvas-element-id]").evaluateAll((items) =>
      items.map((item) => ({
        id: item.getAttribute("data-canvas-element-id"),
        left: (item as HTMLElement).style.left,
        top: (item as HTMLElement).style.top,
      })),
    ),
  ).toEqual(before);
  await page.keyboard.press("Control+Shift+z");
  const geometry = (target: Page) =>
    target.locator("[data-canvas-element-id]").evaluateAll((items) =>
      items.map((item) => ({
        id: item.getAttribute("data-canvas-element-id"),
        left: (item as HTMLElement).style.left,
        top: (item as HTMLElement).style.top,
      })),
    );
  await expect.poll(() => geometry(page)).toEqual(moved);
  await expectSaved(page, ({ markdown }) =>
    Object.values(markdown).some((source) => source.includes("Ink belongs over this text.")),
  );
  const canonical = await canonicalPage(page);
  await reopenHost(page.request);
  const { context: fresh, page: reader } = await openFreshClient(browser, page.url());
  try {
    await expect(reader.locator("[data-canvas-element-id].kind-ink")).toHaveCount(1);
    await expect(reader.locator("[data-canvas-element-id].kind-markdown")).toContainText(
      "Mixed canvas",
    );
    expect(await canonicalPage(reader)).toEqual(canonical);
    await expect.poll(() => geometry(reader)).toEqual(moved);
  } finally {
    await fresh.close();
  }
  expect(errors).toEqual([]);
});

test("clipboard and page history preserve sources, IDs, and independent geometry", async ({
  page,
}) => {
  await gotoStarterPage(page);
  await expect(page.getByLabel("Infinite page canvas")).toBeVisible();
  await openNewPage(page);
  const canvas = page.getByLabel("Infinite page canvas");
  await expect(canvas).toBeVisible();
  const b = (await canvas.boundingBox())!;
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(b.x + 120, b.y + 100);
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.keyboard.insertText("Clipboard source $x^2$");
  await page.keyboard.press("Escape");
  await chooseRectangle(page);
  await drag(page, b.x + 420, b.y + 100, 90, 75);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const objects = page.locator("[data-canvas-element-id]");
  await canvas.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect(objects).toHaveCount(4);
  await expect(page.locator("[data-canvas-element-id].kind-markdown").last()).toContainText(
    "Clipboard source",
  );
  const ids = await objects.evaluateAll((items) =>
    items.map((item) => item.getAttribute("data-canvas-element-id")),
  );
  expect(new Set(ids).size).toBe(4);
  await page.keyboard.press("Control+z");
  await expect(objects).toHaveCount(2);
  await page.keyboard.press("Control+Shift+z");
  await expect(objects).toHaveCount(4);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+x");
  await expect(objects).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(objects).toHaveCount(4);
  await expect(page.locator("[data-canvas-element-id].kind-markdown").first()).toContainText(
    "Clipboard source",
  );
  await canvas.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  const originalRoute = new URL(page.url()).hash;
  await openNewPage(page);
  await expect(objects).toHaveCount(0);
  await page.keyboard.press("Control+v");
  await expect(objects).toHaveCount(4);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(objects).toHaveCount(0);
  await page.evaluate((hash) => {
    location.hash = hash;
  }, originalRoute);
  await expect(objects).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Redo", exact: true })).toBeEnabled();
  const shape = page.locator("[data-canvas-element-id].kind-shape").first();
  const shapePosition = await shape.getAttribute("style");
  const markdownBox = (await page
    .locator("[data-canvas-element-id].kind-markdown")
    .first()
    .boundingBox())!;
  await page.mouse.click(markdownBox.x + 8, markdownBox.y + 8);
  const resize = (await page.getByLabel("Resize markdown element", { exact: true }).boundingBox())!;
  const width = await page
    .locator("[data-canvas-element-id].kind-markdown")
    .first()
    .evaluate((el) => (el as HTMLElement).style.width);
  await drag(page, resize.x + resize.width / 2, resize.y + resize.height / 2, 80, 0);
  expect(await shape.getAttribute("style")).toBe(shapePosition);
  await canvas.focus();
  await page.keyboard.press("Control+z");
  expect(
    await page
      .locator("[data-canvas-element-id].kind-markdown")
      .first()
      .evaluate((el) => (el as HTMLElement).style.width),
  ).toBe(width);
});

test("undoes and redoes palette color changes and Markdown style edits", async ({ page }) => {
  await gotoStarterPage(page);
  await expect(page.getByLabel("Infinite page canvas")).toBeVisible();
  await openNewPage(page);
  await page.getByRole("button", { name: "Pen", exact: true }).click();

  const undo = page.getByRole("button", { name: "Undo", exact: true });
  const redo = page.getByRole("button", { name: "Redo", exact: true });
  const swatches = page.getByRole("group", { name: "Ink colors", exact: true }).getByRole("button");
  await expect(page.getByLabel("Use custom pen colors", { exact: true })).toHaveCount(0);
  await expect(swatches).toHaveCount(6);

  // Adding copies the current color, selects it, and opens its editor.
  await page.getByRole("button", { name: "Add ink color", exact: true }).click();
  await expect(swatches).toHaveCount(7);
  await expect(swatches.nth(6)).toHaveAttribute("aria-pressed", "true");
  const addedEditor = page.getByRole("dialog", { name: "pen palette color editor", exact: true });
  await expect(addedEditor).toBeVisible();
  await addedEditor.getByRole("button", { name: "Delete color", exact: true }).click();
  await expect(swatches).toHaveCount(6);
  await undo.click();
  await expect(swatches).toHaveCount(7);
  await undo.click();
  await expect(swatches).toHaveCount(6);
  await redo.click();
  await expect(swatches).toHaveCount(7);
  await undo.click();
  await expect(swatches).toHaveCount(6);

  await page.getByRole("button", { name: "Use ink color #9ca3af", exact: true }).click();
  const paletteEditor = page.getByRole("dialog", {
    name: "pen palette color editor",
    exact: true,
  });
  await expect(paletteEditor).toBeVisible();
  await paletteEditor
    .getByRole("button", { name: "Select palette color #dc2626", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Use ink color #dc2626", exact: true }),
  ).toBeVisible();
  await undo.click();
  await expect(
    page.getByRole("button", { name: "Use ink color #9ca3af", exact: true }),
  ).toBeVisible();
  await redo.click();
  await expect(
    page.getByRole("button", { name: "Use ink color #dc2626", exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.getByText("Edit styles", { exact: true }).click();
  await page.getByRole("button", { name: "+ New style", exact: true }).click();
  const bodyLight = page.getByLabel("Body text Light mode color", { exact: true });
  await bodyLight.evaluate((element) => {
    const input = element as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, "#ff0000");
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(bodyLight).toHaveValue("#ff0000");
  await bodyLight.focus();
  await page.keyboard.press("Control+z");
  await expect(bodyLight).toHaveValue("#27252b");
  await page.keyboard.press("Control+Shift+z");
  await expect(bodyLight).toHaveValue("#ff0000");
});

test("scales pasted images from corners and stretches them from edges", async ({ page }) => {
  await gotoStarterPage(page);
  await openNewPage(page);
  const canvas = page.getByLabel("Infinite page canvas");
  const view = (await canvas.boundingBox())!;
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  await pasteImage(page, { width: 200, height: 100 });
  const image = page.locator("[data-canvas-element-id].kind-image");
  await expect(image).toHaveCount(1);
  const resize = async (from: string, dx: number, dy: number) => {
    const name = `Resize image element${from}`;
    const handle = (await page.getByRole("button", { name, exact: true }).boundingBox())!;
    await drag(page, handle.x + handle.width / 2, handle.y + handle.height / 2, dx, dy);
    return (await image.boundingBox())!;
  };
  const start = (await image.boundingBox())!;
  const larger = await resize("", 100, 10);
  expect(larger.width).toBeCloseTo(start.width + 100, 0);
  expect(larger.width / larger.height).toBeCloseTo(2, 1);
  const smaller = await resize(" from top-left corner", 60, 30);
  expect(smaller.width).toBeCloseTo(larger.width - 60, 0);
  expect(smaller.width / smaller.height).toBeCloseTo(2, 1);
  expect(smaller.x + smaller.width).toBeCloseTo(larger.x + larger.width, 0);
  const wider = await resize(" from right edge", 50, 40);
  expect(wider.width).toBeCloseTo(smaller.width + 50, 0);
  expect(wider.height).toBeCloseTo(smaller.height, 0);
  const taller = await resize(" from bottom edge", 50, 40);
  expect(taller.width).toBeCloseTo(wider.width, 0);
  expect(taller.height).toBeCloseTo(wider.height + 40, 0);
});

test("pastes, copies, moves, and groups embedded clipboard images", async ({ page }) => {
  await gotoStarterPage(page);
  await expect(page.getByLabel("Infinite page canvas")).toBeVisible();
  await openNewPage(page);
  const canvas = page.getByLabel("Infinite page canvas");
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + 180, bounds.y + 140);
  await page.evaluate(async () => {
    const source = document.createElement("canvas");
    source.width = 3;
    source.height = 2;
    const context = source.getContext("2d");
    if (context === null) throw new Error("Canvas context is unavailable");
    context.fillStyle = "#7052a5";
    context.fillRect(0, 0, source.width, source.height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      source.toBlob(
        (value) => (value === null ? reject(new Error("PNG encoding failed")) : resolve(value)),
        "image/png",
      ),
    );
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], "clipboard.png", { type: "image/png" }));
    document
      .querySelector<HTMLElement>(".spatial-canvas")
      ?.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
      );
  });

  const images = page.locator("[data-canvas-element-id].kind-image");
  await expect(images).toHaveCount(1);
  await expect(images.first()).toHaveAttribute("aria-label", "image element");
  expect(await images.first().evaluate((element) => (element as HTMLElement).style.width)).toBe(
    "3px",
  );
  expect(await images.first().evaluate((element) => (element as HTMLElement).style.height)).toBe(
    "2px",
  );

  await canvas.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect(images).toHaveCount(2);
  await page.keyboard.press("Control+a");
  const edit = await openToolbarMenu(page, "Edit");
  await edit.getByRole("button", { name: "Group selection", exact: true }).click();
  await openToolbarMenu(page, "Edit");
  await expect(edit.getByRole("button", { name: "Ungroup selection", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  const beforeMove = await images.evaluateAll((items) =>
    items.map((item) => ({
      left: (item as HTMLElement).style.left,
      top: (item as HTMLElement).style.top,
    })),
  );
  const imageBounds = (await images.first().boundingBox())!;
  await drag(
    page,
    imageBounds.x + imageBounds.width / 2,
    imageBounds.y + imageBounds.height / 2,
    40,
    24,
  );
  const afterMove = await images.evaluateAll((items) =>
    items.map((item) => ({
      left: (item as HTMLElement).style.left,
      top: (item as HTMLElement).style.top,
    })),
  );
  expect(afterMove).not.toEqual(beforeMove);
});

test("docks primary tools in one row and keeps other commands in labeled menus", async ({
  page,
}) => {
  await gotoStarterPage(page);
  await page.getByRole("button", { name: "Text", exact: true }).click();
  const toolbar = page.locator(".canvas-toolbar:not(.is-fullscreen)");
  await expect(toolbar).toHaveAttribute("data-density", "full");
  const primaryGroups = await toolbar
    .locator("> .canvas-toolbar-group")
    .evaluateAll((groups) =>
      groups.map((group) =>
        [...group.querySelectorAll(".canvas-toolbar-label")].map((label) => label.textContent),
      ),
    );
  expect(primaryGroups).toEqual([
    ["Select", "Hand"],
    ["Layers", "Stamps"],
    ["Pen", "Text", "Erase", "Highlighter"],
    ["Shapes", "More tools", "Diagrams", "Edit"],
    ["Undo", "Redo"],
  ]);
  // Docked groups and the fullscreen button share one row, so their centers line up.
  const primaryCenters = await toolbar.evaluate((element) =>
    [...element.querySelectorAll<HTMLElement>(":scope > [data-toolbar-primary]")].map((item) => {
      const bounds = item.getBoundingClientRect();
      return bounds.top + bounds.height / 2;
    }),
  );
  expect(Math.max(...primaryCenters) - Math.min(...primaryCenters)).toBeLessThan(2);
  const styleSummary = toolbar.locator("> .markdown-style-menu > summary");
  await expect(styleSummary).toBeVisible();
  const historyBounds = await toolbar.locator("> .canvas-history-group").boundingBox();
  const styleBounds = await styleSummary.boundingBox();
  if (historyBounds === null || styleBounds === null) {
    throw new Error("Normal toolbar control geometry is unavailable");
  }
  expect(styleBounds.x).toBeGreaterThanOrEqual(historyBounds.x + historyBounds.width);
  await expect(toolbar.locator("> .canvas-toolbar-group .canvas-tool-menu")).toHaveCount(4);

  const moreTools = toolbar.locator(".canvas-more-tools-menu");
  const moreToolsSummary = moreTools.locator("> summary");
  await page.getByLabel("More tools", { exact: true }).click();
  const moreToolsPanel = moreTools.locator(".canvas-tool-menu__content");
  await expect(moreToolsPanel).toBeVisible();
  const insertSpaceIcon = moreToolsPanel
    .getByRole("button", { name: "Insert space", exact: true })
    .locator("svg");
  await expect(insertSpaceIcon).toHaveCount(1);
  await expect(insertSpaceIcon).toHaveAttribute("viewBox", "0 0 24 24");
  expect(await moreToolsPanel.evaluate((element) => element.offsetWidth)).toBeGreaterThanOrEqual(
    13 * 16 - 1,
  );
  await moreToolsPanel.getByRole("button", { name: "Laser", exact: true }).click();
  await expect(moreTools).not.toHaveAttribute("open", "");
  // The summary names the chosen tool so it stays evident while its menu is closed.
  await expect(moreToolsSummary).toHaveAttribute("aria-label", "More tools: Laser");
  await expect(moreToolsSummary).toHaveClass(/is-active/);
  await expect(moreToolsSummary).toContainText("Laser");

  await shapesMenuTrigger(page).click();
  await expect(page.locator(".canvas-shape-menu .canvas-tool-menu__content")).toBeVisible();
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  await expect(page.locator(".canvas-tool-menu[open]")).toHaveCount(0);
  await expect(moreToolsSummary).toHaveAttribute("aria-label", "More tools");
  await shapesMenuTrigger(page).click();
  await expect(page.locator(".canvas-shape-menu .canvas-tool-menu__content")).toBeVisible();
  await page.getByTitle("Rectangle tool", { exact: true }).click();
  await expect(
    page.locator(".canvas-toolbar:not(.is-fullscreen) .canvas-shape-menu > summary"),
  ).toHaveClass(/is-active/);
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
  await expect(page.locator(".notebook-app.is-canvas-fullscreen")).toBeVisible();
  await expect(
    page.locator(".canvas-toolbar.is-fullscreen > .canvas-toolbar-group .canvas-tool-menu"),
  ).toHaveCount(4);
  await expect(page.locator(".notebook-app[data-fullscreen-phase='open']")).toBeVisible();
  const fullscreenToolbar = page.locator(".canvas-toolbar.is-fullscreen");
  const fullscreenContentAlignment = await fullscreenToolbar.evaluate((toolbar) => {
    const children = [...toolbar.children].filter(
      (child) => !child.classList.contains("canvas-fullscreen-button"),
    );
    const first = children[0]?.getBoundingClientRect();
    const bounds = toolbar.getBoundingClientRect();
    if (first === undefined) {
      throw new Error("Fullscreen toolbar controls are unavailable");
    }
    return {
      toolbarLeft: bounds.left,
      contentLeft: first.left,
    };
  });
  expect(
    fullscreenContentAlignment.contentLeft - fullscreenContentAlignment.toolbarLeft,
  ).toBeLessThan(8);
  await page.getByRole("button", { name: "Text", exact: true }).click();
  const fullscreenMinimapToggle = page.locator(
    ".canvas-toolbar.is-fullscreen > .canvas-minimap-toggle",
  );
  const fullscreenStyleSummary = page.locator(
    ".canvas-toolbar.is-fullscreen > .canvas-minimap-toggle + .markdown-style-menu > summary",
  );
  await expect(fullscreenStyleSummary).toBeVisible();
  const fullscreenMinimapBounds = await fullscreenMinimapToggle.boundingBox();
  const fullscreenStyleBounds = await fullscreenStyleSummary.boundingBox();
  if (fullscreenMinimapBounds === null || fullscreenStyleBounds === null) {
    throw new Error("Fullscreen toolbar control geometry is unavailable");
  }
  expect(fullscreenStyleBounds.x).toBeGreaterThanOrEqual(
    fullscreenMinimapBounds.x + fullscreenMinimapBounds.width,
  );
  await page.getByLabel("More tools", { exact: true }).click();
  const fullscreenMoreToolsMenu = page.locator(
    ".canvas-toolbar.is-fullscreen .canvas-more-tools-menu .canvas-tool-menu__content",
  );
  await expect(fullscreenMoreToolsMenu).toBeVisible();
  expect(
    await fullscreenMoreToolsMenu.evaluate((element) => element.offsetWidth),
  ).toBeGreaterThanOrEqual(13 * 16 - 1);
  await page.getByLabel("More tools", { exact: true }).click();
  await shapesMenuTrigger(page).click();
  await expect(page.locator(".canvas-shape-menu .canvas-tool-menu__content")).toBeVisible();
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  await expect(page.locator(".canvas-tool-menu[open]")).toHaveCount(0);
  const edit = await openToolbarMenu(page, "Edit");
  expect(
    await edit.locator(".canvas-tool-menu__content").evaluate((element) => element.offsetWidth),
  ).toBeGreaterThanOrEqual(13 * 16 - 1);
  for (const name of [
    "Copy selected objects",
    "Paste objects",
    "Delete selected objects",
    "Send to back",
    "Send backward",
    "Bring forward",
    "Bring to front",
    "Group selection",
  ]) {
    await expect(edit.getByRole("button", { name, exact: true }), name).toBeVisible();
  }
  await expect(edit.getByRole("button", { name: "Undo", exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Duplicate selection", exact: true })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await expect(edit).not.toHaveAttribute("open", "");

  await page.evaluate(() => {
    const menu = document.querySelector(".canvas-shape-menu .canvas-tool-menu__content");
    if (!(menu instanceof HTMLElement)) throw new Error("Shape menu is missing");
    const openingOrigins: string[] = [];
    menu.addEventListener("animationstart", (event) => {
      if (event.animationName === "floating-menu-open") {
        openingOrigins.push(menu.style.getPropertyValue("--menu-origin-y"));
      }
    });
    (window as Window & { __shapeMenuOpeningOrigins?: string[] }).__shapeMenuOpeningOrigins =
      openingOrigins;
  });
  await shapesMenuTrigger(page).click();
  const shapeMenu = page.locator(".canvas-shape-menu .canvas-tool-menu__content");
  await expect(shapeMenu).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { __shapeMenuOpeningOrigins?: string[] }).__shapeMenuOpeningOrigins
            ?.length ?? 0,
      ),
    )
    .toBe(1);
  expect(
    Number.parseFloat(
      await page.evaluate(
        () =>
          (window as Window & { __shapeMenuOpeningOrigins?: string[] })
            .__shapeMenuOpeningOrigins?.[0] ?? "",
      ),
    ),
  ).toBeLessThan(0);
  await expect
    .poll(() =>
      shapeMenu.evaluate((element) =>
        Number.parseFloat(element.style.getPropertyValue("--menu-origin-y")),
      ),
    )
    .toBeLessThan(0);
  await expect(page.getByTitle("Rectangle tool", { exact: true })).toBeVisible();
  await page.getByTitle("Rectangle tool", { exact: true }).click();
  await expect(
    page.locator(".canvas-tool-menu > summary").filter({ hasText: "Shapes" }),
  ).toHaveClass(/is-active/);
});

test("keeps the fullscreen button icon centered at custom toolbar heights", async ({ page }) => {
  await gotoStarterPage(page);
  await expect(page.getByLabel("Infinite page canvas")).toBeVisible();

  const measureIconOffset = async () =>
    page.locator(".canvas-toolbar.is-fullscreen .canvas-fullscreen-button").evaluate((button) => {
      const buttonBounds = button.getBoundingClientRect();
      const icon = button.querySelector("svg");
      if (icon === null) throw new Error("Fullscreen icon is unavailable");
      const iconBounds = icon.getBoundingClientRect();
      return Math.abs(
        buttonBounds.top + buttonBounds.height / 2 - (iconBounds.top + iconBounds.height / 2),
      );
    });

  const measureFullscreenButtonBounds = async () =>
    page.locator(".canvas-toolbar.is-fullscreen .canvas-fullscreen-button").evaluate((button) => {
      const buttonBounds = button.getBoundingClientRect();
      const toolbarBounds = button.parentElement?.getBoundingClientRect();
      if (toolbarBounds === undefined) throw new Error("Fullscreen toolbar is unavailable");
      return {
        width: buttonBounds.width,
        height: buttonBounds.height,
        rightGap: toolbarBounds.right - buttonBounds.right,
      };
    });

  for (const height of [24, 120]) {
    await expect(page.getByRole("button", { name: "Enter fullscreen", exact: true })).toBeVisible();
    await page.locator(".section-settings > summary").click();
    const toolbarHeight = page.getByLabel("Canvas toolbar height", { exact: true });
    await toolbarHeight.fill(String(height));
    await toolbarHeight.blur();
    await expect(toolbarHeight).toHaveValue(String(height));
    await page.locator(".section-settings > summary").click();
    await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
    await expect(page.locator(".canvas-toolbar.is-fullscreen")).toBeVisible();
    await expect(page.locator(".notebook-app[data-fullscreen-phase='open']")).toBeVisible();
    expect(await measureIconOffset()).toBeLessThan(0.5);
    const fullscreenButtonBounds = await measureFullscreenButtonBounds();
    expect(fullscreenButtonBounds.width).toBeCloseTo(fullscreenButtonBounds.height, 5);
    expect(fullscreenButtonBounds.rightGap).toBeLessThan(8);
    await page.getByRole("button", { name: "Exit fullscreen", exact: true }).click();
    await expect(page.locator(".canvas-toolbar:not(.is-fullscreen)")).toBeVisible();
  }

  await page.locator(".section-settings > summary").click();
  const toolbarHeight = page.getByLabel("Canvas toolbar height", { exact: true });
  await toolbarHeight.fill("44");
  await toolbarHeight.blur();
  await expect(toolbarHeight).toHaveValue("44");
});

test("keeps the Edit styles menu below its trigger and inside the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await gotoStarterPage(page);
  await page.getByRole("button", { name: "Text", exact: true }).click();

  const trigger = page.locator(".markdown-style-menu > summary");
  const menu = page.locator(".markdown-style-editor");
  await trigger.click();
  await expect(menu).toBeVisible();
  await expect(page.locator(".markdown-style-menu")).toHaveAttribute("data-menu-phase", "open");
  await expect(menu.getByText("Heading 1", { exact: true })).toBeVisible();
  await expect(menu.getByText("Heading 2", { exact: true })).toBeVisible();
  await expect(menu.getByText("Heading 3", { exact: true })).toBeVisible();
  await expect(menu.getByText("Code background", { exact: true })).toBeVisible();
  await expect(menu.getByText("Heading 1 / section", { exact: true })).toHaveCount(0);
  await expect(menu.getByText("Heading 2 / subsection", { exact: true })).toHaveCount(0);
  await expect(menu.getByText("Heading 3 / subsubsection", { exact: true })).toHaveCount(0);
  await expect(menu.locator('input[type="color"]').first()).toHaveCSS("border-top-width", "0px");

  const geometry = await page.evaluate(() => {
    const summary = document.querySelector(".markdown-style-menu > summary");
    const editor = document.querySelector(".markdown-style-editor");
    if (!(summary instanceof HTMLElement) || !(editor instanceof HTMLElement)) {
      throw new Error("Markdown style menu geometry is unavailable");
    }
    const summaryBounds = summary.getBoundingClientRect();
    const editorBounds = editor.getBoundingClientRect();
    return {
      summaryBottom: summaryBounds.bottom,
      editorTop: editorBounds.top,
      editorLeft: editorBounds.left,
      editorRight: editorBounds.right,
      viewportWidth: window.innerWidth,
    };
  });

  expect(geometry.editorTop).toBeGreaterThanOrEqual(geometry.summaryBottom);
  expect(geometry.editorLeft).toBeGreaterThanOrEqual(0);
  expect(geometry.editorRight).toBeLessThanOrEqual(geometry.viewportWidth);
});

test("animates the palette editor below its palette in fullscreen", async ({ page }) => {
  await gotoStarterPage(page);
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
  await expect(page.locator(".notebook-app.is-canvas-fullscreen")).toBeVisible();
  await expect(page.locator(".notebook-app[data-fullscreen-phase='open']")).toBeVisible();
  await page.getByRole("button", { name: "Pen", exact: true }).click();

  await page.evaluate(() => {
    const editor = document.querySelector(".palette-editor");
    if (!(editor instanceof HTMLElement)) throw new Error("Palette editor is missing");
    const animationNames: string[] = [];
    editor.addEventListener("animationstart", (event) => animationNames.push(event.animationName));
    (
      window as Window & { __paletteEditorAnimationNames?: string[] }
    ).__paletteEditorAnimationNames = animationNames;
  });

  await page.getByRole("button", { name: "Use ink color #9ca3af", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "pen palette color editor", exact: true });
  await expect(editor).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as Window & { __paletteEditorAnimationNames?: string[] }
          ).__paletteEditorAnimationNames?.includes("floating-menu-open") ?? false,
      ),
    )
    .toBe(true);

  const palette = page.getByRole("group", { name: "Ink style", exact: true });
  const paletteBounds = (await palette.boundingBox())!;
  await expect
    .poll(async () => (await editor.boundingBox())?.y ?? 0)
    .toBeGreaterThanOrEqual(paletteBounds.y + paletteBounds.height);
  const editorBounds = (await editor.boundingBox())!;
  expect(Math.abs(editorBounds.x - paletteBounds.x)).toBeLessThan(2);
  expect(editorBounds.y).toBeGreaterThanOrEqual(paletteBounds.y + paletteBounds.height);
  expect(editorBounds.x).toBeGreaterThan(8);
  const glassStyle = await editor.evaluate((element) => {
    const style = getComputedStyle(element);
    return { backdropFilter: style.backdropFilter, backgroundImage: style.backgroundImage };
  });
  expect(glassStyle.backdropFilter).toContain("blur");
  expect(glassStyle.backgroundImage).toContain("linear-gradient");

  await page.getByRole("button", { name: "Use ink color #9ca3af", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as Window & { __paletteEditorAnimationNames?: string[] }
          ).__paletteEditorAnimationNames?.includes("floating-menu-close") ?? false,
      ),
    )
    .toBe(true);
  await expect(editor).toBeHidden();
});

test("opens the fullscreen radial toolbar after a long press and blocks context menus", async ({
  page,
}) => {
  await gotoStarterPage(page);
  const canvas = page.getByLabel("Infinite page canvas");
  await expect(canvas).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Long-press radial toolbar", exact: true }),
  ).toHaveCount(0);

  const contextMenuWasPrevented = await canvas.evaluate((surface) => {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    surface.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(contextMenuWasPrevented).toBe(true);

  // The radial toolbar is a setting that starts enabled.
  const settings = page.locator(".section-settings > summary");
  await settings.click();
  await expect(page.getByRole("checkbox", { name: "Radial toolbar", exact: true })).toBeChecked();
  await settings.click();
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
  await expect(page.locator(".notebook-app.is-canvas-fullscreen")).toBeVisible();
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  await page.getByRole("button", { name: "Use ink color #fb923c", exact: true }).click();
  await page.getByLabel("Ink thickness", { exact: true }).fill("30");

  const bounds = await canvas.boundingBox();
  if (bounds === null) throw new Error("Canvas bounds are unavailable");
  const radialX = bounds.x + bounds.width / 2;
  const radialY = bounds.y + bounds.height / 2;
  const ink = page.locator("[data-canvas-element-id].kind-ink");
  const inkCount = await ink.count();
  await drag(page, radialX - 140, radialY - 82, 280, 0);
  await expect(ink).toHaveCount(inkCount + 1);
  await page.mouse.move(radialX, radialY);
  await page.mouse.down();
  await page.waitForTimeout(LONG_PRESS_MS);
  const radialMenu = page.getByRole("dialog", {
    name: "Long-press radial toolbar",
    exact: true,
  });
  await expect(radialMenu).toBeVisible();
  await expect
    .poll(() => radialMenu.evaluate((menu) => getComputedStyle(menu).transform))
    .toBe("none");
  const radialOpeningComposition = await radialMenu.evaluate((menu) => {
    const glass = menu.querySelector(".canvas-radial-menu__glass-layer");
    if (glass === null) throw new Error("Radial glass layer is unavailable");
    const menuStyle = getComputedStyle(menu);
    const glassStyle = getComputedStyle(glass);
    return {
      glassAnimationName: glassStyle.animationName,
      glassOpacity: glassStyle.opacity,
      menuAnimationName: menuStyle.animationName,
    };
  });
  expect(radialOpeningComposition.menuAnimationName).toBe("none");
  expect(radialOpeningComposition.glassAnimationName).toBe("canvas-radial-menu-glass-open");
  expect(radialOpeningComposition.glassOpacity).toBe("1");
  await expect(radialMenu.getByRole("button", { name: /Choose text tool/ })).toBeVisible();
  await expect(radialMenu.getByRole("button", { name: /Choose laser tool/ })).toBeVisible();
  await expect(radialMenu.getByRole("button", { name: /Radial color/ })).toHaveCount(6);
  await expect(radialMenu.locator(".canvas-radial-menu__sector-shape")).toHaveCount(11);
  // Tools are icons, not labels, in the inner ring; colors take the outer ring.
  await expect(radialMenu.locator(".canvas-radial-menu__tool .tool-icon")).toHaveCount(5);
  await expect(radialMenu.locator(".canvas-radial-menu__tool text")).toHaveCount(0);
  const ringOrder = await radialMenu.evaluate((menu) => {
    const shapeOf = (selector: string) =>
      menu.querySelector<SVGPathElement>(`${selector} .canvas-radial-menu__sector-shape`)!;
    const pen = shapeOf('[aria-label="Choose pen tool in radial toolbar"]');
    const color = shapeOf(".canvas-radial-menu__color");
    // Both sit straight up from the center; check which ring holds each radius.
    return {
      penInner: pen.isPointInFill(new DOMPoint(0, -38)),
      penOuter: pen.isPointInFill(new DOMPoint(0, -85)),
      colorOuter: color.isPointInFill(new DOMPoint(0, -85)),
    };
  });
  expect(ringOrder).toEqual({ penInner: true, penOuter: false, colorOuter: true });
  await expect(
    radialMenu.getByRole("button", { name: "Choose pen tool in radial toolbar" }),
  ).toHaveAttribute("data-radial-angle", "-90");
  await page.mouse.up();
  expect(
    await radialMenu.evaluate(
      (menu, point) => {
        const topCanvasLayer = document
          .elementsFromPoint(point.x, point.y)
          .find(
            (element) =>
              element.closest(".canvas-radial-menu") !== null ||
              element.closest("[data-canvas-element-id]") !== null,
          );
        return topCanvasLayer !== undefined && menu.contains(topCanvasLayer);
      },
      { x: radialX, y: radialY - 82 },
    ),
  ).toBe(true);

  const penSector = radialMenu.getByRole("button", {
    name: "Choose pen tool in radial toolbar",
  });
  const selectedToolSector = radialMenu.locator(".canvas-radial-menu__tool.is-active");
  await expect(selectedToolSector).toHaveCount(1);
  const glassLayer = radialMenu.locator(".canvas-radial-menu__glass-layer");
  await expect(glassLayer).toHaveCount(1);
  const glassLayerStyle = await glassLayer.evaluate((glass) => {
    const style = getComputedStyle(glass);
    return { background: style.background, backdropFilter: style.backdropFilter };
  });
  expect(glassLayerStyle.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(glassLayerStyle.backdropFilter).toContain("blur");

  const colorSector = radialMenu.getByRole("button", { name: /Radial color/ }).first();
  const colorSectorStyle = await colorSector
    .locator(".canvas-radial-menu__sector-shape")
    .evaluate((shape) => {
      const style = getComputedStyle(shape);
      return { fill: style.fill, filter: style.filter, backdropFilter: style.backdropFilter };
    });
  expect(colorSectorStyle.fill).not.toBe("rgba(0, 0, 0, 0)");
  expect(colorSectorStyle.filter).toBe("none");
  expect(colorSectorStyle.backdropFilter).toBe("none");
  await colorSector.hover();
  const sectorGlow = radialMenu.locator(".canvas-radial-menu__sector-glow");
  await expect(sectorGlow).toBeVisible();
  const glowStyle = await sectorGlow.evaluate((glow) => {
    const style = getComputedStyle(glow);
    return { filter: style.filter, transitionDuration: style.transitionDuration };
  });
  expect(glowStyle.filter).not.toBe("none");
  expect(glowStyle.transitionDuration).toBe("0s");

  await penSector.click();
  await expect(page.getByRole("button", { name: "Pen", exact: true })).toHaveClass(/is-active/);

  // Disabling the setting stops the long-press from opening the radial toolbar.
  await page.getByRole("button", { name: "Exit fullscreen", exact: true }).click();
  await settings.click();
  const radialSetting = page.getByRole("checkbox", { name: "Radial toolbar", exact: true });
  await radialSetting.press("Space");
  await expect(radialSetting).not.toBeChecked();
  await settings.click();
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
  await expect(page.locator(".notebook-app.is-canvas-fullscreen")).toBeVisible();
  await expect(radialMenu).toHaveCount(0);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(LONG_PRESS_MS);
  await page.mouse.up();
  await expect(radialMenu).toHaveCount(0);
});

/**
 * Routes image uploads once; each hold catches the next upload until released or failed. Releasing
 * resolves once the page has received the upload's response.
 */
async function controlUploads(page: Page) {
  let hold:
    | {
        readonly caught: () => void;
        readonly outcome: Promise<boolean>;
        readonly answered: () => void;
      }
    | undefined;
  await page.route("**/api/pages/*/*/assets", async (route) => {
    const current = hold;
    if (route.request().method() !== "PUT" || current === undefined) return route.fallback();
    hold = undefined;
    current.caught();
    if (await current.outcome) {
      await route.fulfill({ status: 500, json: { error: "Could not store image asset" } });
    } else {
      await route.continue();
    }
    await route.request().response();
    current.answered();
  });
  return () => {
    let caught: () => void = () => undefined;
    let release: (fail: boolean) => void = () => undefined;
    let answered: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      caught = resolve;
    });
    const outcome = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    const response = new Promise<void>((resolve) => {
      answered = resolve;
    });
    hold = { caught, outcome, answered };
    return {
      started,
      release: async (fail = false) => {
        release(fail);
        await response;
      },
    };
  };
}

test("commits delayed clipboard pastes on top of concurrent edits", async ({ browser }) => {
  const leftContext = await browser.newContext();
  const rightContext = await browser.newContext();
  const left = await leftContext.newPage();
  const right = await rightContext.newPage();
  const errors: Error[] = [];
  left.on("pageerror", (error) => errors.push(error));
  try {
    await gotoStarterPage(left);
    await expect(left.getByText("Synced", { exact: true })).toBeVisible();
    await openNewPage(left);
    await expect(left.getByText("Synced", { exact: true })).toBeVisible();
    await right.goto(left.url());
    await expect(right.getByText("Synced", { exact: true })).toBeVisible();
    const canvas = left.getByLabel("Infinite page canvas");
    const bounds = (await canvas.boundingBox())!;
    const leftImages = left.locator("[data-canvas-element-id].kind-image");
    const leftInk = left.locator("[data-canvas-element-id].kind-ink");
    const leftMarkdown = left.locator("[data-canvas-element-id].kind-markdown");
    const rightImages = right.locator("[data-canvas-element-id].kind-image");
    const holdUploads = await controlUploads(left);
    const rightInk = right.locator("[data-canvas-element-id].kind-ink");

    await left.getByRole("button", { name: "Text", exact: true }).click();
    await left.mouse.click(bounds.x + 420, bounds.y + 140);
    await left.keyboard.insertText("# Pasted note");
    await left.keyboard.press("Escape");
    await left.getByRole("button", { name: "Select", exact: true }).click();
    await left.mouse.move(bounds.x + 180, bounds.y + 140);
    await pasteImage(left, { name: "clipboard.png", width: 4, height: 3, color: "#2f7d6d" });
    await expect(leftImages).toHaveCount(1);
    await expect(rightImages).toHaveCount(1);

    // Paste the image and note while the upload is held, then edit locally, remotely and copy.
    await canvas.focus();
    await left.keyboard.press("Control+a");
    await left.keyboard.press("Control+c");
    const delayed = holdUploads();
    await left.keyboard.press("Control+v");
    await delayed.started;
    await left.getByRole("button", { name: "Pen", exact: true }).click();
    await drag(left, bounds.x + 200, bounds.y + 420, 120, 24);
    await right.getByRole("button", { name: "Pen", exact: true }).click();
    const rightBounds = (await right.getByLabel("Infinite page canvas").boundingBox())!;
    await drag(right, rightBounds.x + 200, rightBounds.y + 520, 120, 24);
    await expect(leftInk).toHaveCount(2);
    await left.getByRole("button", { name: "Select", exact: true }).click();
    await leftInk.first().click();
    await expect(left.locator(".canvas-element.is-selected")).toHaveCount(1);
    await canvas.focus();
    await left.keyboard.press("Control+c");
    await expect(leftImages).toHaveCount(1);
    await expect(leftMarkdown).toHaveCount(1);
    await delayed.release();

    await expect(leftImages).toHaveCount(2);
    await expect(leftMarkdown.filter({ hasText: "Pasted note" })).toHaveCount(2);
    await expect(leftInk).toHaveCount(2);
    await expect(rightImages).toHaveCount(2);
    await expect(rightInk).toHaveCount(2);

    await canvas.focus();
    await left.keyboard.press("Control+z");
    await expect(leftImages).toHaveCount(1);
    await expect(leftMarkdown).toHaveCount(1);
    await expect(leftInk).toHaveCount(2);
    await expect(rightInk).toHaveCount(2);
    await left.keyboard.press("Control+v");
    await expect(leftInk).toHaveCount(3);
    await expect(leftImages).toHaveCount(1);

    // A failed upload adds nothing, including the Markdown prepared alongside it.
    await left.keyboard.press("Control+a");
    const failing = holdUploads();
    await left.keyboard.press("Control+d");
    await failing.started;
    await failing.release(true);
    await expect(left.locator(".operation-failure-notification")).toBeVisible();
    await settleFrames(left);
    await expect(leftImages).toHaveCount(1);
    await expect(leftMarkdown).toHaveCount(1);
    await expect(leftInk).toHaveCount(3);

    // Leaving the page during an upload abandons the duplicate on both pages.
    await leftImages.first().click();
    await canvas.focus();
    const navigating = holdUploads();
    await left.keyboard.press("Control+d");
    await navigating.started;
    const pages = left.locator(".page-list > li > .page-select");
    const pasteTarget = (await pages.count()) - 1;
    const pasteUrl = left.url();
    const sourceId = await leftImages.first().getAttribute("data-canvas-element-id");
    await pages.first().click();
    await expect(left).not.toHaveURL(pasteUrl);
    await expect(left.locator(`[data-canvas-element-id="${sourceId}"]`)).toHaveCount(0);
    await expect(left.getByLabel("Infinite page canvas")).toBeVisible();
    const otherImages = await leftImages.count();
    await navigating.release();
    await settleFrames(left);
    await expect(leftImages).toHaveCount(otherImages);
    await pages.nth(pasteTarget).click();
    await expect(leftInk).toHaveCount(3);
    await expect(leftImages).toHaveCount(1);
    await expect(rightImages).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally {
    await leftContext.close();
    await rightContext.close();
  }
});

test("abandons a delayed paste when the client becomes read-only", async ({ page }) => {
  // Present this browser as a LAN client so a stopped host makes it read-only.
  await page.route("**/api/auth/status", async (route) => {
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
  await page.routeWebSocket("**/sync/**", (socket) => {
    sockets.add(socket);
    const server = socket.connectToServer();
    socket.onMessage((frame) => server.send(frame));
    server.onMessage((frame) => socket.send(frame));
  });
  const holdUploads = await controlUploads(page);
  await gotoStarterPage(page);
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  await openNewPage(page);
  const canvas = page.getByLabel("Infinite page canvas");
  const bounds = (await canvas.boundingBox())!;
  const images = page.locator("[data-canvas-element-id].kind-image");
  await page.mouse.move(bounds.x + 180, bounds.y + 140);
  await pasteImage(page, { name: "clipboard.png", width: 4, height: 3, color: "#2f7d6d" });
  await expect(images).toHaveCount(1);

  await canvas.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  const upload = holdUploads();
  await page.keyboard.press("Control+v");
  await upload.started;
  for (const socket of sockets) await socket.close({ code: 4401, reason: "Host stopped" });
  await expect(page.getByLabel("Read-only page canvas")).toBeVisible();
  await upload.release();
  await settleFrames(page);
  await expect(images).toHaveCount(1);
});

test("floats a growing palette in fullscreen and pages it in the radial toolbar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await gotoStarterPage(page);
  await openNewPage(page);
  await page.getByRole("button", { name: "Pen", exact: true }).click();

  // The toolbar strip keeps its width however many colors are added, and scrolls instead.
  const strip = page.getByRole("group", { name: "Ink colors", exact: true });
  const add = page.getByRole("button", { name: "Add ink color", exact: true });
  let cappedWidth = 0;
  for (let count = 7; count <= 13; count += 1) {
    await add.click();
    await expect(strip.getByRole("button")).toHaveCount(count);
    if (count === 9) cappedWidth = (await strip.boundingBox())!.width;
  }
  await page.keyboard.press("Escape");
  expect((await strip.boundingBox())!.width).toBeCloseTo(cappedWidth, 0);
  expect(await strip.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);

  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
  await expect(page.locator(".notebook-app[data-fullscreen-phase='open']")).toBeVisible();
  await page.getByRole("button", { name: "Float palette", exact: true }).click();
  const floating = page.getByRole("dialog", { name: "Floating color palette", exact: true });
  await expect(floating).toHaveClass(/\bis-open\b/);
  await expect(strip).toHaveCount(0);
  const floatingSwatches = floating
    .getByRole("group", { name: "Floating ink colors", exact: true })
    .getByRole("button", { name: /^(Use|Edit) ink color/ });
  await expect(floatingSwatches).toHaveCount(13);
  // Twelve per column, then the vertical panel wraps into a second column.
  const firstSwatch = (await floatingSwatches.nth(0).boundingBox())!;
  const thirteenthSwatch = (await floatingSwatches.nth(12).boundingBox())!;
  expect(thirteenthSwatch.x).toBeGreaterThan(firstSwatch.x + firstSwatch.width);

  // Dragging the grip moves the panel, and the position is remembered in this browser.
  const handle = floating.getByRole("button", { name: "Move floating palette", exact: true });
  const before = (await floating.boundingBox())!;
  const grip = (await handle.boundingBox())!;
  await drag(page, grip.x + grip.width / 2, grip.y + grip.height / 2, 260, 180);
  await expect.poll(async () => (await floating.boundingBox())!.x).toBeGreaterThan(before.x + 200);
  expect(
    await page.evaluate(() => localStorage.getItem("squillpad:floating-palette:v1")),
  ).toContain('"floating":true');

  // Choosing a color, then choosing it again, opens its editor beside the panel.
  await floatingSwatches.nth(3).click();
  await expect(floatingSwatches.nth(3)).toHaveAttribute("aria-pressed", "true");
  await floatingSwatches.nth(3).click();
  const editor = page.getByRole("dialog", { name: "pen palette color editor", exact: true });
  await expect(editor).toBeVisible();
  const panelBounds = (await floating.boundingBox())!;
  await expect
    .poll(async () => (await editor.boundingBox())!.x)
    .toBeGreaterThanOrEqual(panelBounds.x + panelBounds.width);
  await floatingSwatches.nth(3).click();
  await expect(editor).toBeHidden();

  await floating.getByRole("button", { name: "Lay out palette horizontally", exact: true }).click();
  await expect(floating).toHaveClass(/is-horizontal/);

  // With more than twelve colors, the radial ring shows eleven plus a next-page sector.
  const canvas = page.getByLabel("Infinite page canvas");
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(LONG_PRESS_MS);
  const radialMenu = page.getByRole("dialog", { name: "Long-press radial toolbar", exact: true });
  await expect(radialMenu).toBeVisible();
  await page.mouse.up();
  const radialColors = radialMenu.getByRole("button", { name: /^Radial color/ });
  await expect(radialColors).toHaveCount(11);
  await expect(radialMenu.locator(".canvas-radial-menu__color.is-active")).toHaveCount(1);
  await radialMenu.getByRole("button", { name: /^Show more radial colors/ }).click();
  await expect(radialColors).toHaveCount(2);
  await radialColors.nth(1).click();
  await expect(radialMenu).toBeHidden();
  await expect(floatingSwatches.nth(12)).toHaveAttribute("aria-pressed", "true");

  await floating.getByRole("button", { name: "Dock palette in the toolbar", exact: true }).click();
  await expect(floating).toBeHidden();
  await expect(page.getByRole("group", { name: "Ink colors", exact: true })).toBeVisible();
});
