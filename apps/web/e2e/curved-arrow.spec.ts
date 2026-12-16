import type { ArrowGeometry } from "@squillpad/core-model";

import {
  canonicalPage,
  expect,
  expectSaved,
  openNewPage,
  shapesMenuTrigger,
  test,
  type CanonicalPage,
} from "./support";

function arrowGeometry(canonical: CanonicalPage): ArrowGeometry | undefined {
  const record = canonical.canvas.find(
    (candidate) => candidate.kind === "shape" && candidate.geometry.kind === "arrow",
  );
  return record?.kind === "shape" && record.geometry.kind === "arrow" ? record.geometry : undefined;
}

test("places a curved arrow by start, end and bend with a live silhouette", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;
  const at = (x: number, y: number) => [bounds.x + x, bounds.y + y] as const;
  await shapesMenuTrigger(page).click();
  await page.getByTitle(/^Curved arrow tool/u).click();

  const preview = page.locator(".canvas-shape-preview.is-silhouette");
  const guides = page.locator(".kind-shape-guide circle");
  await page.mouse.click(...at(300, 400));
  await page.mouse.move(...at(700, 400), { steps: 4 });
  // A level line has no height, so check it is drawn rather than "visible".
  await expect(preview.locator("line[marker-end]")).toBeAttached();
  await expect(guides).toHaveCount(1);

  await page.mouse.click(...at(700, 400));
  await page.mouse.move(...at(450, 250), { steps: 4 });
  await expect(preview.locator("path[marker-end]")).toBeVisible();
  await expect(guides).toHaveCount(2);
  await expect(page.locator(".canvas-element.kind-shape")).toHaveCount(0);

  await page.mouse.click(...at(450, 250));
  await expect(preview).toHaveCount(0);
  await expect(guides).toHaveCount(0);
  await expectSaved(page, (canonical) => arrowGeometry(canonical)?.via !== undefined);
  const placed = arrowGeometry(await canonicalPage(page))!;
  await expect(page.locator(".canvas-element.kind-shape path[marker-end]")).toBeVisible();

  // Selected, it offers handles for its start, bend and end.
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.mouse.click(...at(450, 250));
  const bend = page.getByRole("button", { name: "Move arrow bend", exact: true });
  await expect(bend).toBeVisible();
  await expect(page.getByRole("button", { name: /^Move arrow (start|end)$/u })).toHaveCount(2);
  const handle = (await bend.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 300, {
    steps: 5,
  });
  await page.mouse.up();
  await expectSaved(page, (canonical) => {
    const edited = arrowGeometry(canonical);
    return edited?.via !== undefined && edited.via[1] - edited.start[1] > 0;
  });
  expect(placed.via![1]).toBeLessThan(placed.start[1]);
  expect(errors).toEqual([]);
});

test("cancels a curved arrow in progress with Escape", async ({ page }) => {
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;
  await shapesMenuTrigger(page).click();
  await page.getByTitle(/^Curved arrow tool/u).click();
  await page.mouse.click(bounds.x + 300, bounds.y + 300);
  await page.mouse.move(bounds.x + 600, bounds.y + 300);
  await expect(page.locator(".canvas-shape-preview.is-silhouette")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".canvas-shape-preview")).toHaveCount(0);
  // The next click starts a fresh arrow rather than finishing the cancelled one.
  await page.mouse.click(bounds.x + 300, bounds.y + 500);
  await page.mouse.move(bounds.x + 500, bounds.y + 500);
  await expect(page.locator(".kind-shape-guide circle")).toHaveCount(1);
});
