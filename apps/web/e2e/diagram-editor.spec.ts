import { randomUUID } from "node:crypto";
import {
  DEFAULT_PROFILE_SETTINGS,
  diagramCatalogEntry,
  elementBounds,
  fitElementsInLayout,
  instantiateDiagramPreset,
  nativeDiagramAdapter,
  projectDiagram,
  reconstructNativeDiagram,
  type ShapeCanvasRecord,
} from "@squillpad/core-model";
import {
  createPageDocument,
  materializePageDocument,
  PageSyncClient,
} from "@squillpad/synchronization";
import {
  canvasOf,
  canonicalPage,
  expect,
  expectSaved,
  HOST,
  type Locator,
  openNewPage,
  openToolbarMenu,
  pageElements,
  reopenHost,
  test,
} from "./support";
import {
  addModule,
  closeDirty,
  editDiagram,
  editorButton,
  openEditor,
  selectMember,
} from "./diagram-support";

test("QHD: a live diagram reservation prevents racing Apply and recovers when released", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  await openNewPage(page);
  const route = new URL(page.url()).hash.split("/");
  const { synchronizationGeneration } = await (
    await page.request.get(`${HOST}/api/sync/status`)
  ).json();
  const seed = new PageSyncClient({
    document: createPageDocument(),
    pageId: route[6]!,
    projectId: route[2]!,
    synchronizationGeneration,
    serverUrl: `${HOST.replace("http", "ws")}/sync`,
    disableIndexedDb: true,
  });
  try {
    await expect.poll(() => seed.status).toBe("synchronized");
    const groupId = randomUUID();
    const revision = randomUUID();
    const graph = {
      version: 1 as const,
      items: instantiateDiagramPreset(diagramCatalogEntry("rectangle")!).items,
    };
    const records: ShapeCanvasRecord[] = projectDiagram(
      graph,
      [200, 200],
      nativeDiagramAdapter(graph),
    ).map((member, z) => ({
      kind: "shape",
      ...member.native,
      id: randomUUID(),
      groupId,
      z,
      diagram: {
        partKey: member.partKey,
        ...(member.source ? { source: member.source, revision } : {}),
      },
    }));
    const inserted = await seed.requestDiagram({
      action: "mutate",
      changes: [{ groupId, revision: null, records }],
    });
    if (inserted.kind !== "mutated") throw new Error("Missing insertion result");
    const committedRevision = inserted.revisions[groupId]!;
    const lease = await seed.requestDiagram({
      action: "acquire",
      groupId,
      revision: committedRevision,
    });
    if (lease.kind !== "lease") throw new Error("Missing lease");
    await expect(pageElements(page)).toHaveCount(records.length);
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.locator(`[data-canvas-element-id="${records[0]!.id}"]`).click();
    await page.getByLabel("Diagrams", { exact: true }).click();
    await page.getByRole("button", { name: "Edit diagram…" }).click();
    const editor = page.getByRole("dialog", { name: "Diagram editor" });
    await expect(editor).toHaveAttribute("data-dialog-phase", "open");
    await expect(editor.getByText(/reserved by Host/)).toBeVisible();
    await addModule(page, "Rectangle");
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(editor.getByRole("alert")).toContainText("reserved by Host");
    await seed.requestDiagram({ action: "release", groupId, token: lease.lease.token });
    await expect(editor.getByText("Diagram reserved for editing", { exact: true })).toBeAttached();
    await page.context().setOffline(true);
    await expect(editor.getByText(/Page offline\. Continue editing/)).toBeVisible();
    await addModule(page, "Rectangle");
    await page.context().setOffline(false);
    await expect(editor.getByText("Diagram reserved for editing", { exact: true })).toBeAttached();
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expectSaved(page, (saved) => {
      const diagram = reconstructNativeDiagram(
        saved.canvas.filter((record) => record.groupId === groupId),
      );
      return (
        diagram.revision !== committedRevision && diagram.document.items.length > graph.items.length
      );
    });

    async function reopenDiagram() {
      await page.getByRole("button", { name: "Select", exact: true }).click();
      await page.locator(`[data-canvas-element-id="${records[0]!.id}"]`).click();
      await page.getByLabel("Diagrams", { exact: true }).click();
      await page.getByRole("button", { name: "Edit diagram…" }).click();
      await expect(editor).toHaveAttribute("data-dialog-phase", "open");
    }
    await reopenDiagram();
    await expect(editor.getByText("Diagram reserved for editing", { exact: true })).toBeAttached();
    await addModule(page, "Rectangle");
    await closeDirty(page, "Keep draft");
    const current = reconstructNativeDiagram(
      materializePageDocument(seed.document).canvas.filter((record) => record.groupId === groupId),
    );
    await expect
      .poll(async () => {
        const status = await seed.requestDiagram({ action: "status", groupId });
        return status.kind === "status" && status.reservation === undefined;
      })
      .toBe(true);
    await seed.requestDiagram({
      action: "mutate",
      changes: [
        {
          groupId,
          revision: current.revision,
          records: current.members.map((member) => ({
            ...member,
            position: [member.position[0] + 10, member.position[1]],
          })),
        },
      ],
    });
    await expectSaved(
      page,
      (saved) =>
        reconstructNativeDiagram(saved.canvas.filter((record) => record.groupId === groupId))
          .revision !== current.revision,
    );
    await reopenDiagram();
    await expect(editor.getByText(/earlier diagram revision/)).toBeVisible();
    await expect(editor.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
    await editor.getByRole("button", { name: "Save as new draft" }).click();
    await expect(editor).toHaveCount(0);
    await openEditor(page);
    await expect(editor.getByRole("status").first()).toContainText("Recovered draft");
    await closeDirty(page, "Discard draft");
  } finally {
    await page.context().setOffline(false);
    seed.destroy();
    seed.document.destroy();
  }
});

test("FHD: light editor menu, keyboard selection, local undo and discard", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await openNewPage(page);
  const menu = page.locator(".canvas-diagram-menu");
  await page.getByLabel("Diagrams", { exact: true }).click();
  await expect(menu).toHaveAttribute("data-menu-phase", "open");
  await expect(menu.getByRole("button", { name: "Edit diagram…" })).toBeDisabled();
  await canvasOf(page).click({ position: { x: 200, y: 180 } });
  await expect(menu).not.toHaveAttribute("open", "");
  const editor = await openEditor(page);
  await expect(editor.getByRole("button", { name: "Insert", exact: true })).toBeDisabled();
  await addModule(page, "Rectangle");
  await expect(editor.locator(".diagram-selection-outline")).toHaveCount(1);
  const fill = editor.getByLabel("Fill", { exact: true });
  const palette = editor.getByRole("group", { name: "Fill palette" });
  await fill.focus();
  await page.keyboard.press("Enter");
  await expect(fill.locator("..")).toHaveAttribute("data-menu-phase", "open");
  await expect(
    palette.getByRole("button", { name: "Select palette color #ffffff" }),
  ).toHaveAttribute("aria-pressed", "true");
  await testInfo.attach("light-palette", {
    body: await page.screenshot({ path: testInfo.outputPath("light-palette.png") }),
    contentType: "image/png",
  });
  await page.keyboard.press("Escape");
  await expect(palette).not.toBeVisible();
  await expect(fill).toBeFocused();
  await editor.locator(".diagram-editor-surface").focus();
  await testInfo.attach("light-editor", {
    body: await page.screenshot({ path: testInfo.outputPath("editor.png") }),
    contentType: "image/png",
  });
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+z");
  await expect(editor.locator(".diagram-selection-outline")).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(editor.locator(".diagram-editor-surface [data-diagram-item]")).toHaveCount(0);
  await page.keyboard.press("Control+Shift+z");
  await expect(editor.locator(".diagram-editor-surface [data-diagram-item]")).toHaveCount(1);
  await editor.getByRole("button", { name: "Inspector", exact: true }).click();
  await expect(editor.getByRole("complementary", { name: "Diagram inspector" })).toHaveCount(0);
  await editor.getByRole("button", { name: "Inspector", exact: true }).click();
  await editor.getByRole("button", { name: "Fit", exact: true }).click();
  await page.keyboard.press("Escape");
  const confirmation = page.getByRole("alertdialog", { name: "Close diagram?" });
  await expect(confirmation).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);
  await closeDirty(page, "Discard draft");
  await expect(pageElements(page)).toHaveCount(0);
  const fresh = await openEditor(page);
  await expect(fresh.locator(".diagram-editor-surface [data-diagram-item]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(fresh).toHaveCount(0);
});

test("QHD: dark editor restores a composite draft after interruption", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  await openNewPage(page);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  const editor = await openEditor(page);
  // Fail the next draft transaction only, then verify the in-memory graph can be saved on retry.
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (this.name === "drafts") {
        IDBObjectStore.prototype.put = original;
        throw new DOMException("Simulated draft storage failure", "QuotaExceededError");
      }
      return original.call(this, value, key);
    };
  });
  await editor.getByRole("searchbox").fill("Transformer encoder");
  await editor.getByRole("button", { name: "Transformer encoder", exact: true }).click();
  await page.keyboard.press("Enter");
  await expect(editor.getByRole("alert")).toContainText("Local draft storage failed");
  await editor.getByRole("button", { name: "Retry save" }).click();
  await expect(editor.getByRole("status").first()).toContainText("Draft saved locally");
  const drawing = editor.locator(".diagram-editor-surface [data-diagram-item]");
  const count = await drawing.count();
  expect(count).toBeGreaterThan(1);
  await editor.getByRole("button", { name: "Fit", exact: true }).click();
  await expect(editor).toBeVisible();
  const surface = editor.locator(".diagram-editor-surface");
  const blueFill = surface.locator('path[fill*="#cfe3f7"]').first();
  await expect(editor.getByRole("button", { name: "Dark view" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(surface).toHaveCSS("background-color", "rgb(0, 0, 0)");
  const darkFill = await blueFill.evaluate((path) => getComputedStyle(path).fill);
  await editor.getByRole("button", { name: "Dark view" }).click();
  await expect(surface).toHaveCSS("background-color", "rgb(250, 251, 250)");
  const lightFill = await blueFill.evaluate((path) => getComputedStyle(path).fill);
  expect(darkFill).not.toBe(lightFill);
  await editor.getByRole("button", { name: "Dark view" }).click();
  await expect(blueFill).toHaveCSS("fill", darkFill);
  await testInfo.attach("dark-editor", {
    body: await page.screenshot({ path: testInfo.outputPath("editor.png") }),
    contentType: "image/png",
  });
  await page.reload();
  await expect(canvasOf(page)).toBeVisible();
  const restored = await openEditor(page);
  await expect(restored.getByRole("status").first()).toContainText("Recovered draft");
  await expect(drawing).toHaveCount(count);
  await closeDirty(page, "Keep draft");
  await expect(pageElements(page)).toHaveCount(0);
  await openEditor(page);
  await expect(drawing).toHaveCount(count);
  await closeDirty(page, "Discard draft");
});

test("UWQHD: reduced motion, pointer placement, panning and zoom", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
  await editor.getByRole("searchbox").fill("matrix");
  await editor.getByRole("button", { name: "Matrix", exact: true }).click();
  await surface.click({ position: { x: 300, y: 240 } });
  await expect(editor.locator(".diagram-selection-outline")).toHaveCount(1);
  const fill = editor.getByLabel("Cell fill", { exact: true });
  await fill.click();
  const palette = editor.getByRole("group", { name: "Cell fill palette" });
  await expect(fill.locator("..")).toHaveAttribute("data-menu-phase", "open");
  await palette.getByRole("button", { name: "Done" }).click();
  await expect(palette).not.toBeVisible();
  const initial = await surface.getAttribute("viewBox");
  await editor.getByRole("button", { name: "Pan", exact: true }).click();
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + 450, box.y + 350);
  await page.mouse.down();
  await page.mouse.move(box.x + 550, box.y + 400, { steps: 4 });
  await page.mouse.up();
  await expect(surface).not.toHaveAttribute("viewBox", initial!);
  await editor.getByRole("button", { name: "Zoom in" }).click();
  await expect(editor.getByLabel("Zoom", { exact: true })).toHaveText("120%");
  await editor.getByRole("button", { name: "Library", exact: true }).click();
  await expect(editor.getByRole("complementary", { name: "Module library" })).toHaveCount(0);
  await testInfo.attach("ultrawide-editor", {
    body: await page.screenshot({ path: testInfo.outputPath("editor.png") }),
    contentType: "image/png",
  });
  await closeDirty(page, "Discard draft");
});

test("FHD: Insert and Apply retain drafts on rejection and clear them on acceptance", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "New page", exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const fixturePath = "/e2e/diagram-editor-fixture.ts";
    const { mountDiagramEditorFixture } = await import(fixturePath);
    mountDiagramEditorFixture();
  });
  const fixture = page.locator("#diagram-editor-fixture");
  const editor = page.getByRole("dialog", { name: "Diagram editor" });
  async function openCommand(name: string) {
    await fixture.getByLabel("Diagrams", { exact: true }).click();
    await fixture.getByRole("button", { name, exact: true }).click();
    await expect(editor).toHaveAttribute("data-dialog-phase", "open");
  }
  async function commitWithRetry(action: "Insert" | "Apply", identity: string) {
    const control = editor.getByRole("button", { name: action, exact: true });
    await control.click();
    await expect(editor.getByRole("alert")).toContainText("Simulated host rejection");
    await expect(fixture).toHaveAttribute("data-draft", "saved");
    await expect(editor).toBeVisible();
    await control.click();
    await expect(editor).toHaveCount(0);
    await expect(fixture).toHaveAttribute("data-accepted", identity);
    await expect(fixture).toHaveAttribute("data-draft", "cleared");
  }
  await openCommand("New diagram…");
  await addModule(page, "Rectangle");
  await commitWithRetry("Insert", "new");
  await openCommand("Edit diagram…");
  await expect(editor.locator(".diagram-editor-surface [data-diagram-item]")).toHaveCount(1);
  await commitWithRetry("Apply", "example");
  await fixture.getByRole("button", { name: "Set read-only" }).click();
  await expect(fixture.getByLabel("Diagrams", { exact: true })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("FHD: drag modules, mix grid and free placement, transform and edit nested groups", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  const surface = editor.locator(".diagram-editor-surface");
  const button = (name: string) => editorButton(editor, name);
  const field = (name: string) => editor.getByRole("spinbutton", { name, exact: true });
  await button("General shapes").click();
  await button("Snap grid").click();
  await button("Rectangle").dragTo(surface, { targetPosition: { x: 303, y: 244 } });
  await expect(field("X")).toHaveValue("210");
  await expect(surface).toHaveAttribute("data-tool", "place");
  await button("Rectangle").click();
  await surface.click({ position: { x: 513, y: 245 }, modifiers: ["Alt"] });
  await expect(field("X")).toHaveValue(/^41[234]$/);
  await button("Snap grid").click();
  await button("Select").click();
  await expect(field("Y")).toHaveValue(/^14[456]$/);
  const rect = (await surface.boundingBox())!;
  await page.mouse.move(rect.x + 530, rect.y + 260);
  await page.mouse.down();
  await page.mouse.move(rect.x + 580, rect.y + 260);
  await expect(surface.locator(".diagram-guide")).toHaveCount(1);
  await page.mouse.up();
  await expect(field("Y")).toHaveValue("150");
  const resize = (await surface.locator('[data-handle="resize"]').boundingBox())!;
  await page.mouse.move(resize.x + 6, resize.y + 6);
  await page.mouse.down();
  await page.keyboard.down("Shift");
  await page.mouse.move(resize.x + 66, resize.y + 6, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(field("Height")).toHaveValue("120");
  await page.keyboard.press("Control+z");
  await expect(field("Height")).toHaveValue("90");
  await button("To back").click();
  await expect(editor.locator(".diagram-object-list button").first()).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await button("To front").click();
  await surface.focus();
  await page.keyboard.press("Control+a");
  await button("Group").click();
  await button("Duplicate").click();
  await surface.focus();
  await page.keyboard.press("Control+a");
  await button("Group").click();
  await button("Mirror X").click();
  await button("Enter group").click();
  await editor.locator(".diagram-object-list button").first().click();
  await button("Enter group").click();
  await button("Connect").click();
  await surface.locator("[data-port]").first().click();
  await surface.click({ position: { x: 810, y: 470 } });
  await button("Select").click();
  await expect(surface.locator('[data-route="start"]')).toHaveAttribute("data-attachment", "port");
  const end = (await surface.locator('[data-route="end"]').boundingBox())!;
  expect(Math.abs(end.x + end.width / 2 - rect.x - 810)).toBeLessThan(1);
  expect(Math.abs(end.y + end.height / 2 - rect.y - 470)).toBeLessThan(1);
  await button("Undo").click();
  await editor.locator(".diagram-object-list button").first().click();
  await field("Width").fill("240");
  await field("Width").press("Enter");
  await expect(field("Width")).toHaveValue("240");
  await field("Scale by %").fill("150");
  await field("Scale by %").press("Enter");
  await expect(field("Width")).toHaveValue("360");
  await editor.locator(".diagram-section > summary", { hasText: "Ports" }).click();
  await button("Add port").click();
  await editor.getByLabel("Port name").fill("Residual");
  await editor.getByLabel("Port name").press("Enter");
  await expect(button("Residual")).toBeVisible();
  await button("Exit group").click();
  await button("Exit group").click();
  await expect(button("Exit group")).toHaveCount(0);
  await button("Ungroup").click();
  await button("Top").click();
  await page.screenshot({ path: testInfo.outputPath("layout.png") });
  await closeDirty(page, "Discard draft");
});

test("QHD: edit matrix dimensions, apply masks and author labeled free geometry", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  await openNewPage(page);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  const editor = await openEditor(page);
  const surface = editor.locator(".diagram-editor-surface");
  const button = (name: string) => editorButton(editor, name);
  await addModule(page, "Matrix");
  await editor.getByLabel("Rows", { exact: true }).fill("5");
  await editor.getByLabel("Rows", { exact: true }).press("Enter");
  const cells = surface.locator('[data-diagram-item] [data-diagram-geometry="rectangle"] path');
  await expect(cells).toHaveCount(20);
  await editor.getByLabel("Row axis").fill("Query");
  await expect(surface.getByText("Query")).toBeVisible();
  await expect(editor.getByLabel("Row axis")).toBeFocused();
  await editor.getByLabel("Row axis").press("Enter");
  await expect(surface.getByText("Query")).toBeVisible();
  await editor.getByRole("combobox", { name: "Mask pattern" }).click();
  await editor.getByRole("option", { name: "Diagonal" }).click();
  const fill = editor.getByLabel("Cell fill", { exact: true });
  const palette = editor.getByRole("group", { name: "Cell fill palette" });
  const sample = fill.locator(".diagram-color-sample");
  await fill.click();
  await palette.getByRole("button", { name: "Select palette color #fb923c" }).click();
  await expect(
    palette.getByRole("button", { name: "Select palette color #fb923c" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(palette.getByRole("textbox", { name: "Cell fill light hex color" })).toHaveValue(
    "#fb923c",
  );
  await page.screenshot({ path: testInfo.outputPath("dark-palette.png") });
  await button("Apply mask").click();
  await expect(palette).not.toBeVisible();
  await expect(editor.getByLabel("#diagonal color", { exact: true })).toBeVisible();
  await button("Fill cell").click();
  const matchesFill = async () =>
    expect(await sample.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
      await cells.first().evaluate((element) => getComputedStyle(element).fill),
    );
  await matchesFill();
  await button("Dark view").click();
  await matchesFill();
  await expect(cells.first()).toHaveCSS("fill", "rgb(251, 146, 60)");
  await fill.click();
  await expect(fill.locator("..")).toHaveAttribute("data-menu-phase", "open");
  await palette.getByRole("textbox", { name: "Cell fill light hex color" }).fill("#123456");
  await palette.getByRole("textbox", { name: "Cell fill light hex color" }).press("Enter");
  await page.screenshot({ path: testInfo.outputPath("light-preview-palette.png") });
  await page.keyboard.press("Escape");
  await expect(palette).not.toBeVisible();
  await expect(fill).toBeFocused();
  await button("Fill cell").click();
  await expect(cells.first()).toHaveCSS("fill", "rgb(18, 52, 86)");
  await matchesFill();
  await button("Dark view").click();
  await matchesFill();
  expect(await cells.nth(0).getAttribute("fill")).not.toEqual(
    await cells.nth(1).getAttribute("fill"),
  );
  await page.screenshot({ path: testInfo.outputPath("matrix.png") });
  for (const tool of ["Polyline", "Polygon"]) {
    await button(tool).click();
    for (const [x, y] of [
      [200, 200],
      [380, 300],
      [240, 400],
    ] as const)
      await surface.click({ position: { x, y } });
    await page.keyboard.press("Enter");
    await button("Select").click();
    await expect(surface.locator('[data-handle^="vertex"]')).toHaveCount(3);
  }
  await button("Dashed").click();
  await editor.getByLabel("Stroke width").fill("3");
  await editor.getByLabel("Stroke width").press("Enter");
  const polygon = surface.locator('[data-diagram-geometry="polygon"] path');
  await expect(polygon).toHaveAttribute("stroke-width", "3");
  await expect(polygon).toHaveAttribute("stroke-dasharray", "6 4");
  const stroke = editor.getByLabel("Stroke", { exact: true });
  await stroke.click();
  const strokePalette = editor.getByRole("group", { name: "Stroke palette" });
  await strokePalette.getByLabel("Stroke custom light color picker").fill("#2468ac");
  await strokePalette.getByRole("button", { name: "Done" }).click();
  await expect(strokePalette).not.toBeVisible();
  const strokeSample = stroke.locator(".diagram-color-sample");
  expect(await strokeSample.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
    await polygon.evaluate((element) => getComputedStyle(element).stroke),
  );
  const shapeFill = editor.getByLabel("Fill", { exact: true });
  await shapeFill.click();
  const shapePalette = editor.getByRole("group", { name: "Fill palette" });
  await shapePalette.getByRole("button", { name: "No fill" }).click();
  await expect(polygon).toHaveAttribute("fill", "none");
  await shapePalette.getByRole("textbox", { name: "Fill light hex color" }).press("Enter");
  await shapePalette.getByRole("button", { name: "Done" }).click();
  await expect(shapePalette).not.toBeVisible();
  expect(
    await shapeFill
      .locator(".diagram-color-sample")
      .evaluate((element) => getComputedStyle(element).backgroundColor),
  ).toBe(await polygon.evaluate((element) => getComputedStyle(element).fill));
  const text = editor.getByLabel("Label text");
  await text.fill("Temporary");
  await expect(surface.getByText("Temporary", { exact: true })).toBeVisible();
  await text.press("Escape");
  await expect(surface.getByText("Temporary", { exact: true })).toHaveCount(0);
  await text.fill("Q");
  await expect(surface.getByText("Q", { exact: true })).toBeVisible();
  await expect(text).toBeFocused();
  await text.press("Control+Enter");
  const renderedLabel = surface.getByText("Q", { exact: true });
  await button("Undo").click();
  await expect(renderedLabel).toHaveCount(0);
  await button("Redo").click();
  await expect(renderedLabel).toBeVisible();
  const inside = (await renderedLabel.boundingBox())!;
  expect(inside.width).toBeLessThan(150);
  const textColor = editor.getByLabel("Text color", { exact: true });
  await textColor.click();
  const textPalette = editor.getByRole("group", { name: "Text color palette" });
  await textPalette.getByRole("button", { name: "Select palette color #1e3a8a" }).click();
  await textPalette.getByRole("button", { name: "Done" }).click();
  await expect(textPalette).not.toBeVisible();
  const checkTextColor = async () =>
    expect(
      await textColor
        .locator(".diagram-color-sample")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    ).toBe(await renderedLabel.evaluate((element) => getComputedStyle(element).color));
  await checkTextColor();
  await button("Dark view").click();
  await checkTextColor();
  await expect(renderedLabel).toHaveCSS("color", "rgb(30, 58, 138)");
  await button("Dark view").click();
  await checkTextColor();
  await editor.getByRole("combobox", { name: "Position" }).click();
  await editor.getByRole("option", { name: "Above" }).click();
  await text.fill("Query projection");
  await expect(surface.getByText("Query projection")).toBeVisible();
  await expect(text).toBeFocused();
  await text.press("Control+Enter");
  const above = (await surface.getByText("Query projection").boundingBox())!;
  const rotate = (await surface.locator('[data-handle="rotate"]').boundingBox())!;
  expect(rotate.y + rotate.height).toBeLessThan(above.y);
  await surface.click({ position: { x: 50, y: 50 } });
  await page.mouse.click(above.x + above.width / 2, above.y + above.height / 2);
  await expect(surface.locator('[data-handle^="vertex"]')).toHaveCount(3);
  await button("Add text").click();
  await surface.click({ position: { x: 500, y: 500 } });
  const label = editor.getByLabel("Label text");
  await label.fill("Attention $QK$");
  await label.press("Control+Enter");
  await expect(surface.locator(".katex")).toHaveCount(1);
  await button("Rotate text").click();
  await editor.getByLabel("Angle °").fill("45");
  await editor.getByLabel("Angle °").press("Enter");
  await expect(surface.locator('g[transform*="rotate(45"]')).toHaveCount(1);
  await closeDirty(page, "Discard draft");
});

test("FHD: color variables recolor a mask, follow diagram colors and survive reopening", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  const surface = editor.locator(".diagram-editor-surface");
  const button = (name: string) => editorButton(editor, name);
  await addModule(page, "Attention mask");
  const cells = surface.locator('[data-diagram-geometry="rectangle"] path');
  const upper = cells.nth(5);
  const lower = cells.nth(30);
  const original = await lower.getAttribute("fill");

  const frame = editor.locator(".diagram-inspector-frame");
  await expect(frame).toHaveAttribute("data-scrollable", "");
  await expect(frame).not.toHaveAttribute("data-scrollbar-visible", "");
  const rail = (await frame.locator(".scroll-frame__rail").boundingBox())!;
  await page.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2);
  await expect(frame).toHaveAttribute("data-scrollbar-visible", "");
  await page.mouse.move(400, 300);
  await expect(frame).not.toHaveAttribute("data-scrollbar-visible", "");

  // The palette floats over the inspector without moving the settings under it.
  const labels = editor.locator(".diagram-section > summary", { hasText: "Labels" });
  const before = (await labels.boundingBox())!;
  const triu = editor.getByLabel("#triu color", { exact: true });
  const palette = editor.getByRole("group", { name: "#triu color palette" });
  await triu.click();
  await expect(triu.locator("..")).toHaveAttribute("data-menu-phase", "open");
  expect((await labels.boundingBox())!.y).toBe(before.y);
  const popup = (await palette.boundingBox())!;
  expect(popup.x + popup.width).toBeLessThanOrEqual(1920);
  expect(popup.y + popup.height).toBeLessThanOrEqual(1080);
  await palette.getByRole("button", { name: "Select palette color #1e3a8a" }).click();
  await expect(upper).toHaveCSS("fill", "rgb(30, 58, 138)");
  expect(await lower.getAttribute("fill")).toBe(original);
  await page.keyboard.press("Escape");
  await expect(palette).not.toBeVisible();

  const diagramColors = editor.locator(".diagram-colors-menu > summary");
  await diagramColors.click();
  await editor.getByLabel("New diagram color").fill("#accent");
  await editor.getByLabel("New diagram color").press("Enter");
  await triu.click();
  await palette.getByRole("button", { name: "#accent" }).click();
  await expect(upper).toHaveCSS("fill", "rgb(37, 99, 235)");
  await expect(palette.getByLabel("#triu color light hex color")).toHaveValue("#2563eb");
  await page.screenshot({ path: testInfo.outputPath("color-variables.png") });
  await page.keyboard.press("Escape");
  const accent = editor.getByLabel("#accent color", { exact: true });
  await expect(accent).not.toBeVisible();
  await diagramColors.click();
  await accent.click();
  await editor
    .getByRole("group", { name: "#accent color palette" })
    .getByRole("button", { name: "Select palette color #7f1d1d" })
    .click();
  await expect(upper).toHaveCSS("fill", "rgb(127, 29, 29)");
  // Escape closes the palette, then the menu holding it, and leaves the editor open.
  await page.keyboard.press("Escape");
  await expect(editor.getByRole("group", { name: "#accent color palette" })).not.toBeVisible();
  await expect(accent).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(accent).not.toBeVisible();

  // Values in each column share their edges although their keys differ in length.
  const edges = async (names: string[]) => {
    const boxes = await Promise.all(
      names.map((name) => editor.getByLabel(name, { exact: true }).boundingBox()),
    );
    return new Set(boxes.map((box) => `${Math.round(box!.x)}-${Math.round(box!.x + box!.width)}`));
  };
  expect((await edges(["Rows", "Cell width", "Gap", "Row axis"])).size).toBe(1);
  expect((await edges(["Columns", "Cell height", "Radius", "Column axis"])).size).toBe(1);

  // Added rows continue the mask.
  await editor.getByLabel("Rows", { exact: true }).fill("7");
  await editor.getByLabel("Rows", { exact: true }).press("Enter");
  await expect(cells).toHaveCount(42);
  expect(await cells.nth(41).getAttribute("fill")).toBe(original);

  await closeDirty(page, "Keep draft");
  await openEditor(page);
  await editor.locator(".diagram-object-list button").first().click();
  await expect(editor.getByLabel("#triu color", { exact: true })).toContainText("#accent");
  await diagramColors.click();
  await button("Remove #accent").click();
  await expect(upper).toHaveCSS("fill", "rgb(127, 29, 29)");
  await closeDirty(page, "Discard draft");
});

test("FHD: connect mirrored ports without snapping, edit handles and annotate", async ({
  page,
}, info) => {
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  const surface = editor.locator(".diagram-editor-surface");
  const button = (name: string) => editorButton(editor, name);
  const at = (x: number, y: number) => surface.click({ position: { x, y } });
  await button("General shapes").click();
  await button("Snap ports").click();
  await button("Snap edges").click();
  await button("Rectangle").click();
  await at(700, 240);
  await button("Rectangle").click();
  await at(120, 140);
  await button("Select").click();
  await button("Mirror X").click();
  const rect = (await surface.boundingBox())!;
  const move = (x: number, y: number) => page.mouse.move(rect.x + x, rect.y + y);
  await move(300, 185);
  await page.mouse.down();
  await move(700, 285);
  await expect(surface.locator('[data-target="port"]')).toHaveCount(2);
  await page.mouse.up();
  await expect(surface.locator('[data-attachment="port"]')).toHaveCount(2);
  const choice = async (name: string, option: string) => {
    await editor.getByRole("combobox", { name, exact: true }).click();
    await editor.getByRole("option", { name: option }).click();
  };
  await choice("Route", "Orthogonal");
  await move(500, 185);
  await page.mouse.down();
  await move(410, 200);
  await page.mouse.up();
  const bend = surface.locator('[data-route="0"]');
  const x = await bend.getAttribute("cx");
  expect(Math.abs(Number(x) - 310)).toBeLessThan(1);
  await button("Suggest route").click();
  await expect(surface.locator(".diagram-trace")).toHaveCount(1);
  await button("Accept route").click();
  await expect(surface.locator('[data-route][cx="' + x + '"]')).not.toHaveCount(0);
  await choice("Start marker", "Diamond");
  await button("Dashed").click();
  await editor.getByLabel("Label text").fill("Residual $x$");
  await expect(surface.getByText(/Residual/)).toBeVisible();
  await expect(editor.getByLabel("Label text")).toBeFocused();
  await editor.getByLabel("Label text").press("Control+Enter");
  await expect(surface.getByText(/Residual/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("route.png") });
  await choice("Route", "Curved");
  await expect(surface.locator("[data-route]")).toHaveCount(4);
  await move(700, 285);
  await page.mouse.down();
  await move(700, 265);
  await page.mouse.up();
  await expect(surface.locator('[data-route="end"]')).toHaveAttribute(
    "data-attachment",
    "perimeter",
  );
  await move(700, 265);
  await page.mouse.down();
  await move(610, 310);
  await page.mouse.up();
  await expect(surface.locator('[data-route="end"]')).toHaveAttribute("data-attachment", "free");
  await closeDirty(page, "Discard draft");
});

test("UWQHD: preview, cancel and undo module splits and explicit branches", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  await openNewPage(page);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  const editor = await openEditor(page);
  const surface = editor.locator(".diagram-editor-surface");
  const button = (name: string) => editorButton(editor, name);
  const at = (x: number, y: number) => surface.click({ position: { x, y } });
  const objects = editor.locator(".diagram-object-list button");
  const rect = (await surface.boundingBox())!;
  const move = (x: number, y: number) => page.mouse.move(rect.x + x, rect.y + y);
  await button("General shapes").click();
  await button("Connect").click();
  await at(100, 300);
  await at(900, 300);
  await expect(objects).toHaveCount(1);
  await button("Rectangle").click();
  await move(500, 300);
  await expect(surface.locator("[data-split] path")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(objects).toHaveCount(1);
  await button("Rectangle").dragTo(surface, { targetPosition: { x: 500, y: 300 } });
  await expect(objects).toHaveCount(3);
  await button("Undo").click();
  await expect(objects).toHaveCount(1);
  await button("Connect").click();
  await at(500, 100);
  await move(500, 300);
  await expect(surface.locator('[data-target="junction"]')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("junction.png") });
  await at(500, 300);
  await expect(objects).toHaveCount(4);
  await expect(
    surface.locator('[data-diagram-item] [data-diagram-geometry="junction"][data-marked="false"]'),
  ).toHaveCount(1);
  await button("Undo").click();
  await expect(objects).toHaveCount(1);
  await at(600, 300);
  await at(600, 500);
  await expect(objects).toHaveCount(4);
  await expect(
    surface.locator('[data-diagram-item] [data-diagram-geometry="junction"][data-marked="false"]'),
  ).toHaveCount(1);
  await button("Undo").click();
  await at(500, 100);
  await at(500, 500);
  await expect(objects).toHaveCount(2);
  await button("Rectangle").click();
  await move(500, 300);
  await expect(surface.locator("[data-split]")).toHaveCount(0);
  await at(440, 580);
  await button("Select").click();
  await move(530, 625);
  await page.mouse.down();
  await move(700, 300);
  await expect(surface.locator("[data-split]")).toHaveCount(1);
  await page.mouse.up();
  await expect(objects).toHaveCount(4);
  await button("Undo").click();
  await expect(objects).toHaveCount(3);
  await closeDirty(page, "Discard draft");
});

test("FHD: cycle live connector routes, avoid obstacles, and cancel sticky drawing", async ({
  page,
}, info) => {
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
  const button = (name: string) => editorButton(editor, name);
  const at = (x: number, y: number) => surface.click({ position: { x, y } });
  const right = (x: number, y: number) => surface.click({ button: "right", position: { x, y } });
  const objects = editor.locator(".diagram-object-list button");
  const status = editor.locator(".diagram-stage-status");
  await button("General shapes").click();
  await button("Rectangle").click();
  await at(300, 200);
  await at(750, 450);
  await expect(objects).toHaveCount(2);
  await expect(surface).toHaveAttribute("data-tool", "place");
  await right(100, 100);
  await expect(surface).toHaveAttribute("data-tool", "select");

  const types = editor.getByRole("combobox", { name: "Connector types" });
  await types.click();
  await expect(editor.getByRole("listbox", { name: "Connector types" })).toHaveAttribute(
    "aria-multiselectable",
    "true",
  );
  await editor.getByRole("option", { name: "Curved arrow" }).click();
  await expect(editor.getByRole("option", { name: "Curved arrow" })).toHaveAttribute(
    "aria-selected",
    "false",
  );
  const checks = await editor.locator(".dropdown__check").evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      const row = element.parentElement!.getBoundingClientRect();
      return {
        x: rect.x,
        width: rect.width,
        height: rect.height,
        offset: rect.y + rect.height / 2 - row.y - row.height / 2,
      };
    }),
  );
  expect(checks).toHaveLength(4);
  for (const check of checks) {
    expect(check.x).toBeCloseTo(checks[0]!.x);
    expect(check.width).toBeCloseTo(check.height);
    expect(Math.abs(check.offset)).toBeLessThan(0.1);
  }
  await page.screenshot({ path: info.outputPath("connector-types.png") });
  await page.keyboard.press("Escape");
  await expect(types).toHaveAttribute("aria-expanded", "false");
  await surface.focus();
  await page.keyboard.press("c");
  await at(100, 230);
  const rect = (await surface.boundingBox())!;
  await page.mouse.move(rect.x + 600, rect.y + 230);
  const trace = surface.locator(".diagram-trace");
  await expect(trace).toHaveAttribute("d", /^M[^L]+ L500,[\d.]+$/);
  const [startY, endY] = (await trace.getAttribute("d"))!
    .split(" ")
    .map((part) => Number(part.split(",")[1]));
  expect(startY).toBeCloseTo(130, 1);
  expect(endY).toBeCloseTo(startY);
  const straightPath = (await trace.getAttribute("d"))!;
  await page.keyboard.press("c");
  await expect(status).toContainText("Elbow arrow");
  await expect(trace).not.toHaveAttribute("d", straightPath);
  const routedPath = (await trace.getAttribute("d"))!;
  expect(routedPath.split(" ")[0]).toBe(straightPath.split(" ")[0]);
  expect(routedPath.split("L").length).toBeGreaterThan(3);
  await page.screenshot({ path: info.outputPath("automatic-elbow.png") });
  await at(600, 230);
  await expect(objects).toHaveCount(3);
  await expect(surface).toHaveAttribute("data-tool", "connect");
  await button("Connect").click();
  await expect(status).toContainText("Line");
  await at(100, 350);
  await page.mouse.move(rect.x + 550, rect.y + 350);
  await expect(trace).not.toHaveAttribute("marker-end");
  await right(550, 350);
  await expect(trace).toHaveCount(0);
  await expect(surface).toHaveAttribute("data-tool", "connect");
  await right(550, 350);
  await expect(surface).toHaveAttribute("data-tool", "select");
  await expect(objects).toHaveCount(3);

  await button("Polyline").click();
  await at(100, 450);
  await at(200, 500);
  await page.keyboard.press("Enter");
  await expect(surface).toHaveAttribute("data-tool", "polyline");
  await at(300, 450);
  await right(350, 500);
  await expect(surface).toHaveAttribute("data-tool", "polyline");
  await right(350, 500);
  await expect(surface).toHaveAttribute("data-tool", "select");
  await expect(objects).toHaveCount(4);
  await closeDirty(page, "Discard draft");
});

test("FHD: insert and remove free-angle connector bends and tidy small offsets", async ({
  page,
}, info) => {
  await page.goto("/");
  await openNewPage(page);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  const editor = await openEditor(page);
  const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
  const button = (name: string) => editorButton(editor, name);
  await editor.getByRole("combobox", { name: "Connector types" }).click();
  await expect(editor.getByRole("option", { name: "Elbow arrow" })).toBeVisible();
  await page.screenshot({
    path: info.outputPath("dark-connector-types.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");

  await button("Connect").click();
  await button("Connect").click();
  await surface.click({ position: { x: 220, y: 200 } });
  await surface.click({ position: { x: 660, y: 200 } });
  await button("Select").click();
  await editor.locator(".diagram-object-list button").last().click();
  const handle = (name: string) => surface.locator(`[data-route="${name}"]`);
  const drag = async (name: string, dx: number, dy: number, alt = false) => {
    const box = (await handle(name).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    if (alt) await page.keyboard.down("Alt");
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 5 });
    await page.mouse.up();
    if (alt) await page.keyboard.up("Alt");
  };
  await drag("insert:0", 0, 80);
  await expect(handle("0")).toBeVisible();
  await expect(handle("insert:1")).toBeVisible();
  await drag("insert:1", 0, 65);
  await expect(handle("1")).toBeVisible();
  await page.screenshot({ path: info.outputPath("multiple-bends.png") });
  await handle("1").dblclick();
  await expect(handle("1")).toHaveCount(0);
  const y = Number(await handle("start").getAttribute("cy"));
  await drag("0", 15, y - Number(await handle("0").getAttribute("cy")) + 4);
  expect(Number(await handle("0").getAttribute("cy"))).toBeCloseTo(y);
  await drag("end", 0, 5, true);
  expect(Number(await handle("end").getAttribute("cy"))).not.toBeCloseTo(y);
  await button("Snap to best").click();
  await expect(handle("0")).toHaveCount(0);
  expect(Number(await handle("end").getAttribute("cy"))).toBeCloseTo(y);
  await button("Undo").click();
  await expect(handle("0")).toBeVisible();
  await closeDirty(page, "Discard draft");
});

test("UWQHD: project module management refreshes another open editor and preserves instances", async ({
  page,
  context,
}, testInfo) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  await addModule(page, "Transformer encoder");
  const peer = await context.newPage();
  await peer.setViewportSize({ width: 3440, height: 1440 });
  await peer.goto("/");
  await openNewPage(peer);
  await peer.getByRole("button", { name: "Switch to dark mode" }).click();
  const other = await openEditor(peer);
  try {
    await editor.getByRole("button", { name: "Save selection as module" }).click();
    await editor.getByLabel("Module name").fill("Shared encoder");
    await editor.getByRole("button", { name: "Save module", exact: true }).click();
    await other.getByRole("searchbox").fill("Shared encoder");
    await expect(other.getByRole("button", { name: "Shared encoder", exact: true })).toBeVisible();
    await addModule(peer, "Shared encoder");
    const instances = other.locator(".diagram-editor-surface [data-diagram-item]");
    const count = await instances.count();
    expect(count).toBeGreaterThan(1);
    await editor.getByRole("searchbox").fill("Shared encoder");
    await editor.getByRole("button", { name: "Manage Shared encoder" }).click();
    await editor.getByLabel("Module name").fill("Reusable encoder");
    await editor.getByRole("button", { name: "Rename module" }).click();
    await other.getByRole("searchbox").fill("Reusable encoder");
    await expect(
      other.getByRole("button", { name: "Reusable encoder", exact: true }),
    ).toBeVisible();
    await addModule(page, "Rectangle");
    await editor.getByRole("searchbox").fill("Reusable encoder");
    await editor.getByRole("button", { name: "Manage Reusable encoder" }).click();
    await editor.getByRole("button", { name: "Replace with selection" }).click();
    const preview = other
      .getByRole("button", { name: "Reusable encoder", exact: true })
      .locator("svg [data-diagram-item]");
    await expect(preview).toHaveCount(1);
    await expect(instances).toHaveCount(count);
    await testInfo.attach("module-editor", {
      body: await peer.screenshot({ path: testInfo.outputPath("module-editor.png") }),
      contentType: "image/png",
    });
    await editor.getByRole("button", { name: "Manage Reusable encoder" }).click();
    await editor.getByRole("button", { name: "Delete module", exact: true }).click();
    await editor.getByRole("button", { name: "Confirm delete module" }).click();
    await expect(other.getByRole("button", { name: "Reusable encoder", exact: true })).toHaveCount(
      0,
    );
    await expect(instances).toHaveCount(count);
  } finally {
    await peer.close();
  }
});

test("FHD: place native diagrams, reopen, undo and detach atomically", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const editor = await openEditor(page);
  await addModule(page, "Rectangle");
  await editor.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.locator(".canvas-stamp-placement-element")).toBeVisible();
  await expect(pageElements(page)).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(pageElements(page)).toHaveCount(1);
  let groupId = "";
  await expectSaved(page, (saved) => {
    if (saved.canvas.length !== 1) return false;
    const group = reconstructNativeDiagram(saved.canvas);
    groupId = group.members[0]!.groupId;
    return group.document.items.length === 1;
  });
  await page.keyboard.press("Control+z");
  await expect(pageElements(page)).toHaveCount(0);
  await page.keyboard.press("Control+Shift+z");
  await expect(pageElements(page)).toHaveCount(1);
  await pageElements(page).last().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit diagram…" }).click();
  await expect(editor.getByText("Diagram reserved for editing", { exact: true })).toBeAttached();
  await expect(editor.locator(".diagram-editor-notice")).toHaveCount(0);
  await addModule(page, "Rectangle");
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(pageElements(page)).toHaveCount(2);
  await expectSaved(
    page,
    (saved) =>
      saved.canvas.length === 2 &&
      reconstructNativeDiagram(saved.canvas).document.items.length === 2,
  );
  await page.keyboard.press("Control+z");
  await expect(pageElements(page)).toHaveCount(1);
  await page.keyboard.press("Control+Shift+z");
  await expect(pageElements(page)).toHaveCount(2);
  await pageElements(page)
    .last()
    .click({ position: { x: 4, y: 4 } });
  await page.getByLabel("Diagrams", { exact: true }).click();
  await page.getByRole("button", { name: "Detach into shapes" }).click();
  await expectSaved(
    page,
    (saved) =>
      saved.canvas.length === 2 && saved.canvas.every((record) => record.groupId === undefined),
  );
  await canvas.focus();
  await page.keyboard.press("Control+z");
  await expectSaved(
    page,
    (saved) =>
      saved.canvas.length === 2 && saved.canvas.every((record) => record.groupId === groupId),
  );
  await pageElements(page)
    .last()
    .click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("Control+d");
  await expect(pageElements(page)).toHaveCount(4);
  await expectSaved(page, (saved) => {
    const groups = new Set(saved.canvas.map((record) => record.groupId));
    if (groups.size !== 2 || saved.canvas.length !== 4) return false;
    return [...groups].every(
      (id) =>
        reconstructNativeDiagram(saved.canvas.filter((record) => record.groupId === id)).document
          .items.length === 2,
    );
  });
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect(pageElements(page)).toHaveCount(6);
  await expectSaved(
    page,
    (saved) => new Set(saved.canvas.map((record) => record.groupId)).size === 3,
  );
  await page.keyboard.press("Delete");
  await expect(pageElements(page)).toHaveCount(4);
  await expectSaved(
    page,
    (saved) => new Set(saved.canvas.map((record) => record.groupId)).size === 2,
  );
  await reopenHost(page.request);
  await page.reload();
  await expect(pageElements(page)).toHaveCount(4);
});

test("UWQHD: fit a diagram on a bounded page and recover cancelled placement", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  await page.locator(".notebook-home").getByRole("button", { name: "New bounded page" }).click();
  const picker = page.getByRole("dialog", { name: "New bounded page" });
  await picker.getByRole("combobox", { name: "Page size" }).click();
  await picker.getByRole("option", { name: /^A4 portrait /u }).click();
  await picker.getByRole("button", { name: "Create page" }).click();
  const canvas = page.getByLabel("Bounded page canvas", { exact: true });
  const boundary = canvas.locator(".canvas-page-boundary");
  await expect(boundary).toBeVisible();
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  const editor = await openEditor(page);
  await addModule(page, "Rectangle");
  const width = editor.getByRole("spinbutton", { name: "Width", exact: true });
  await width.fill("1500");
  await width.press("Enter");
  await expect(width).toHaveValue("1500");
  await editor.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.locator(".canvas-stamp-placement-element")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".canvas-stamp-placement-element")).toHaveCount(0);
  await expect(pageElements(page)).toHaveCount(0);
  await openEditor(page);
  await expect(editor.getByRole("status").first()).toContainText("Recovered draft");
  await editor.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(editor).toHaveCount(0);
  const frame = (await boundary.boundingBox())!;
  await page.mouse.click(frame.x + frame.width - 20, frame.y + frame.height - 30);
  await expect(pageElements(page)).toHaveCount(1);
  await expectSaved(page, (saved) => {
    const group = reconstructNativeDiagram(saved.canvas);
    return (
      fitElementsInLayout(group.members, { size: { width: 794, height: 1123 } }) === group.members
    );
  });
});

test("FHD: operator previews and placed symbols fit", async ({ page }, info) => {
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  await editor.getByRole("searchbox").fill("operator");
  await expect(editor.locator(".diagram-preset-grid [data-label-overflow]")).toHaveCount(0);
  await editor.getByRole("button", { name: "Dark view" }).click();
  await expect(editor.locator(".diagram-preset-grid [data-label-overflow]")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("operator-library.png") });
  for (const name of [
    "Addition",
    "Multiplication",
    "Concatenate",
    "Summation",
    "Dot product",
    "Activation",
    "Split",
  ]) {
    await addModule(page, name);
    await expect(
      editor.getByRole("button", { name, exact: true }).locator("[data-label-overflow]"),
    ).toHaveCount(0);
    await expect(editor.locator(".diagram-editor-surface [data-label-overflow]")).toHaveCount(0);
  }
  await page.screenshot({ path: info.outputPath("operators.png") });
  await closeDirty(page, "Discard draft");
});

test("QHD: place ML icons and proportionately resize an editable canvas diagram", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const editor = await openEditor(page);
  const library = editor.getByRole("complementary", { name: "Module library" });
  const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
  await library.getByRole("button", { name: "Icons", exact: true }).click();
  await expect(library.getByRole("button", { name: "Snowflake", exact: true })).toBeVisible();
  await expect(library.getByRole("button", { name: "Flame", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("icon-library.png") });
  for (const [query, name, x, y] of [
    ["linear", "Linear", 350, 250],
    ["ice", "Snowflake", 270, 180],
    ["fire", "Flame", 430, 180],
  ] as const) {
    await library.getByRole("searchbox").fill(query);
    await library.getByRole("button", { name, exact: true }).click();
    await surface.click({ position: { x, y } });
  }
  // An outline icon responds inside its shape, not only on its thin lines.
  await library.getByRole("searchbox").fill("lock");
  await library.getByRole("button", { name: "Lock", exact: true }).click();
  await surface.click({ position: { x: 350, y: 320 } });
  await editor.getByRole("button", { name: "Select", exact: true }).click();
  await surface.click({ position: { x: 600, y: 420 } });
  // The flame and the lock body are the closed icon outlines.
  const outlines = surface.locator('[data-diagram-geometry="path"] path[fill="transparent"]');
  await expect(outlines).toHaveCount(2);
  const body = (await outlines.last().boundingBox())!;
  await page.mouse.click(body.x + body.width / 4, body.y + body.height / 2);
  await page.keyboard.press("Delete");
  await expect(outlines).toHaveCount(1);
  await editor.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expectSaved(page, ({ canvas }) => canvas.length > 3);
  const initial = reconstructNativeDiagram((await canonicalPage(page)).canvas);
  const frame = page.locator(".canvas-selection-overlay.kind-diagram");
  await expect(frame).toBeVisible();
  await expect(frame.getByRole("button")).toHaveCount(4);
  await page.screenshot({ path: info.outputPath("diagram-selected.png") });

  const resize = async (corner: "bottom-right" | "top-left", factor: number) => {
    const handle = frame.getByRole("button", { name: `Scale diagram from ${corner} corner` });
    const box = (await frame.boundingBox())!;
    const point = (await handle.boundingBox())!;
    const x = point.x + point.width / 2;
    const y = point.y + point.height / 2;
    const direction = corner === "bottom-right" ? 1 : -1;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(
      x + direction * box.width * (factor - 1),
      y + direction * box.height * (factor - 1),
      { steps: 5 },
    );
    await page.mouse.up();
  };
  const label = initial.members.find((member) => member.geometry.kind === "label")!;
  const initialBounds = elementBounds(label);
  const expectScale = async (scale: number) => {
    await expectSaved(page, (saved) => {
      const group = reconstructNativeDiagram(saved.canvas);
      const member = group.members.find(({ id }) => id === label.id);
      return (
        group.members.length === initial.members.length &&
        member !== undefined &&
        Math.abs(elementBounds(member).width / initialBounds.width - scale) < 0.02 &&
        Math.abs(elementBounds(member).height / initialBounds.height - scale) < 0.02
      );
    });
  };
  await resize("bottom-right", 1.5);
  await expectScale(1.5);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(frame).toBeVisible();
  await page.screenshot({ path: info.outputPath("diagram-scaled-dark.png") });
  // The canvas shows the same theme-adapted colors as the editor.
  const paints = (root: Locator) =>
    root.evaluate((node) => {
      const colors = new Set<string>();
      for (const path of node.querySelectorAll("g > path[stroke-linejoin]")) {
        const { fill, stroke } = getComputedStyle(path);
        colors.add(`${fill} ${stroke}`);
      }
      for (const label of node.querySelectorAll("foreignObject > div > div"))
        colors.add(getComputedStyle(label).color);
      return [...colors].sort();
    });
  const labelColor = () =>
    page
      .locator(`[data-canvas-element-id="${label.id}"] foreignObject > div > div`)
      .evaluate((node) => getComputedStyle(node).color);
  const canvasDark = await paints(page.locator(".canvas-world"));
  const darkLabel = await labelColor();
  await editDiagram(page, label.id);
  expect(await paints(surface)).toEqual(canvasDark);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await page.getByRole("button", { name: "Switch to light mode" }).click();
  await expect.poll(labelColor).not.toBe(darkLabel);
  expect(await paints(page.locator(".canvas-world"))).not.toEqual(canvasDark);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(frame).toBeVisible();
  await resize("top-left", 0.5);
  await expectScale(0.75);
  await canvas.focus();
  await page.keyboard.press("Control+z");
  await expectScale(1.5);
  await page.keyboard.press("Control+Shift+z");
  await expectScale(0.75);
  const keyboardHandle = frame.getByRole("button", {
    name: "Scale diagram from bottom-right corner",
  });
  // Undo and redo clear the selection.
  await selectMember(page, label.id);
  await keyboardHandle.focus();
  // Quick presses combine into one saved change; browser zoom shortcuts are left alone.
  for (let press = 0; press < 5; press += 1) await page.keyboard.press("+");
  await expectScale(0.75 * 1.1 ** 5);
  await expect(keyboardHandle).toBeFocused();
  const enlarged = (await frame.boundingBox())!.width;
  await page.keyboard.press("Control+=");
  await page.waitForTimeout(400);
  expect((await frame.boundingBox())!.width).toBeCloseTo(enlarged, 0);
  await page.keyboard.press("Control+z");
  await expectScale(0.75);
  await selectMember(page, label.id);
  const menu = await openToolbarMenu(page, "Edit");
  await menu.getByRole("button", { name: "Lock selected objects", exact: true }).click();
  await expectSaved(page, (saved) => saved.canvas.every((record) => record.locked));
  await expect(page.getByRole("button", { name: /Scale diagram from/u })).toHaveCount(0);
  await openToolbarMenu(page, "Edit");
  await menu.getByRole("button", { name: "Unlock selected objects", exact: true }).click();
  await expectSaved(page, (saved) => saved.canvas.every((record) => !record.locked));
  await expect(frame).toBeVisible();
  await reopenHost(page.request);
  await page.reload();
  await expectScale(0.75);
  await editDiagram(page, label.id);
  await expect(editor.getByRole("button", { name: "Apply", exact: true })).toBeVisible();
});

test("FHD: keyboard and mouse navigation, library categories and editable clipboard", async ({
  page,
}, info) => {
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  const library = editor.getByRole("complementary", { name: "Module library" });
  const category = library.getByRole("button", { name: "General shapes" });
  const flowchart = library.getByRole("button", { name: "Flowchart" });
  const search = library.getByRole("searchbox");
  const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
  const objects = editor.locator(".diagram-object-list button");
  await expect(category).toHaveAttribute("aria-expanded", "false");
  await expect(library.getByRole("button", { name: "Rectangle", exact: true })).toHaveCount(0);
  await category.click();
  await expect(category).toHaveAttribute("aria-expanded", "true");
  await search.fill("decision");
  await expect(flowchart).toHaveAttribute("aria-expanded", "true");
  await search.clear();
  await expect(category).toHaveAttribute("aria-expanded", "true");
  await expect(flowchart).toHaveAttribute("aria-expanded", "false");
  await page.screenshot({ path: info.outputPath("collapsed-categories.png") });

  await addModule(page, "Rectangle");
  await page.keyboard.press("Control+d");
  await expect(objects).toHaveCount(2);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+g");
  await expect(objects).toHaveCount(1);
  await page.keyboard.press("Control+Shift+g");
  await expect(objects).toHaveCount(2);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect(objects).toHaveCount(4);
  await page.keyboard.press("Control+x");
  await expect(objects).toHaveCount(2);
  await page.keyboard.press("Control+v");
  await expect(objects).toHaveCount(4);
  await page.keyboard.press("Control+z");
  await expect(objects).toHaveCount(2);

  const bounds = (await surface.boundingBox())!;
  const zoom = editor.getByLabel("Zoom", { exact: true });
  const before = await surface.getAttribute("viewBox");
  await page.mouse.move(bounds.x + 350, bounds.y + 250);
  await page.mouse.wheel(0, -120);
  await expect(zoom).not.toHaveText("100%");
  await expect(surface).not.toHaveAttribute("viewBox", before!);
  const beforePan = await surface.getAttribute("viewBox");
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(bounds.x + 420, bounds.y + 300);
  await page.mouse.up({ button: "middle" });
  await expect(surface).not.toHaveAttribute("viewBox", beforePan!);
  const beforeSpace = await surface.getAttribute("viewBox");
  await page.keyboard.down("Space");
  await page.mouse.down();
  await page.mouse.move(bounds.x + 450, bounds.y + 340);
  await page.mouse.up();
  await page.keyboard.up("Space");
  await expect(surface).not.toHaveAttribute("viewBox", beforeSpace!);
  await expect(objects).toHaveCount(2);
  await page.keyboard.press("1");
  await expect(zoom).toHaveText("100%");
  await page.keyboard.press("c");
  await expect(surface).toHaveAttribute("data-tool", "connect");
  await page.keyboard.press("s");
  await expect(surface).toHaveAttribute("data-tool", "select");
  await page.keyboard.press("Control+f");
  await expect(search).toBeFocused();
  await search.fill("Rectangle");
  await search.press("Enter");
  await expect(surface).toHaveAttribute("data-tool", "place");
  await page.keyboard.press("Escape");
  await search.clear();
  await expect(category).toHaveAttribute("aria-expanded", "true");

  await closeDirty(page, "Discard draft");
  const next = await openEditor(page);
  await expect(next.getByRole("button", { name: "General shapes" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await next.getByRole("region", { name: "Diagram drawing surface" }).focus();
  await page.keyboard.press("Control+v");
  await expect(next.locator(".diagram-object-list button")).toHaveCount(2);
  await closeDirty(page, "Discard draft");
});

test("QHD: diagram library preferences follow the signed-in profile across browsers", async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const base = "http://127.0.0.1:4274";
  const username = "diagram-editor-owner";
  const password = "test-password";
  const token = "e".repeat(43);
  await expect(
    await page.request.post(`${base}/api/auth/register`, {
      headers: { authorization: `Bearer ${token}` },
      data: { username, password },
    }),
  ).toBeOK();
  const profile = await (await page.request.get(`${base}/api/profile/settings`)).json();
  await expect(
    await page.request.put(`${base}/api/profile/settings`, {
      data: {
        settings: {
          ...profile.settings,
          keyboardShortcuts: { "tool.select": ["Alt+S"], "edit.duplicate": ["Mod+Alt+D"] },
        },
      },
    }),
  ).toBeOK();
  await page.goto(`${base}/#access_token=${token}`);
  await openNewPage(page);
  const editor = await openEditor(page);
  const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
  await surface.focus();
  await page.keyboard.press("m");
  await expect(surface).toHaveAttribute("data-tool", "pan");
  await page.keyboard.press("Alt+s");
  await expect(surface).toHaveAttribute("data-tool", "select");
  await expect(editor.getByRole("button", { name: "Select", exact: true })).toHaveAttribute(
    "title",
    "Select (Alt+S)",
  );
  const connectorTypes = editor.getByRole("combobox", { name: "Connector types" });
  await connectorTypes.click();
  await editor.getByRole("option", { name: "Arrow", exact: true }).click();
  await page.keyboard.press("Escape");
  await editor.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(editor.locator(".diagram-stage-status")).toContainText("Elbow arrow");
  await page.keyboard.press("c");
  await expect(editor.locator(".diagram-stage-status")).toContainText("Curved arrow");
  await page.keyboard.press("Alt+s");
  await editor.getByRole("button", { name: "General shapes" }).click();
  await addModule(page, "Rectangle");
  await page.keyboard.press("Control+Alt+d");
  await expect(editor.locator(".diagram-object-list button")).toHaveCount(2);
  await page.keyboard.press("Control+z");
  await expect(editor.locator(".diagram-object-list button")).toHaveCount(1);
  await editor.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(pageElements(page)).toHaveCount(1);
  const memberId = (await pageElements(page).first().getAttribute("data-canvas-element-id"))!;
  const reopened = await editDiagram(page, memberId);
  await expect(reopened.getByRole("button", { name: "General shapes" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await reopened.getByRole("button", { name: "Library", exact: true }).click();
  await expect(reopened.getByRole("complementary", { name: "Module library" })).toHaveCount(0);
  await reopened.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(reopened).toHaveCount(0);

  await expect
    .poll(async () => {
      const response = await page.request.get(`${base}/api/profile/settings`);
      const data = await response.json();
      return Object.values(data.settings?.diagramLibraryStates ?? {});
    })
    .toEqual([{ open: false, expandedCategories: ["general"] }]);
  await expect
    .poll(async () => {
      const response = await page.request.get(`${base}/api/profile/settings`);
      return (await response.json()).settings.diagramConnectorPreferences;
    })
    .toEqual({
      enabled: ["connector-elbow", "connector-curved", "connector-line"],
      active: "connector-curved",
    });

  const otherContext = await browser.newContext({ viewport: { width: 2560, height: 1440 } });
  try {
    const other = await otherContext.newPage();
    await expect(
      await other.request.post(`${base}/api/auth/login`, {
        data: { username, password },
      }),
    ).toBeOK();
    await other.goto(page.url());
    await expect(pageElements(other)).toHaveCount(1);
    const remote = await editDiagram(other, memberId);
    await remote.getByRole("combobox", { name: "Connector types" }).click();
    await expect(remote.getByRole("option", { name: "Arrow", exact: true })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    await other.keyboard.press("Escape");
    await remote.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(remote.locator(".diagram-stage-status")).toContainText("Curved arrow");
    await other.keyboard.press("Alt+s");
    await expect(remote.getByRole("complementary", { name: "Module library" })).toHaveCount(0);
    await remote.getByRole("button", { name: "Library", exact: true }).click();
    await expect(remote.getByRole("button", { name: "General shapes" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await remote.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(remote).toHaveCount(0);
    const fresh = await openEditor(other);
    await expect(fresh.getByRole("button", { name: "General shapes" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await fresh.getByRole("button", { name: "Cancel", exact: true }).click();
  } finally {
    await otherContext.close();
  }
});

test("FHD: the library lists recent modules and the save chord stores the draft", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  const recent = editor.locator("#diagram-category-recent");
  await expect(recent).toHaveCount(0);
  await addModule(page, "Rectangle");
  await addModule(page, "Ellipse");
  await editor.getByRole("searchbox").fill("");
  await expect(recent.getByRole("button")).toHaveText(["Ellipse", "Rectangle"]);

  // A later window listener sees whether the editor claimed the key from the browser.
  await page.evaluate(() =>
    window.addEventListener("keydown", (event) => {
      if (event.key === "s") document.body.dataset.saveClaimed = String(event.defaultPrevented);
    }),
  );
  const label = editor.getByRole("textbox", { name: "Label text" });
  await label.fill("Typed before saving");
  await page.keyboard.press("Control+s");
  await expect(page.locator("body")).toHaveAttribute("data-save-claimed", "true");
  await expect(label).toBeFocused();
  await expect(editor.locator(".diagram-editor-surface")).toContainText("Typed before saving");
  await expect(editor.getByRole("status").first()).toContainText("Draft saved locally");
  await page.screenshot({ path: testInfo.outputPath("recent-light.png") });

  // Renaming a color replaces its whole row; the caret stays with the renamed field.
  await editor.getByLabel("Diagram colors", { exact: true }).click();
  await editor.getByRole("textbox", { name: "New diagram color" }).fill("#accent");
  await page.keyboard.press("Enter");
  await editor.getByRole("textbox", { name: "Name of #accent" }).fill("#brand");
  await page.keyboard.press("Control+s");
  await expect(editor.getByRole("textbox", { name: "Name of #brand" })).toBeFocused();
  await page.keyboard.press("Escape");

  // Connectors count as used once drawn, with the type they were drawn with.
  const connect = editor.getByRole("button", { name: "Connect", exact: true });
  await connect.click();
  await expect(recent.getByRole("button")).toHaveCount(2);
  await connect.click();
  const surface = editor.locator(".diagram-editor-surface");
  await surface.click({ position: { x: 60, y: 60 } });
  await surface.click({ position: { x: 200, y: 60 } });
  await expect(recent.getByRole("button")).toHaveText(["Elbow arrow", "Ellipse", "Rectangle"]);

  await closeDirty(page, "Keep draft");
  const reopened = await openEditor(page);
  await expect(reopened.locator(".diagram-editor-surface")).toContainText("Typed before saving");
  await expect(reopened.locator("#diagram-category-recent").getByRole("button")).toHaveCount(3);
  await reopened.getByRole("button", { name: "Recently used" }).click();
  await expect(reopened.locator("#diagram-category-recent")).toBeHidden();
});

test("FHD: a save chord without Ctrl still types into diagram fields", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.route("**/api/auth/status", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      status: 200,
      json: {
        ...((await response.json()) as Record<string, unknown>),
        authenticated: true,
        username: "reader",
        profileSettingsAvailable: true,
        profileSettings: {
          ...DEFAULT_PROFILE_SETTINGS,
          keyboardShortcuts: { "page.save": ["Shift+S"] },
        },
      },
    });
  });
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  await addModule(page, "Rectangle");
  const label = editor.getByRole("textbox", { name: "Label text" });
  await label.fill("");
  await page.keyboard.press("Shift+S");
  await expect(label).toHaveValue("S");
});
