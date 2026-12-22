import { test, expect, openNavigation, type Page } from "./support";

const BASE = "http://127.0.0.1:4274";
const TOKEN = "e".repeat(43);
const MINUTE = 60_000;

/** The `datetime-local` value `minutes` from the page's own clock. */
const inMinutes = (page: Page, minutes: number) =>
  page.evaluate((offset) => {
    const date = new Date(Date.now() + offset);
    return new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }, minutes * MINUTE);

async function openTodo(page: Page, username: string) {
  // Midday, so relative day names do not depend on when the suite runs.
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  await page.clock.install({ time: noon });
  const response = await page.request.post(`${BASE}/api/auth/register`, {
    headers: { authorization: `Bearer ${TOKEN}` },
    data: { username, password: "test-password" },
  });
  expect(response.status()).toBe(201);
  await page.goto(`${BASE}/#access_token=${TOKEN}`);
  await openNavigation(page);
  await page.getByRole("button", { name: "To-Do", exact: true }).click();
  for (const name of ["Errands", "Work"]) {
    await page.getByRole("textbox", { name: "New group name" }).fill(name);
    await page.getByRole("button", { name: "Add group" }).click();
    await expect(page.getByRole("button", { name })).toHaveAttribute("aria-current", "true");
  }
}

async function addTask(page: Page, title: string, minutes: number) {
  await page.getByRole("textbox", { name: "New task title" }).fill(title);
  await page.getByRole("button", { name: "Due date", exact: true }).click();
  await page.getByLabel("Due date and time").fill(await inMinutes(page, minutes));
  await page.getByRole("button", { name: "Add task" }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^Due .*: ${title}$`) })).toBeVisible();
}

test("reminds on another page, snoozes repeatedly, opens and completes the task", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await openTodo(page, "reminder-owner");
  const light = page.getByRole("button", { name: "Switch to light mode" });
  if (await light.isVisible()) await light.click();
  await addTask(page, "Send report", 10);
  await page.screenshot({ path: testInfo.outputPath("due-chip.png") });
  await page.getByRole("button", { name: "Errands" }).click();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  // Home loads its own task summary first.
  await expect(page.getByRole("button", { name: /^Work.*1 pending/ })).toBeVisible();

  const reminderRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/profile/todo")) reminderRequests.push(request.url());
  });
  const popup = page.getByRole("dialog", { name: "Task reminder" });
  await page.clock.runFor(8 * MINUTE);
  await expect(popup).toHaveCount(0);
  await page.clock.runFor(2 * MINUTE);
  await expect(popup).toContainText("Send report");
  await expect(popup).toContainText("Work");
  // Waiting costs no requests, and the popup leaves focus where it was.
  expect(reminderRequests).toEqual([]);
  expect(await popup.evaluate((element) => element.contains(document.activeElement))).toBe(false);
  await page.screenshot({ path: testInfo.outputPath("popup-light.png") });

  // Answered seven minutes late: short snoozes start now, while Tomorrow keeps the due time.
  await page.clock.runFor(7 * MINUTE);
  await popup.getByRole("button", { name: "Snooze" }).click();
  await expect(popup.getByRole("button", { name: /^Tomorrow/ })).toContainText("Tomorrow, 12:10");
  await page.screenshot({ path: testInfo.outputPath("snooze-light.png") });
  await popup.getByRole("button", { name: "5 minutes", exact: true }).click();
  await expect(popup).toHaveCount(0);
  await page.reload();
  await page.clock.runFor(4 * MINUTE);
  await expect(popup).toHaveCount(0);
  await page.clock.runFor(2 * MINUTE);
  await popup.getByRole("button", { name: "Snooze" }).click();
  await expect(popup.getByRole("button", { name: /^Tomorrow/ })).toContainText("Tomorrow, 12:10");
  await popup.getByRole("button", { name: "5 minutes", exact: true }).click();
  await expect(popup).toHaveCount(0);
  await page.clock.runFor(4 * MINUTE);
  await expect(popup).toHaveCount(0);
  await page.clock.runFor(2 * MINUTE);
  await expect(popup).toBeVisible();

  await popup.getByRole("button", { name: "Change date and time" }).click();
  await page.screenshot({ path: testInfo.outputPath("change-light.png") });
  await popup.getByLabel("Due date and time").fill(await inMinutes(page, 30));
  await popup.getByRole("button", { name: "Save" }).click();
  await expect(popup).toHaveCount(0);
  await page.clock.runFor(31 * MINUTE);
  await popup.getByRole("button", { name: "See task" }).click();
  await expect(popup).toHaveCount(0);
  const row = page.locator(".todo-task").filter({ hasText: "Send report" });
  await expect(row).toBeFocused();
  await expect(row.getByRole("button", { name: /^Overdue/ })).toBeVisible();

  // The chip opens the due form; a completed reminder marks the task done.
  await row.getByRole("button", { name: /^Overdue/ }).click();
  const menu = page.locator(".todo-task-menu");
  await expect(menu).toHaveAttribute("data-context-menu-phase", "open");
  await page.screenshot({ path: testInfo.outputPath("menu-due.png") });
  await menu.getByLabel("Due date and time").fill(await inMinutes(page, 5));
  await menu.getByRole("button", { name: "Save" }).click();
  await expect(menu).toHaveCount(0);
  await page.clock.runFor(6 * MINUTE);
  await popup.getByRole("button", { name: "Mark as complete" }).click();
  await expect(popup).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show done (1)" })).toBeVisible();
});

test("stays usable above a modal dialog and native fullscreen, one reminder at a time", async ({
  page,
}, testInfo) => {
  await openTodo(page, "reminder-layers");
  await addTask(page, "First", 5);
  await addTask(page, "Second", 6);
  const dark = page.getByRole("button", { name: "Switch to dark mode" });
  if (await dark.isVisible()) await dark.click();
  const popup = page.getByRole("dialog", { name: "Task reminder" });
  await page.clock.runFor(7 * MINUTE);
  await expect(popup).toContainText("First");
  await expect(popup).toContainText("1 more due");

  // A dialog opened after the popup would otherwise cover it and make it inert.
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.id = "cover";
    dialog.textContent = "Covering dialog";
    dialog.style.cssText = "width: 90vw; height: 90vh";
    document.body.append(dialog);
    dialog.showModal();
  });
  await expect(popup.getByRole("button", { name: "See task" })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath("above-dialog-dark.png") });
  await popup.getByRole("button", { name: "Dismiss reminder" }).click();
  await expect(popup).toContainText("Second");
  await popup.getByRole("button", { name: "Snooze" }).click();
  await page.keyboard.press("Escape");
  await expect(popup.getByRole("button", { name: "Mark as complete" })).toBeVisible();
  await expect(page.locator("#cover")).toBeVisible();
  await page.evaluate(() => document.querySelector("#cover")?.remove());
  await expect(popup.getByRole("button", { name: "See task" })).toBeEnabled();

  // Fullscreen that starts after the popup appeared, on a canvas page.
  await page.getByRole("button", { name: "Untitled Page", exact: true }).click();
  await page.locator("main").evaluate((element) => element.requestFullscreen());
  await expect(page.locator("main.is-canvas-fullscreen")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("fullscreen-dark.png") });
  await popup.getByRole("button", { name: "See task" }).click();
  await expect(popup).toHaveCount(0);
  await expect(page.locator(".todo-task").filter({ hasText: "Second" })).toBeFocused();
  await expect(page.locator("main.is-canvas-fullscreen")).toHaveCount(0);
});
