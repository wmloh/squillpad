import { expect, openNavigation, test } from "./support";

test("cues clipped navigation rows and reveals the overlay scrollbar on edge rest at QHD", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const hierarchy = (await (await page.request.get("/api/hierarchy")).json()) as {
    sections: { manifest: { id: string } }[];
  };
  const sectionId = hierarchy.sections[0]?.manifest.id as string;
  for (let index = 0; index < 60; index += 1) {
    const response = await page.request.post("/api/hierarchy/commands", {
      data: { action: "create-page", sectionId, title: `Long ${index + 1}` },
    });
    expect(response).toBeOK();
  }
  await page.reload();
  await openNavigation(page);

  const frame = page.locator(".page-list-frame");
  const list = page.locator(".page-list");
  await expect(list.locator("> li[data-reorder-id]")).toHaveCount(61);
  await list.evaluate((element) => (element.scrollTop = 0));

  // Rows below the fold are cued at the bottom only, with no native scrollbar taking width.
  await expect(frame).toHaveAttribute("data-overflow", "after");
  await expect(frame.locator(".scroll-frame__cue--after")).toHaveCSS("opacity", "1");
  await expect(frame.locator(".scroll-frame__cue--before")).toHaveCSS("opacity", "0");
  expect(await list.evaluate((element) => element.offsetWidth - element.clientWidth)).toBe(0);
  await list.evaluate((element) => (element.scrollTop = element.scrollHeight / 3));
  await expect(frame).toHaveAttribute("data-overflow", "before after");
  await page.screenshot({ path: testInfo.outputPath("navigation-scroll-cues.png") });

  // Resting in the gutter beside the list reveals the thumb after a delay; dragging it scrolls.
  const bounds = await frame.boundingBox();
  if (bounds === null) throw new Error("Missing page list bounds");
  await page.mouse.move(bounds.x + bounds.width + 3, bounds.y + bounds.height / 2);
  await page.waitForTimeout(400);
  await expect(frame).not.toHaveAttribute("data-scrollbar-visible");
  await expect(frame).toHaveAttribute("data-scrollbar-visible", "");
  await expect(frame.locator(".scroll-frame__rail")).toHaveCSS("opacity", "1");
  await page.screenshot({ path: testInfo.outputPath("navigation-scrollbar-revealed.png") });
  const thumb = await frame.locator(".scroll-frame__thumb").boundingBox();
  if (thumb === null) throw new Error("Missing scrollbar thumb");
  const before = await list.evaluate((element) => element.scrollTop);
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 60, thumb.y + thumb.height / 2 + 80, {
    steps: 4,
  });
  await page.mouse.up();
  expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(before);

  // Away from the edge, the thumb lingers for a moment and then fades out.
  await page.waitForTimeout(400);
  await expect(frame).toHaveAttribute("data-scrollbar-visible", "");
  await expect(frame).not.toHaveAttribute("data-scrollbar-visible");

  // A row dragged to the bottom edge scrolls the list toward the rows it cannot see.
  await list.evaluate((element) => (element.scrollTop = 0));
  const row = list.locator("> li[data-reorder-id]").first();
  const rowBounds = await row.boundingBox();
  if (rowBounds === null) throw new Error("Missing page row");
  await page.mouse.move(rowBounds.x + 40, rowBounds.y + rowBounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(rowBounds.x + 40, bounds.y + bounds.height - 6, { steps: 8 });
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
  await page.mouse.up();
});
