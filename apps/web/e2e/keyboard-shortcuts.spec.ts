import { DEFAULT_PROFILE_SETTINGS, type ProfileSettings } from "@squillpad/core-model";

import { canvasOf, chooseOption, expect, gotoStarterPage, test, type Page } from "./support";

test.use({ viewport: { width: 1920, height: 1080 } });

/** The test host has no profiles, so present one signed-in profile and record its saves. */
async function signedInProfile(page: Page): Promise<{ current: () => ProfileSettings }> {
  let saved: ProfileSettings = { ...DEFAULT_PROFILE_SETTINGS };
  await page.route("**/api/auth/status", async (route) => {
    const response = await route.fetch();
    const status = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      response,
      status: 200,
      json: {
        ...status,
        authenticated: true,
        username: "reader",
        profileSettingsAvailable: true,
        profileSettings: saved,
      },
    });
  });
  await page.route("**/api/profile/settings", async (route) => {
    saved = (route.request().postDataJSON() as { settings: ProfileSettings }).settings;
    await route.fulfill({ json: { settings: saved } });
  });
  return { current: () => saved };
}

function row(page: Page, label: string) {
  return page
    .getByRole("dialog", { name: "Keyboard shortcuts" })
    .locator("li")
    .filter({
      has: page.locator(".shortcuts-dialog__label", { hasText: new RegExp(`^${label}$`) }),
    });
}

test("rebinds, reassigns and imports keyboard shortcuts at FHD", async ({ page }) => {
  const profile = await signedInProfile(page);
  await gotoStarterPage(page);
  const canvas = canvasOf(page);
  await expect(canvas).toBeVisible();
  const pen = page.getByRole("button", { name: "Pen", exact: true });

  const settings = page.locator("summary[aria-label='Settings']");
  await settings.click();
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Search shortcuts")).toBeFocused();
  await expect(dialog.getByLabel("Shortcut preset")).toHaveAttribute("data-value", "default");

  await dialog.getByLabel("Search shortcuts").fill("highlight");
  await expect(dialog.locator("li")).toHaveCount(1);
  await dialog.getByLabel("Search shortcuts").fill("");

  // Taking Duplicate's chord asks first; cancelling changes nothing.
  await row(page, "Text").getByRole("button", { name: "Add a shortcut for Text" }).click();
  await page.keyboard.press("Control+d");
  const conflict = page.getByRole("alertdialog", { name: "Reassign keyboard shortcut?" });
  await expect(conflict).toContainText("Ctrl+D is already used by Duplicate selection");
  await conflict.getByRole("button", { name: "Cancel" }).click();
  await expect(conflict).toBeHidden();
  await expect(row(page, "Duplicate selection")).toContainText("Ctrl+D");

  // Reassigning moves the chord and leaves Duplicate unbound.
  await row(page, "Pen").getByRole("button", { name: "Change P for Pen" }).click();
  await page.keyboard.press("Control+d");
  const reassignment = page.getByRole("alertdialog", { name: "Reassign keyboard shortcut?" });
  await reassignment.getByRole("button", { name: "Reassign" }).click();
  await expect(reassignment).toBeHidden();
  await expect(row(page, "Pen").locator("kbd")).toHaveText(["Ctrl+D"]);
  await expect(row(page, "Duplicate selection")).toContainText("Not set");
  await expect
    .poll(() => profile.current().keyboardShortcuts)
    .toEqual({ "tool.pen": ["Mod+D"], "edit.duplicate": [] });
  await expect(dialog.getByLabel("Shortcut preset")).toHaveAttribute("data-value", "custom");

  // Fixed keys are refused and browser-reserved ones are flagged.
  await row(page, "Eraser").getByRole("button", { name: "Add a shortcut for Eraser" }).click();
  await page.keyboard.press("ArrowLeft");
  await expect(dialog.getByRole("alert")).toContainText("← cannot be changed");
  await row(page, "Eraser").getByRole("button", { name: "Add a shortcut for Eraser" }).click();
  await page.keyboard.press("Control+3");
  await expect(dialog.getByRole("status")).toContainText("kept by the browser");
  await expect(row(page, "Eraser").locator(".shortcuts-dialog__reserved")).toHaveCount(1);
  await row(page, "Eraser").getByRole("button", { name: "Remove Ctrl+3 from Eraser" }).click();

  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
  await expect(settings).toBeFocused();

  // The canvas follows the new bindings: P no longer picks the pen, Ctrl+D does.
  await canvas.focus();
  await page.keyboard.press("s");
  await page.keyboard.press("p");
  await expect(pen).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Control+d");
  await expect(pen).toHaveAttribute("aria-pressed", "true");
  await expect(pen).toHaveAttribute("aria-keyshortcuts", "Control+D Meta+D");

  // An invalid profile is refused; a valid one replaces every binding.
  await settings.click();
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  const importFile = (bindings: Record<string, string[]>) => ({
    name: "shortcuts.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({ format: "squillpad-keyboard-shortcuts", schemaVersion: 1, bindings }),
    ),
  });
  const fileInput = dialog.locator("input[type=file]");
  await fileInput.setInputFiles(importFile({ "tool.pen": ["S"] }));
  await expect(dialog.getByRole("alert")).toContainText("Could not import shortcuts");
  await fileInput.setInputFiles(importFile({ "tool.pen": ["Alt+Shift+P"] }));
  await expect(row(page, "Pen").locator("kbd")).toHaveText(["Alt+Shift+P"]);
  await expect(row(page, "Duplicate selection").locator("kbd")).toHaveText(["Ctrl+D"]);
  await expect
    .poll(() => profile.current().keyboardShortcuts)
    .toEqual({
      "tool.pen": ["Alt+Shift+P"],
    });

  // Presets and Reset all replace the whole set.
  await chooseOption(dialog.getByLabel("Shortcut preset"), "Modifier-safe");
  await expect(row(page, "Highlighter").locator("kbd")).toHaveText(["Alt+Shift+H"]);
  await dialog.getByRole("button", { name: "Reset all" }).click();
  await expect(row(page, "Pen").locator("kbd")).toHaveText(["P"]);
  await expect.poll(() => profile.current().keyboardShortcuts).toBeUndefined();

  // Escape closes the dialog; app commands then run from the keyboard.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await canvas.focus();
  await page.keyboard.press("f");
  await expect(page.locator(".notebook-app")).toHaveAttribute("data-fullscreen-phase", "open");
  await page.keyboard.press("f");
  await expect(page.locator(".notebook-app")).not.toHaveClass(/is-canvas-fullscreen/);
});
