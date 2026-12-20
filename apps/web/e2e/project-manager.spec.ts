import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { expect, test } from "@playwright/test";

test("project directory uses host path examples and accepts or cancels folder selection", async ({
  page,
}) => {
  const manager = spawn(process.execPath, ["../../scripts/project-manager.mjs"], {
    env: { ...process.env, SQUILLPAD_MANAGER_NO_BROWSER: "1" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(manager, "exit");
  const lines = createInterface({ input: manager.stdout });
  try {
    const [announcement] = await Promise.race([
      once(lines, "line") as Promise<[string]>,
      exited.then(() => {
        throw new Error("Project manager exited before startup");
      }),
    ]);
    const url = announcement.slice("SquillPad project manager: ".length);
    await page.route("**/api/projects", (route) => route.fulfill({ json: { projects: [] } }));
    await page.route("**/api/network-hosts", (route) => route.fulfill({ json: { hosts: [] } }));
    let selected: string | null = "/home/test/notes";
    let homePrefix = "~/";
    await page.route("**/api/project-directory", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ json: { homePrefix, example: `${homePrefix}squillpad-notes` } });
      } else {
        await route.fulfill({ json: { directory: selected } });
      }
    });
    await page.goto(url);
    const input = page.getByRole("textbox", { name: "Project directory" });
    const browse = page.getByRole("button", { name: "Open folder picker" });
    await expect(input).toHaveAttribute("placeholder", "~/squillpad-notes");
    await expect(browse).toBeEnabled();
    await browse.focus();
    await browse.press("Enter");
    await expect(input).toHaveValue(selected);
    await expect(input).toBeFocused();

    homePrefix = "~\\";
    selected = "C:\\Users\\Test\\notes";
    await page.reload();
    await expect(input).toHaveAttribute("placeholder", "~\\squillpad-notes");
    await page.getByRole("button", { name: "Switch to light mode" }).click();
    await browse.click();
    await expect(input).toHaveValue(selected);
    selected = null;
    await browse.click();
    await expect(input).toHaveValue("C:\\Users\\Test\\notes");
    await expect(input).toBeFocused();
  } finally {
    manager.kill();
    await exited;
  }
});
