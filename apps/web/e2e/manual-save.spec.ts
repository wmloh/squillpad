import type { WebSocketRoute } from "@playwright/test";
import {
  PAGE_PERSISTENCE_MESSAGE,
  type PagePersistenceRequest,
  type PagePersistenceResponse,
} from "@squillpad/synchronization";
import {
  gotoStarterPage,
  canonicalPage,
  drag,
  expect,
  expectSaved,
  HOST,
  openFreshClient,
  openNewPage,
  pageElements,
  reopenHost,
  test,
} from "./support";

const gate = `${HOST}/e2e/save-gate`;

function persistenceFrame<T>(frame: Buffer | string): T | undefined {
  if (typeof frame === "string" || frame[0] !== PAGE_PERSISTENCE_MESSAGE) return undefined;
  return JSON.parse(frame.subarray(1).toString("utf8")) as T;
}

test("manual save confirms the submitted Markdown with autosave off", async ({ browser, page }) => {
  const setSharing = async (enabled: boolean) => {
    expect(await page.request.post("/api/sharing", { data: { enabled } })).toBeOK();
  };
  const setAutosave = async (intervalSeconds: number) => {
    expect(
      await page.request.post("/api/hierarchy/commands", {
        data: { action: "update-autosave-frequency", intervalSeconds },
      }),
    ).toBeOK();
  };

  let holdDelivery = false;
  let holdStatus = false;
  let activeRoute: WebSocketRoute | undefined;
  let routeWithStatus: WebSocketRoute | undefined;
  let statusReplies = 0;
  // Every held status reply is kept: background status requests (the page poller, host
  // confirmations) are held alongside the first, and dropping any of them stalls its requester.
  const heldStatus: (() => void)[] = [];
  const queued: (Buffer | string)[] = [];
  let sendQueued: (() => void) | undefined;
  await page.routeWebSocket("**/sync/**", (socket) => {
    const server = socket.connectToServer();
    const statusRequests = new Set<number>();
    activeRoute = socket;
    sendQueued = () => {
      for (const frame of queued.splice(0)) server.send(frame);
    };
    socket.onMessage((frame) => {
      const request = persistenceFrame<PagePersistenceRequest>(frame);
      if (request?.action === "status") statusRequests.add(request.id);
      if (holdDelivery) queued.push(frame);
      else server.send(frame);
    });
    server.onMessage((frame) => {
      const reply = persistenceFrame<PagePersistenceResponse>(frame);
      if (reply !== undefined && statusRequests.delete(reply.id)) {
        statusReplies += 1;
        routeWithStatus = socket;
        if (holdStatus) {
          heldStatus.push(() => socket.send(frame));
          return;
        }
      }
      socket.send(frame);
    });
  });

  await setAutosave(0);
  await setSharing(false);
  await gotoStarterPage(page);
  const canvas = page.getByLabel("Infinite page canvas");
  const saveNow = page.getByRole("button", {
    name: "Save status: Save now",
    exact: true,
  });
  const saving = page.getByRole("button", {
    name: "Save status: Saving…",
    exact: true,
  });
  const saved = page.getByRole("button", {
    name: "Save status: Saved",
    exact: true,
  });
  const retry = page.getByRole("button", {
    name: "Save status: Retry save",
    exact: true,
  });
  await expect(saved).toBeDisabled();

  holdStatus = true;
  await expect.poll(() => heldStatus.length).toBeGreaterThan(0);
  holdDelivery = true;
  const { x, y } = (await canvas.boundingBox())!;
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(x + 110, y + 115);
  const editor = page.locator(".cm-content");
  await expect(editor).toBeVisible();
  await page.keyboard.insertText("Submitted Markdown");
  await page.keyboard.press("Escape");
  const [, , projectId, , sectionId, , pageId] = new URL(page.url()).hash.split("/");
  const canonicalUrl = `/api/pages/${sectionId}/${pageId}`;
  const canonical = async () => (await page.request.get(canonicalUrl)).json();
  const hostRevision = async () => {
    const status = await (await page.request.get("/api/sync/status")).json();
    return status.canonical[`${projectId}:${pageId}`].revision;
  };
  const before = await canonical();

  expect(await page.request.post(gate)).toBeOK();
  await saveNow.click();
  await expect(saving).toBeDisabled();
  await expect
    .poll(() =>
      queued.some((frame) => persistenceFrame<PagePersistenceRequest>(frame)?.action === "save"),
    )
    .toBe(true);
  expect(await (await page.request.get(gate)).text()).toBe("false");
  expect(await canonical()).toEqual(before);

  holdDelivery = false;
  sendQueued?.();
  await expect.poll(async () => (await page.request.get(gate)).text()).toBe("true");
  await expect(saving).toBeDisabled();
  expect(await canonical()).toEqual(before);
  const submittedRevision = await hostRevision();
  const block = page.locator(".kind-markdown").filter({ hasText: "Submitted Markdown" });
  await block.dblclick();
  await expect(editor).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" with a newer edit");
  await page.keyboard.press("Escape");
  await expect.poll(hostRevision).toBeGreaterThan(submittedRevision);

  expect(await page.request.delete(gate)).toBeOK();
  await expect(saveNow).toBeEnabled();
  expect(Object.values((await canonical()).markdown)).toContain("Submitted Markdown");
  expect(Object.values((await canonical()).markdown)).not.toContain(
    "Submitted Markdown with a newer edit",
  );
  const saveButton = page.locator("button.save-status");
  await saveButton.evaluate((button) => {
    new MutationObserver(() => {
      if (button.getAttribute("aria-label") === "Save status: Saved") {
        button.setAttribute("data-stale-saved-status", "true");
      }
    }).observe(button, { attributes: true, attributeFilter: ["aria-label"] });
  });
  const repliesBeforeRelease = statusReplies;
  holdStatus = false;
  for (const release of heldStatus.splice(0)) release();
  await expect.poll(() => statusReplies).toBeGreaterThan(repliesBeforeRelease);
  await expect(saveNow).toBeEnabled();
  await expect(saveButton).not.toHaveAttribute("data-stale-saved-status", "true");

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(page.locator(".notebook-app")).toHaveAttribute("data-theme", "dark");
  await saveNow.focus();
  await expect(saveNow).toBeFocused();
  holdDelivery = true;
  await saveNow.press("Enter");
  await expect(saving).toBeDisabled();
  holdDelivery = false;
  queued.length = 0;
  const interrupted = activeRoute;
  await interrupted?.close();
  await expect(retry).toBeEnabled();
  await expect(retry).toHaveAccessibleDescription(/interrupted|connection changed/i);
  await expect
    .poll(() => routeWithStatus !== interrupted && routeWithStatus !== undefined)
    .toBe(true);
  await retry.click();
  await expect(saved).toBeDisabled();
  const persisted = await canonical();
  expect(Object.values(persisted.markdown)).toContain("Submitted Markdown with a newer edit");

  await reopenHost(page.request);
  const { context: fresh, page: reopened } = await openFreshClient(browser, page.url());
  try {
    await expect(reopened.locator(".kind-markdown")).toContainText(
      "Submitted Markdown with a newer edit",
    );
    expect(await (await reopened.request.get(canonicalUrl)).json()).toEqual(persisted);
  } finally {
    await fresh.close();
  }
});

test("a failed save never satisfies the saved-page check", async ({ page }) => {
  await gotoStarterPage(page);
  const canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  expect(await page.request.post(gate)).toBeOK();
  await drag(page, bounds.x + 140, bounds.y + 140, 180, 30);
  await expect(pageElements(page)).toHaveCount(1);
  await expect.poll(async () => (await page.request.get(gate)).text()).toBe("true");
  expect(await page.request.post(`${gate}/fail`)).toBeOK();
  await expect(
    page.getByRole("button", { name: "Save status: Save failed", exact: true }),
  ).toBeVisible();
  await expect(expectSaved(page, undefined, { timeout: 2_000 })).rejects.toThrow();
  expect((await canonicalPage(page)).canvas).toHaveLength(0);

  expect(await page.request.delete(gate)).toBeOK();
  await drag(page, bounds.x + 140, bounds.y + 220, 180, 30);
  await expect(pageElements(page)).toHaveCount(2);
  await expectSaved(page);
  expect((await canonicalPage(page)).canvas).toHaveLength(2);
});

test("Ctrl+S saves the page while a floating menu control has focus", async ({ page }) => {
  expect(await page.request.post("/api/sharing", { data: { enabled: false } })).toBeOK();
  expect(
    await page.request.post("/api/hierarchy/commands", {
      data: { action: "update-autosave-frequency", intervalSeconds: 0 },
    }),
  ).toBeOK();
  await gotoStarterPage(page);
  const canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;
  const saveNow = page.getByRole("button", { name: "Save status: Save now", exact: true });
  const saved = page.getByRole("button", { name: "Save status: Saved", exact: true });
  const browserSaveAllowed = () =>
    page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const listen = (event: KeyboardEvent) => {
            if (event.key.toLowerCase() !== "s") return;
            window.removeEventListener("keydown", listen);
            resolve(!event.defaultPrevented);
          };
          window.addEventListener("keydown", listen);
        }),
    );

  // A toggle in the Settings menu: the app saves instead of the browser's Save page dialog.
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  await drag(page, bounds.x + 140, bounds.y + 140, 180, 30);
  await expect(saveNow).toBeEnabled();
  await page.locator("summary[aria-label='Settings']").click();
  await page
    .getByRole("group", { name: "Settings" })
    .locator("input[type=checkbox]")
    .first()
    .focus();
  let allowed = browserSaveAllowed();
  await page.keyboard.press("ControlOrMeta+s");
  expect(await allowed).toBe(false);
  await expect(saved).toBeDisabled();
  await page.keyboard.press("Escape");

  // A list in the Page actions menu.
  await canvas.focus();
  await drag(page, bounds.x + 140, bounds.y + 220, 180, 30);
  await expect(saveNow).toBeEnabled();
  await page.locator("summary[aria-label='Page actions']").click();
  await page.getByLabel("Export region").focus();
  allowed = browserSaveAllowed();
  await page.keyboard.press("ControlOrMeta+s");
  expect(await allowed).toBe(false);
  await expect(saved).toBeDisabled();
  expect((await canonicalPage(page)).canvas).toHaveLength(2);
});
