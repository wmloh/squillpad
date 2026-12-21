import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import {
  applyDiagramCommand,
  DIAGRAM_IDENTITY,
  diagramCatalogEntry,
  diagramFreeEndpoint,
  diagramPresetConnection,
  elementBounds,
  instantiateDiagramPreset,
  nativeDiagramAdapter,
  projectDiagram,
  reconstructNativeDiagram,
  type CanvasBounds,
  type DiagramDocument,
  type ShapeCanvasRecord,
} from "@squillpad/core-model";
import type { Download } from "@playwright/test";
import { createPageDocument, PageSyncClient } from "@squillpad/synchronization";
import {
  expect,
  expectSaved,
  gotoStarterPage,
  HOST,
  openNavigation,
  pageElements,
  settleFrames,
  test,
  type Page,
} from "./support";

const ORIGIN = [120, 120] as const;

/** A matrix, math labels inside an ellipse and a rectangle, and a connector with an arrowhead. */
function figure(): DiagramDocument {
  const matrix = instantiateDiagramPreset(diagramCatalogEntry("data-matrix")!, {
    parameters: { rows: 3, columns: 2 },
  });
  const activation = instantiateDiagramPreset(diagramCatalogEntry("ellipse")!, {
    label: "$\\sigma(x)$",
    transform: [1, 0, 0, 1, 220, 10],
  });
  const attention = instantiateDiagramPreset(diagramCatalogEntry("rectangle")!, {
    label: "$$\\frac{QK^\\top}{\\sqrt{d_k}}$$",
    width: 160,
    height: 90,
    transform: [1, 0, 0, 1, 400, 0],
  });
  return applyDiagramCommand(
    { version: 1, items: [...matrix.items, ...activation.items, ...attention.items] },
    {
      kind: "connect",
      ...diagramPresetConnection(diagramCatalogEntry("connector-arrow")!, {
        id: "flow",
        parentId: null,
        start: diagramFreeEndpoint(DIAGRAM_IDENTITY, [130, 45]),
        end: diagramFreeEndpoint(DIAGRAM_IDENTITY, [215, 45]),
      }),
    },
  );
}

/** Reads RGBA pixels and dark-pixel counts from an image in the browser. */
async function samplePng(
  page: Page,
  bytes: Buffer,
  points: readonly (readonly [number, number])[],
  regions: readonly CanvasBounds[],
) {
  return page.evaluate(
    async ({ data, points, regions }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return {
        width: image.width,
        height: image.height,
        pixels: points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]),
        dark: regions.map(({ x, y, width, height }) => {
          const pixels = context.getImageData(x, y, width, height).data;
          let count = 0;
          for (let index = 0; index < pixels.length; index += 4)
            if (pixels[index + 3]! > 128 && pixels[index]! + pixels[index + 1]! < 200) count++;
          return count;
        }),
      };
    },
    { data: bytes.toString("base64"), points, regions },
  );
}

const hex = (color: string) =>
  [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16));
const near = (actual: readonly number[], expected: readonly number[]) =>
  expected.every((value, index) => Math.abs(actual[index]! - value) <= 6);

async function download(page: Page, click: () => Promise<void>): Promise<Download> {
  const downloading = page.waitForEvent("download");
  await click();
  return downloading;
}

test("QHD: page and diagram-only exports keep connectors, matrix cells and math typography", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await gotoStarterPage(page);
  await openNavigation(page);
  await page.getByRole("button", { name: "New bounded page", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "New bounded page" });
  await picker.getByRole("combobox", { name: "Page size" }).click();
  await picker.getByRole("option", { name: /^Letter landscape /u }).click();
  await picker.getByRole("checkbox", { name: "Unbounded vertically" }).check();
  await picker.getByRole("radio", { name: "Discrete pages" }).click();
  await picker.getByRole("button", { name: "Create page" }).click();
  await expect(page.locator(".canvas-page-boundary")).toBeVisible();
  await settleFrames(page);

  // Seed a group stored by projection version 1, before interior label outlines.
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
  const graph = figure();
  const groupId = randomUUID();
  const records: ShapeCanvasRecord[] = projectDiagram(
    graph,
    [...ORIGIN],
    nativeDiagramAdapter(graph, 1),
    1,
  ).map((member, z) => ({
    kind: "shape",
    ...member.native,
    id: randomUUID(),
    groupId,
    z,
    diagram: {
      partKey: member.partKey,
      ...(member.source ? { source: member.source, revision: randomUUID() } : {}),
    },
  }));
  try {
    await expect.poll(() => seed.status).toBe("synchronized");
    const inserted = await seed.requestDiagram({
      action: "mutate",
      changes: [{ groupId, revision: null, records }],
    });
    expect(inserted.kind).toBe("mutated");
  } finally {
    seed.destroy();
    seed.document.destroy();
  }
  await expect(pageElements(page)).toHaveCount(records.length);
  await expect(page.locator(".canvas-element .katex")).toHaveCount(2);
  await expectSaved(page, ({ canvas }) => reconstructNativeDiagram(canvas).projectionVersion === 1);

  // World points to check: a matrix cell's fill, the connector's arrowhead and both math labels.
  const cell = records.find(
    (record) =>
      record.geometry.kind === "path" && record.geometry.closed && record.style.fillColor !== null,
  )!;
  const cellBounds = elementBounds(cell);
  const cellCenter = [
    cellBounds.x + cellBounds.width / 2,
    cellBounds.y + cellBounds.height / 2,
  ] as const;
  const connector = records.find(
    (record) => record.geometry.kind === "path" && record.geometry.endMarker !== undefined,
  )!;
  const arrowTip = [ORIGIN[0] + 211, ORIGIN[1] + 45] as const;
  const labels = records.filter((record) => record.geometry.kind === "label").map(elementBounds);
  expect(labels).toHaveLength(2);

  const actions = page.getByLabel("Page actions", { exact: true });
  const menu = page.getByRole("group", { name: "Import and export" });
  const pageExport = async (name: string) => {
    await actions.click();
    await expect(menu).toBeVisible();
    return download(page, () => menu.getByRole("button", { name, exact: true }).click());
  };

  const svgFile = await pageExport("Export SVG");
  const svg = await readFile(await svgFile.path(), "utf8");
  expect(svg).toMatch(/@font-face\{font-family:KaTeX_Main;src:url\(data:font\/woff2;base64,/u);
  expect(svg).toContain("font-family:KaTeX_Math;src:url(data:font/woff2;base64,");
  expect(svg).toContain(".katex .mfrac");
  expect(svg).not.toMatch(/url\((?!data:)/u);
  // Label math may draw its own radicals as SVG paths inside the label's foreign content.
  const shapes = svg.replace(/<foreignObject[\s\S]*?<\/foreignObject>/gu, "");
  expect(shapes.match(/<path d=/gu)).toHaveLength(
    records.filter((record) => record.geometry.kind === "path").length,
  );
  // Render the standalone file in isolation, where only its embedded fonts are available.
  await svgFile.saveAs(info.outputPath("page.svg"));
  const isolated = await page.context().newPage();
  await isolated.setViewportSize({ width: 2560, height: 1440 });
  await isolated.setContent(
    `<body style="margin:0;background:#fff"><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"></body>`,
  );
  await isolated.locator("img").evaluate((image: HTMLImageElement) => image.decode());
  await isolated.screenshot({ path: info.outputPath("page-svg.png") });
  await isolated.close();

  // On a discrete page, content exports cover the page, so pixels are page coordinates.
  const local = ([x, y]: readonly [number, number]) => [Math.round(x), Math.round(y)] as const;
  const localRegion = (bounds: CanvasBounds) => ({
    x: Math.ceil(bounds.x),
    y: Math.ceil(bounds.y),
    width: Math.floor(bounds.width),
    height: Math.floor(bounds.height),
  });
  const pngFile = await pageExport("Export PNG");
  const png = await readFile(await pngFile.path());
  await pngFile.saveAs(info.outputPath("page.png"));
  expect(png.readUInt32BE(16)).toBe(1056);
  const raster = await samplePng(
    page,
    png,
    [local(cellCenter), local(arrowTip)],
    labels.map(localRegion),
  );
  expect(near(raster.pixels[0]!, hex(cell.style.fillColor!))).toBe(true);
  expect(near(raster.pixels[1]!, hex(connector.style.strokeColor))).toBe(true);
  for (const count of raster.dark) expect(count).toBeGreaterThan(40);

  const pdfFile = await pageExport("Export PDF");
  const pdf = await readFile(await pdfFile.path());
  const stream = /\/Subtype \/Image.*?\/Length (\d+) >>\nstream\n/u.exec(pdf.toString("latin1"))!;
  expect(stream[0]).toContain("/Width 1056 /Height 816");
  const start = stream.index + stream[0].length;
  const pixels = inflateSync(pdf.subarray(start, start + Number(stream[1])));
  const at = ([x, y]: readonly [number, number]) => {
    const offset = (Math.round(y) * 1056 + Math.round(x)) * 3;
    return [...pixels.subarray(offset, offset + 3)];
  };
  expect(near(at(cellCenter), hex(cell.style.fillColor!))).toBe(true);
  expect(near(at(arrowTip), hex(connector.style.strokeColor))).toBe(true);
  for (const label of labels) {
    let dark = 0;
    for (let y = Math.ceil(label.y); y < label.y + label.height; y++)
      for (let x = Math.ceil(label.x); x < label.x + label.width; x++) {
        const [r, g] = at([x, y]);
        if (r! + g! < 200) dark++;
      }
    expect(dark).toBeGreaterThan(40);
  }

  // Diagram-only export from the editor, cropped to the drawing.
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator(`[data-canvas-element-id="${records[0]!.id}"]`).click();
  await page.getByLabel("Diagrams", { exact: true }).click();
  await page.getByRole("button", { name: "Edit diagram…" }).click();
  const editor = page.getByRole("dialog", { name: "Diagram editor" });
  await expect(editor).toHaveAttribute("data-dialog-phase", "open");
  const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
  await expect(surface.locator(".katex")).toHaveCount(2);
  await surface.screenshot({ path: info.outputPath("editor.png") });
  const trigger = editor.getByLabel("Export diagram", { exact: true });
  const exportMenu = editor.getByRole("group", { name: "Diagram export" });
  await trigger.click();
  await expect(exportMenu).toBeVisible();
  await exportMenu.getByRole("combobox", { name: "Export background" }).click();
  await page.getByRole("option", { name: "Transparent background" }).click();
  await expect(exportMenu).toBeVisible();
  await exportMenu.getByRole("button", { name: "Download SVG" }).focus();
  await expect(exportMenu.getByRole("button", { name: "Download SVG" })).toBeFocused();
  await exportMenu.screenshot({
    path: info.outputPath("diagram-menu.png"),
    animations: "disabled",
  });
  const diagramSvg = await readFile(
    await (
      await download(page, () => exportMenu.getByRole("button", { name: "Download SVG" }).click())
    ).path(),
    "utf8",
  );
  await expect(exportMenu).toBeHidden();
  expect(diagramSvg).not.toContain('height="100%" fill=');
  expect(diagramSvg).toContain("font-family:KaTeX_Main;src:url(data:font/woff2;base64,");
  const width = Number(/<svg [^>]*width="(\d+)"/u.exec(diagramSvg)![1]);
  expect(width).toBeLessThan(Number(/<svg [^>]*width="(\d+)"/u.exec(svg)![1]) - 8);

  await trigger.click();
  await exportMenu.getByRole("combobox", { name: "PNG scale" }).click();
  await page.getByRole("option", { name: "PNG at 3×" }).click();
  const diagramPngFile = await download(page, () =>
    exportMenu.getByRole("button", { name: "Download PNG" }).click(),
  );
  await expect(exportMenu).toBeHidden();
  await diagramPngFile.saveAs(info.outputPath("diagram.png"));
  const diagramPng = await samplePng(
    page,
    await readFile(await diagramPngFile.path()),
    [[0, 0]],
    [],
  );
  expect(diagramPng.width).toBe(width * 3);
  expect(diagramPng.pixels[0]![3]).toBe(0);

  // Escape closes the export menu first and leaves the editor open.
  await trigger.click();
  await expect(exportMenu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(exportMenu).toBeHidden();
  await expect(editor).toHaveAttribute("data-dialog-phase", "open");
  await expect(trigger).toBeFocused();

  // The menu surface follows the dark theme; the exported drawing keeps its explicit colors.
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.locator(`[data-canvas-element-id="${records[0]!.id}"]`).click();
  await page.getByLabel("Diagrams", { exact: true }).click();
  await page.getByRole("button", { name: "Edit diagram…" }).click();
  await expect(editor).toHaveAttribute("data-dialog-phase", "open");
  await trigger.hover();
  await trigger.click();
  await expect(exportMenu).toBeVisible();
  await exportMenu.getByRole("button", { name: "Download PNG" }).hover();
  await editor
    .locator(".diagram-editor-heading")
    .screenshot({ path: info.outputPath("diagram-menu-dark.png"), animations: "disabled" });
  await exportMenu.screenshot({
    path: info.outputPath("diagram-menu-dark-panel.png"),
    animations: "disabled",
  });
});
