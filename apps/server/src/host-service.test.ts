import { afterEach, expect, it, vi } from "vitest";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import {
  applyTodoCommand,
  DEFAULT_PROFILE_SETTINGS,
  EMPTY_TODO,
  type ProfileSettingsRecord,
} from "@squillpad/core-model";
import { request as httpRequest } from "node:http";
import { hostname } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { once } from "node:events";
import {
  CLIENT_LIMIT_CLOSE_CODE,
  PAGE_SYNC_SUBPROTOCOL,
  PROJECT_EVENTS_PATH,
  PROJECT_EVENTS_SUBPROTOCOL,
  SESSION_REVOKED_CLOSE_REASON,
  HOST_STOPPED_CLOSE_REASON,
  type ProjectEvent,
} from "@squillpad/synchronization";

import { startHostService, type HostServiceOptions } from "./host-service.js";
import {
  disposableProject,
  eventually,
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

it("reschedules Todo clearing after a task changes and catches a missed calendar boundary", async () => {
  const { root, session } = await disposableProject();
  await session.close();
  const service = await startService({ projectPath: root });
  const groupId = "00000000-0000-4000-8000-000000000001";
  const id = "00000000-0000-4000-8000-000000000002";
  const file = join(root, "profiles", "alice.json");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T11:59:59.750Z"));
  try {
    const cookie = await registerProfile(service.origin, service.accessToken!, "alice");
    const command = async (taskCommand: unknown) => {
      expect(
        (
          await postJson(
            `${service.origin}/api/profile/todo`,
            {
              expectedUsername: "alice",
              command: taskCommand,
            },
            { cookie },
          )
        ).status,
      ).toBe(200);
    };
    await command({ action: "create-group", id: groupId, name: "Personal" });
    await command({
      action: "schedule",
      groupId,
      schedule: { frequency: "daily", day: 0, time: "12:00", timezone: "UTC" },
    });
    await command({ action: "create-task", groupId, id, title: "Due", description: "" });
    await command({ action: "status", groupId, id, status: "done" });
    const history = async () => {
      const record = JSON.parse(await readFile(file, "utf8")) as ProfileSettingsRecord;
      return record.settings.todo?.groups[groupId]?.tasks[id]?.history;
    };
    expect(await history()).toMatchObject([{ kind: "done" }]);
    // The timer checks wall time again when it wakes, including a jump past the boundary.
    vi.setSystemTime(new Date("2026-12-18T12:20:00.000Z"));
    await expect
      .poll(history)
      .toMatchObject([{ kind: "done" }, { kind: "cleared", reason: "scheduled" }]);
  } finally {
    await service.close();
    vi.useRealTimers();
  }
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

it("delivers project revisions and tracks authenticated LAN browsers independently of page slots", async () => {
  const { root, session, projectId, sectionId, pageId } = await disposableProject();
  await session.close();
  const service = await startService({ projectPath: root });
  const token = service.accessToken!;
  const headers = { authorization: `Bearer ${token}` };
  const alice = await registerProfile(service.origin, token, "alice");
  const bob = await registerProfile(service.origin, token, "bob");
  const url = service.origin.replace("http:", "ws:") + PROJECT_EVENTS_PATH;
  const connect = (cookie?: string, remote = false) => {
    const socket = new WebSocket(
      url,
      cookie === undefined
        ? [PROJECT_EVENTS_SUBPROTOCOL, `squillpad-token.${token}`]
        : [PROJECT_EVENTS_SUBPROTOCOL],
      {
        ...(cookie === undefined ? {} : { headers: { cookie } }),
        ...(remote ? { localAddress: "127.0.0.2" } : {}),
      },
    );
    const events: ProjectEvent[] = [];
    socket.on("message", (data) => {
      if (!Buffer.isBuffer(data)) throw new Error("Expected a text project event");
      events.push(JSON.parse(data.toString()) as ProjectEvent);
    });
    onTestCleanup(() => socket.terminate());
    return { socket, events };
  };
  const closeResult = (socket: WebSocket) =>
    new Promise<{ code: number; reason: string }>((resolve) => {
      socket.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
    });

  const rejected = new WebSocket(url, PROJECT_EVENTS_SUBPROTOCOL, { localAddress: "127.0.0.2" });
  rejected.on("error", () => undefined);
  await new Promise<void>((resolve) => rejected.once("close", () => resolve()));
  expect(service.sharing().connectedLanBrowsers).toBe(0);
  const crossOrigin = new WebSocket(url, PROJECT_EVENTS_SUBPROTOCOL, {
    headers: { cookie: alice, origin: "http://untrusted.example" },
    localAddress: "127.0.0.2",
  });
  crossOrigin.on("error", () => undefined);
  await new Promise<void>((resolve) => crossOrigin.once("close", () => resolve()));
  expect(service.sharing().connectedLanBrowsers).toBe(0);

  const host = connect();
  const first = connect(alice, true);
  const second = connect(alice, true);
  const other = connect(bob);
  await eventually(() => [host, first, second, other].every((entry) => entry.events.length > 0));
  await eventually(
    () =>
      host.events.filter((event) => event.domains.includes("sharing")).at(-1)
        ?.connectedLanBrowsers === 2,
  );
  expect(service.sharing()).toMatchObject({
    connectedLanBrowsers: 2,
    clientSlotsUsed: 1,
    connectedClients: 0,
  });
  expect(first.events[0]).toMatchObject({
    initial: true,
    revision: 1,
  });
  expect(typeof first.events[0]?.currentMemberId).toBe("string");
  expect(first.events[0]?.currentMemberId).not.toBe(second.events[0]?.currentMemberId);
  expect(first.events[0]?.domains).not.toContain("sharing");
  expect(first.events[0]?.domains).not.toContain("repository");
  expect(first.events.every((event) => event.connectedLanBrowsers === undefined)).toBe(true);
  expect(host.events[0]?.domains).not.toContain("todo");

  const changed = await postJson(
    `${service.origin}/api/hierarchy/commands`,
    {
      action: "rename-page",
      sectionId,
      pageId,
      title: "Renamed",
    },
    headers,
  );
  expect(changed.status).toBe(200);
  await eventually(() =>
    first.events.some((event) => !event.initial && event.domains.includes("hierarchy")),
  );
  expect(await (await fetch(`${service.origin}/api/hierarchy`, { headers })).json()).toMatchObject({
    sections: [{ pages: [{ id: pageId, title: "Renamed" }] }],
  });

  const activityUrl = `${service.origin}/api/hierarchy/activity`;
  expect(await (await fetch(activityUrl, { headers })).json()).toMatchObject({
    pages: [{ pageId }],
  });
  const externalStart = first.events.length;
  const pagePath = join(root, "sections", sectionId, "pages", pageId, "page.json");
  const manifest = JSON.parse(await readFile(pagePath, "utf8")) as Record<string, unknown>;
  await writeFile(pagePath, JSON.stringify({ ...manifest, title: "External" }));
  const modifiedAt = new Date(Math.ceil(Date.now() / 1000) * 1000 + 5_000);
  await utimes(pagePath, modifiedAt, modifiedAt);
  await eventually(() =>
    first.events.slice(externalStart).some((event) => event.domains.includes("hierarchy")),
  );
  await expect
    .poll(async () => (await fetch(`${service.origin}/api/hierarchy`, { headers })).json())
    .toMatchObject({ sections: [{ pages: [{ id: pageId, title: "External" }] }] });
  await expect
    .poll(async () => (await fetch(activityUrl, { headers })).json())
    .toMatchObject({ pages: [{ pageId, modifiedAt: modifiedAt.toISOString(), editor: null }] });

  const otherStart = other.events.length;
  const todo = await postJson(
    `${service.origin}/api/profile/todo`,
    {
      expectedUsername: "alice",
      command: {
        action: "create-group",
        id: "00000000-0000-4000-8000-000000000001",
        name: "Personal",
      },
    },
    { cookie: alice },
  );
  expect(todo.status).toBe(200);
  await eventually(() =>
    first.events.some((event) => !event.initial && event.domains.includes("todo")),
  );
  await eventually(() =>
    second.events.some((event) => !event.initial && event.domains.includes("todo")),
  );
  expect(other.events.slice(otherStart).some((event) => event.domains.includes("todo"))).toBe(
    false,
  );

  expect(
    (await postJson(`${service.origin}/api/sharing`, { clientLimit: 1 }, headers)).status,
  ).toBe(200);
  const status = (await (await fetch(`${service.origin}/api/sync/status`, { headers })).json()) as {
    synchronizationGeneration: string;
  };
  const pageSocket = new WebSocket(
    service.origin.replace("http:", "ws:") +
      `/sync/${status.synchronizationGeneration}:${projectId}:${pageId}`,
    PAGE_SYNC_SUBPROTOCOL,
    { headers: { cookie: alice }, localAddress: "127.0.0.2" },
  );
  onTestCleanup(() => pageSocket.terminate());
  expect(await closeResult(pageSocket)).toMatchObject({ code: CLIENT_LIMIT_CLOSE_CODE });
  expect(service.sharing()).toMatchObject({ connectedLanBrowsers: 2, connectedClients: 0 });

  first.socket.terminate();
  await eventually(() => service.sharing().connectedLanBrowsers === 1);
  const reconnected = connect(alice, true);
  await eventually(() => reconnected.events.length > 0);
  expect(reconnected.events[0]).toMatchObject({ initial: true, revision: 1 });
  expect(reconnected.events[0]?.domains).toContain("hierarchy");
  expect(reconnected.events[0]?.domains).toContain("todo");
  expect(reconnected.events[0]?.currentMemberId).not.toBe(first.events[0]?.currentMemberId);
  const revoked = closeResult(reconnected.socket);
  const revokedSecond = closeResult(second.socket);
  expect((await postJson(`${service.origin}/api/auth/logout`, {}, { cookie: alice })).status).toBe(
    200,
  );
  expect(await revoked).toMatchObject({ reason: SESSION_REVOKED_CLOSE_REASON });
  expect(await revokedSecond).toMatchObject({ reason: SESSION_REVOKED_CLOSE_REASON });
  await eventually(() => service.sharing().connectedLanBrowsers === 0);
  const remote = connect(bob, true);
  await eventually(() => remote.events.length > 0);
  const stopped = closeResult(remote.socket);
  expect(
    (await postJson(`${service.origin}/api/sharing`, { enabled: false }, headers)).status,
  ).toBe(200);
  expect(await stopped).toMatchObject({ reason: HOST_STOPPED_CLOSE_REASON });
  expect(service.sharing().connectedLanBrowsers).toBe(0);
  expect(host.socket.readyState).toBe(WebSocket.OPEN);
  for (const { events } of [host, first, second, other, reconnected, remote]) {
    expect(events.map((event) => event.revision)).toEqual(events.map((_, index) => index + 1));
  }
});

it("publishes page IDs and source tags through the tag registry and its event domain", async () => {
  const { root, session, sectionId, pageId } = await disposableProject();
  await session.close();
  const groupId = "00000000-0000-4000-8000-000000000001";
  const taskId = "00000000-0000-4000-8000-000000000002";
  const at = "2026-12-18T00:00:00.000Z";
  const todo = applyTodoCommand(
    applyTodoCommand(EMPTY_TODO, { action: "create-group", id: groupId, name: "Tasks" }, at),
    {
      action: "create-task",
      groupId,
      id: taskId,
      title: "Read",
      description: "Read {{tag:intro/start}} then {{tag:start}}",
    },
    at,
  );
  await mkdir(join(root, "profiles"), { recursive: true });
  const profileFile = join(root, "profiles", "alice.json");
  await writeFile(
    profileFile,
    JSON.stringify({
      schemaVersion: 1,
      username: "alice",
      settings: { ...DEFAULT_PROFILE_SETTINGS, todo },
    }),
  );
  const service = await startService({ projectPath: root });
  const headers = { authorization: `Bearer ${service.accessToken!}` };
  const socket = new WebSocket(service.origin.replace("http:", "ws:") + PROJECT_EVENTS_PATH, [
    PROJECT_EVENTS_SUBPROTOCOL,
    `squillpad-token.${service.accessToken!}`,
  ]);
  onTestCleanup(() => socket.terminate());
  const events: ProjectEvent[] = [];
  socket.on("message", (data) => {
    if (!Buffer.isBuffer(data)) throw new Error("Expected a text project event");
    events.push(JSON.parse(data.toString()) as ProjectEvent);
  });
  await eventually(() => events.length > 0);
  expect(events[0]?.domains).toContain("tags");
  const tagsUrl = `${service.origin}/api/hierarchy/tags`;
  const registry = async () => (await fetch(tagsUrl, { headers })).json();
  expect(await registry()).toMatchObject({ pages: [], references: {} });
  const command = (body: Record<string, unknown>) =>
    postJson(`${service.origin}/api/hierarchy/commands`, body, headers);

  expect(
    (await command({ action: "set-page-key", sectionId, pageId, pageKey: "Bad ID" })).status,
  ).toBe(400);
  expect(
    (await command({ action: "set-page-key", sectionId, pageId, pageKey: "intro" })).status,
  ).toBe(200);
  await eventually(() => events.some((event) => !event.initial && event.domains.includes("tags")));
  expect(await registry()).toMatchObject({ pages: [{ pageId, pageKey: "intro", tags: [] }] });

  const tagEvents = events.filter((event) => event.domains.includes("tags")).length;
  const saved = await fetch(`${service.origin}/api/pages/${sectionId}/${pageId}`, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({
      canvas: [
        {
          id: "00000000-0000-4000-8000-0000000000f1",
          kind: "source-tag",
          tagId: "start",
          header: "Start",
          position: [40, 60],
          z: 0,
        },
        markdownRecord({ z: 1 }),
      ],
      markdown: { [markdownRecord().id]: "Go to {{tag:start}} or {{tag:intro/start}}" },
    }),
  });
  expect(saved.status).toBe(200);
  await eventually(
    () => events.filter((event) => event.domains.includes("tags")).length > tagEvents,
  );
  expect(await registry()).toMatchObject({
    pages: [
      { pageId, pageKey: "intro", tags: [{ tagId: "start", header: "Start", position: [40, 60] }] },
    ],
    references: { [pageId]: { start: 2 } },
  });

  // The page ID cannot be cleared while the page holds a source tag.
  const cleared = await command({ action: "set-page-key", sectionId, pageId });
  expect(cleared.status).toBe(400);
  expect(((await cleared.json()) as { error: string }).error).toMatch(/source tags/u);

  // Changing the page ID moves qualified references in closed pages and To-Do tasks.
  const page = async () =>
    (await (
      await fetch(`${service.origin}/api/pages/${sectionId}/${pageId}`, { headers })
    ).json()) as {
      canvas: { tagId?: string; header?: string }[];
      markdown: Record<string, string>;
    };
  const description = async () =>
    (JSON.parse(await readFile(profileFile, "utf8")) as ProfileSettingsRecord).settings.todo
      ?.groups[groupId]?.tasks[taskId]?.description;
  expect(
    (await command({ action: "set-page-key", sectionId, pageId, pageKey: "guide" })).status,
  ).toBe(200);
  expect((await page()).markdown[markdownRecord().id]).toBe(
    "Go to {{tag:start}} or {{tag:guide/start}}",
  );
  expect(await description()).toBe("Read {{tag:guide/start}} then {{tag:start}}");

  // Renaming the source tag moves bare references on its page and qualified ones elsewhere.
  const rename = (tagId: string, header?: string, color?: string) =>
    command({
      action: "rename-source-tag",
      sectionId,
      pageId,
      elementId: "00000000-0000-4000-8000-0000000000f1",
      tagId,
      ...(header === undefined ? {} : { header }),
      ...(color === undefined ? {} : { color }),
    });
  expect((await rename("Bad ID")).status).toBe(400);
  expect((await rename("begin", undefined, "black")).status).toBe(400);
  expect((await rename("begin", undefined, "purple")).status).toBe(200);
  const renamed = await page();
  expect(renamed.canvas[0]).toMatchObject({ tagId: "begin", color: "purple" });
  expect(await registry()).toMatchObject({
    pages: [{ pageId, tags: [{ tagId: "begin", color: "purple" }] }],
  });
  expect(renamed.canvas[0]?.header).toBeUndefined();
  expect(renamed.markdown[markdownRecord().id]).toBe("Go to {{tag:begin}} or {{tag:guide/begin}}");
  expect(await description()).toBe("Read {{tag:guide/begin}} then {{tag:start}}");
});

it("expires an unresponsive project socket and removes its LAN presence", async () => {
  const { root, session } = await disposableProject();
  await session.close();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const service = await startService({ projectPath: root });
  try {
    const cookie = await registerProfile(service.origin, service.accessToken!, "reader");
    const socket = new WebSocket(
      service.origin.replace("http:", "ws:") + PROJECT_EVENTS_PATH,
      PROJECT_EVENTS_SUBPROTOCOL,
      { headers: { cookie }, localAddress: "127.0.0.2", autoPong: false },
    );
    onTestCleanup(() => socket.terminate());
    await once(socket, "message");
    expect(service.sharing().connectedLanBrowsers).toBe(1);
    const ping = once(socket, "ping");
    vi.advanceTimersByTime(15_000);
    await ping;
    const closed = once(socket, "close");
    vi.advanceTimersByTime(15_000);
    await closed;
    expect(service.sharing().connectedLanBrowsers).toBe(0);
  } finally {
    await service.close();
    vi.useRealTimers();
  }
});

it("turns off unused LAN sharing in Efficiency mode only after a full period without remote browsers", async () => {
  const { root, session, sectionId, pageId } = await disposableProject();
  await session.close();
  const delay = 300;
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  let service = await startService({ projectPath: root, lanAutoOffDelayMs: delay });
  const headers = () => ({ authorization: `Bearer ${service.accessToken}` });
  const command = async (body: Record<string, unknown>) =>
    expect(
      (await postJson(`${service.origin}/api/hierarchy/commands`, body, headers())).status,
    ).toBe(200);
  const setSharing = async (enabled: boolean) =>
    expect((await postJson(`${service.origin}/api/sharing`, { enabled }, headers())).status).toBe(
      200,
    );
  const connect = (cookie?: string) => {
    const socket = new WebSocket(
      service.origin.replace("http:", "ws:") + PROJECT_EVENTS_PATH,
      cookie === undefined
        ? [PROJECT_EVENTS_SUBPROTOCOL, `squillpad-token.${service.accessToken}`]
        : [PROJECT_EVENTS_SUBPROTOCOL],
      cookie === undefined ? {} : { headers: { cookie }, localAddress: "127.0.0.2" },
    );
    const events: ProjectEvent[] = [];
    socket.on("message", (data) => {
      if (!Buffer.isBuffer(data)) throw new Error("Expected a text project event");
      events.push(JSON.parse(data.toString()) as ProjectEvent);
    });
    onTestCleanup(() => socket.terminate());
    return { socket, events };
  };

  // Normal mode never turns sharing off, and host activity has no effect on the deadline.
  await pause(delay * 2);
  expect(service.sharing()).toMatchObject({ available: true, enabled: true });
  const host = connect();
  // A remote reader on Home has a project connection but no page sockets.
  const reader = await registerProfile(service.origin, service.accessToken!, "reader");
  const remote = connect(reader);
  await eventually(() => service.sharing().connectedLanBrowsers === 1);
  await command({ action: "update-efficiency-mode", enabled: true });
  await pause(delay * 2);
  expect(service.sharing()).toMatchObject({ enabled: true, connectedClients: 0 });

  const left = Date.now();
  remote.socket.terminate();
  await eventually(() => !service.sharing().enabled);
  expect(Date.now() - left).toBeGreaterThanOrEqual(delay - 20);
  expect(service.sharing()).toMatchObject({ enabled: false, connections: [] });
  await eventually(() =>
    host.events.some((event) => !event.initial && event.domains.includes("sharing")),
  );
  expect(host.socket.readyState).toBe(WebSocket.OPEN);
  // Host editing and saving continue with sharing off.
  await command({ action: "rename-page", sectionId, pageId, title: "Still local" });

  // Each manual re-enable starts a fresh period.
  await setSharing(true);
  const enabled = Date.now();
  await eventually(() => !service.sharing().enabled);
  expect(Date.now() - enabled).toBeGreaterThanOrEqual(delay - 20);

  // Turning Efficiency mode off cancels the deadline and does not re-enable sharing.
  await command({ action: "update-efficiency-mode", enabled: false });
  expect(service.sharing().enabled).toBe(false);
  await setSharing(true);
  await pause(delay * 2);
  expect(service.sharing().enabled).toBe(true);
  await command({ action: "update-efficiency-mode", enabled: true });
  await service.close();

  // The stored default still controls startup, and the countdown starts from boot.
  service = await startService({ projectPath: root, lanAutoOffDelayMs: delay });
  expect(service.sharing().enabled).toBe(true);
  await eventually(() => !service.sharing().enabled);
  await command({ action: "update-lan-sharing-default", enabled: false });
  await service.close();
  service = await startService({ projectPath: root, lanAutoOffDelayMs: delay });
  expect(service.sharing()).toMatchObject({ enabled: false, defaultEnabled: false });
  await setSharing(true);
  await eventually(() => !service.sharing().enabled);
});
