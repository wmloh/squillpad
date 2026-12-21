import type { ShapeCanvasRecord } from "@squillpad/core-model";
import {
  canonicalPage,
  drag,
  expect,
  expectSaved,
  openNewPage,
  pageElements,
  reopenHost,
  test,
} from "./support";

test("renders and edits stand-alone native diagram parts, then saves and reopens them", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const style = { strokeColor: "#235e8c", strokeWidth: 3, fillColor: "#bde3fa", opacity: 1 };
  const shapes: ShapeCanvasRecord[] = [
    {
      id: "123e4567-e89b-42d3-a456-426614174000",
      kind: "shape",
      position: [80, 80],
      z: 0,
      style,
      geometry: { kind: "rectangle", width: 150, height: 90, radius: 20 },
    },
    {
      id: "123e4567-e89b-42d3-a456-426614174001",
      kind: "shape",
      position: [300, 80],
      z: 1,
      style,
      geometry: {
        kind: "polygon",
        points: [
          [0, 0],
          [160, 45],
          [0, 90],
        ],
      },
    },
    {
      id: "123e4567-e89b-42d3-a456-426614174002",
      kind: "shape",
      position: [80, 250],
      z: 2,
      style: { ...style, dash: [8, 4] },
      geometry: {
        kind: "path",
        start: [0, 0],
        closed: false,
        segments: [{ kind: "cubic", control1: [50, -80], control2: [140, 80], to: [210, 0] }],
        startMarker: "circle",
        endMarker: "triangle",
      },
    },
    {
      id: "123e4567-e89b-42d3-a456-426614174003",
      kind: "shape",
      position: [80, 380],
      z: 3,
      style,
      geometry: {
        kind: "label",
        width: 210,
        height: 80,
        text: {
          source: "Encoder\n$x^2 + y^2$",
          color: "#456e94",
          fontSize: 24,
          minimumFontSize: 12,
          alignment: "center",
          wrap: true,
          fit: true,
          rotateWithItem: false,
          padding: 4,
        },
      },
    },
  ];
  await canvas.focus();
  await canvas.evaluate((target, elements) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      JSON.stringify({ format: "squillpad/canvas-v2", elements, sources: {} }),
    );
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  }, shapes);
  await expect(pageElements(page)).toHaveCount(4);
  const rounded = pageElements(page).filter({ has: page.locator("rect[rx='20']") });
  const polygon = pageElements(page).filter({ has: page.locator("path[d$='Z']") });
  const path = pageElements(page).filter({ has: page.locator("path[stroke-dasharray='8 4']") });
  const label = pageElements(page).filter({ has: page.locator("foreignObject") });
  await expect(rounded).toHaveCount(1);
  await expect(path.locator("polygon")).toHaveCount(2);
  await expect(label.locator(".katex")).toHaveCount(1);
  await expect(label.locator("svg")).not.toHaveAttribute("data-label-overflow", "true");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await canvas.click({ position: { x: 800, y: 650 } });
  await polygon.click();
  const handle = page.getByRole("button", { name: "Move polygon point 2" });
  await expect(handle).toBeVisible();
  const point = (await handle.boundingBox())!;
  await drag(page, point.x + point.width / 2, point.y + point.height / 2, 40, 20);
  await label.dblclick();
  const editor = page.getByRole("textbox", { name: "Edit diagram label" });
  await expect(editor).toBeFocused();
  await editor.fill("Updated\n$x^3$");
  await editor.press("Control+Enter");
  await expect(editor).toHaveCount(0);
  await expect(label).toContainText("Updated");
  await label.dblclick();
  await editor.fill("A long label ".repeat(100));
  await editor.press("Control+Enter");
  await expect(label.locator("svg").first()).toHaveAttribute("data-label-overflow", "true");
  await label.dblclick();
  await editor.fill("Updated\n$x^3$");
  await editor.press("Control+Enter");
  await expect(label.locator("svg").first()).not.toHaveAttribute("data-label-overflow", "true");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(label.locator(".katex")).toHaveCount(1);
  await expectSaved(page, (saved) =>
    saved.canvas.some(
      (record) =>
        record.kind === "shape" &&
        record.geometry.kind === "label" &&
        record.geometry.text.source === "Updated\n$x^3$",
    ),
  );
  const saved = await canonicalPage(page);
  expect(
    saved.canvas.find((record) => record.kind === "shape" && record.geometry.kind === "polygon"),
  ).not.toMatchObject({ geometry: shapes[1]!.geometry });
  await reopenHost(request);
  await page.reload();
  await expect(pageElements(page)).toHaveCount(4);
  await expect(label).toContainText("Updated");
  await expect(path.locator("polygon")).toHaveCount(2);
  await expectSaved(page);
});
