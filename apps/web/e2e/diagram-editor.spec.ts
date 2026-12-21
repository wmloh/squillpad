import { randomUUID } from "node:crypto";
import {
  diagramCatalogEntry,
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
  expect,
  expectSaved,
  HOST,
  openNewPage,
  pageElements,
  reopenHost,
  test,
} from "./support";
import { addModule, closeDirty, editDiagram, openEditor } from "./diagram-support";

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
  const frame = editor.locator(".diagram-inspector-frame");
  await expect(frame).toHaveAttribute("data-scrollable", "");
  await expect(frame).not.toHaveAttribute("data-scrollbar-visible", "");
  const rail = (await frame.locator(".scroll-frame__rail").boundingBox())!;
  await page.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2);
  await expect(frame).toHaveAttribute("data-scrollbar-visible", "");
  await page.mouse.move(400, 300);
  await expect(frame).not.toHaveAttribute("data-scrollbar-visible", "");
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
  const button = (name: string) => editor.getByRole("button", { name, exact: true });
  const field = (name: string) => editor.getByRole("spinbutton", { name, exact: true });
  await button("General shapes").click();
  await button("Snap grid").click();
  await button("Rectangle").dragTo(surface, { targetPosition: { x: 303, y: 244 } });
  await expect(field("X")).toHaveValue("200");
  await expect(surface).toHaveAttribute("data-tool", "select");
  await button("Rectangle").click();
  await surface.click({ position: { x: 513, y: 245 }, modifiers: ["Alt"] });
  expect(Math.abs(Number(await field("X").inputValue()) - 413)).toBeLessThan(1);
  await button("Snap grid").click();
  expect(Math.abs(Number(await field("Y").inputValue()) - 145)).toBeLessThan(1);
  const rect = (await surface.boundingBox())!;
  await page.mouse.move(rect.x + 530, rect.y + 260);
  await page.mouse.down();
  await page.mouse.move(rect.x + 580, rect.y + 260);
  await expect(surface.locator(".diagram-guide")).toHaveCount(1);
  await page.mouse.up();
  await expect(field("Y")).toHaveValue("140");
  const resize = (await surface.locator('[data-handle="resize"]').boundingBox())!;
  await page.mouse.move(resize.x + 6, resize.y + 6);
  await page.mouse.down();
  await page.keyboard.down("Shift");
  await page.mouse.move(resize.x + 66, resize.y + 6, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(field("Height")).toHaveValue("90");
  await page.keyboard.press("Control+z");
  await expect(field("Height")).toHaveValue("60");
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
  await expect(surface.locator('[data-route="start"]')).toHaveAttribute("data-attachment", "port");
  const end = (await surface.locator('[data-route="end"]').boundingBox())!;
  expect(Math.abs(end.x + end.width / 2 - rect.x - 810)).toBeLessThan(1);
  expect(Math.abs(end.y + end.height / 2 - rect.y - 470)).toBeLessThan(1);
  await button("Undo").click();
  await editor.locator(".diagram-object-list button").first().click();
  await field("Width").fill("180");
  await field("Width").press("Enter");
  await expect(field("Width")).toHaveValue("180");
  await field("Scale by %").fill("150");
  await field("Scale by %").press("Enter");
  await expect(field("Width")).toHaveValue("270");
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
  const button = (name: string) => editor.getByRole("button", { name, exact: true });
  await addModule(page, "Matrix");
  await editor.getByLabel("Rows", { exact: true }).fill("5");
  await editor.getByLabel("Rows", { exact: true }).press("Enter");
  const cells = surface.locator('[data-diagram-item] [data-diagram-geometry="rectangle"] path');
  await expect(cells).toHaveCount(20);
  await editor.getByLabel("Row axis").fill("Query");
  await editor.getByLabel("Row axis").press("Enter");
  await expect(surface.getByText("Query")).toBeVisible();
  await editor.getByRole("combobox", { name: "Mask pattern" }).click();
  await editor.getByRole("option", { name: "Diagonal" }).click();
  await button("Fill mask").click();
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
    await expect(surface.locator('[data-handle^="vertex"]')).toHaveCount(3);
  }
  await button("Dashed").click();
  await editor.getByLabel("Stroke width").fill("3");
  await editor.getByLabel("Stroke width").press("Enter");
  const polygon = surface.locator('[data-diagram-geometry="polygon"] path');
  await expect(polygon).toHaveAttribute("stroke-width", "3");
  await expect(polygon).toHaveAttribute("stroke-dasharray", "6 4");
  const text = editor.getByLabel("Label text");
  await text.fill("Q");
  await text.press("Control+Enter");
  const inside = (await surface.getByText("Q", { exact: true }).boundingBox())!;
  expect(inside.width).toBeLessThan(150);
  await editor.getByRole("combobox", { name: "Position" }).click();
  await editor.getByRole("option", { name: "Above" }).click();
  await text.fill("Query projection");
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

test("FHD: connect mirrored ports without snapping, edit handles and annotate", async ({
  page,
}, info) => {
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  const surface = editor.locator(".diagram-editor-surface");
  const button = (name: string) => editor.getByRole("button", { name, exact: true });
  const at = (x: number, y: number) => surface.click({ position: { x, y } });
  await button("General shapes").click();
  await button("Snap ports").click();
  await button("Snap edges").click();
  await button("Rectangle").click();
  await at(700, 240);
  await button("Rectangle").click();
  await at(120, 140);
  await button("Mirror X").click();
  const rect = (await surface.boundingBox())!;
  const move = (x: number, y: number) => page.mouse.move(rect.x + x, rect.y + y);
  await move(240, 170);
  await page.mouse.down();
  await move(700, 270);
  await expect(surface.locator('[data-target="port"]')).toHaveCount(2);
  await page.mouse.up();
  await expect(surface.locator('[data-attachment="port"]')).toHaveCount(2);
  const choice = async (name: string, option: string) => {
    await editor.getByRole("combobox", { name, exact: true }).click();
    await editor.getByRole("option", { name: option }).click();
  };
  await choice("Route", "Orthogonal");
  await move(470, 170);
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
  await editor.getByLabel("Label text").press("Control+Enter");
  await expect(surface.getByText(/Residual/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("route.png") });
  await choice("Route", "Curved");
  await expect(surface.locator("[data-route]")).toHaveCount(4);
  await move(700, 270);
  await page.mouse.down();
  await move(700, 250);
  await page.mouse.up();
  await expect(surface.locator('[data-route="end"]')).toHaveAttribute(
    "data-attachment",
    "perimeter",
  );
  await move(700, 250);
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
  const button = (name: string) => editor.getByRole("button", { name, exact: true });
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
  await button("Undo").click();
  await expect(objects).toHaveCount(1);
  await button("Connect").click();
  await button("Junction dot").click();
  await at(600, 300);
  await at(600, 500);
  await expect(objects).toHaveCount(4);
  await expect(
    surface.locator('[data-diagram-item] [data-diagram-geometry="junction"][data-marked="false"]'),
  ).toHaveCount(1);
  await button("Undo").click();
  await button("Connect").click();
  await at(500, 100);
  await at(500, 500);
  await expect(objects).toHaveCount(2);
  await button("Rectangle").click();
  await move(500, 300);
  await expect(surface.locator("[data-split]")).toHaveCount(0);
  await at(440, 580);
  await move(500, 610);
  await page.mouse.down();
  await move(700, 300);
  await expect(surface.locator("[data-split]")).toHaveCount(1);
  await page.mouse.up();
  await expect(objects).toHaveCount(4);
  await button("Undo").click();
  await expect(objects).toHaveCount(3);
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
