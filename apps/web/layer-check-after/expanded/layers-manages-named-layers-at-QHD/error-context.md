# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: layers.spec.ts >> manages named layers at QHD
- Location: e2e/layers.spec.ts:12:1

# Error details

```
Error: expect(locator).toHaveAttribute(expected) failed

Locator:  getByLabel('Page layers').getByRole('region', { name: 'Notes' })
Expected: "true"
Received: "false"
Timeout:  5000ms

Call log:
  - Expect "toHaveAttribute" getByLabel('Page layers').getByRole('region', { name: 'Notes' }) with timeout 5000ms
  - waiting for getByLabel('Page layers').getByRole('region', { name: 'Notes' })
    14 × locator resolved to <section aria-label="Notes" data-active="true" data-selected="false">…</section>
       - unexpected value "false"

```

```yaml
- region "Notes":
  - button "Notes" [pressed]
  - button "Hide layer"
  - button "Lock layer"
  - button "Rename"
  - button "Move here" [disabled]
  - button "Move layer up" [disabled]: ↑
  - button "Move layer down" [disabled]: ↓
  - button "Delete"
```

# Test source

```ts
  1  | import {
  2  |   test,
  3  |   openNewPage,
  4  |   expect,
  5  |   chooseRectangle,
  6  |   drag,
  7  |   expectSaved,
  8  |   pageElements,
  9  |   canonicalPage,
  10 | } from "./support";
  11 | 
  12 | test("manages named layers at QHD", async ({ page }, info) => {
  13 |   await page.setViewportSize({ width: 2560, height: 1440 });
  14 |   await page.goto("/");
  15 |   const canvas = await openNewPage(page);
  16 |   const trigger = page.getByRole("button", { name: "Layers", exact: true });
  17 |   const panel = page.getByLabel("Page layers");
  18 |   const row = panel.getByRole("region", { name: "Notes" });
  19 |   const objects = pageElements(page);
  20 |   await trigger.click();
  21 |   await expect(panel).toHaveAttribute("data-phase", "open");
  22 |   expect(
  23 |     await panel.evaluate((el) =>
  24 |       parseFloat(getComputedStyle(el).getPropertyValue("--menu-origin-x")),
  25 |     ),
  26 |   ).toBeLessThan(0);
  27 |   await panel.getByText("+ New layer").click();
  28 |   const rename = panel.getByLabel("Layer name");
  29 |   await rename.fill("Notes");
  30 |   await rename.press("Enter");
  31 |   await expect(row).toHaveAttribute("data-active", "true");
  32 |   await panel.screenshot({ path: info.outputPath("light.png") });
  33 |   await page.keyboard.press("Escape");
  34 |   await expect(panel).toBeHidden();
  35 |   await expect(trigger).toBeFocused();
  36 |   await chooseRectangle(page);
  37 |   const bounds = (await canvas.boundingBox())!;
  38 |   const x = bounds.x + 270,
  39 |     y = bounds.y + 240;
  40 |   await drag(page, x, y, 200, 120);
  41 |   await expectSaved(page, (p) => p.canvas.length === 1 && !!p.canvas[0]?.layerId);
  42 |   await page.reload();
  43 |   await expect(objects).toHaveCount(1);
  44 |   await trigger.click();
  45 |   await expect(row).toHaveAttribute("data-active", "true");
  46 |   await page.mouse.click(x + 1, y + 20);
> 47 |   await expect(row).toHaveAttribute("data-selected", "true");
     |                     ^ Error: expect(locator).toHaveAttribute(expected) failed
  48 |   const base = panel.getByRole("region", { name: "Default" });
  49 |   await base.getByText("Move here").click();
  50 |   await expect(base).toHaveAttribute("data-selected", "true");
  51 |   await row.getByText("Move here").click();
  52 |   await expect(row).toHaveAttribute("data-selected", "true");
  53 |   await row.getByTitle("Lock layer").click();
  54 |   await expect(objects).toHaveAttribute("data-locked", "true");
  55 |   await chooseRectangle(page);
  56 |   await drag(page, x + 300, y, 150, 100);
  57 |   await expect(page.getByText(/Notes.*is locked/)).toBeVisible();
  58 |   await expect(objects).toHaveCount(1);
  59 |   await trigger.click();
  60 |   await row.getByTitle("Hide layer").click();
  61 |   await expect(objects).toHaveCount(0);
  62 |   await chooseRectangle(page);
  63 |   await drag(page, x + 300, y, 150, 100);
  64 |   await expect(page.getByText(/Notes.*is hidden/)).toBeVisible();
  65 |   await trigger.click();
  66 |   await row.getByTitle("Show layer").click();
  67 |   await row.getByTitle("Unlock layer").click();
  68 |   await row.getByText("Delete", { exact: true }).click();
  69 |   await row.getByText("Move objects to Default").click();
  70 |   await expectSaved(page, (p) => p.canvas.length === 1 && !p.canvas[0]?.layerId);
  71 |   await page.keyboard.press("Control+z");
  72 |   await expect(row).toBeVisible();
  73 |   await row.getByText("Delete", { exact: true }).click();
  74 |   await row.getByText("Delete layer and objects").click();
  75 |   await expect(objects).toHaveCount(0);
  76 |   await page.keyboard.press("Control+z");
  77 |   await expectSaved(page, (p) => !!p.canvas[0]?.layerId);
  78 |   await expect.poll(async () => (await canonicalPage(page)).canvas[0]?.locked).toBeUndefined();
  79 |   await page.getByRole("button", { name: "Switch to dark mode" }).click();
  80 |   await expect(panel).toBeHidden();
  81 |   await page.getByRole("button", { name: "Enter fullscreen" }).click();
  82 |   await page.emulateMedia({ reducedMotion: "reduce" });
  83 |   await trigger.click();
  84 |   await expect(panel).toHaveAttribute("data-phase", "open");
  85 |   await panel.getByText("+ New layer").click();
  86 |   await rename.fill("Sketch");
  87 |   await rename.press("Enter");
  88 |   await row.getByTitle("Move layer up").click();
  89 |   await expect(panel.getByRole("region").first()).toHaveAccessibleName("Notes");
  90 |   await row.getByText("Rename").hover();
  91 |   await panel.screenshot({ path: info.outputPath("dark.png") });
  92 |   await trigger.click();
  93 |   await expect(panel).toBeHidden();
  94 | });
  95 | 
```