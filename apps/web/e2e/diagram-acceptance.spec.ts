import { readFile } from "node:fs/promises";
import {
  diffusionUNetFixture,
  encoderDecoderFixture,
  isNativeDiagramMember,
  maskedAttentionFixture,
  mixtureOfExpertsFixture,
  multimodalFusionFixture,
  reconstructNativeDiagram,
  trainingFlowchartFixture,
  type DiagramAcceptanceFixture,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramItem,
  type DiagramNode,
} from "@squillpad/core-model";
import { installCanvasBaselineProbe } from "./canvas-baseline-browser";
import {
  closeDirty,
  diagramEditor,
  editDiagram,
  addModule,
  pagePeer,
  selectMember,
} from "./diagram-support";
import {
  canonicalPage,
  canvasOf,
  expect,
  expectSaved,
  openNewPage,
  pageElements,
  reopenHost,
  settleFrames,
  test,
  type CanonicalPage,
  type Locator,
  type Page,
} from "./support";

const DISPLAYS = {
  FHD: { width: 1920, height: 1080 },
  QHD: { width: 2560, height: 1440 },
  UWQHD: { width: 3440, height: 1440 },
} as const;

/** Opens a fresh page at the fixture's display and commits the figure through the host. */
async function placeFixture(page: Page, fixture: DiagramAcceptanceFixture) {
  await page.setViewportSize(DISPLAYS[fixture.display]);
  await page.goto("/");
  await openNewPage(page);
  const peer = await pagePeer(page);
  const placed = await peer.insert(fixture.document, [20, 20]);
  await expect(pageElements(page)).toHaveCount(placed.records.length);
  return { peer, ...placed };
}

function groupOf(canonical: CanonicalPage, groupId: string) {
  return reconstructNativeDiagram(canonical.canvas.filter((record) => record.groupId === groupId));
}

const find = (document: DiagramDocument, id: string): DiagramItem | undefined =>
  document.items.find((item) => item.id === id);
const connector = (document: DiagramDocument, id: string) => find(document, id) as DiagramConnector;
const node = (document: DiagramDocument, id: string) => find(document, id) as DiagramNode;
const connectors = (document: DiagramDocument) =>
  document.items.filter((item): item is DiagramConnector => item.kind === "connector");

/** Applies the open editor and waits until the host has saved a graph satisfying `check`. */
async function applyAndSave(
  page: Page,
  groupId: string,
  check: (document: DiagramDocument) => boolean,
): Promise<DiagramDocument> {
  const editor = diagramEditor(page);
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(editor).toHaveCount(0);
  let saved: DiagramDocument | undefined;
  await expectSaved(page, (canonical) => {
    const document = groupOf(canonical, groupId).document;
    if (!check(document)) return false;
    saved = document;
    return true;
  });
  return saved!;
}

/** Screen position along an item's drawn outline or route. */
async function pointOn(surface: Locator, id: string, fraction = 0.5) {
  return surface
    .locator(`[data-diagram-item="${id}"] path`)
    .first()
    .evaluate((path: SVGPathElement, at) => {
      const point = path.getPointAtLength(path.getTotalLength() * at);
      const m = path.getScreenCTM()!;
      return { x: m.a * point.x + m.c * point.y + m.e, y: m.b * point.x + m.d * point.y + m.f };
    }, fraction);
}

async function select(page: Page, surface: Locator, id: string, shift = false, at = 0.5) {
  const { x, y } = await pointOn(surface, id, at);
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.click(x, y);
  if (shift) await page.keyboard.up("Shift");
}

async function choose(editor: Locator, name: string, option: string) {
  await editor.getByRole("combobox", { name, exact: true }).click();
  await editor.page().getByRole("option", { name: option, exact: true }).click();
}

async function setField(editor: Locator, name: string, value: string) {
  const field = editor.getByRole("spinbutton", { name, exact: true });
  await field.fill(value);
  await field.press("Enter");
}

/** Drags a library module onto the drawing surface at a screen position. */
async function dropModule(editor: Locator, name: string, at: { x: number; y: number }) {
  const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
  const box = (await surface.boundingBox())!;
  await editor.getByRole("searchbox").fill(name);
  await editor
    .getByRole("button", { name, exact: true })
    .dragTo(surface, { targetPosition: { x: at.x - box.x, y: at.y - box.y } });
  await editor.getByRole("button", { name: "Select", exact: true }).click();
}

test("QHD: encoder-decoder nested label edit, module reuse, export and synchronized reopen", async ({
  page,
}, info) => {
  const fixture = encoderDecoderFixture();
  const { peer, groupId, records } = await placeFixture(page, fixture);
  try {
    await page.getByRole("button", { name: "Switch to dark mode" }).click();
    const editor = await editDiagram(page, records[0]!.id);
    const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
    const button = (name: string) => editor.getByRole("button", { name, exact: true });
    await expect(editor.getByText("Diagram reserved for editing", { exact: true })).toBeAttached();
    await button("Fit").click();
    await select(page, surface, fixture.ids.model!);
    await button("Enter group").click();
    await select(page, surface, "ed-model-enc-layer");
    await button("Enter group").click();
    await select(page, surface, "ed-model-enc-ffn");
    const text = editor.getByLabel("Label text");
    await text.fill("Feed Forward $\\mathrm{GELU}$");
    await text.press("Control+Enter");
    await expect(surface.locator('[data-diagram-item="ed-model-enc-ffn"] .katex')).toHaveCount(1);
    await button("Exit group").click();
    await select(page, surface, "ed-model-enc-layer");
    await button("Save selection as module").click();
    await editor.getByLabel("Module name").fill("GELU encoder layer");
    await button("Save module").click();
    await button("Exit group").click();
    await addModule(page, "GELU encoder layer");
    await surface.screenshot({ path: info.outputPath("encoder-decoder.png") });

    const exportMenu = editor.getByRole("group", { name: "Diagram export" });
    await editor.getByLabel("Export diagram", { exact: true }).click();
    const downloading = page.waitForEvent("download");
    await exportMenu.getByRole("button", { name: "Download SVG" }).click();
    const svg = await readFile((await (await downloading).path())!, "utf8");
    expect(svg).toContain("font-family:KaTeX_Main;src:url(data:font/woff2;base64,");
    expect(svg).toContain("Feed Forward");

    const original = fixture.document.items.length;
    const saved = await applyAndSave(page, groupId, (document) => document.items.length > original);
    const gelu = saved.items.filter(
      (item) =>
        item.kind === "node" && item.labels.inside?.source === "Feed Forward $\\mathrm{GELU}$",
    );
    expect(gelu).toHaveLength(2);
    // The reused instance is an independent snapshot of the 16-item encoder layer.
    expect(saved.items.length - original).toBe(16);
    expect(gelu.filter((item) => item.id.startsWith("ed-"))).toHaveLength(1);
    expect(connector(saved, "ed-model-memory")).toEqual(
      connector(fixture.document, "ed-model-memory"),
    );

    // Restart from canonical files, then reopen from both the browser and a fresh peer replica.
    await reopenHost(page.request);
    await page.reload();
    const stored = await canonicalPage(page);
    await expect(pageElements(page)).toHaveCount(stored.canvas.length);
    expect(groupOf(stored, groupId).document).toEqual(saved);
    const reopened = await editDiagram(page, records[0]!.id);
    await expect(
      reopened.getByText("Diagram reserved for editing", { exact: true }),
    ).toBeAttached();
    await expect(reopened.locator(".diagram-editor-surface .katex").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(reopened).toHaveCount(0);
  } finally {
    peer.destroy();
  }
});

test("UWQHD: masked attention route, annotation, mask and perimeter reconnection", async ({
  page,
}, info) => {
  const fixture = maskedAttentionFixture();
  const { peer, groupId, records } = await placeFixture(page, fixture);
  try {
    const editor = await editDiagram(page, records[0]!.id);
    const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
    const button = (name: string) => editor.getByRole("button", { name, exact: true });
    await button("Fit").click();

    // The fan-out routes share their first run; select near the end unique to this one.
    await select(page, surface, "mha-to-wk", false, 0.85);
    await choose(editor, "Route", "Curved");
    const control = (await surface.locator('[data-route="0"]').boundingBox())!;
    await page.mouse.move(control.x + control.width / 2, control.y + control.height / 2);
    await page.mouse.down();
    await page.mouse.move(control.x, control.y - 60, { steps: 4 });
    await page.mouse.up();
    const annotation = editor.getByLabel("Label text");
    await annotation.fill("keys $K$");
    await annotation.press("Control+Enter");
    await expect(surface.getByText("keys")).toBeVisible();

    await select(page, surface, fixture.ids.mask!);
    await choose(editor, "Mask pattern", "Band");
    await button("Apply mask").click();

    await select(page, surface, "mha-mask-in");
    const start = (await surface.locator('[data-route="start"]').boundingBox())!;
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(start.x + start.width / 2 + 30, start.y + start.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect(surface.locator('[data-route="start"]')).toHaveAttribute(
      "data-attachment",
      "perimeter",
    );
    await surface.screenshot({ path: info.outputPath("masked-attention.png") });

    const before = fixture.document;
    const saved = await applyAndSave(
      page,
      groupId,
      (document) => connector(document, "mha-to-wk").route.kind === "curved",
    );
    const route = connector(saved, "mha-to-wk");
    expect(route.label?.text.source).toBe("keys $K$");
    expect(route.route).not.toEqual(connector(before, "mha-to-wk").route);
    const mask = connector(saved, "mha-mask-in");
    expect(mask.start).toMatchObject({ kind: "perimeter", itemId: fixture.ids.mask });
    expect(mask.start).not.toEqual(connector(before, "mha-mask-in").start);
    expect(mask.end).toEqual(connector(before, "mha-mask-in").end);
    const fills = (document: DiagramDocument) =>
      document.items
        .filter((item) => item.parentId === fixture.ids.mask && item.kind === "node")
        .map((item) => (item as DiagramNode).style.fillColor);
    expect(fills(saved)).not.toEqual(fills(before));
  } finally {
    peer.destroy();
  }
});

test("FHD: U-Net skip split keeps waypoints, and stretch differs from proportional scale", async ({
  page,
}) => {
  const fixture = diffusionUNetFixture();
  const { peer, groupId, records } = await placeFixture(page, fixture);
  try {
    const editor = await editDiagram(page, records[0]!.id);
    const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
    const objects = editor.locator(".diagram-object-list button");
    await editor.getByRole("button", { name: "Fit", exact: true }).click();
    const count = await objects.count();
    // The middle of the long skip's length lies on its top run.
    await dropModule(editor, "Normalization", await pointOn(surface, "unet-skip-1"));
    await expect(objects).toHaveCount(count + 2);

    await select(page, surface, fixture.ids.mid!);
    await setField(editor, "Width", "210");
    await expect(editor.getByRole("spinbutton", { name: "Width", exact: true })).toHaveValue("210");
    await setField(editor, "Scale by %", "120");
    await expect(editor.getByRole("spinbutton", { name: "Width", exact: true })).toHaveValue("252");

    const saved = await applyAndSave(page, groupId, (document) =>
      document.items.some(
        (item) => item.kind === "node" && item.labels.inside?.source === "Layer Norm",
      ),
    );
    const skips = connectors(saved).filter(
      (item) =>
        item.style.dash.length > 0 &&
        item.route.kind === "orthogonal" &&
        [item.start, item.end].some(
          (end) => end.kind !== "free" && end.itemId === fixture.ids.enc1,
        ),
    );
    expect(skips).toHaveLength(1);
    const split = connectors(saved).filter(
      (item) => item.id === "unet-skip-1" || !find(fixture.document, item.id),
    );
    expect(split).toHaveLength(2);
    expect(
      split.flatMap((item) => (item.route.kind === "orthogonal" ? item.route.bends : [])),
    ).toEqual(
      expect.arrayContaining([
        [140, 130],
        [140, 60],
        [930, 60],
        [930, 130],
      ]),
    );
    // Stretch reflows the label at its size; proportional scaling scales the typography.
    expect(node(saved, fixture.ids.mid!).labels.inside!.fontSize).toBeCloseTo(17.5 * 1.2, 5);
  } finally {
    peer.destroy();
  }
});

test("QHD: experts duplicate with remapped IDs, then copy, undo and paste onto another page", async ({
  page,
}) => {
  const fixture = mixtureOfExpertsFixture();
  const { peer, groupId, records } = await placeFixture(page, fixture);
  try {
    const editor = await editDiagram(page, records[0]!.id);
    const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
    const objects = editor.locator(".diagram-object-list button");
    await editor.getByRole("button", { name: "Fit", exact: true }).click();
    const count = await objects.count();
    await select(page, surface, fixture.ids["expert-1"]!);
    await select(page, surface, fixture.ids["expert-2"]!, true);
    await editor.getByRole("button", { name: "Duplicate", exact: true }).click();
    // Links to modules outside the selection stay on the originals.
    await expect(objects).toHaveCount(count + 2);
    await select(page, surface, "moe-gate");
    await setField(editor, "Stroke width", "3");
    const saved = await applyAndSave(
      page,
      groupId,
      (document) => connector(document, "moe-gate").style.strokeWidth === 3,
    );
    expect(connectors(saved)).toHaveLength(connectors(fixture.document).length);
    const copies = saved.items.filter((item) => !find(fixture.document, item.id));
    expect(copies.map((item) => item.kind)).toEqual(["node", "node"]);
    expect(
      saved.items.filter((item) => item.kind === "node" && item.geometry.kind === "junction"),
    ).toHaveLength(2);

    // Copies on the canvas are whole groups with fresh identities and their own graph.
    const canvas = canvasOf(page);
    await selectMember(page, records[0]!.id);
    await page.keyboard.press("Control+c");
    await page.keyboard.press("Control+v");
    const groups = (canonical: CanonicalPage) =>
      new Set(canonical.canvas.map((record) => record.groupId));
    await expectSaved(page, (canonical) => groups(canonical).size === 2);
    await canvas.focus();
    await page.keyboard.press("Control+z");
    await expectSaved(page, (canonical) => groups(canonical).size === 1);
    await page.keyboard.press("Control+Shift+z");
    await expectSaved(page, (canonical) => groups(canonical).size === 2);

    await openNewPage(page);
    await canvasOf(page).focus();
    await page.keyboard.press("Control+v");
    let pasted = "";
    await expectSaved(page, (canonical) => {
      const [id, ...rest] = [...groups(canonical)];
      if (id === undefined || rest.length > 0 || id === groupId) return false;
      pasted = id;
      return JSON.stringify(groupOf(canonical, id).document) === JSON.stringify(saved);
    });
    const member = (await canonicalPage(page)).canvas.find((record) => record.groupId === pasted)!;
    const copy = await editDiagram(page, member.id);
    await expect(copy.getByText("Diagram reserved for editing", { exact: true })).toBeAttached();
    await expect(copy.locator(".diagram-object-list button")).toHaveCount(count + 2);
    await page.keyboard.press("Escape");
  } finally {
    peer.destroy();
  }
});

test("UWQHD: fusion insertion preview cancels and undoes, and rotate keeps attachments", async ({
  page,
}, info) => {
  const fixture = multimodalFusionFixture();
  const { peer, groupId, records } = await placeFixture(page, fixture);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const editor = await editDiagram(page, records[0]!.id);
    const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
    const objects = editor.locator(".diagram-object-list button");
    const button = (name: string) => editor.getByRole("button", { name, exact: true });
    await button("Fit").click();
    const count = await objects.count();
    const target = await pointOn(surface, "fuse-fuse-in");
    await editor.getByRole("searchbox").fill("Linear");
    await button("Linear").click();
    await page.mouse.move(target.x, target.y);
    await expect(surface.locator("[data-split] path")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(surface.locator("[data-split]")).toHaveCount(0);
    await expect(objects).toHaveCount(count);
    await dropModule(editor, "Linear", target);
    await expect(objects).toHaveCount(count + 2);
    await button("Undo").click();
    await expect(objects).toHaveCount(count);
    await button("Redo").click();
    await expect(objects).toHaveCount(count + 2);

    await select(page, surface, fixture.ids.fusion!);
    await setField(editor, "Angle °", "30");
    await setField(editor, "Width", "170");
    await surface.screenshot({ path: info.outputPath("fusion.png") });
    const saved = await applyAndSave(page, groupId, (document) => {
      const [a, b] = node(document, fixture.ids.fusion!).transform;
      return Math.abs(b) > 0.1 && a !== 1;
    });
    // Rotation and stretch move the attachments with the polygon rather than detaching them.
    expect(connector(saved, "fuse-fuse-out").start).toEqual(
      connector(fixture.document, "fuse-fuse-out").start,
    );
    const linear = saved.items.find(
      (item) => item.kind === "node" && item.labels.inside?.source === "Linear",
    )!;
    const touching = connectors(saved).filter((item) =>
      [item.start, item.end].some((end) => end.kind !== "free" && end.itemId === linear.id),
    );
    expect(touching).toHaveLength(2);
    expect(touching.map((item) => item.id)).toContain("fuse-fuse-in");
  } finally {
    peer.destroy();
  }
});

test("FHD: flowchart arrangement survives reload as a draft, then moves and detaches", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const fixture = trainingFlowchartFixture();
  const { peer, groupId, records } = await placeFixture(page, fixture);
  try {
    let editor = await editDiagram(page, records[0]!.id);
    let surface = editor.getByRole("region", { name: "Diagram drawing surface" });
    const button = (name: string) => editor.getByRole("button", { name, exact: true });
    await button("Fit").click();
    await select(page, surface, fixture.ids.start!);
    await select(page, surface, fixture.ids.load!, true);
    await select(page, surface, fixture.ids.end!, true);
    await button("Space Y").click();
    const y = editor.getByRole("spinbutton", { name: "Y", exact: true });
    const x = editor.getByRole("spinbutton", { name: "X", exact: true });
    const position = [await x.inputValue(), await y.inputValue()];
    // Turning grid snapping on and off leaves existing unaligned geometry in place.
    await button("Snap grid").click();
    await button("Snap grid").click();
    expect([await x.inputValue(), await y.inputValue()]).toEqual(position);
    await expect(editor.getByRole("status").first()).toContainText("Saved locally", {
      ignoreCase: true,
    });

    await page.reload();
    await expect(pageElements(page)).toHaveCount(records.length);
    editor = await editDiagram(page, records[0]!.id);
    surface = editor.getByRole("region", { name: "Diagram drawing surface" });
    await expect(editor.getByRole("status").first()).toContainText("Recovered draft");
    // The reloaded tab is a new owner, so the old tab's lease must expire before Apply; the
    // recovered draft stays editable meanwhile and the editor reacquires the reservation.
    await expect(editor.getByText(/reserved by Host\. Retry/).first()).toBeVisible();
    await expect(editor.getByText("Diagram reserved for editing", { exact: true })).toBeAttached({
      timeout: 45_000,
    });
    const saved = await applyAndSave(
      page,
      groupId,
      (document) =>
        node(document, fixture.ids.load!).transform[5] !==
        node(fixture.document, fixture.ids.load!).transform[5],
    );
    expect(connector(saved, "flow-log").end.kind).toBe("free");

    // The committed group moves as one unit on the notebook.
    const before = (await canonicalPage(page)).canvas;
    const loadPart = before.find(
      (record) =>
        isNativeDiagramMember(record) &&
        record.diagram.partKey.startsWith(`${fixture.ids.load}:geometry`),
    )!;
    const load = page.locator(`[data-canvas-element-id="${loadPart.id}"]`);
    const box = (await load.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 40, { steps: 6 });
    await page.mouse.up();
    await expectSaved(page, (canonical) =>
      canonical.canvas.every((record) => {
        const old = before.find((item) => item.id === record.id)!;
        return (
          old.kind === "shape" &&
          record.kind === "shape" &&
          record.position[0] - old.position[0] > 50 &&
          Math.abs(
            record.position[0] - old.position[0] - (record.position[1] - old.position[1]) * 3,
          ) < 1
        );
      }),
    );
    expect(groupOf(await canonicalPage(page), groupId).document).toEqual(saved);

    await load.click({ force: true });
    await page.getByLabel("Diagrams", { exact: true }).click();
    await page.getByRole("button", { name: "Detach into shapes" }).click();
    await expectSaved(page, (canonical) =>
      canonical.canvas.every((record) => record.groupId === undefined && !("diagram" in record)),
    );
    // Detached shapes are independently editable native records.
    const detached = (await canonicalPage(page)).canvas;
    const shape = (await load.boundingBox())!;
    await canvasOf(page).click({ position: { x: 5, y: 5 } });
    await page.mouse.move(shape.x + shape.width / 2, shape.y + shape.height / 2);
    await page.mouse.down();
    await page.mouse.move(shape.x + shape.width / 2 + 80, shape.y + shape.height / 2, { steps: 6 });
    await page.mouse.up();
    await expectSaved(page, (canonical) => {
      const moved = canonical.canvas.filter(
        (record) =>
          JSON.stringify(record) !== JSON.stringify(detached.find((item) => item.id === record.id)),
      );
      return moved.length === 1;
    });
  } finally {
    peer.destroy();
  }
});

test("QHD: a reserved diagram blocks another tab's group edits but allows copying and unrelated work", async ({
  page,
  context,
}) => {
  const fixture = trainingFlowchartFixture();
  const { peer, groupId, records, revision } = await placeFixture(page, fixture);
  const other = await context.newPage();
  try {
    await other.setViewportSize(DISPLAYS.QHD);
    await other.goto(page.url());
    await expect(pageElements(other)).toHaveCount(records.length);
    const editor = await editDiagram(page, records[0]!.id);
    await expect(editor.getByText("Diagram reserved for editing", { exact: true })).toBeAttached();

    await other.getByRole("button", { name: "Select", exact: true }).click();
    await selectMember(other, records[0]!.id);
    await other.keyboard.press("Delete");
    await expect(other.locator(".layer-notice")).toBeVisible();
    await expect(pageElements(other)).toHaveCount(records.length);
    await other.keyboard.press("Control+z");
    await settleFrames(other);
    expect(groupOf(await canonicalPage(other), groupId).revision).toBe(revision);

    await selectMember(other, records[0]!.id);
    await other.getByLabel("Diagrams", { exact: true }).click();
    await other.getByRole("button", { name: "Edit diagram…" }).click();
    const blocked = diagramEditor(other);
    await expect(blocked.getByText(/reserved by/)).toBeVisible();
    await other.keyboard.press("Escape");
    await expect(blocked).toHaveCount(0);

    // Copying a reserved diagram makes an independent group; unrelated ink still saves.
    await selectMember(other, records[0]!.id);
    await other.keyboard.press("Control+c");
    await other.keyboard.press("Control+v");
    await other.getByRole("button", { name: "Pen", exact: true }).click();
    const box = (await canvasOf(other).boundingBox())!;
    await other.mouse.move(box.x + box.width - 300, box.y + box.height - 200);
    await other.mouse.down();
    await other.mouse.move(box.x + box.width - 200, box.y + box.height - 150, { steps: 6 });
    await other.mouse.up();
    await expectSaved(other, (canonical) => {
      const groups = new Set(canonical.canvas.flatMap((record) => record.groupId ?? []));
      return groups.size === 2 && canonical.canvas.some((record) => record.kind === "ink");
    });

    await addModule(page, "Rectangle");
    await editor.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(editor).toHaveCount(0);
    // Both tabs converge on the same complete, newly revised group.
    for (const tab of [page, other])
      await expectSaved(tab, (canonical) => {
        const group = groupOf(canonical, groupId);
        return (
          group.revision !== revision && group.document.items.length > fixture.document.items.length
        );
      });
  } finally {
    await other.close();
    peer.destroy();
  }
});

test("QHD: dense figure keeps ink work budgets and drag previews local", async ({ page }, info) => {
  await page.addInitScript(installCanvasBaselineProbe);
  const fixture = maskedAttentionFixture();
  await page.setViewportSize(DISPLAYS.QHD);
  await page.goto("/");
  await openNewPage(page);

  const sent = { yjs: 0 };
  page.on("websocket", (socket) => {
    if (!new URL(socket.url()).pathname.startsWith("/sync/")) return;
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string" && payload[0] === 0 && payload[1] === 2) sent.yjs++;
    });
  });

  /** Draws strokes with the baseline probe and returns their per-insertion work and timing. */
  async function strokes(count: number) {
    await page.getByRole("button", { name: "Pen", exact: true }).click();
    const box = (await canvasOf(page).boundingBox())!;
    const results = [];
    for (let i = 0; i < count; i++) {
      const x = Math.round(box.x + box.width - 400 + i * 30);
      const y = Math.round(box.y + box.height - 300);
      await page.mouse.move(x, y);
      await page.evaluate(() => window.canvasBaseline!.arm());
      await page.mouse.down();
      await page.mouse.move(x + 24, y + 13);
      await page.waitForFunction(() => window.canvasBaseline!.sample.previewFrameMs !== undefined);
      await page.mouse.move(x + 49, y + 7);
      await page.mouse.up();
      await page.waitForFunction(() => {
        const { work, stages } = window.canvasBaseline!.sample;
        return work && stages.host && stages.disk;
      });
      results.push(
        await page.evaluate(() => {
          const { work, commitFrameMs, previewFrameMs } = window.canvasBaseline!.sample;
          globalThis.__squillpadCanvasMeasurement = undefined;
          return { work: work!, commitFrameMs: commitFrameMs!, previewFrameMs: previewFrameMs! };
        }),
      );
    }
    return results;
  }

  const plain = await strokes(4);
  const peer = await pagePeer(page);
  try {
    const { groupId, records } = await peer.insert(fixture.document, [20, 20]);
    await expect(pageElements(page)).toHaveCount(records.length + 4);
    const dense = await strokes(4);
    // The same per-insertion budgets as the canvas baseline hold beside a dense diagram.
    for (const { work } of [...plain, ...dense]) {
      for (const [counter, budget] of Object.entries({
        "history.recordsSerialized": 0,
        "synchronization.recordsReconciled": 1,
        "projection.recordsDecoded": 1,
        "indexing.recordsIndexed": 1,
        "indexing.rebuilds": 0,
        "rendering.inkPathCacheMisses": 1,
      }))
        expect(work[counter] ?? 0, counter).toBeLessThanOrEqual(budget);
    }
    const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;
    const timing = {
      records: records.length,
      plainCommitMs: median(plain.map((sample) => sample.commitFrameMs)),
      diagramCommitMs: median(dense.map((sample) => sample.commitFrameMs)),
      plainPreviewMs: median(plain.map((sample) => sample.previewFrameMs)),
      diagramPreviewMs: median(dense.map((sample) => sample.previewFrameMs)),
    };

    // A drag in the editor previews locally and commits one undoable edit on release.
    const editor = await editDiagram(page, records[0]!.id);
    const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
    await editor.getByRole("button", { name: "Fit", exact: true }).click();
    const start = await pointOn(surface, fixture.ids.attention!);
    await select(page, surface, fixture.ids.attention!);
    const published = sent.yjs;
    // Time from each pointer event to the frame after it, as the canvas baseline times previews.
    await page.evaluate(() => {
      const lag: number[] = [];
      (window as unknown as { dragLag: number[] }).dragLag = lag;
      document.addEventListener(
        "pointermove",
        (event) => {
          if (event.buttons !== 1) return;
          requestAnimationFrame(() =>
            requestAnimationFrame(() => lag.push(performance.now() - event.timeStamp)),
          );
        },
        true,
      );
    });
    const undo = editor.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeDisabled();
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let step = 1; step <= 30; step++)
      await page.mouse.move(start.x + step * 6, start.y + step * 2);
    // Previews stay local: nothing is published or recorded until release.
    expect(sent.yjs).toBe(published);
    await expect(undo).toBeDisabled();
    await page.mouse.up();
    await expect(undo).toBeEnabled();
    await undo.click();
    await expect(undo).toBeDisabled();
    expect(sent.yjs).toBe(published);
    expect(groupOf(await canonicalPage(page), groupId).document).toEqual(fixture.document);
    const lag = await page.evaluate(() => (window as unknown as { dragLag: number[] }).dragLag);
    await closeDirty(page, "Discard draft");
    // Timings are recorded for comparison only; headless software compositing inflates the
    // editor's backdrop blur cost, so they are not asserted.
    const result = { ...timing, dragPaintMedianMs: median(lag), dragPaintSamples: lag.length };
    await info.attach("diagram-responsiveness", {
      body: JSON.stringify(result, null, 2),
      contentType: "application/json",
    });
    console.log(JSON.stringify(result));
  } finally {
    peer.destroy();
  }
});
