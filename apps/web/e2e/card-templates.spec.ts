import type { BoardCanvasRecord } from "@squillpad/core-model";

import {
  chooseMoreTool,
  chooseOption,
  expect,
  expectSaved,
  openNewPage,
  test,
  type CanonicalPage,
} from "./support";

function savedBoard(canonical: CanonicalPage): BoardCanvasRecord | undefined {
  return canonical.canvas.find((record): record is BoardCanvasRecord => record.kind === "board");
}

test("creates a card template, makes a card from it and enforces its rule", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await openNewPage(page);
  await chooseMoreTool(page, "Board");
  const board = page.locator(".canvas-element.kind-board");
  await expect(board).toHaveCount(1);

  // Without templates, Add card has no template dropdown.
  await expect(board.locator(".kanban-add-card__templates")).toHaveCount(0);

  await board.locator('summary[aria-label="Board actions"]').click();
  await board.getByRole("button", { name: "Card templates…" }).click();
  const manager = page.getByRole("dialog", { name: "Card templates" });
  await expect(manager).toBeVisible();
  await manager.getByRole("button", { name: "New template" }).click();
  const create = manager.getByRole("button", { name: "Create template" });
  await expect(create).toBeDisabled();
  await expect(manager.getByText("Give the template a name")).toBeVisible();
  await manager.getByLabel("Name", { exact: true }).fill("Bug");
  await chooseOption(manager.getByLabel("Priority", { exact: true }), "Required");
  await manager.getByRole("button", { name: "Add field" }).click();
  await manager.getByLabel("Field 1 name").fill("Severity");
  await manager.getByLabel("Severity choice 1", { exact: true }).fill("S1");
  await manager.getByRole("button", { name: "Add choice" }).click();
  await manager.getByLabel("Severity choice 2", { exact: true }).fill("S2");
  await manager.getByLabel("On card").check();
  // A new rule starts as: when Severity is S1, deny an empty assignee.
  await manager.getByRole("button", { name: "Add rule" }).click();
  await manager.getByLabel("Rule 1 message").fill("S1 bugs need an assignee");
  await expect(create).toBeEnabled();
  await create.click();
  await expect(manager.getByRole("button", { name: /^Bug/ })).toBeVisible();
  await manager.getByRole("button", { name: "Close" }).click();
  await expect(manager).toHaveCount(0);

  // Add a card from the template through the column's dropdown.
  await board.locator('summary[title="Add a card to To do from a template"]').click();
  await board.getByRole("button", { name: "Bug", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Bug" });
  await expect(form).toBeVisible();
  const submit = form.getByRole("button", { name: "Create card" });
  await expect(submit).toBeDisabled();
  await expect(form.getByText("Title is required")).toBeVisible();
  await form.getByLabel(/^Title/).fill("Crash on launch");
  await chooseOption(form.getByLabel(/^Priority/), "5");
  await chooseOption(form.getByLabel("Severity"), "S1");
  await expect(form.getByText("S1 bugs need an assignee")).toBeVisible();
  await expect(submit).toBeDisabled();
  await form.getByLabel("Assignee").fill("Alice");
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(form).toHaveCount(0);

  const card = board.getByRole("article", { name: "Card Crash on launch" });
  await expect(card).toBeVisible();
  await expect(card.locator(".kanban-chip.is-field")).toContainText("S1");
  await expectSaved(page, (canonical) => {
    const saved = savedBoard(canonical);
    const created = Object.values(saved?.cards ?? {}).find(
      (item) => item.title === "Crash on launch",
    );
    return (
      created?.template !== undefined &&
      created.priority === "5" &&
      created.assignee === "Alice" &&
      Object.keys(created.fields ?? {}).length === 1 &&
      saved?.cardTemplates?.[created.template]?.name === "Bug"
    );
  });

  // Clearing the assignee would break the rule, so the edit is refused with its message.
  await card.hover();
  await card.getByRole("button", { name: "Card details: Crash on launch" }).click();
  const details = page.getByRole("complementary", { name: "Details for Crash on launch" });
  await expect(details.getByText("Bug", { exact: true })).toBeVisible();
  await details.getByRole("button", { name: "Remove assignee" }).click();
  await expect(details.getByRole("alert")).toHaveText("S1 bugs need an assignee");
  await expect(details.getByRole("combobox", { name: "Assignee" })).toHaveValue("Alice");
  // A required built-in cannot be removed at all.
  await expect(details.getByRole("button", { name: "Remove priority" })).toHaveCount(0);
  await expect(card.locator(".kanban-card__warning")).toHaveCount(0);

  expect(errors).toEqual([]);
});
