import { writeFile } from "node:fs/promises";

import {
  canonicalPage,
  canvasOf,
  drag,
  expect,
  expectSaved,
  gotoStarterPage,
  HOST,
  pageElements,
  reopenHost,
  settleFrames,
  test,
  type Page,
} from "./support";

async function savedPage(page: Page) {
  await expectSaved(page);
  return canonicalPage(page);
}

test("repeated canvas edits retain exact content and bounded post-GC heap", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  await gotoStarterPage(page);
  await addText(page, "Persistent canvas text");
  const original = await savedPage(page);
  const canvas = canvasOf(page);
  const ink = page.locator(".canvas-element.kind-ink");
  const cdp = await page.context().newCDPSession(page);
  const heap = async () => {
    await settleFrames(page);
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  };

  const checkpoints: { cycle: number; phase: "before" | "after"; heapBytes: number }[] = [];
  for (let cycle = 1; cycle <= 12; cycle++) {
    const box = (await canvas.boundingBox())!;
    const x = box.x + 600;
    const y = box.y + 350;
    await page.getByRole("button", { name: "Pen", exact: true }).click();
    await drag(page, x, y, 130, 24);
    await expect(ink).toHaveCount(1);
    const created = await savedPage(page);
    expect(created.canvas.filter(({ kind }) => kind !== "ink")).toEqual(original.canvas);
    expect(created.markdown).toEqual(original.markdown);
    const record = created.canvas.find(({ kind }) => kind === "ink")!;
    expect(record.points.length).toBeGreaterThan(2);

    await page.getByRole("button", { name: "Select", exact: true }).click();
    await drag(page, x + 65, y + 12, 60, 44);
    const edited = await savedPage(page);
    const moved = edited.canvas.find(({ id }) => id === record.id)!;
    expect(moved.position).not.toEqual(record.position);
    expect({ ...moved, position: record.position }).toEqual(record);
    await page.keyboard.press("Control+z");
    expect(await savedPage(page)).toEqual(created);
    await page.keyboard.press("Control+Shift+z");
    expect(await savedPage(page)).toEqual(edited);

    if (cycle % 4 === 1 || cycle % 4 === 0) {
      checkpoints.push({ cycle, phase: "before", heapBytes: await heap() });
    }
    if (cycle % 4 === 0) {
      const path = await ink.locator("path").first().getAttribute("d");
      await reopenHost(page.request);
      await page.reload();
      await expect(ink.locator("path").first()).toHaveAttribute("d", path!);
      expect(await savedPage(page)).toEqual(edited);
      checkpoints.push({ cycle, phase: "after", heapBytes: await heap() });
    }

    if (!(await ink.evaluate((el) => el.classList.contains("is-selected")))) await ink.click();
    await page.keyboard.press("Delete");
    await expect(ink).toHaveCount(0);
    expect(await savedPage(page)).toEqual(original);
  }
  await reopenHost(page.request);
  await page.reload();
  await expect(pageElements(page)).toHaveCount(1);
  expect(await savedPage(page)).toEqual(original);

  const checkpointPath = testInfo.outputPath("canvas-heap.json");
  await writeFile(checkpointPath, JSON.stringify(checkpoints, null, 2) + "\n");
  await testInfo.attach("Canvas heap checkpoints", { path: checkpointPath });
  for (const phase of ["before", "after"]) {
    const sizes = checkpoints
      .filter((checkpoint) => checkpoint.phase === phase)
      .map(({ heapBytes }) => heapBytes);
    expect(Math.max(...sizes) - Math.min(...sizes), phase).toBeLessThan(4 * 1024 * 1024);
  }
});

test("two LAN clients preserve concurrent edits through reconnect and a failed disk save", async ({
  browser,
  page: left,
  request,
}) => {
  test.setTimeout(75_000);
  const gate = `${HOST}/e2e/save-gate`;
  await gotoStarterPage(left);
  await addText(left, "Original source");
  const box = (await canvasOf(left).boundingBox())!;
  await left.getByRole("button", { name: "Pen", exact: true }).click();
  await drag(left, box.x + 560, box.y + 330, 130, 24);
  await expect(left.locator(".canvas-element.kind-ink")).toHaveCount(1);
  const original = await savedPage(left);
  const rightUrl = new URL(left.url());
  const lanAddress = process.env.SQUILLPAD_E2E_LAN_ADDRESS;
  const rightContext = await browser.newContext();
  try {
    const right = await rightContext.newPage();
    const lanToken = process.env.SQUILLPAD_E2E_LAN_TOKEN;
    if (lanAddress !== undefined) {
      rightUrl.host = `${lanAddress}:4273`;
      await right.goto(`${rightUrl.origin}/#access_token=${lanToken}`);
    }
    await right.goto(rightUrl.href);
    await expect(right.getByText("Synced", { exact: true })).toBeVisible();
    if (lanAddress !== undefined) {
      const sharingRoute = await right.request.get(new URL("/api/sharing", rightUrl).href, {
        headers: { authorization: `Bearer ${lanToken}` },
      });
      expect(sharingRoute.status()).toBe(403);
    }
    const sharing = async () => (await request.get(`${HOST}/api/sharing`)).json();
    await expect.poll(sharing).toMatchObject({ enabled: true, connectedClients: 2 });
    // Let the WebSocket close handshake finish before emulating a dropped network.
    await right.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(right.getByText("Offline", { exact: true })).toBeVisible();
    await expect.poll(sharing).toMatchObject({ connectedClients: 1 });
    await rightContext.setOffline(true);
    await right.locator(".canvas-element.kind-markdown").dblclick();
    await expect(right.locator(".cm-content")).toBeVisible();
    await right.keyboard.press("Control+a");
    await right.keyboard.insertText("Offline source");
    await right.keyboard.press("Escape");
    await expect(right.locator("button.save-status")).toHaveClass(/has-browser-only-changes/);

    expect(await request.post(gate)).toBeOK();
    await left.getByRole("button", { name: "Select", exact: true }).click();
    await drag(left, box.x + 625, box.y + 342, 100, 45);
    const leftInk = left.locator(".canvas-element.kind-ink");
    const movedStyle = await leftInk.getAttribute("style");
    await rightContext.setOffline(false);
    await right.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(sharing).toMatchObject({ connectedClients: 2 });
    await expect(left.locator(".canvas-element.kind-markdown")).toHaveText("Offline source");
    await expect(right.locator(".canvas-element.kind-ink")).toHaveAttribute("style", movedStyle!);
    await expect.poll(async () => (await request.get(gate)).text()).toBe("true");
    expect(await request.post(`${gate}/fail`)).toBeOK();
    await expect(
      left.getByRole("button", { name: /Save status: (Save failed|Retry save)/ }),
    ).toBeVisible();
    expect(await canonicalPage(left)).toEqual(original);

    expect(await request.delete(gate)).toBeOK();
    expect(await request.post(`${HOST}/e2e/flush`)).toBeOK();
    const edited = await savedPage(left);
    const originalInk = original.canvas.find(({ kind }) => kind === "ink")!;
    const movedInk = edited.canvas.find(({ kind }) => kind === "ink")!;
    expect(movedInk.position).not.toEqual(originalInk.position);
    expect({ ...movedInk, position: originalInk.position }).toEqual(originalInk);
    expect(edited.canvas.filter(({ kind }) => kind !== "ink")).toEqual(
      original.canvas.filter(({ kind }) => kind !== "ink"),
    );
    expect(Object.values(edited.markdown)).toEqual(["Offline source"]);
    await reopenHost(request);
    await Promise.all([left.reload(), right.reload()]);
    for (const client of [left, right]) {
      await expect(client.locator(".canvas-element.kind-markdown")).toHaveText("Offline source");
      await expect(client.locator(".canvas-element.kind-ink")).toHaveAttribute(
        "style",
        movedStyle!,
      );
      expect(await savedPage(client)).toEqual(edited);
    }
  } finally {
    await request.delete(gate);
    await rightContext.close();
  }
});

async function addText(page: Page, content: string) {
  const canvas = canvasOf(page);
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(box.x + 180, box.y + 150);
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.keyboard.insertText(content);
  await page.keyboard.press("Escape");
  await expect(page.locator(".canvas-element.kind-markdown")).toHaveText(content);
}
