import { readFile, writeFile, stat } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";

import { DEFAULT_PROFILE_SETTINGS, type ProfileDrawingPalettes } from "@squillpad/core-model";
import { ProfileSettingsStore } from "@squillpad/storage";
import { afterEach, expect, it, vi } from "vitest";

import { AuthenticationService, sessionCookieHeader } from "./authentication.js";
import { disposableProject, releaseTestResources } from "./test-support/host-fixtures.js";

afterEach(releaseTestResources);

it("reserves Windows device stems only at registration and keeps legacy identities", async () => {
  const { root } = await disposableProject();
  const profiles = await ProfileSettingsStore.open(root);
  const auth = await AuthenticationService.open(root, undefined, profiles);
  for (const name of ["CON", "AUX.work", "nul", "prn", "Com1", "lpt9.notes"]) {
    await expect(auth.register(name, "test")).rejects.toThrow(/Windows reserves/);
  }
  await auth.register("com10", "test");
  const path = join(root, ".squillpad-runtime", "auth", "credentials.json");
  const legacy = (await readFile(path, "utf8")).replaceAll('"com10"', '"con.work"');
  await writeFile(path, legacy);
  if (process.platform === "win32") {
    await expect(AuthenticationService.open(root)).rejects.toThrow(/con\.work/);
    expect(await readFile(path, "utf8")).toBe(legacy);
    return;
  }
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  await profiles.save("con.work", DEFAULT_PROFILE_SETTINGS);
  const file = join(root, "profiles", "con.work.json");
  const before = await readFile(file);
  const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  try {
    const store = await ProfileSettingsStore.open(root);
    const reopened = await AuthenticationService.open(root, undefined, store);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("con.work"));
    expect(reopened.acceptsCredential(await reopened.login("con.work", "test"))).toBe(true);
    expect(store.get("con.work")).toEqual(DEFAULT_PROFILE_SETTINGS);
    expect(await readFile(file)).toEqual(before);
  } finally {
    warning.mockRestore();
  }
});

it("persists salted password credentials and hashed revocable sessions per project", async () => {
  const { root } = await disposableProject();
  const hostToken = "h".repeat(43);
  const authentication = await AuthenticationService.open(root, hostToken);

  const sessionToken = await authentication.register("Alice", "correct horse battery staple");
  expect(authentication.acceptsCredential(sessionToken)).toBe(true);
  expect(authentication.status(request({ cookie: cookieValue(sessionToken) }))).toMatchObject({
    authenticated: true,
    username: "alice",
  });
  expect(
    authentication.status(
      request({ authorization: `Bearer ${hostToken}`, cookie: cookieValue(sessionToken) }),
    ),
  ).toMatchObject({ hostAuthorized: true, username: "alice" });

  const stored = await readFile(
    join(root, ".squillpad-runtime", "auth", "credentials.json"),
    "utf8",
  );
  expect(stored).not.toContain("correct horse battery staple");
  expect(stored).not.toContain(sessionToken);

  const reopened = await AuthenticationService.open(root, hostToken);
  expect(reopened.acceptsCredential(sessionToken)).toBe(true);
  await reopened.logout(request({ cookie: cookieValue(sessionToken) }));
  expect(reopened.acceptsCredential(sessionToken)).toBe(false);
  expect(
    reopened.acceptsCredential(await reopened.login("alice", "correct horse battery staple")),
  ).toBe(true);
});

it("accepts passwords without composition rules and invalidates sessions on reset or removal", async () => {
  const { root } = await disposableProject();
  const authentication = await AuthenticationService.open(root, "a".repeat(43));

  await expect(authentication.register("x", "short")).rejects.toMatchObject({ status: 400 });
  const shortPasswordToken = await authentication.register("short-password", "x");
  expect(authentication.acceptsCredential(shortPasswordToken)).toBe(true);
  await authentication.removeAccount("short-password");
  const token = await authentication.register("editor", "first password value");
  await authentication.resetPassword("editor", "replacement password");
  expect(authentication.acceptsCredential(token)).toBe(false);
  await expect(authentication.login("editor", "first password value")).rejects.toMatchObject({
    status: 401,
  });
  expect(
    authentication.acceptsCredential(await authentication.login("editor", "replacement password")),
  ).toBe(true);
  await authentication.removeAccount("editor");
  expect(authentication.listAccounts()).toEqual([]);
});

it("stores complete profile settings separately from credentials", async () => {
  const { root } = await disposableProject();
  const profileStore = await ProfileSettingsStore.open(root);
  const authentication = await AuthenticationService.open(root, "h".repeat(43), profileStore);
  const sessionToken = await authentication.register("Alice", "correct horse battery staple");
  const profileRequest = request({ cookie: cookieValue(sessionToken) });
  const settings = {
    ...DEFAULT_PROFILE_SETTINGS,
    application: { theme: "dark" as const, pageBackground: "blank" as const },
    drawing: { ...DEFAULT_PROFILE_SETTINGS.drawing, radialToolbarEnabled: false },
  };

  await expect(authentication.saveProfileSettings(profileRequest, settings)).resolves.toEqual(
    settings,
  );
  await authentication.saveProfileSettings(profileRequest, {
    ...settings,
    toolbarHeight: 72,
    palmRejection: true,
    drawingPalettes: profileDrawingPalettes(),
  });
  expect(authentication.profileSettings(profileRequest)).toMatchObject({
    application: settings.application,
    drawing: settings.drawing,
    toolbarHeight: 72,
  });
  expect((await ProfileSettingsStore.open(root)).get("alice")).toMatchObject({
    application: settings.application,
    drawing: settings.drawing,
    toolbarHeight: 72,
  });
  const credentials = await readFile(
    join(root, ".squillpad-runtime", "auth", "credentials.json"),
    "utf8",
  );
  expect(credentials).not.toContain(sessionToken);
  expect(await readFile(join(root, "profiles", "alice.json"), "utf8")).not.toContain(sessionToken);
});

it("keeps passwordless profiles and settings across restart and drops their sessions in required mode", async () => {
  const { root } = await disposableProject();
  const token = "h".repeat(43);
  const profiles = await ProfileSettingsStore.open(root);
  const options = { passwordsRequired: false };
  const authentication = await AuthenticationService.open(root, token, profiles, options);
  const session = await authentication.register("passwordless");
  await authentication.saveProfileSettings(request({ cookie: cookieValue(session) }), {
    ...DEFAULT_PROFILE_SETTINGS,
    toolbarHeight: 72,
  });
  const reopened = await AuthenticationService.open(root, token, profiles, options);
  expect(reopened.acceptsCredential(session)).toBe(true);
  const required = await AuthenticationService.open(root, token, profiles);
  expect(required.acceptsCredential(session)).toBe(false);
  const newSession = await required.login("passwordless", "new-password", true);
  const final = await AuthenticationService.open(root, token, profiles, options);
  expect(final.acceptsCredential(session)).toBe(false);
  expect(final.profileSettings(request({ cookie: cookieValue(newSession) })).toolbarHeight).toBe(
    72,
  );
});

it("creates a persistent HttpOnly same-site cookie", () => {
  expect(sessionCookieHeader("s".repeat(43))).toContain(
    "Path=/; HttpOnly; SameSite=Strict; Max-Age=315360000",
  );
  expect(sessionCookieHeader("s".repeat(43), true)).toContain("; Secure");
});

function request(headers: {
  readonly authorization?: string;
  readonly cookie?: string;
}): IncomingMessage {
  return { headers, socket: { remoteAddress: "127.0.0.1" } } as IncomingMessage;
}

function profileDrawingPalettes(): ProfileDrawingPalettes {
  const slots = [
    { color: "#111111", width: 2, opacity: 1 },
    { color: "#222222", width: 3, opacity: 1 },
    { color: "#333333", width: 4, opacity: 0.8 },
    { color: "#444444", width: 5, opacity: 0.7 },
    { color: "#555555", width: 6, opacity: 0.6 },
    { color: "#666666", width: 7, opacity: 0.5 },
  ];
  return {
    pen: { selectedIndex: 2, slots },
    highlighter: { selectedIndex: 0, slots },
    shape: { selectedIndex: 1, slots },
  };
}

function cookieValue(token: string): string {
  return `squillpad_session=${token}`;
}
