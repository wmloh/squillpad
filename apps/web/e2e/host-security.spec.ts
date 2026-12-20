import type { Page } from "@playwright/test";
import { chooseOption, expect, openNavigation, test } from "./support";

/** Signing in opens the notebook on its Home view, where no page is live yet. */
async function expectNotebookHome(page: Page): Promise<void> {
  await expect(page.getByRole("region", { name: "Notebook home" })).toBeVisible();
}

for (const mode of ["host", "invitation"] as const) {
  test(`${mode} links register a persistent collaborator login`, async ({ page, request }) => {
    expect((await request.get("http://127.0.0.1:4274/api/hierarchy")).status()).toBe(401);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // Exercise canvas creation with the secure-context API unavailable.
    await page.addInitScript(() =>
      Object.defineProperty(crypto, "randomUUID", { value: undefined }),
    );
    const token = "e".repeat(43);
    const sharing = await request.get("http://127.0.0.1:4274/api/sharing", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(sharing.status()).toBe(200);
    const connection = (await sharing.json()).connections[0];
    expect(connection.qr).toMatch(/^data:image\/png;base64,/);
    expect(connection.url).not.toContain(token);
    await page.goto(
      mode === "host" ? "http://127.0.0.1:4274/#access_token=" + token : connection.url,
    );
    await expect(page.getByRole("heading", { name: "Sign in to this notebook" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create profile" })).toBeDisabled();
    const profiles = page.getByRole("combobox", { name: "Profile", exact: true });
    await expect(profiles).toHaveAttribute("data-value", ":new");
    await page.evaluate(() =>
      localStorage.setItem(
        "squillpad:application-preferences:v1",
        JSON.stringify({ theme: "dark" }),
      ),
    );
    await page.reload();
    await expect(page.getByRole("heading", { name: "Sign in to this notebook" })).toBeVisible();
    const name = page.getByRole("textbox", { name: "Profile name" });
    await expect(name).toHaveAccessibleDescription(/Use 3–32/);
    await name.fill(`collaborator-${mode}`);
    await page.getByLabel("Password", { exact: true }).fill("x");
    const createProfile = page.getByRole("button", { name: "Create profile" });
    await createProfile.focus();
    await expect(createProfile).toBeFocused();
    await createProfile.hover();
    await createProfile.press("Enter");
    await expectNotebookHome(page);
    expect(page.url()).not.toContain(token);
    await page.getByRole("button", { name: "New page", exact: true }).click();
    await expect(page.getByText("Synced", { exact: true })).toBeVisible();
    const bounds = (await page.getByLabel("Infinite page canvas").boundingBox())!;
    await page.getByRole("button", { name: "Text", exact: true }).click();
    await page.mouse.click(bounds.x + 180, bounds.y + 140);
    await page.keyboard.insertText("Authenticated LAN note");
    await page.keyboard.press("Escape");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText("Synced", { exact: true })).toBeVisible();
    await expect(
      page.locator(".kind-markdown").filter({ hasText: "Authenticated LAN note" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Sign in to this notebook" })).toBeVisible();
    await expect(profiles).toHaveAttribute("data-value", `collaborator-${mode}`);
    await expect(name).toBeHidden();
    await page.getByLabel("Password", { exact: true }).fill("x");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    // Signing in again reopens the page this profile last used.
    await expect(page.getByText("Synced", { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("supports passwordless profile creation, revocation and first-password setup", async ({
  page,
  browser,
}) => {
  const base = "http://127.0.0.1:4274";
  const token = "e".repeat(43);
  const hostHeaders = { authorization: `Bearer ${token}` };
  await page.goto(base);
  await expect(page.getByRole("combobox", { name: "Profile" })).toBeDisabled();
  await expect(
    page.getByText("Open an invitation from the host to create a profile."),
  ).toBeVisible();
  const hostRegistration = await page.request.post(`${base}/api/auth/register`, {
    headers: hostHeaders,
    data: { username: "owner", password: "owner-password" },
  });
  expect(hostRegistration.status()).toBe(201);
  const sharing = await page.request.get(`${base}/api/sharing`, { headers: hostHeaders });
  const invitation = (await sharing.json()).connections[0].url as string;
  await page.goto(`${base}/#access_token=${token}`);
  await expectNotebookHome(page);
  await page.locator(".section-settings > summary").click();
  const requirePasswords = page.getByRole("checkbox", { name: "Require profile passwords" });
  await expect(requirePasswords).toBeChecked();
  await requirePasswords.press("Space");
  await expect(requirePasswords).not.toBeChecked();

  const guestContext = await browser.newContext({ viewport: { width: 2560, height: 1440 } });
  try {
    const guest = await guestContext.newPage();
    await guest.goto(base);
    const profiles = guest.getByRole("combobox", { name: "Profile", exact: true });
    await expect(profiles).toBeEnabled();
    await expect(profiles).toHaveAttribute("data-value", "");
    await chooseOption(profiles, "owner");
    await guest.reload();
    await expect(profiles).toHaveAttribute("data-value", "owner");
    await guest.keyboard.press("Tab");
    const themeToggle = guest.locator(".connection-header .theme-toggle");
    await expect(themeToggle).toBeFocused();
    await expect(themeToggle).toHaveAccessibleName("Switch to light mode");
    await themeToggle.press("Enter");
    await expect(guest.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(themeToggle).toHaveAccessibleName("Switch to dark mode");
    await themeToggle.press("Space");
    await expect(guest.locator("html")).toHaveAttribute("data-theme", "dark");
    await guest.keyboard.press("Tab");
    await expect(profiles).toBeFocused();
    expect(await profiles.evaluate((control) => getComputedStyle(control).outlineStyle)).toBe(
      "solid",
    );
    await profiles.press("End");
    await profiles.press("Enter");
    await expect(profiles).toHaveAttribute("data-value", ":new");
    await guest.keyboard.press("Tab");
    const name = guest.getByRole("textbox", { name: "Profile name" });
    await expect(name).toBeFocused();
    await expect(name).toHaveAccessibleDescription(/Start with a letter or number/);
    await name.fill("Lan-Writer");
    await expect(guest.getByLabel("Password", { exact: true })).toBeHidden();
    await name.press("Enter");
    await expectNotebookHome(guest);
    await expect(page.locator(".project-presence-avatar[title^='lan-writer']")).toBeVisible();
    await expect(guest.locator(".project-presence-avatar.is-current-user")).toHaveAttribute(
      "title",
      /lan-writer/,
    );
    await openNavigation(guest);
    await guest.locator(".section-settings > summary").click();
    await expect(guest.getByRole("checkbox", { name: "Require profile passwords" })).toHaveCount(0);
    await expect(guest.getByRole("checkbox", { name: "Allow LAN hosting" })).toHaveCount(0);
    await guest.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(profiles).toHaveAttribute("data-value", "lan-writer");
    await guest.getByRole("button", { name: "Sign in", exact: true }).click();
    await expectNotebookHome(guest);

    await requirePasswords.press("Space");
    await expect(requirePasswords).toBeChecked();
    // Home receives session revocation through its project event connection.
    await expect(guest.getByRole("heading", { name: "Sign in to this notebook" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(profiles).toHaveAttribute("data-value", "lan-writer");
    await guest.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(guest.getByRole("alert")).toContainText("Open a current invitation");
    await guest.goto(invitation);
    await expect(profiles).toHaveAttribute("data-value", "lan-writer");
    await guest.getByRole("button", { name: "Sign in", exact: true }).click();
    const password = guest.getByLabel("Choose a password", { exact: true });
    await expect(password).toBeFocused();
    await password.fill("lan-password");
    await password.press("Enter");
    await expectNotebookHome(guest);

    const removal = await page.request.post(`${base}/api/auth/remove-account`, {
      headers: hostHeaders,
      data: { username: "lan-writer" },
    });
    expect(removal).toBeOK();
    // Account removal revokes the project event connection.
    await expect(profiles).toHaveAttribute("data-value", "", { timeout: 15_000 });
    await expect(page.locator(".project-presence-avatar[title^='lan-writer']")).toHaveCount(0);
    await profiles.click();
    await expect(guest.getByRole("option", { name: "lan-writer" })).toHaveCount(0);
  } finally {
    await guestContext.close();
  }
});
