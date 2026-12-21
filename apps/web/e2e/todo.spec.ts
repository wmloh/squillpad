import { test, expect, openNavigation, chooseOption } from "./support";

test("personal To-Do switches panes, archives, reopens and persists task history", async ({
  page,
  browser,
}, testInfo) => {
  const base = "http://127.0.0.1:4274";
  const token = "e".repeat(43);
  const register = async (contextPage: typeof page, username: string) => {
    const response = await contextPage.request.post(`${base}/api/auth/register`, {
      headers: { authorization: `Bearer ${token}` },
      data: { username, password: "test-password" },
    });
    expect(response.status()).toBe(201);
    await contextPage.goto(`${base}/#access_token=${token}`);
    await openNavigation(contextPage);
    await contextPage.getByRole("button", { name: "To-Do", exact: true }).click();
  };
  await register(page, "todo-owner");
  const lightTheme = page.getByRole("button", { name: "Switch to light mode" });
  if (await lightTheme.isVisible()) await lightTheme.click();
  const saved = page.getByRole("button", { name: "Save status: Saved" });
  const synced = page.getByRole("status", { name: "Sync status: Synced" });
  await expect(saved).toBeVisible();
  await expect(synced).toBeVisible();
  await page.getByRole("textbox", { name: "New group name" }).fill("Personal");
  await page.getByRole("button", { name: "Add group" }).click();
  await expect(page.getByRole("button", { name: "Personal" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await page.getByRole("textbox", { name: "New task title" }).fill("Review draft");
  await page.getByRole("button", { name: "Description", exact: true }).click();
  await page.getByRole("textbox", { name: "Task description" }).fill("Check the introduction.");
  await page.getByRole("button", { name: "Add task" }).click();
  await expect(page.getByRole("textbox", { name: "New task title" })).toBeFocused();
  await expect(saved).toBeVisible();
  await expect(synced).toBeVisible();
  await page.getByRole("button", { name: "Needs attention: Review draft" }).click();
  await expect(page.getByRole("button", { name: "Needs attention: Review draft" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Working on: Review draft" }).click();
  await expect(page.locator(".todo-task.is-working")).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("pending.png") });
  await page.getByRole("button", { name: "Mark done: Review draft" }).click();
  await expect(page.getByRole("button", { name: "Show done (1)" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByRole("button", { name: "Mark done: Review draft" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Show done (0)" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.getByRole("button", { name: "Show done (1)" }).click();
  await expect(page.getByRole("heading", { name: "Review draft" })).toBeVisible();
  await page.getByRole("checkbox", { name: "Select Review draft to archive" }).check();
  await page.getByRole("button", { name: "Archive selected (1)" }).click();
  await page.getByRole("button", { name: "View archive (1)" }).click();
  await page.getByRole("button", { name: "History" }).click();
  await expect(page.getByText(/Archived manually/)).toBeVisible();
  await expect(page.getByRole("region", { name: /^Archive batch / })).toHaveCount(1);
  await page.getByRole("button", { name: /^Unarchive / }).click();
  await expect(page.getByText("No archived tasks yet.")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByRole("region", { name: /^Archive batch / })).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("archive.png") });
  await page.reload();
  await page.getByRole("button", { name: "Show done (0)" }).click();
  await page.getByRole("button", { name: "View archive (1)" }).click();
  await page.getByRole("button", { name: "Reopen: Review draft" }).click();
  await page.getByRole("button", { name: "Show pending (1)" }).click();
  await expect(page.getByRole("button", { name: "Needs attention: Review draft" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "History" }).click();
  await expect(page.getByText(/Reopened/)).toBeVisible();
  const settings = await page.request.get(`${base}/api/profile/settings`);
  expect(settings.ok()).toBe(true);
  expect((await settings.json()).settings).not.toHaveProperty("todo");

  const context = await browser.newContext({
    viewport: { width: 2560, height: 1440 },
    reducedMotion: "reduce",
  });
  try {
    const other = await context.newPage();
    await register(other, "todo-other");
    await expect(other.getByText("Create a group to get started.")).toBeVisible();
    await expect(other.getByRole("button", { name: "Personal" })).toHaveCount(0);
    expect((await other.request.get(`${base}/api/profile/todo?username=todo-owner`)).ok()).toBe(
      false,
    );
    const theme = other.getByRole("button", { name: "Switch to dark mode" });
    if (await theme.isVisible()) await theme.click();
    await other.getByRole("textbox", { name: "New group name" }).fill("Errands");
    await other.getByRole("button", { name: "Add group" }).click();
    await expect(other.getByRole("button", { name: "Save status: Saved" })).toBeVisible();
    await expect(other.getByRole("status", { name: "Sync status: Synced" })).toBeVisible();
    await other.getByText("Group settings", { exact: true }).click();
    await expect(other.getByRole("group", { name: "Group settings" })).toBeVisible();
    // The opening motion starts from the trigger, which needs the full panel measured.
    await expect(other.getByRole("group", { name: "Group settings" })).toHaveAttribute(
      "style",
      /--menu-origin-scale-y/,
    );
    await chooseOption(other.getByRole("combobox", { name: "Auto-clear frequency" }), "Weekly");
    await chooseOption(other.getByRole("combobox", { name: "Weekday" }), "Friday");
    await other.getByLabel("Time", { exact: true }).fill("18:30");
    await other.getByLabel("Timezone").fill("Asia/Kuala_Lumpur");
    await chooseOption(
      other.getByRole("combobox", { name: "Archive batch naming" }),
      "Week number",
    );
    await other.screenshot({ path: testInfo.outputPath("dark-settings.png") });
    await other.getByRole("button", { name: "Save settings" }).click();
    await expect(other.getByRole("group", { name: "Group settings" })).toBeHidden();
    await other.getByRole("button", { name: "Show done (0)" }).click();
    await expect(other.getByText("Auto-archives weekly at 18:30")).toBeVisible();
    await other.screenshot({ path: testInfo.outputPath("dark-weekly.png") });
  } finally {
    await context.close();
  }
});

test("refreshes same-profile tasks from events and stays quiet when unchanged", async ({
  page,
}) => {
  const base = "http://127.0.0.1:4274";
  const token = "e".repeat(43);
  const response = await page.request.post(`${base}/api/auth/register`, {
    headers: { authorization: `Bearer ${token}` },
    data: { username: "todo-events", password: "test-password" },
  });
  expect(response.status()).toBe(201);
  await page.goto(`${base}/#access_token=${token}`);
  await openNavigation(page);
  await page.getByRole("button", { name: "To-Do", exact: true }).click();
  await expect(page.getByText("Create a group to get started.")).toBeVisible();

  const peer = await page.context().newPage();
  try {
    let reads = 0;
    peer.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === "/api/profile/todo") {
        reads += 1;
      }
    });
    await peer.goto(page.url());
    await expect(peer.getByText("Create a group to get started.")).toBeVisible();
    await expect.poll(() => reads).toBeGreaterThan(0);
    await peer.waitForTimeout(500);
    reads = 0;
    await peer.waitForTimeout(5_500);
    expect(reads).toBe(0);

    await page.getByRole("textbox", { name: "New group name" }).fill("Shared profile");
    await page.getByRole("button", { name: "Add group" }).click();
    await expect(peer.getByRole("button", { name: "Shared profile" })).toBeVisible();

    const title = page.getByRole("textbox", { name: "New task title" });
    const saved = page.getByRole("button", { name: "Save status: Saved" });
    const synced = page.getByRole("status", { name: "Sync status: Synced" });
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const todoRoute = `${base}/api/profile/todo`;
    await page.route(todoRoute, async (route) => {
      await saveGate;
      await route.continue();
    });
    try {
      await title.fill("First task");
      await title.press("Enter");
      await expect(page.getByRole("button", { name: "Save status: Saving…" })).toBeVisible();
      await expect(saved).toHaveCount(0);
    } finally {
      releaseSave();
    }
    await expect(title).toHaveValue("");
    await expect(title).toBeFocused();
    await expect(saved).toBeVisible();
    await expect(synced).toBeVisible();
    await page.unroute(todoRoute);
    await page.keyboard.type("Second task");
    await page.keyboard.press("Enter");
    await expect(title).toHaveValue("");
    await expect(title).toBeFocused();
    await expect(saved).toBeVisible();
    await expect(synced).toBeVisible();
    await expect(peer.getByRole("heading", { name: "First task" })).toBeVisible();
    await expect(peer.getByRole("heading", { name: "Second task" })).toBeVisible();

    await page.route(
      todoRoute,
      (route) => route.fulfill({ status: 500, json: { error: "Injected task save failure" } }),
      { times: 1 },
    );
    await title.fill("Retry task");
    await title.press("Enter");
    await expect(page.getByRole("button", { name: "Save status: Save failed" })).toBeVisible();
    await expect(title).toHaveValue("Retry task");
    await expect(synced).toBeVisible();
    await expect(saved).toHaveCount(0);
    await page.getByRole("button", { name: "Add task" }).click();
    await expect(title).toBeFocused();
    await expect(saved).toBeVisible();
    await expect(peer.getByRole("heading", { name: "Retry task" })).toBeVisible();
  } finally {
    await peer.close();
  }
});

test("summarizes personal tasks on Home and opens their group at QHD", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const base = "http://127.0.0.1:4274";
  const token = "e".repeat(43);
  const response = await page.request.post(`${base}/api/auth/register`, {
    headers: { authorization: `Bearer ${token}` },
    data: { username: "todo-home", password: "test-password" },
  });
  expect(response.status()).toBe(201);
  await page.goto(`${base}/#access_token=${token}`);
  const summary = page.getByRole("region", { name: "To-Do summary" });
  await expect(summary.getByText("Task groups you create in To-Do appear here.")).toBeVisible();

  const ids = await page.evaluate(async () => {
    const send = async (command: Record<string, unknown>) => {
      const result = await fetch("/api/profile/todo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedUsername: "todo-home", command }),
      });
      if (!result.ok) throw new Error(await result.text());
    };
    const [home, work, draft, review, idle] = Array.from({ length: 5 }, () => crypto.randomUUID());
    await send({ action: "create-group", id: home, name: "Home chores" });
    await send({ action: "create-group", id: work, name: "Work" });
    await send({
      action: "create-task",
      groupId: work,
      id: draft,
      title: "Draft",
      description: "",
    });
    await send({
      action: "create-task",
      groupId: work,
      id: review,
      title: "Review",
      description: "",
    });
    await send({ action: "create-task", groupId: work, id: idle, title: "Idle", description: "" });
    await send({ action: "working", groupId: work, id: draft, working: true });
    await send({ action: "attention", groupId: work, id: review, attention: true });
    await send({ action: "status", groupId: work, id: idle, status: "done" });
    return { work };
  });
  expect(ids.work).toBeTruthy();

  // The To-Do event refreshes the open Home summary.
  const groups = summary.getByRole("list", { name: "Task groups" }).getByRole("button");
  await expect(groups).toHaveText(["Home chores0 pending · 0 done", "Work2 pending · 1 done"]);
  await expect(summary.getByLabel("2 pending")).toBeVisible();
  await expect(
    summary.getByRole("list", { name: "Tasks in focus" }).getByRole("button"),
  ).toHaveText(["DraftWorkingWork", "ReviewAttentionWork"]);
  const changed = await page.getByRole("region", { name: "Recently changed" }).boundingBox();
  const panel = await summary.boundingBox();
  if (panel === null || changed === null) throw new Error("Missing panels");
  expect(changed.y).toBeGreaterThan(panel.y + panel.height - 1);
  await page.screenshot({ path: testInfo.outputPath("home-todo-qhd.png") });

  await summary.getByRole("button", { name: "Review" }).click();
  await expect(page).toHaveURL(/\/todo$/);
  await expect(summary).toBeHidden();
  await expect(page.getByRole("button", { name: "Work 2" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.getByRole("heading", { name: "Review", level: 4 })).toBeVisible();
});
