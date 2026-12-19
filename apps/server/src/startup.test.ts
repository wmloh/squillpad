import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { afterEach, expect, it } from "vitest";
import { openProject } from "@squillpad/storage";

import { disposableProject, releaseTestResources } from "./test-support/host-fixtures.js";

const children: ReturnType<typeof spawn>[] = [];
afterEach(async () => {
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = once(child, "exit");
    if (child.connected) child.send({ type: "stop-host" });
    else child.kill("SIGTERM");
    await exited;
  }
  children.length = 0;
  await releaseTestResources();
});

/** Creates a starter project on disk and releases its lock for a spawned host. */
async function closedProjectRoot(): Promise<string> {
  const project = await disposableProject();
  await project.session.close();
  return project.root;
}

async function start(
  args: string[],
  projectPath?: string,
): Promise<{
  readonly child: ReturnType<typeof spawn>;
  readonly url: URL;
  readonly output: string;
}> {
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts", ...args], {
    env: {
      ...process.env,
      SQUILLPAD_PROJECT: projectPath,
      SQUILLPAD_PORT: "0",
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  children.push(child);
  return await new Promise<{
    readonly child: ReturnType<typeof spawn>;
    readonly url: URL;
    readonly output: string;
  }>((resolve, reject) => {
    let output = "";
    child.on("error", reject);
    child.once("exit", () => reject(new Error("Host exited before startup")));
    child.stdout!.on("data", (chunk) => {
      output += String(chunk);
      const match = /SquillPad host: (http:\/\/[^\s]+)/.exec(output);
      if (match?.[1]) resolve({ child, url: new URL(match[1]), output });
    });
  });
}

it("starts on localhost by default and reports the OS-assigned port", async () => {
  const { url, output } = await start([]);
  expect(url.hostname).toBe("127.0.0.1");
  expect(Number(url.port)).toBeGreaterThan(0);
  expect(url.hash).toBe("");
  expect(output).not.toContain("LAN sharing:");
  expect(await (await fetch(new URL("/api/sharing", url))).json()).toEqual({
    available: false,
    enabled: false,
    connections: [],
  });
});

it("project startup enables LAN sharing and issues fresh authorized URLs", async () => {
  const first = await start([], await closedProjectRoot());
  const second = await start([], await closedProjectRoot());
  const token = new URLSearchParams(first.url.hash.slice(1)).get("access_token")!;
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(first.url.hash).not.toBe(second.url.hash);
  expect((await fetch(new URL("/api/sharing", first.url))).status).toBe(401);
  const response = await fetch(new URL("/api/sharing", first.url), {
    headers: { authorization: `Bearer ${token}` },
  });
  const sharing = (await response.json()) as {
    enabled: boolean;
    connections: { url: string; qr: string }[];
  };
  expect(sharing.enabled).toBe(true);
  for (const connection of sharing.connections) {
    const url = new URL(connection.url);
    expect(url.port).toBe(first.url.port);
    expect(url.hash).toMatch(/^#access_token=[A-Za-z0-9_-]{43}$/);
    expect(url.hash).not.toBe(first.url.hash);
    expect(connection.qr).toMatch(/^data:image\/png;base64,/);
    expect(first.output).toContain(connection.url);
    const externalSharingResponse = await fetch(new URL("/api/sharing", url), {
      headers: { authorization: `Bearer ${token}`, origin: url.origin },
    });
    expect(externalSharingResponse.status).toBeGreaterThanOrEqual(400);
  }
});

it("exits and releases the project lock when hosting is stopped through the API", async () => {
  const projectPath = await closedProjectRoot();

  const running = await start([], projectPath);
  const token = new URLSearchParams(running.url.hash.slice(1)).get("access_token");
  if (token === null) throw new Error("Expected the project host URL to include an access token");
  const exited = once(running.child, "exit");
  const response = await fetch(new URL("/api/host/stop", running.url), {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });

  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ stopping: true });
  await expect(
    Promise.race([
      exited,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Host did not exit after hosting stopped")), 3_000),
      ),
    ]),
  ).resolves.toEqual([0, null]);

  const reopened = await openProject(projectPath);
  await reopened.close();
});

it("releases the project lock after a cooperative launcher shutdown", async () => {
  const projectPath = await closedProjectRoot();
  const running = await start([], projectPath);
  const exited = once(running.child, "exit");
  running.child.send({ type: "stop-host" });
  await expect(exited).resolves.toEqual([0, null]);
  const reopened = await openProject(projectPath);
  await reopened.close();
});

it("reports an occupied port to a noninteractive launcher and releases the project lock", async () => {
  const projectPath = await closedProjectRoot();
  const occupied = createServer();
  occupied.listen(0, "127.0.0.1");
  await once(occupied, "listening");
  try {
    const address = occupied.address();
    if (address === null || typeof address === "string")
      throw new Error("Expected an occupied port");
    const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
      env: { ...process.env, SQUILLPAD_PROJECT: projectPath, SQUILLPAD_PORT: String(address.port) },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    children.push(child);
    let diagnostics = "";
    child.stderr!.on("data", (chunk) => {
      diagnostics += String(chunk);
    });
    await expect(once(child, "close")).resolves.toEqual([1, null]);
    expect(diagnostics).toContain(`Port ${address.port} is unavailable`);
    expect(diagnostics).toMatch(/Run again with SQUILLPAD_PORT=\d+/);
    const reopened = await openProject(projectPath);
    await reopened.close();
  } finally {
    await new Promise<void>((resolve) => occupied.close(() => resolve()));
  }
});
