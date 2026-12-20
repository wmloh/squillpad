import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { openProject } from "@squillpad/storage";
import {
  launcherDirectory,
  repositoryRoot,
  runtimePaths,
} from "../../../scripts/launcher-paths.mjs";

const run = promisify(execFile);
const directory = await mkdtemp(join(tmpdir(), "SquillPad smoke café & "));
const id = `smoke-${randomUUID()}`;
const firstPath = join(directory, "notes");
const movedPath = join(directory, "moved notes");
const env = { ...process.env, SQUILLPAD_OPEN_BROWSER: "0", SQUILLPAD_PORT: "0" };
const output = { cwd: repositoryRoot, env, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 };
const create = (path, args) =>
  run(
    process.execPath,
    ["scripts/create-new-project.mjs", "--name", id, "--directory", path, "--port", "0", ...args],
    output,
  );

async function start(path, direct = false) {
  const command = direct
    ? process.execPath
    : process.platform === "win32"
      ? process.env.ComSpec || "cmd.exe"
      : join(launcherDirectory, `${id}.sh`);
  const args = direct
    ? [runtimePaths().serverEntry]
    : process.platform === "win32"
      ? ["/d", "/c", `${id}.cmd`]
      : [];
  const child = spawn(command, args, {
    cwd: launcherDirectory,
    env: { ...env, SQUILLPAD_PROJECT: path },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "close");
  const lines = createInterface({ input: child.stdout });
  const announce = new Promise((resolve) => {
    lines.on("line", (line) => {
      const match = /^SquillPad host: (http:\/\/\S+)$/.exec(line);
      if (match) resolve(new URL(match[1]));
    });
  });
  let timer;
  try {
    const url = await Promise.race([
      announce,
      exited.then(() => {
        throw new Error("Host exited before startup");
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Host startup timed out")), 30_000);
      }),
    ]);
    const token = new URLSearchParams(url.hash.slice(1)).get("access_token");
    assert.ok(token);
    const request = async (route, options = {}) => {
      const response = await fetch(new URL(route, url), {
        ...options,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`${route}: ${response.status} ${await response.text()}`);
      return response.json();
    };
    return { child, exited, request };
  } catch (error) {
    child.kill();
    await exited;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function stop(host) {
  try {
    await host.request("/api/host/stop", { method: "POST" });
  } finally {
    const timer = setTimeout(() => host.child.kill(), 15_000);
    try {
      assert.deepEqual(await host.exited, [0, null]);
    } finally {
      clearTimeout(timer);
    }
  }
}

try {
  await create(firstPath, ["--no-passwords", "--no-lan-hosting"]);
  const first = await start(firstPath);
  let pageRoute;
  const object = randomUUID();
  const source = `markdown/${object}.md`;
  const markdown = { [object]: "Saved on the host — café\n" };
  const canvas = [
    { id: object, kind: "markdown", source, position: [1, 2], z: 1, width: 400, height: 200 },
  ];
  try {
    const hierarchy = await first.request("/api/hierarchy");
    const section = hierarchy.sections[0];
    pageRoute = `/api/pages/${section.manifest.id}/${section.pages[0].id}`;
    await first.request(pageRoute, {
      method: "PUT",
      body: JSON.stringify({ canvas, markdown }),
    });
  } finally {
    await stop(first);
  }
  const interrupted = await start(firstPath, true);
  const updatedMarkdown = { [object]: "Saved before forced interruption — 日本語\n" };
  try {
    assert.deepEqual((await interrupted.request(pageRoute)).markdown, markdown);
    await interrupted.request(pageRoute, {
      method: "PUT",
      body: JSON.stringify({ canvas, markdown: updatedMarkdown }),
    });
  } finally {
    interrupted.child.kill("SIGKILL");
    await interrupted.exited;
  }
  const recovered = await start(firstPath);
  try {
    assert.deepEqual((await recovered.request(pageRoute)).markdown, updatedMarkdown);
  } finally {
    await stop(recovered);
  }
  await rename(firstPath, movedPath);
  await create(movedPath, ["--launcher-only", "--replace-launcher"]);
  const relocated = await start(movedPath);
  try {
    assert.deepEqual((await relocated.request(pageRoute)).markdown, updatedMarkdown);
  } finally {
    await stop(relocated);
  }
  const session = await openProject(movedPath);
  await session.close();
  console.log(
    "Launcher creation, save, interruption, reopening, relocation and shutdown passed on",
    process.platform,
    process.version,
  );
} finally {
  for (const extension of ["sh", "cmd", "launcher.json"]) {
    await rm(join(launcherDirectory, `${id}.${extension}`), { force: true });
  }
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
