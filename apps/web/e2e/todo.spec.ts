import { test, expect, openNavigation, chooseOption } from "./support";

test("reorders groups and tasks, persists the order and animates the working border", async ({
  page,
}, testInfo) => {
  const base = "http://127.0.0.1:4274";
  const token = "e".repeat(43);
  const response = await page.request.post(`${base}/api/auth/register`, {
    headers: { authorization: `Bearer ${token}` },
    data: { username: "todo-order", password: "test-password" },
  });
  expect(response.status()).toBe(201);
  await page.goto(`${base}/#access_token=${token}`);
  await openNavigation(page);
  await page.getByRole("button", { name: "To-Do", exact: true }).click();
  const lightTheme = page.getByRole("button", { name: "Switch to light mode" });
  if (await lightTheme.isVisible()) await lightTheme.click();
  const saved = page.getByRole("button", { name: "Save status: Saved" });
  await expect(saved).toBeVisible();
  for (const name of ["First group", "Second group"]) {
    await page.getByRole("textbox", { name: "New group name" }).fill(name);
    await page.getByRole("button", { name: "Add group" }).click();
    await expect(page.getByRole("button", { name })).toHaveAttribute("aria-current", "true");
    await expect(saved).toBeVisible();
  }
  const groups = page.locator(".todo-group-name");
  const first = page.getByRole("button", { name: "First group" });
  const second = page.getByRole("button", { name: "Second group" });
  await second.dragTo(first, { targetPosition: { x: 30, y: 4 } });
  await expect(groups).toHaveText(["Second group", "First group"]);
  await expect(second).toHaveAttribute("aria-current", "true");
  await expect(saved).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(groups).toHaveText(["First group", "Second group"]);
  await expect(saved).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(groups).toHaveText(["Second group", "First group"]);
  await expect(saved).toBeVisible();

  for (const title of ["First task", "Second task"]) {
    await page.getByRole("textbox", { name: "New task title" }).fill(title);
    await page.getByRole("button", { name: "Add task" }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(saved).toBeVisible();
  }
  const tasks = page.locator(".todo-task--pending h4");
  const firstTask = page.locator(".todo-task--pending").filter({ hasText: "First task" });
  await page.getByRole("button", { name: "Reorder Second task" }).dragTo(firstTask, {
    targetPosition: { x: 60, y: 4 },
  });
  await expect(tasks).toHaveText(["Second task", "First task"]);
  await expect(saved).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(tasks).toHaveText(["First task", "Second task"]);
  await expect(saved).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(tasks).toHaveText(["Second task", "First task"]);
  await expect(saved).toBeVisible();
  await page.reload();
  await expect(groups).toHaveText(["Second group", "First group"]);
  await expect(tasks).toHaveText(["Second task", "First task"]);
  await page.getByRole("button", { name: "Working on: Second task" }).click();
  const border = page.locator(".todo-working-border");
  await expect(border).toBeVisible();
  const comet = border.locator("rect").first();
  await expect(comet).toHaveCSS("animation-name", "todo-comet-travel");
  // Between the ends of its range: an offset the browser cannot interpolate only ever jumps.
  await expect
    .poll(() =>
      comet.evaluate((rect) => {
        const offset = parseFloat(getComputedStyle(rect).strokeDashoffset);
        return offset < 10 && offset > -80;
      }),
    )
    .toBe(true);
  await page.screenshot({ path: testInfo.outputPath("reordered-light.png") });
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.screenshot({ path: testInfo.outputPath("reordered-dark.png") });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(comet).toHaveCSS("animation-name", "none");
  await expect(border).toBeVisible();
  for (const title of ["Second task", "First task"]) {
    await page.getByRole("button", { name: `Mark done: ${title}` }).click();
    await expect(saved).toBeVisible();
  }
  await page.getByRole("button", { name: "Show done (2)" }).click();
  const done = page.locator(".todo-task--done h4");
  await expect(done).toHaveText(["First task", "Second task"]);
  const secondDone = page.locator(".todo-task--done").filter({ hasText: "Second task" });
  const bounds = (await secondDone.boundingBox())!;
  await page.getByRole("button", { name: "Reorder First task" }).dragTo(secondDone, {
    targetPosition: { x: 60, y: bounds.height - 4 },
  });
  await expect(done).toHaveText(["Second task", "First task"]);
  await expect(saved).toBeVisible();
  await page.getByRole("button", { name: "Reorder First task" }).press("Alt+ArrowUp");
  await expect(done).toHaveText(["First task", "Second task"]);
  await expect(saved).toBeVisible();
  await page.getByRole("button", { name: "Reorder First task" }).press("Alt+ArrowDown");
  await expect(done).toHaveText(["Second task", "First task"]);
  await expect(saved).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Show done (2)" }).click();
  await expect(done).toHaveText(["Second task", "First task"]);
});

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
  const taskMenu = page.locator(".todo-task-menu");
  await page.getByRole("heading", { name: "Review draft" }).click({ button: "right" });
  await taskMenu.getByRole("menuitem", { name: "History" }).click();
  await expect(taskMenu.getByRole("listitem")).toHaveText([
    /^Archived manually/,
    /^Marked done/,
    /^Created/,
  ]);
  await page.keyboard.press("Escape");
  await expect(taskMenu).toHaveCount(0);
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
  await page.getByRole("heading", { name: "Review draft" }).click({ button: "right" });
  await taskMenu.getByRole("menuitem", { name: "History" }).click();
  await expect(taskMenu.getByText("Reopened")).toBeVisible();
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

test("manages group icons, label sets, assignments, union imports and deletion", async ({
  page,
}, testInfo) => {
  const base = "http://127.0.0.1:4274";
  const token = "e".repeat(43);
  const response = await page.request.post(`${base}/api/auth/register`, {
    headers: { authorization: `Bearer ${token}` },
    data: { username: "todo-labels", password: "test-password" },
  });
  expect(response.status()).toBe(201);
  await page.goto(`${base}/#access_token=${token}`);
  await openNavigation(page);
  await page.getByRole("button", { name: "To-Do", exact: true }).click();
  const light = page.getByRole("button", { name: "Switch to light mode" });
  if (await light.isVisible()) await light.click();
  const saved = page.getByRole("button", { name: "Save status: Saved" });
  const menu = page.locator(".todo-group-menu");
  const openGroup = async (name: string) => {
    await page.getByRole("button", { name }).click({ button: "right" });
    await expect(menu).toHaveAttribute("data-context-menu-phase", "open");
  };
  const addLabel = async (name: string, color: string) => {
    await menu.getByLabel("Label name").fill(name);
    await menu.getByLabel("Label color").fill(color);
    await menu.getByRole("button", { name: "Add label" }).click();
    await expect(saved).toBeVisible();
    await expect(menu.getByLabel("Label name")).toHaveValue("");
  };
  for (const name of ["Destination", "Source"]) {
    await page.getByRole("textbox", { name: "New group name" }).fill(name);
    await page.getByRole("button", { name: "Add group" }).click();
    await expect(saved).toBeVisible();
    await expect(page.getByRole("button", { name })).toHaveAttribute("aria-current", "true");
    await page.getByRole("button", { name: "Manage labels" }).click();
    await expect(menu).toHaveAttribute("data-context-menu-phase", "open");
    await addLabel("Work", "#3478bb");
    if (name === "Source") await addLabel("Work", "#dd4444");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Manage labels" })).toBeFocused();
  }
  await openGroup("Destination");
  await page.screenshot({ path: testInfo.outputPath("group-actions-light.png") });
  await menu.getByRole("menuitem", { name: "Edit group name" }).click();
  await menu.getByLabel("Group name").fill("Projects");
  await menu.getByRole("button", { name: "Save name" }).click();
  await expect(menu).toHaveCount(0);
  await openGroup("Projects");
  await menu.getByRole("menuitem", { name: "Assign icon" }).click();
  await menu.getByRole("menuitemradio", { name: "Work", exact: true }).click();
  await expect(menu).toHaveCount(0);
  const projects = page.getByRole("button", { name: "Projects" });
  await expect(projects.locator('[data-notebook-icon="briefcase"]')).toBeVisible();
  await openGroup("Projects");
  await menu.getByRole("menuitem", { name: "Import label set" }).click();
  await menu.getByRole("button", { name: "Source (2)" }).click();
  await expect(menu).toHaveCount(0);
  await projects.click();
  await page.getByRole("textbox", { name: "New task title" }).fill("Prepare report");
  await page.getByRole("button", { name: "Labels", exact: true }).click();
  await page.getByRole("button", { name: "Work #3478bb" }).click();
  await page.getByRole("button", { name: "Add task" }).click();
  await expect(saved).toBeVisible();
  const row = page.locator(".todo-task--pending");
  const bounds = await row.boundingBox();
  expect(bounds!.height).toBeGreaterThanOrEqual(46);
  expect(bounds!.height).toBeLessThanOrEqual(49);
  const taskMenu = page.locator(".todo-task-menu");
  const openTask = async () => {
    await row.getByRole("heading").click({ button: "right" });
    await expect(taskMenu).toHaveAttribute("data-context-menu-phase", "open");
  };
  await openTask();
  const blue = taskMenu.getByRole("menuitemcheckbox", { name: "Work #3478bb" });
  const red = taskMenu.getByRole("menuitemcheckbox", { name: "Work #dd4444" });
  await expect(blue).toBeChecked();
  // Quick choices queue behind the running save instead of being dropped.
  await blue.click();
  await red.click();
  await blue.click();
  await expect(red).toBeChecked();
  await expect(blue).toBeChecked();
  await expect(row.locator(".todo-label-chip")).toHaveCount(2);
  await expect(saved).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("task-menu-light.png") });
  await page.keyboard.press("Escape");
  await expect(taskMenu).toHaveCount(0);
  await expect(row).toBeFocused();
  const labelsBox = (await row.locator(".todo-task-labels").boundingBox())!;
  const working = (await row.getByRole("button", { name: /^Working on/ }).boundingBox())!;
  expect(working.x - (labelsBox.x + labelsBox.width)).toBeGreaterThanOrEqual(0);
  expect(working.x - (labelsBox.x + labelsBox.width)).toBeLessThan(16);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.getByRole("button", { name: "Manage labels" }).click();
  await expect(menu).toHaveAttribute("data-context-menu-phase", "open");
  await expect(menu.locator(".todo-label-set-row")).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath("labels-dark.png") });
  await menu.getByRole("button", { name: "Edit label Work #3478bb" }).click();
  await menu.getByLabel("Label name").fill("Review");
  await menu.getByRole("button", { name: "Save label" }).click();
  await expect(row.locator(".todo-label-chip")).toHaveText(["Review", "Work"]);
  await menu.getByRole("button", { name: "Remove label Work #dd4444" }).click();
  await expect(row.locator(".todo-label-chip")).toHaveText(["Review"]);
  await page.getByRole("heading", { name: "To-Do", exact: true }).click();
  await expect(menu).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(row.locator(".todo-label-chip")).toHaveText(["Review", "Work"]);
  await row.getByRole("button", { name: "Mark done: Prepare report" }).click();
  await page.getByRole("button", { name: "Show done (1)" }).click();
  await expect(page.locator(".todo-task--done .todo-label-chip")).toHaveText(["Review", "Work"]);
  await page.getByRole("button", { name: "Reopen: Prepare report" }).click();
  await page.getByRole("button", { name: "Show pending (1)" }).click();
  await page.reload();
  await projects.click();
  await expect(row.locator(".todo-label-chip")).toHaveCount(2);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await projects.press("Shift+F10");
  await expect(menu).toHaveAttribute("data-context-menu-phase", "open");
  await menu.getByRole("menuitem", { name: "Delete group" }).click();
  await expect(menu.getByText(/including their history/)).toBeVisible();
  await menu.getByRole("button", { name: "Confirm deletion" }).click();
  await expect(projects).toHaveCount(0);
  await expect(menu).toHaveCount(0);
  await expect(saved).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(projects).toBeVisible();
  await expect(row.locator(".todo-label-chip")).toHaveCount(2);
  await openTask();
  await taskMenu.getByRole("menuitem", { name: "History" }).click();
  await expect(taskMenu.getByText("Reopened")).toBeVisible();
});

test("edits tasks in place and adds a label from the task menu at UWQHD", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  const base = "http://127.0.0.1:4274";
  const token = "e".repeat(43);
  const response = await page.request.post(`${base}/api/auth/register`, {
    headers: { authorization: `Bearer ${token}` },
    data: { username: "todo-inline", password: "test-password" },
  });
  expect(response.status()).toBe(201);
  await page.goto(`${base}/#access_token=${token}`);
  await openNavigation(page);
  await page.getByRole("button", { name: "To-Do", exact: true }).click();
  const dark = page.getByRole("button", { name: "Switch to dark mode" });
  if (await dark.isVisible()) await dark.click();
  const saved = page.getByRole("button", { name: "Save status: Saved" });
  await page.getByRole("textbox", { name: "New group name" }).fill("Inline");
  await page.getByRole("button", { name: "Add group" }).click();
  await page.getByRole("textbox", { name: "New task title" }).fill("Draft");
  await page.getByRole("button", { name: "Add task" }).click();
  await expect(saved).toBeVisible();
  const row = page.locator(".todo-task");
  const heading = row.getByRole("heading");
  const title = row.getByRole("textbox", { name: "Edit task title" });
  const description = row.getByRole("textbox", { name: "Task description" });

  await heading.dblclick();
  await expect(title).toBeFocused();
  await expect(description).toBeVisible();
  await title.fill("Discarded");
  await page.keyboard.press("Escape");
  await expect(title).toHaveCount(0);
  await expect(heading).toHaveText("Draft");

  await heading.dblclick();
  await title.fill("Outline");
  await description.fill("Three sections");
  await page.screenshot({ path: testInfo.outputPath("editing-dark.png") });
  await title.press("Enter");
  await expect(heading).toHaveText("Outline");
  await expect(row.getByText("Three sections")).toBeVisible();
  await expect(row).toBeFocused();

  // Leaving through another control applies both the control and the edit.
  await row.getByText("Three sections").dblclick();
  await expect(description).toBeFocused();
  await description.fill("Four sections");
  await row.getByRole("button", { name: /^Working on/ }).click();
  await expect(row).toHaveClass(/is-working/);
  await expect(row.getByText("Four sections")).toBeVisible();

  await page.route(
    `${base}/api/profile/todo`,
    (route) => route.fulfill({ status: 500, json: { error: "Injected edit failure" } }),
    { times: 1 },
  );
  await heading.dblclick();
  await title.fill("Kept after failure");
  await title.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("Injected edit failure");
  await expect(title).toHaveValue("Kept after failure");
  await title.press("Enter");
  await expect(heading).toHaveText("Kept after failure");
  await expect(saved).toBeVisible();

  const menu = page.locator(".todo-task-menu");
  await row.press("Shift+F10");
  await expect(menu).toHaveAttribute("data-context-menu-phase", "open");
  await expect(menu.getByRole("menuitem", { name: "New label" })).toBeFocused();
  await menu.getByRole("menuitem", { name: "New label" }).click();
  await menu.getByRole("textbox", { name: "New label name" }).fill("Urgent");
  await page.keyboard.press("Enter");
  await expect(menu.getByRole("menuitemcheckbox", { name: /^Urgent/ })).toBeChecked();
  await expect(menu.getByRole("button", { name: /remove|delete/i })).toHaveCount(0);
  await expect(row.locator(".todo-label-chip")).toHaveText(["Urgent"]);
  await page.screenshot({ path: testInfo.outputPath("task-menu-dark.png") });
  await menu.getByRole("menuitem", { name: "History" }).click();
  await expect(menu.getByText("Created")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("history-dark.png") });
  await menu.getByRole("button", { name: "Back to task actions" }).click();
  await menu.getByRole("menuitem", { name: "Edit task" }).click();
  await expect(title).toBeFocused();
  await expect(menu).toHaveCount(0);
});
