import { afterEach, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  applyTodoCommand,
  DEFAULT_PROFILE_SETTINGS,
  EMPTY_TODO,
  type ProfileSettingsRecord,
} from "@squillpad/core-model";
import { request as httpRequest } from "node:http";
import { hostname } from "node:os";
import { join } from "node:path";

import { startHostService, type HostServiceOptions } from "./host-service.js";
import {
  disposableProject,
  markdownRecord,
  onTestCleanup,
  postJson,
  registerProfile,
  releaseTestResources,
  temporaryDirectory,
} from "./test-support/host-fixtures.js";

afterEach(releaseTestResources);

async function startService(options: HostServiceOptions) {
  const service = await startHostService(options);
  onTestCleanup(() => service.close());
  return service;
}

it("archives overdue personal tasks on host startup without opening To-Do", async () => {
  const { root, session } = await disposableProject();
  await session.close();
  const groupId = "00000000-0000-4000-8000-000000000001";
  const id = "00000000-0000-4000-8000-000000000002";
  const at = "2025-01-01T00:00:00.000Z";
  let todo = applyTodoCommand(
    EMPTY_TODO,
    { action: "create-group", id: groupId, name: "Personal" },
    at,
  );
  todo = applyTodoCommand(
    todo,
    {
      action: "schedule",
      groupId,
      schedule: { frequency: "daily", day: 0, time: "12:00", timezone: "UTC" },
    },
    at,
  );
  todo = applyTodoCommand(
    todo,
    { action: "create-task", groupId, id, title: "Old task", description: "" },
    at,
  );
  todo = applyTodoCommand(todo, { action: "status", groupId, id, status: "done" }, at);
  await mkdir(join(root, "profiles"), { recursive: true });
  const file = join(root, "profiles", "alice.json");
  await writeFile(
    file,
    JSON.stringify({
      schemaVersion: 1,
      username: "alice",
      settings: { ...DEFAULT_PROFILE_SETTINGS, todo },
    }),
  );
  await startService({ port: 0, projectPath: root });
  await expect
    .poll(async () => {
      const record = JSON.parse(await readFile(file, "utf8")) as ProfileSettingsRecord;
      return record.settings.todo?.groups[groupId]?.tasks[id]?.history;
    })
    .toMatchObject([
      { kind: "done", at },
      { kind: "cleared", reason: "scheduled" },
    ]);
});

it("opens declined migrations with saved content, no editing, and no live rooms", async () => {
  const { root, session, sectionId, pageId } = await disposableProject();
  const record = markdownRecord();
  const markdown = { [record.id]: "Saved content" };
  await session.savePageContent(sectionId, pageId, { canvas: [record], markdown });
  await session.close();
  const canvas = join(root, "sections", sectionId, "pages", pageId, "canvas.jsonl");
  const before = await readFile(canvas);
  await expect(startHostService({ projectPath: root })).rejects.toMatchObject({
    code: "canvas-migration-required",
  });
  const preview = await startService({
    projectPath: root,
    decideCanvasMigration: () => "read-only",
  });
  const headers = {
    authorization: `Bearer ${preview.accessToken}`,
    "content-type": "application/json",
  };
  const pageUrl = `${preview.origin}/api/pages/${sectionId}/${pageId}`;
  expect(await (await fetch(pageUrl, { headers })).json()).toMatchObject({
    canvas: [record],
    markdown,
  });
  expect(await (await fetch(`${preview.origin}/api/sync/status`, { headers })).json()).toEqual({
    activeRooms: 0,
    connectedClients: 0,
  });
  expect(await (await fetch(`${preview.origin}/api/auth/status`, { headers })).json()).toEqual({
    authenticated: true,
    hostAuthorized: true,
    readOnly: true,
  });
  expect(
    (
      await fetch(pageUrl, {
        method: "PUT",
        headers,
        body: JSON.stringify({ canvas: [], markdown: {} }),
      })
    ).status,
  ).toBe(403);
  expect(preview.sharing()).toMatchObject({ available: false, enabled: false });
  await preview.close();
  expect(await readFile(canvas)).toEqual(before);

  const migrated = await startService({
    projectPath: root,
    decideCanvasMigration: () => "migrate",
  });
  expect(await readFile(canvas, "utf8")).toContain('"v":1');
  expect(migrated.canvasBackupDirectory).toBeDefined();
});

it("starts a reusable host and stops its listener from the host API", async () => {
  const webRoot = await temporaryDirectory("squillpad-host-service-");
  await writeFile(join(webRoot, "index.html"), "<!doctype html><title>SquillPad</title>");
  const service = await startService({ port: 0, webRoot });

  expect(service.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(await (await fetch(`${service.origin}/health`)).json()).toMatchObject({ status: "ok" });
  await service.flush();

  const stopped = await fetch(`${service.origin}/api/host/stop`, { method: "POST" });
  expect(stopped.status).toBe(202);
  expect(await stopped.json()).toEqual({ stopping: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await service.close();
  expect((await fetch(`${service.origin}/health`).catch(() => undefined))?.ok).not.toBe(true);
});

it("uses the project sharing default and toggles remote access without stopping the host", async () => {
  const { root, session, hierarchy } = await disposableProject();
  await hierarchy.updateLanSharingDefault(false);
  await session.close();

  const service = await startService({ port: 0, projectPath: root });
  expect(service.sharing()).toMatchObject({ enabled: false, defaultEnabled: false });
  const headers = {
    authorization: `Bearer ${service.accessToken}`,
    "content-type": "application/json",
  };

  const enabled = await fetch(`${service.origin}/api/sharing`, {
    method: "POST",
    headers,
    body: JSON.stringify({ enabled: true }),
  });
  expect(enabled.status).toBe(200);
  expect(await enabled.json()).toMatchObject({
    enabled: true,
    defaultEnabled: false,
    clientLimit: 5,
    clientSlotsUsed: 1,
  });
  expect((await fetch(`${service.origin}/health`)).ok).toBe(true);
  expect(
    new URLSearchParams(new URL(service.authorizedUrl).hash.slice(1)).get("access_token"),
  ).toBe(service.accessToken);
  for (const connection of service.sharing().connections) {
    expect(new URLSearchParams(new URL(connection.url).hash.slice(1)).get("access_token")).not.toBe(
      service.accessToken,
    );
    expect(connection.qr).toMatch(/^data:image\/png;base64,/);
  }

  const disabled = await fetch(`${service.origin}/api/sharing`, {
    method: "POST",
    headers,
    body: JSON.stringify({ enabled: false }),
  });
  expect(disabled.status).toBe(200);
  expect(await disabled.json()).toMatchObject({
    enabled: false,
    defaultEnabled: false,
    clientLimit: 5,
    clientSlotsUsed: 1,
  });
});

it("answers the unauthenticated hello only while LAN sharing is enabled", async () => {
  const { root, session, hierarchy } = await disposableProject({
    title: "Studio notes",
    passwordsRequired: true,
  });
  await hierarchy.updateLanSharingDefault(false);
  await session.close();
  const service = await startService({ port: 0, projectPath: root });
  const helloUrl = `${service.origin}/api/host/hello`;
  const remoteHello = () =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      // A non-127.0.0.1 loopback source counts as a remote client.
      const request = httpRequest(helloUrl, { localAddress: "127.0.0.2" }, (response) => {
        let body = "";
        response.on("data", (chunk) => (body += String(chunk)));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      });
      request.on("error", reject);
      request.end();
    });

  expect((await fetch(helloUrl)).status).toBe(404);
  expect((await remoteHello()).status).toBe(403);

  const enabled = await postJson(
    `${service.origin}/api/sharing`,
    { enabled: true },
    { authorization: `Bearer ${service.accessToken}` },
  );
  expect(enabled.status).toBe(200);
  const shared = await remoteHello();
  expect(shared.status).toBe(200);
  expect(JSON.parse(shared.body)).toEqual({
    service: "squillpad",
    version: 1,
    projectName: "Studio notes",
    machineName: hostname(),
    passwordsRequired: true,
  });
  expect((await fetch(helloUrl, { method: "POST" })).status).toBe(401);
});

it("applies a host-only client limit in memory and resets it on relaunch", async () => {
  const { root, session } = await disposableProject();
  await session.close();

  const service = await startService({ port: 0, projectPath: root });
  expect(service.sharing()).toMatchObject({ clientLimit: 5, clientSlotsUsed: 1 });
  const headers = {
    authorization: `Bearer ${service.accessToken}`,
    "content-type": "application/json",
  };

  const updated = await fetch(`${service.origin}/api/sharing`, {
    method: "POST",
    headers,
    body: JSON.stringify({ clientLimit: 12 }),
  });
  expect(updated.status).toBe(200);
  expect(await updated.json()).toMatchObject({ clientLimit: 12 });
  expect(service.sharing()).toMatchObject({ clientLimit: 12 });

  const invalid = await fetch(`${service.origin}/api/sharing`, {
    method: "POST",
    headers,
    body: JSON.stringify({ clientLimit: 21 }),
  });
  expect(invalid.status).toBe(400);

  await service.close();
  const relaunched = await startService({ port: 0, projectPath: root });
  expect(relaunched.sharing()).toMatchObject({ clientLimit: 5, clientSlotsUsed: 1 });
});

it("only listens on loopback when LAN hosting is disabled at startup", async () => {
  const { root, session } = await disposableProject();
  await session.close();

  const original = await startService({ projectPath: root });
  expect(original.sharing()).toMatchObject({ available: true, enabled: true });
  const originalToken = original.accessToken!;
  const lanHost = original.sharing().connections[0];
  const lanHealth = (port: number) => {
    const url = new URL("/health", lanHost?.url ?? "http://127.0.0.2");
    url.port = String(port);
    return fetch(url);
  };
  expect((await lanHealth(original.port)).status).toBe(lanHost === undefined ? 403 : 200);

  const cookie = await registerProfile(original.origin, originalToken, "collaborator");
  const setHosting = (
    service: typeof original,
    enabled: unknown,
    headers: Record<string, string>,
  ) =>
    postJson(
      `${service.origin}/api/hierarchy/commands`,
      { action: "update-lan-hosting", enabled },
      headers,
    );
  const hostHeaders = { authorization: `Bearer ${originalToken}` };
  expect((await setHosting(original, false, { cookie })).status).toBe(403);
  expect((await setHosting(original, "false", hostHeaders)).status).toBe(400);
  expect((await setHosting(original, false, hostHeaders)).status).toBe(200);
  expect(original.sharing()).toMatchObject({ available: true, enabled: true });
  await original.close();

  const local = await startService({ projectPath: root });
  const localHeaders = { authorization: `Bearer ${local.accessToken}` };
  const status = await fetch(`${local.origin}/api/sharing`, { headers: localHeaders });
  expect(status.status).toBe(200);
  expect(await status.json()).toEqual({ available: false, enabled: false, connections: [] });
  await expect(lanHealth(local.port)).rejects.toMatchObject({ cause: { code: "ECONNREFUSED" } });
  expect((await fetch(`${local.origin}/health`)).ok).toBe(true);
  expect(
    (await postJson(`${local.origin}/api/sharing`, { enabled: true }, localHeaders)).status,
  ).toBe(503);
  expect((await setHosting(local, true, localHeaders)).status).toBe(200);
  expect(local.sharing().available).toBe(false);
  await local.close();

  const restored = await startService({ projectPath: root });
  expect(restored.sharing()).toMatchObject({ available: true, enabled: true });
  expect((await lanHealth(restored.port)).status).toBe(lanHost === undefined ? 403 : 200);
});
