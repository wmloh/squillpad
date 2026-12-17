import { readFile } from "node:fs/promises";

import {
  gotoStarterPage,
  expect,
  expectSaved,
  openFreshClient,
  openNewPage,
  pageApiPath,
  reopenHost,
  shapesMenuTrigger,
  test,
  type Page,
} from "./support";

const HOLD_WAIT_MS = 850;
const rectangle = [
  [0, 0],
  [90, -2],
  [182, 2],
  [180, 60],
  [178, 118],
  [95, 122],
  [-1, 118],
  [2, 60],
  [2, 2],
];

async function freshPage(page: Page) {
  await gotoStarterPage(page);
  const canvas = page.getByLabel("Infinite page canvas", { exact: true });
  await expect(canvas).toBeVisible();
  await openNewPage(page);
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  return canvas;
}

async function drawHeld(page: Page, points = rectangle, offset = { x: 140, y: 100 }) {
  const bounds = (await page.getByLabel("Infinite page canvas", { exact: true }).boundingBox())!;
  const origin = { x: bounds.x + offset.x, y: bounds.y + offset.y };
  await page.mouse.move(origin.x + points[0]![0]!, origin.y + points[0]![1]!);
  await page.mouse.down();
  for (const point of points.slice(1)) {
    await page.mouse.move(origin.x + point[0]!, origin.y + point[1]!, {
      steps: 3,
    });
  }
  const last = points[points.length - 1]!;
  return { x: origin.x + last[0]!, y: origin.y + last[1]! };
}

/** Returns the screen point midway along a rotated box record's top edge. */
async function outlinePoint(
  page: Page,
  record: {
    id: string;
    position: number[];
    geometry: { width: number; height: number; rotation?: number };
  },
): Promise<[number, number]> {
  const element = page.locator(`[data-canvas-element-id="${record.id}"]`);
  const box = (await element.boundingBox())!;
  const { width, height, rotation = 0 } = record.geometry;
  const angle = (rotation * Math.PI) / 180;
  // The element box is the rotated outline's bounds, so its center is the shape center.
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const local = { x: width / 4, y: -height / 2 + 1 };
  return [
    center.x + local.x * Math.cos(angle) - local.y * Math.sin(angle),
    center.y + local.x * Math.sin(angle) + local.y * Math.cos(angle),
  ];
}

/** Returns the screen point of a triangle record's first edge midpoint. */
async function trianglePoint(
  page: Page,
  record: { id: string; geometry: { vertices: number[][] }; style: { strokeWidth: number } },
): Promise<[number, number]> {
  const box = (await page.locator(`[data-canvas-element-id="${record.id}"]`).boundingBox())!;
  const vertices = record.geometry.vertices;
  // Relative vertices start at the record position; bounds add half a stroke around them.
  const left = Math.min(...vertices.map((vertex) => vertex[0]!)) - record.style.strokeWidth / 2;
  const top = Math.min(...vertices.map((vertex) => vertex[1]!)) - record.style.strokeWidth / 2;
  const [a, b] = vertices as [number[], number[]];
  return [box.x + (a[0]! + b[0]!) / 2 - left, box.y + (a[1]! + b[1]!) / 2 - top];
}

async function records(page: Page) {
  return (await (await page.request.get(pageApiPath(page))).json()).canvas;
}

for (const theme of ["light", "dark"] as const) {
  test(`holds, resizes and persists one editable rectangle in ${theme} mode`, async ({ page }) => {
    if (theme === "dark") {
      await page.setViewportSize({ width: 2560, height: 1440 });
      await page.emulateMedia({ reducedMotion: "reduce" });
    }
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const canvas = await freshPage(page);
    if ((await page.locator("html").getAttribute("data-theme")) !== theme) {
      await page.getByRole("button", { name: `Switch to ${theme} mode` }).click();
    }
    const tip = await drawHeld(page);
    const preview = page.locator(".canvas-shape-preview");
    await expect(preview.locator("rect")).toBeVisible();
    await expect(page.locator("[data-canvas-element-id]")).toHaveCount(0);
    expect(await records(page)).toHaveLength(0);
    await expect(page.locator(".canvas-ink-preview")).toBeHidden();
    const initial = (await preview.boundingBox())!;
    await page.mouse.move(tip.x - 35, tip.y - 20, { steps: 4 });
    const resized = (await preview.boundingBox())!;
    expect(resized.width).toBeCloseTo(initial.width + 35, 0);
    expect(resized.height).toBeCloseTo(initial.height + 20, 0);
    expect(resized.x + resized.width).toBeCloseTo(initial.x + initial.width, 0);
    expect(resized.y + resized.height).toBeCloseTo(initial.y + initial.height, 0);
    await page.screenshot({
      path: `../../.squillpad-runtime/ink-shape-preview-${theme}.png`,
    });
    await page.mouse.up();
    await expect(preview).toHaveCount(0);
    await expect(page.locator("[data-canvas-element-id].kind-shape rect")).toBeVisible();
    await expect(page.locator("[data-canvas-element-id].kind-ink")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Pen", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect.poll(async () => (await records(page)).length).toBe(1);
    const canonical = await records(page);
    expect(canonical[0].geometry.kind).toBe("rectangle");
    expect(canonical[0].style.fillColor).toBeNull();
    await canvas.focus();
    await page.keyboard.press("Control+z");
    await expect(page.locator("[data-canvas-element-id]")).toHaveCount(0);
    await page.keyboard.press("Control+Shift+z");
    await expect(page.locator("[data-canvas-element-id].kind-shape")).toHaveCount(1);
    await expect.poll(() => records(page)).toEqual(canonical);
    await page.reload();
    await expect(page.locator("[data-canvas-element-id].kind-shape rect")).toBeVisible();
    expect(await records(page)).toEqual(canonical);
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.locator("[data-canvas-element-id].kind-shape").click({ position: { x: 25, y: 2 } });
    await expect(page.locator(".canvas-selection-overlay")).toHaveCount(1);
    const strokeWidth = page.getByLabel("Shape thickness", { exact: true });
    await expect(strokeWidth).toHaveValue(String(canonical[0].style.strokeWidth));
    await strokeWidth.evaluate((input) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "6");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect.poll(async () => (await records(page))[0]?.style.strokeWidth).toBe(6);
    await canvas.focus();
    await page.keyboard.press("Control+z");
    await expect.poll(() => records(page)).toEqual(canonical);
    await page.locator("[data-canvas-element-id].kind-shape").click({ position: { x: 25, y: 2 } });
    await expect(strokeWidth).toHaveValue(String(canonical[0].style.strokeWidth));
    await page.screenshot({
      path: `../../.squillpad-runtime/ink-shape-committed-${theme}.png`,
    });
    expect(errors).toEqual([]);
  });
}

test("recognizes and resizes an ellipse starting away from a bounding-box corner", async ({
  page,
}) => {
  await freshPage(page);
  const points = Array.from({ length: 49 }, (_, index) => {
    const angle = Math.PI / 3 + (index * Math.PI) / 24;
    const jitter = Math.sin(index * 1.7) * 1.5;
    return [100 + (95 + jitter) * Math.cos(angle), 60 + (55 + jitter) * Math.sin(angle)];
  });
  const tip = await drawHeld(page, points);
  const preview = page.locator(".canvas-shape-preview");
  await expect(preview.locator("ellipse")).toBeVisible();
  const initial = (await preview.boundingBox())!;
  await page.mouse.move(tip.x + 30, tip.y + 20, { steps: 3 });
  const adjusted = (await preview.boundingBox())!;
  expect(adjusted.width).toBeCloseTo(initial.width + 30, 0);
  expect(adjusted.height).toBeCloseTo(initial.height + 20, 0);
  await page.mouse.up();
  await expect(page.locator("[data-canvas-element-id].kind-shape ellipse")).toBeVisible();
});

test("recognizes a stylus line and adjusts its endpoint before release", async ({ page }) => {
  const canvas = await freshPage(page);
  const bounds = (await canvas.boundingBox())!;
  const client = await page.context().newCDPSession(page);
  const x = bounds.x + 140;
  const y = bounds.y + 100;
  await client.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    buttons: 1,
    pointerType: "pen",
  });
  for (let index = 1; index <= 15; index++) {
    await client.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: x + index * 10,
      y: y + index * 3 + Math.sin(index),
      buttons: 1,
      pointerType: "pen",
    });
  }
  const line = page.locator(".canvas-shape-preview line");
  await expect(line).toBeVisible();
  const start = [await line.getAttribute("x1"), await line.getAttribute("y1")];
  await client.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: x + 190,
    y: y + 75,
    buttons: 1,
    pointerType: "pen",
  });
  expect([await line.getAttribute("x1"), await line.getAttribute("y1")]).toEqual(start);
  await client.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: x + 195,
    y: y + 80,
    button: "left",
    buttons: 0,
    pointerType: "pen",
  });
  await expect(page.locator("[data-canvas-element-id].kind-shape line")).toBeVisible();
  await client.detach();
});

function rotated(points: number[][], degrees: number) {
  const angle = (degrees * Math.PI) / 180;
  return points.map(([x, y]) => [
    x! * Math.cos(angle) - y! * Math.sin(angle),
    x! * Math.sin(angle) + y! * Math.cos(angle),
  ]);
}

function loop(turns: number, wobble = 0) {
  const count = Math.round(56 * turns);
  return Array.from({ length: count + 1 }, (_, index) => {
    const angle = (index / 56) * 2 * Math.PI;
    const radius = 70 + Math.sin(index * 1.9) * wobble;
    return [80 + radius * Math.cos(angle), 70 + radius * Math.sin(angle)];
  });
}

const imperfectMouseShapes = [
  {
    name: "tilted rectangle",
    element: "rect",
    points: rotated(
      [
        [0, 0],
        [80, 1],
        [160, -1],
        [161, 50],
        [159, 100],
        [80, 102],
        [1, 100],
        [-1, 50],
        [0, 0],
      ],
      20,
    ).map(([x, y]) => [x! + 40, y!]),
  },
  {
    name: "rectangle overshooting its start",
    element: "rect",
    points: [...rectangle, [30, 1]],
  },
  { name: "circle drawn past its start", element: "ellipse", points: loop(1.15, 1.5) },
  { name: "circle left open", element: "ellipse", points: loop(0.9, 1.5) },
  {
    name: "triangle",
    element: "polygon",
    points: [
      [0, 120],
      [45, 60],
      [90, 1],
      [135, 60],
      [180, 119],
      [90, 121],
      [2, 120],
    ],
  },
  {
    name: "wobbly rectangle with rounded corners and a closure overshoot",
    element: "rect",
    points: [
      [38, 5],
      [53, 2],
      [69, 9],
      [93, 11],
      [118, 5],
      [140, 8],
      [151, 15],
      [160, 31],
      [157, 48],
      [150, 62],
      [148, 83],
      [142, 94],
      [130, 99],
      [105, 96],
      [86, 86],
      [65, 86],
      [42, 89],
      [26, 92],
      [13, 84],
      [9, 72],
      [16, 54],
      [6, 33],
      [9, 21],
      [14, 12],
      [25, 8],
      [43, 10],
      [57, 8],
    ],
  },
  {
    name: "wobbly triangle with a closure gap",
    element: "polygon",
    points: [
      [38, 122],
      [53, 120],
      [66, 123],
      [87, 118],
      [113, 118],
      [130, 112],
      [149, 114],
      [157, 109],
      [156, 102],
      [143, 87],
      [138, 75],
      [122, 58],
      [117, 44],
      [104, 31],
      [97, 17],
      [90, 12],
      [84, 13],
      [75, 25],
      [67, 42],
      [57, 56],
      [54, 65],
      [39, 78],
      [33, 93],
      [21, 105],
      [15, 116],
    ],
  },
  {
    name: "rough triangle with an unfinished corner",
    element: "polygon",
    points: [
      [38, 69],
      [53, 60],
      [61, 41],
      [79, 21],
      [91, 10],
      [99, 12],
      [113, 22],
      [128, 42],
      [138, 66],
      [158, 84],
      [173, 105],
      [169, 114],
      [155, 119],
      [128, 126],
      [101, 123],
      [77, 133],
      [48, 129],
    ],
  },
] as const;

for (const shape of imperfectMouseShapes) {
  test(`recognizes a mouse-drawn ${shape.name}`, async ({ page }) => {
    await freshPage(page);
    await drawHeld(
      page,
      shape.points.map((point) => [...point]),
    );
    await expect(page.locator(`.canvas-shape-preview ${shape.element}`)).toBeVisible();
    await page.mouse.up();
    await expect(
      page.locator(`[data-canvas-element-id].kind-shape ${shape.element}`),
    ).toBeVisible();
    await expect(page.locator("[data-canvas-element-id].kind-ink")).toHaveCount(0);
  });
}

test("recognizes a mouse-drawn triangle while the held pointer wobbles", async ({ page }) => {
  await freshPage(page);
  const tip = await drawHeld(page, [
    [0, 60],
    [11, 39],
    [24, 1],
    [32, 26],
    [47, 64],
    [28, 62],
    [2, 60],
  ]);
  for (const dx of [-6, 6, -6, 6, -6, 6, -6]) {
    await page.mouse.move(tip.x + dx, tip.y);
    await page.waitForTimeout(100);
  }
  await expect(page.locator(".canvas-shape-preview polygon")).toBeVisible({ timeout: 400 });
  await page.mouse.up();
  await expect(page.locator("[data-canvas-element-id].kind-shape polygon")).toBeVisible();
});

test("recognizes a tilted stylus rectangle and leaves held handwriting as ink", async ({
  page,
}) => {
  const canvas = await freshPage(page);
  const bounds = (await canvas.boundingBox())!;
  const client = await page.context().newCDPSession(page);
  const tilted = imperfectMouseShapes[0].points;
  const at = ([x, y]: readonly number[]) => ({ x: bounds.x + 140 + x!, y: bounds.y + 100 + y! });
  await client.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    ...at(tilted[0]!),
    button: "left",
    buttons: 1,
    pointerType: "pen",
  });
  for (const point of tilted.slice(1)) {
    for (let step = 1; step <= 3; step++) {
      await client.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        ...at(point),
        buttons: 1,
        pointerType: "pen",
      });
    }
  }
  await expect(page.locator(".canvas-shape-preview rect")).toHaveAttribute("transform", /rotate\(/);
  await client.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    ...at(tilted[tilted.length - 1]!),
    button: "left",
    buttons: 0,
    pointerType: "pen",
  });
  await client.detach();
  await expect.poll(async () => (await records(page))[0]?.geometry.rotation).toBeCloseTo(20, -0.5);

  // A held cursive word ends far from its start and never forms a single loop.
  const word = Array.from({ length: 60 }, (_, index) => {
    const t = index / 10;
    return [t * 30 + 14 * Math.sin(t * Math.PI * 2), 260 - 26 * Math.cos(t * Math.PI * 2)];
  });
  await drawHeld(page, word);
  await page.waitForTimeout(HOLD_WAIT_MS);
  await expect(page.locator(".canvas-shape-preview")).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator("[data-canvas-element-id].kind-ink")).toHaveCount(1);
});

test("rotates, resizes and reshapes recognized shapes for peers, undo, reopen and export", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  await freshPage(page);
  const peer = await openFreshClient(browser, page.url());
  try {
    const preview = page.locator(".canvas-shape-preview");
    await drawHeld(
      page,
      imperfectMouseShapes[0].points.map((point) => [...point]),
    );
    await expect(preview.locator("rect")).toBeVisible();
    await page.mouse.up();
    const triangle = imperfectMouseShapes[4].points.map((point) => [...point]);
    await drawHeld(page, triangle, { x: 520, y: 140 });
    await expect(preview.locator("polygon")).toBeVisible();
    await page.mouse.up();
    await expectSaved(page, ({ canvas }) => canvas.length === 2);
    const shapes = async () => {
      const canvas = await records(page);
      return {
        box: canvas.find(
          (record: { geometry: { kind: string } }) => record.geometry.kind === "rectangle",
        ),
        triangle: canvas.find(
          (record: { geometry: { kind: string } }) => record.geometry.kind === "triangle",
        ),
      };
    };
    const initial = await shapes();
    expect(initial.box.geometry.rotation).toBeCloseTo(20, -0.5);
    await expect(peer.page.locator(".kind-shape rect")).toHaveAttribute("transform", /rotate\(/);
    await expect(peer.page.locator(".kind-shape polygon")).toBeVisible();

    const canvas = page.getByLabel("Infinite page canvas", { exact: true });
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.mouse.click(...(await outlinePoint(page, initial.box)));
    const rotate = page.getByRole("button", { name: "Rotate rectangle", exact: true });
    await expect(rotate).toBeVisible();
    await page.screenshot({ path: "../../.squillpad-runtime/rotated-shape-handles.png" });

    // Turning the handle about the shape center with Shift snaps to a 15 degree step.
    const box = (await page
      .locator("[data-canvas-element-id].kind-shape.is-rotated")
      .boundingBox())!;
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const handle = (await rotate.boundingBox())!;
    const start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    const radius = Math.hypot(start.x - center.x, start.y - center.y);
    const startAngle = Math.atan2(start.y - center.y, start.x - center.x);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.keyboard.down("Shift");
    for (const step of [1, 2, 3]) {
      const angle = startAngle + (step * 27 * Math.PI) / 180 / 3;
      await page.mouse.move(
        center.x + radius * Math.cos(angle),
        center.y + radius * Math.sin(angle),
      );
    }
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect.poll(async () => (await shapes()).box.geometry.rotation).toBe(45);
    await expect(peer.page.locator(".kind-shape rect")).toHaveAttribute("transform", /rotate\(45 /);

    // Shift-resizing a rotated corner keeps both its proportions and its angle.
    const rotated = (await shapes()).box;
    const corner = (await page
      .getByRole("button", { name: "Resize shape element", exact: true })
      .boundingBox())!;
    const along = { x: Math.cos(Math.PI / 4) * 40, y: Math.sin(Math.PI / 4) * 40 };
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
    await page.mouse.down();
    await page.keyboard.down("Shift");
    await page.mouse.move(
      corner.x + corner.width / 2 + along.x,
      corner.y + corner.height / 2 + along.y,
      {
        steps: 4,
      },
    );
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect
      .poll(async () => (await shapes()).box.geometry.width)
      .toBeGreaterThan(rotated.geometry.width + 20);
    const resized = (await shapes()).box;
    expect(resized.geometry.rotation).toBe(45);
    expect(resized.geometry.width / resized.geometry.height).toBeCloseTo(
      rotated.geometry.width / rotated.geometry.height,
      1,
    );

    // A triangle corner moves on its own as one undoable edit.
    await page.mouse.click(...(await trianglePoint(page, initial.triangle)));
    const vertex = page.getByRole("button", { name: /^Move triangle corner/ }).first();
    await expect(page.getByRole("button", { name: /^Move triangle corner/ })).toHaveCount(3);
    await page.getByRole("button", { name: "Switch to dark mode" }).click();
    await vertex.focus();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.waitForTimeout(600);
    const triangleBox = (await page
      .locator(`[data-canvas-element-id="${initial.triangle.id}"]`)
      .boundingBox())!;
    await page.screenshot({
      path: "../../.squillpad-runtime/triangle-handles-dark.png",
      clip: {
        x: triangleBox.x - 40,
        y: triangleBox.y - 60,
        width: triangleBox.width + 80,
        height: triangleBox.height + 100,
      },
    });
    const vertexBox = (await vertex.boundingBox())!;
    await page.mouse.move(vertexBox.x + 7, vertexBox.y + 7);
    await page.mouse.down();
    await page.mouse.move(vertexBox.x + 37, vertexBox.y + 27, { steps: 4 });
    await page.mouse.up();
    await expect
      .poll(async () => JSON.stringify((await shapes()).triangle))
      .not.toBe(JSON.stringify(initial.triangle));
    const reshaped = await records(page);
    await canvas.focus();
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await shapes()).triangle).toEqual(initial.triangle);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await shapes()).box).toEqual(rotated);
    await page.keyboard.press("Control+Shift+z");
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(() => records(page)).toEqual(reshaped);
    await expect(peer.page.locator(".kind-shape polygon")).toBeVisible();

    await expectSaved(page);
    await reopenHost(page.request);
    await page.reload();
    await expect(page.locator("[data-canvas-element-id].kind-shape rect")).toHaveAttribute(
      "transform",
      /rotate\(45 /,
    );
    expect(await records(page)).toEqual(reshaped);

    await page.getByLabel("Page actions", { exact: true }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export SVG", exact: true }).click();
    const svg = (await readFile(await (await download).path())).toString("utf8");
    expect(svg).toMatch(/<rect [^>]*transform="rotate\(45 /);
    expect(svg).toContain("<polygon");
  } finally {
    await peer.context.close();
  }
});

for (const scenario of ["release early", "arrow", "highlighter"] as const) {
  test(`keeps ${scenario} strokes as ordinary ink`, async ({ page }) => {
    await freshPage(page);
    if (scenario === "highlighter")
      await page.getByRole("button", { name: "Highlighter", exact: true }).click();
    await drawHeld(
      page,
      scenario === "arrow"
        ? [
            [0, 0],
            [150, 0],
            [120, -25],
            [150, 0],
            [120, 25],
          ]
        : rectangle,
    );
    if (scenario !== "release early") await page.waitForTimeout(HOLD_WAIT_MS);
    await expect(page.locator(".canvas-shape-preview")).toHaveCount(0);
    await page.mouse.up();
    await expect(page.locator("[data-canvas-element-id].kind-ink")).toHaveCount(1);
    await page.waitForTimeout(HOLD_WAIT_MS);
    await expect(page.locator("[data-canvas-element-id].kind-shape")).toHaveCount(0);
  });
}

test("matches committed ink for a tap and a long zoomed highlighter stroke", async ({ page }) => {
  const canvas = await freshPage(page);
  const bounds = (await canvas.boundingBox())!;
  const x = Math.round(bounds.x + 180);
  const y = Math.round(bounds.y + 160);
  const preview = page.locator(".canvas-ink-preview");
  const previewPath = preview.locator("path");
  const ink = page.locator("[data-canvas-element-id].kind-ink");

  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(preview).toBeVisible();
  const dot = (await previewPath.getAttribute("d"))!;
  await page.mouse.up();
  await expect(preview).toBeHidden();
  await expect(ink.locator("path")).toHaveAttribute("d", dot);

  await page.getByRole("button", { name: "Highlighter", exact: true }).click();
  await canvas.dispatchEvent("wheel", { clientX: x, clientY: y, deltaY: -300, ctrlKey: true });
  await expect(page.getByLabel("Zoom level")).not.toHaveText("100%");
  await canvas.evaluate((element) => {
    element.addEventListener(
      "pointerdown",
      (event) => (element.dataset.testPointerId = String(event.pointerId)),
      { once: true },
    );
  });
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(preview).toBeHidden();

  await canvas.evaluate(
    async (element, { x, y }) => {
      const pointerId = Number(element.dataset.testPointerId);
      for (let batch = 0; batch < 8; batch += 1) {
        const samples = Array.from({ length: 125 }, (_, offset) => {
          const i = batch * 125 + offset + 1;
          return {
            pointerId,
            pointerType: "mouse",
            isPrimary: true,
            buttons: 1,
            clientX: x + 0.5 * i,
            clientY: y + (i === 1000 ? 0 : 8 * Math.sin(i / 15)),
          };
        });
        const move = new PointerEvent("pointermove", { ...samples.at(-1)!, bubbles: true });
        Object.defineProperty(move, "getCoalescedEvents", { value: () => samples });
        element.dispatchEvent(move);
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
    },
    { x, y },
  );
  await expect(preview).toBeVisible();
  const highlight = (await previewPath.getAttribute("d"))!;
  await page.mouse.move(x + 500, y);
  await page.mouse.up();
  await expect(preview).toBeHidden();
  await expect(ink.last().locator("path")).toHaveAttribute("d", highlight);
  await expectSaved(page);
  const strokes = (await records(page)).filter((record: { kind: string }) => record.kind === "ink");
  expect(strokes.map((record: { points: unknown[] }) => record.points.length)).toEqual([1, 1001]);
});

for (const phase of ["pending", "recognized"] as const) {
  test(`Escape cancels a ${phase} stroke without creating an object`, async ({ page }) => {
    await freshPage(page);
    await drawHeld(page);
    if (phase === "recognized") await expect(page.locator(".canvas-shape-preview")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.waitForTimeout(HOLD_WAIT_MS);
    await expect(page.locator(".canvas-shape-preview")).toHaveCount(0);
    await expect(page.locator("[data-canvas-element-id]")).toHaveCount(0);
  });
}

test("tool and page changes clear the preview and cannot commit the old stroke", async ({
  page,
}) => {
  await freshPage(page);
  await drawHeld(page);
  await expect(page.locator(".canvas-shape-preview")).toBeVisible();
  await page.keyboard.press("s");
  await expect(page.locator(".canvas-shape-preview")).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator("[data-canvas-element-id]")).toHaveCount(0);
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  await drawHeld(page);
  await page.getByRole("button", { name: "New page", exact: true }).press("Enter");
  await page.locator(".page-list > li > .page-select").last().press("Enter");
  await page.mouse.up();
  await page.waitForTimeout(HOLD_WAIT_MS);
  await expect(page.locator(".canvas-shape-preview")).toHaveCount(0);
  await expect(page.locator("[data-canvas-element-id]")).toHaveCount(0);
});

test("tool changes discard an unfinished shape and leave no history entry", async ({ page }) => {
  const canvas = await freshPage(page);
  await shapesMenuTrigger(page).click();
  await page.getByTitle("Rectangle tool", { exact: true }).click();
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + 140, bounds.y + 100);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 250, bounds.y + 220);
  await expect(page.locator(".canvas-shape-preview")).toBeVisible();

  await page.keyboard.press("s");
  await expect(page.locator(".canvas-shape-preview")).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator("[data-canvas-element-id]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
});

test("pointer cancellation and lost capture discard recognized shapes", async ({ page }) => {
  const canvas = await freshPage(page);
  for (const event of ["pointercancel", "lostpointercapture"]) {
    await drawHeld(page);
    await expect(page.locator(".canvas-shape-preview")).toBeVisible();
    await canvas.dispatchEvent(event, {
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    });
    await page.mouse.up();
    await expect(page.locator(".canvas-shape-preview")).toHaveCount(0);
    await expect(page.locator("[data-canvas-element-id]")).toHaveCount(0);
  }
});

test("fullscreen initial hold opens the radial menu, while a drawn stroke converts to a shape", async ({
  page,
}) => {
  const canvas = await freshPage(page);
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
  await expect(canvas).toHaveClass(/is-fullscreen/);
  await expect(page.locator(".notebook-app")).toHaveAttribute("data-fullscreen-phase", "open");
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + 200, bounds.y + 180);
  await page.mouse.down();
  await expect(
    page.getByRole("dialog", {
      name: "Long-press radial toolbar",
      exact: true,
    }),
  ).toBeVisible();
  await page.mouse.up();
  await expect(
    page.getByRole("dialog", {
      name: "Long-press radial toolbar",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Choose pen tool in radial toolbar" }).click();
  await expect(
    page.getByRole("dialog", {
      name: "Long-press radial toolbar",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(canvas).toHaveClass(/is-fullscreen/);
  await drawHeld(page);
  await expect(page.locator(".canvas-shape-preview rect")).toBeVisible();
  await expect(
    page.getByRole("dialog", {
      name: "Long-press radial toolbar",
      exact: true,
    }),
  ).toHaveCount(0);
  await page.screenshot({
    path: "../../.squillpad-runtime/ink-shape-preview-fullscreen.png",
  });
  await page.mouse.up();
  await expect(canvas).toHaveClass(/is-fullscreen/);
  await expect(page.locator("[data-canvas-element-id].kind-shape rect")).toBeVisible();
});

test("hold recognition follows the visible stroke at a changed zoom level", async ({ page }) => {
  const canvas = await freshPage(page);
  const bounds = (await canvas.boundingBox())!;
  await canvas.dispatchEvent("wheel", {
    clientX: bounds.x + 200,
    clientY: bounds.y + 150,
    deltaY: -300,
    ctrlKey: true,
  });
  await expect(page.getByLabel("Zoom level")).not.toHaveText("100%");
  await drawHeld(page);
  await expect(page.locator(".canvas-shape-preview rect")).toBeVisible();
  await page.mouse.up();
  await expect(page.locator("[data-canvas-element-id].kind-shape rect")).toBeVisible();
});

test.describe("touch drawing preference", () => {
  test.use({ hasTouch: true });
  for (const navigates of [false, true]) {
    test(`touch ${navigates ? "navigates without making a shape" : "holds to convert when drawing is enabled"}`, async ({
      page,
    }) => {
      await page.addInitScript((penDrawsTouchNavigates) => {
        localStorage.setItem(
          "squillpad:drawing-preferences:v1",
          JSON.stringify({ penDrawsTouchNavigates }),
        );
      }, navigates);
      const canvas = await freshPage(page);
      const bounds = (await canvas.boundingBox())!;
      const client = await page.context().newCDPSession(page);
      const touch = (point: number[]) => [
        { id: 1, x: bounds.x + 140 + point[0]!, y: bounds.y + 100 + point[1]! },
      ];
      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: touch(rectangle[0]!),
      });
      for (const point of rectangle.slice(1)) {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: touch(point),
        });
      }
      if (navigates) {
        await page.waitForTimeout(HOLD_WAIT_MS);
        await expect(page.locator(".canvas-shape-preview")).toHaveCount(0);
      } else {
        await expect(page.locator(".canvas-shape-preview rect")).toBeVisible();
      }
      await client.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await expect(page.locator("[data-canvas-element-id].kind-shape")).toHaveCount(
        navigates ? 0 : 1,
      );
      await client.detach();
    });
  }
});
