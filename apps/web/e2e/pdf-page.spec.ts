import {
  canonicalPage,
  chooseOption,
  chooseRectangle,
  drag,
  expect,
  expectSaved,
  gotoStarterPage,
  openNavigation,
  pageElements,
  settleFrames,
  test,
  type Locator,
  type Page,
} from "./support";

/** Builds a PDF whose pages have a red block in the top left quarter and a page number. */
function makePdf(sizes: readonly (readonly [width: number, height: number])[]): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${sizes.length} /Kids [${sizes.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...sizes.flatMap(([width, height], i) => {
      const content = `1 0 0 rg 0 ${height / 2} ${width / 2} ${height / 2} re f 0 g BT /F1 48 Tf ${width / 2 + 20} 60 Td (Page ${i + 1}) Tj ET`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
  ];
  let text = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const offset = text.length;
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) text += `${String(offset).padStart(10, "0")} 00000 n \n`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, "latin1");
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "New page from PDF" });
const canvas = (page: Page) => page.getByLabel("Bounded page canvas", { exact: true });
const sheets = (page: Page) => page.locator(".spatial-canvas .pdf-sheet");
const pdfPage = (page: Page, number: number) =>
  canvas(page).getByRole("img", { name: `PDF page ${number}`, exact: true });

async function choosePdf(page: Page, sizes: Parameters<typeof makePdf>[0]) {
  await openNavigation(page);
  await page.getByRole("button", { name: "New page from PDF", exact: true }).click();
  await expect(dialog(page)).toHaveAttribute("data-confirmation-phase", "open");
  await dialog(page)
    .getByLabel("PDF file")
    .setInputFiles({ name: "Paper.pdf", mimeType: "application/pdf", buffer: makePdf(sizes) });
  await expect(dialog(page).getByLabel("Page title")).toHaveValue("Paper");
}

async function createPage(page: Page) {
  await dialog(page).getByRole("button", { name: "Create page" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(canvas(page)).toBeVisible();
  await expect(pdfPage(page, 1).locator("canvas")).not.toHaveCount(0);
  await settleFrames(page);
}

/** The rendered color at a point given as fractions of an element's box. */
async function colorAt(page: Page, target: Locator, fx: number, fy: number) {
  const box = (await target.boundingBox())!;
  const shot = await page.screenshot({
    clip: { x: box.x + box.width * fx, y: box.y + box.height * fy, width: 1, height: 1 },
  });
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
    const pixels = context.getContext("2d")!;
    pixels.drawImage(image, 0, 0);
    return [...pixels.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  }, shot.toString("base64"));
}

test("creates an annotatable page from a mixed-size PDF at FHD", async ({ page }) => {
  await gotoStarterPage(page);
  await choosePdf(page, [
    [612, 792],
    [612, 792],
    [396, 612],
  ]);
  await dialog(page).getByLabel("PDF pages").fill("1-9");
  await expect(dialog(page).getByRole("alert")).toHaveText("Choose pages from 1 to 3.");
  await expect(dialog(page).getByRole("button", { name: "Create page" })).toBeDisabled();
  await dialog(page).getByLabel("PDF pages").fill("1, 3");
  await dialog(page).getByLabel("Left margin (% of PDF width)").fill("0");
  await dialog(page).getByLabel("Right margin (% of PDF width)").fill("50");
  await createPage(page);

  // Letter is 816 × 1056 canvas units, and half its width is added on the right only.
  const sheet = (await sheets(page).first().boundingBox())!;
  const first = (await pdfPage(page, 1).boundingBox())!;
  expect(sheet.width / sheet.height).toBeCloseTo(1224 / 1056, 2);
  expect(first.x).toBeCloseTo(sheet.x, 0);
  expect(first.width).toBeCloseTo((sheet.width * 2) / 3, 0);
  expect(await colorAt(page, pdfPage(page, 1), 0.25, 0.1)).toEqual([255, 0, 0]);
  expect(await colorAt(page, pdfPage(page, 1), 0.75, 0.1)).toEqual([255, 255, 255]);
  expect(await colorAt(page, sheets(page).first(), 0.9, 0.1)).toEqual([255, 255, 255]);
  // The smaller page keeps its true size, centered in the PDF area.
  await expect(pdfPage(page, 3)).toBeAttached();
  const second = (await sheets(page).nth(1).boundingBox())!;
  const third = (await pdfPage(page, 3).boundingBox())!;
  expect(third.width / first.width).toBeCloseTo(396 / 612, 2);
  expect(third.x + third.width / 2).toBeCloseTo(first.x + first.width / 2, 0);
  expect(third.y + third.height / 2).toBeCloseTo(second.y + second.height / 2, 0);

  await chooseRectangle(page);
  await drag(page, sheet.x + sheet.width * 0.75, sheet.y + 80, 60, 50);
  await expect(pageElements(page)).toHaveCount(1);
  await expectSaved(page);

  // Sheets with PDF pages stay; blank ones can be added after them and removed again.
  const remove = page.locator(".canvas-page-remove");
  await expect(remove).toHaveCount(0);
  const add = page.getByRole("button", { name: "Hold to add a page between pages 1 and 2" });
  await add.dispatchEvent("pointerdown", { pointerId: 1, pointerType: "mouse", button: 0 });
  await expect(page.locator(".canvas-page-boundary")).toHaveCount(3);
  await expect(remove).toHaveCount(1);
  await expectSaved(page, (saved) => saved.pageSlots?.length === 3);

  await page.reload();
  await expect(pdfPage(page, 1).locator("canvas")).not.toHaveCount(0);
  await expect(pageElements(page)).toHaveCount(1);
  expect((await canonicalPage(page)).pageSlots).toHaveLength(3);
});

test("shows a stored PDF page while offline", async ({ page, context }) => {
  await gotoStarterPage(page);
  await choosePdf(page, [[612, 792]]);
  await createPage(page);
  expect(await colorAt(page, pdfPage(page, 1), 0.25, 0.1)).toEqual([255, 0, 0]);
  const pages = page.locator(".page-list > li > .page-select");
  await pages.first().click();
  await expect(page.getByLabel("Infinite page canvas")).toBeVisible();
  await expect(sheets(page)).toHaveCount(0);

  await context.setOffline(true);
  try {
    await expect(page.getByText("Offline", { exact: true })).toBeVisible();
    await pages.last().click();
    await expect(sheets(page).first()).toBeVisible();
    await expect
      .poll(() => colorAt(page, pdfPage(page, 1), 0.25, 0.1), { timeout: 10_000 })
      .toEqual([255, 0, 0]);
  } finally {
    await context.setOffline(false);
  }
});

test.describe("at QHD", () => {
  test.use({ viewport: { width: 2560, height: 1440 } });

  test("inverts colors for paper and content, independent of the app theme", async ({ page }) => {
    await gotoStarterPage(page);
    await choosePdf(page, [[612, 792]]);
    await chooseOption(dialog(page).getByRole("combobox", { name: "Colors" }), "Inverted");
    await createPage(page);
    const sheet = sheets(page).first();
    expect(await colorAt(page, pdfPage(page, 1), 0.25, 0.1)).toEqual([0, 255, 255]);
    expect(await colorAt(page, pdfPage(page, 1), 0.75, 0.1)).toEqual([0, 0, 0]);
    expect(await colorAt(page, sheet, 0.02, 0.1)).toEqual([0, 0, 0]);
    const theme = page.locator(".canvas-content-theme");
    await expect(theme).toHaveCSS("color", "rgb(236, 238, 234)");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    const colors = page.getByRole("combobox", { name: "PDF colors" });
    await chooseOption(colors, "Inverted, keep hues");
    await expect
      .poll(async () => {
        const [red, green, blue] = await colorAt(page, pdfPage(page, 1), 0.25, 0.1);
        return red! > green! && red! > blue!;
      })
      .toBe(true);
    await chooseOption(colors, "Original colors");
    await expect(theme).toHaveCSS("color", "rgb(36, 40, 38)");
    await expect.poll(() => colorAt(page, sheet, 0.02, 0.1)).toEqual([255, 255, 255]);

    // White paper keeps light code backgrounds inside the dark application.
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    const codeBackground = await theme.evaluate((element) => {
      const content = document.createElement("div");
      content.className = "markdown-content";
      const code = content.appendChild(document.createElement("code"));
      element.append(content);
      const { backgroundColor } = getComputedStyle(code);
      content.remove();
      return backgroundColor;
    });
    expect(codeBackground).toBe("rgb(238, 243, 239)");
  });
});

test.describe("at UWQHD", () => {
  test.use({ viewport: { width: 3440, height: 1440 } });

  test("draws visible text at full resolution and only nearby sheets", async ({ page }) => {
    await gotoStarterPage(page);
    await choosePdf(
      page,
      Array.from({ length: 60 }, () => [612, 792] as const),
    );
    await createPage(page);
    expect(await sheets(page).count()).toBeLessThan(10);
    expect(await page.locator(".canvas-page-boundary").count()).toBeLessThan(20);

    const view = (await canvas(page).boundingBox())!;
    await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
    await page.keyboard.down("Control");
    for (let i = 0; i < 6; i += 1) await page.mouse.wheel(0, -200);
    await page.keyboard.up("Control");
    // Some drawing must have at least one bitmap pixel for each screen pixel it covers.
    await expect
      .poll(() =>
        page.locator(".pdf-page canvas").evaluateAll((items) =>
          Math.max(
            ...items.map((item) => {
              const bitmap = item as HTMLCanvasElement;
              return bitmap.width / bitmap.getBoundingClientRect().width;
            }),
          ),
        ),
      )
      .toBeGreaterThan(0.99);
  });

  test("explains why a file cannot be used", async ({ page }) => {
    await gotoStarterPage(page);
    await openNavigation(page);
    const trigger = page.getByRole("button", { name: "New page from PDF", exact: true });
    await trigger.click();
    await dialog(page)
      .getByLabel("PDF file")
      .setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("hi") });
    await expect(dialog(page).getByRole("alert")).toHaveText("This file is not a readable PDF.");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});
