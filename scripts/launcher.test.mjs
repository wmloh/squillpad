import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import test from "node:test";

import {
  assertExistingProject,
  assertNodeVersion,
  inspectProjectDirectory,
  isNativeAbsolutePath,
  parsePort,
  repositoryRoot,
  resolveProjectPath,
  runtimePaths,
} from "./launcher-paths.mjs";
import {
  buildRuntime,
  checkToolchain,
  createLineFramer,
  pnpmCommand,
  startCompiledHost,
  startProjectLauncher,
} from "./launcher-process.mjs";
import { browserCommand, openBrowser } from "./open-browser.mjs";

const url = "http://127.0.0.1:4173/#access_token=abc%24&x='quoted';$(literal)";
const sink = () => ({
  text: "",
  write(chunk) {
    this.text += chunk;
  },
});

async function fixture(context) {
  const root = await mkdtemp(join(tmpdir(), "SquillPad café & (literal) "));
  context.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("resolves native and foreign paths without shell expansion", () => {
  const posix = { platform: "linux", cwd: "/work/café & notes", home: "/home/notes" };
  assert.equal(resolveProjectPath("../A $(literal)", posix), "/work/A $(literal)");
  assert.equal(resolveProjectPath("~/notes", posix), "/home/notes/notes");
  assert.equal(resolveProjectPath("~", posix), "/home/notes");
  assert.throws(() => resolveProjectPath("C:\\Notes", posix), /absolute location/);
  assert.throws(() => resolveProjectPath("~other", posix), /Only ~/);

  const win = { platform: "win32", cwd: "C:\\work\\repo", home: "D:\\Users\\café" };
  assert.equal(resolveProjectPath("..\\A & %literal%", win), "C:\\work\\A & %literal%");
  assert.equal(resolveProjectPath("~/notes", win), "D:\\Users\\café\\notes");
  assert.equal(resolveProjectPath("~\\notes", win), "D:\\Users\\café\\notes");
  assert.equal(resolveProjectPath("D:/a/../notes/", win), "D:\\notes");
  assert.equal(resolveProjectPath("\\\\server\\share\\notes", win), "\\\\server\\share\\notes");
  for (const path of [
    "C:\\aux.work",
    "C:\\x:stream",
    "C:\\dir.\\notes",
    "D:/notes ",
    "LPT².txt",
    "dir\\PRN",
  ]) {
    assert.equal(isNativeAbsolutePath(path, "win32"), false);
    assert.throws(() => resolveProjectPath(path, win), /Windows device/);
  }
  for (const path of ["C:notes", "\\notes", "/notes", "\\\\server", "\\\\?\\C:\\notes"]) {
    assert.equal(isNativeAbsolutePath(path, "win32"), false);
    assert.throws(() => resolveProjectPath(path, win), /absolute location/);
  }
  assert.equal(repositoryRoot, join(import.meta.dirname, ".."));
});

test("validates existing project directories and rejects links including trailing separators", async (context) => {
  const root = await fixture(context);
  const project = join(root, "notes & café");
  await mkdir(project);
  assert.match(await inspectProjectDirectory(project), /notebook.json/);
  await writeFile(join(project, "notebook.json"), "{}");
  assert.equal(await inspectProjectDirectory(project), null);
  const alias = join(root, "alias");
  await symlink(project, alias, process.platform === "win32" ? "junction" : "dir");
  assert.match(await inspectProjectDirectory(alias + sep), /not a real directory/);
  await assert.rejects(assertExistingProject(join(root, "missing")), /--launcher-only/);
  await assert.rejects(
    assertExistingProject(join(project, "notebook.json")),
    /not a real directory/,
  );
});

test("validates toolchain and port boundaries", () => {
  for (const value of [0, "00000", 65535, "65535"]) assert.equal(parsePort(value), Number(value));
  for (const value of [null, "", " 1", "1e3", "0x1", -1, 65536, 1.5, "123456"])
    assert.throws(() => parsePort(value), /Port/);
  assert.doesNotThrow(() => assertNodeVersion("v22.12.0"));
  assert.throws(() => assertNodeVersion("22.11.0"), /22.12/);
  assert.throws(() => assertNodeVersion("garbage"), /22.12/);

  assert.deepEqual(pnpmCommand("build", { platform: "win32", env: {} }), {
    command: "cmd.exe",
    args: ["/d", "/s", "/c", "pnpm", "build"],
    windowsVerbatimArguments: true,
  });
  assert.deepEqual(pnpmCommand("build", { platform: "linux", env: {} }), {
    command: "pnpm",
    args: ["build"],
  });
  const entry = "C:\\A & B\\pnpm.cjs";
  assert.deepEqual(pnpmCommand("--version", { platform: "win32", env: { npm_execpath: entry } }), {
    command: process.execPath,
    args: [entry, "--version"],
  });
  assert.throws(() => pnpmCommand("build & other"), /Unsupported/);
});

test("build uses repository cwd, checks the version and artifacts, and reports failures", async (context) => {
  const root = await fixture(context);
  const entry = join(root, "pnpm.cjs");
  const { serverEntry, webRoot } = runtimePaths(root);
  await mkdir(join(root, "apps/server/node_modules/@squillpad/storage"), { recursive: true });
  await mkdir(join(root, "apps/server/dist"), { recursive: true });
  await mkdir(webRoot, { recursive: true });
  await writeFile(
    entry,
    `
const fs = require("node:fs");
const path = require("node:path");
if (process.argv[2] === "--version") console.log(process.env.FIXTURE_VERSION || "11.25.0");
else {
  fs.writeFileSync("build-call.json", JSON.stringify([process.cwd(), ...process.argv.slice(2)]));
  if (process.env.FIXTURE_FAIL) process.exit(7);
  if (!process.env.FIXTURE_NO_ARTIFACTS) {
    fs.writeFileSync(path.join("apps/server/dist/main.js"), "");
    fs.writeFileSync(path.join("apps/web/dist/index.html"), "");
  }
}`,
  );
  const options = { cwd: root, env: { ...process.env, npm_execpath: entry }, inherit: false };
  await assert.rejects(
    checkToolchain({ ...options, env: { ...options.env, FIXTURE_VERSION: "10.9.0" } }),
    /pnpm 11/,
  );
  await assert.rejects(
    buildRuntime({ ...options, env: { ...options.env, FIXTURE_FAIL: "1" } }),
    /build failed \(7\)/,
  );
  await assert.rejects(
    buildRuntime({ ...options, env: { ...options.env, FIXTURE_NO_ARTIFACTS: "1" } }),
    /runtime artifacts are missing/,
  );
  assert.equal((await buildRuntime(options)).code, 0);
  const [buildCwd, ...buildArgs] = JSON.parse(
    await readFile(join(root, "build-call.json"), "utf8"),
  );
  assert.deepEqual([await realpath(buildCwd), ...buildArgs], [await realpath(root), "build"]);
  assert.equal(await readFile(serverEntry, "utf8"), "");
});

test("compiled host receives its arguments and environment without shell evaluation", async (context) => {
  const root = await fixture(context);
  const project = join(root, "notes & %café%");
  const { serverEntry, webRoot } = runtimePaths(root);
  await mkdir(project);
  await writeFile(join(project, "notebook.json"), "{}");
  await mkdir(join(root, "apps/server/node_modules/@squillpad/storage"), { recursive: true });
  await mkdir(join(root, "apps/server/dist"), { recursive: true });
  await mkdir(webRoot, { recursive: true });
  await writeFile(join(webRoot, "index.html"), "");
  await writeFile(
    serverEntry,
    `
console.log(JSON.stringify({
  cwd: process.cwd(), args: process.argv.slice(2),
  path: process.env.SQUILLPAD_PROJECT, port: process.env.SQUILLPAD_PORT,
  browser: process.env.SQUILLPAD_OPEN_BROWSER,
}));
console.log("SquillPad host: " + ${JSON.stringify(url)});
process.exitCode = 5;`,
  );
  const stdout = sink();
  const launch = await startCompiledHost({
    projectDirectory: project,
    cwd: root,
    env: { ...process.env, SQUILLPAD_PORT: "0", SQUILLPAD_OPEN_BROWSER: "0" },
    args: ["a & b", "%variable%", "$(command)"],
    stdout,
    stderr: sink(),
    interactive: false,
  });
  assert.equal(await launch.hostUrlReady, url);
  assert.equal((await launch.command).code, 5);
  const result = JSON.parse(stdout.text.split("\n")[0]);
  result.cwd = await realpath(result.cwd);
  assert.deepEqual(result, {
    cwd: await realpath(root),
    args: ["a & b", "%variable%", "$(command)"],
    path: project,
    port: "0",
    browser: "0",
  });
});

test("cooperative host shutdown waits for the child to finish", async (context) => {
  const root = await fixture(context);
  const { serverEntry, webRoot } = runtimePaths(root);
  const project = join(root, "notes");
  await mkdir(project);
  await writeFile(join(project, "notebook.json"), "{}");
  await mkdir(join(root, "apps/server/node_modules/@squillpad/storage"), { recursive: true });
  await mkdir(join(root, "apps/server/dist"), { recursive: true });
  await mkdir(webRoot, { recursive: true });
  await writeFile(join(webRoot, "index.html"), "");
  await writeFile(
    serverEntry,
    `
const timer = setInterval(() => {}, 1000);
process.on("message", message => {
  if (message.type !== "stop-host") return;
  setTimeout(() => {
    require("node:fs").writeFileSync("closed.txt", "flushed");
    clearInterval(timer);
    process.disconnect();
  }, 25);
});
console.log("SquillPad host: http://127.0.0.1:4173/#access_token=fixture");`,
  );
  const controller = new AbortController();
  context.after(() => controller.abort());
  const launch = await startCompiledHost({
    projectDirectory: project,
    cwd: root,
    openBrowserWindow: false,
    stopSignal: controller.signal,
    stdout: sink(),
    stderr: sink(),
  });
  await launch.hostUrlReady;
  controller.abort();
  assert.equal((await launch.command).code, 0);
  assert.equal(await readFile(join(root, "closed.txt"), "utf8"), "flushed");
});

test("host runner inherits stdin only for interactive launches", async () => {
  for (const interactive of [true, false]) {
    const parent = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
import { startProjectLauncher } from ${JSON.stringify(new URL("launcher-process.mjs", import.meta.url).href)};
const launch = startProjectLauncher(process.execPath, ["-e",
  'let text = ""; process.stdin.on("data", chunk => text += chunk); process.stdin.on("end", () => { console.log(text || "EOF"); console.log("SquillPad host: http://localhost:4173/"); });'
], { interactive: ${interactive} });
await launch.hostUrlReady;
process.exitCode = (await launch.command).code;
`,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const chunks = [];
    parent.stdout.on("data", (chunk) => chunks.push(chunk));
    parent.stdin.end("port response");
    const [code] = await once(parent, "close");
    assert.equal(code, 0);
    assert.match(Buffer.concat(chunks).toString(), interactive ? /^port response/ : /^EOF/);
  }
});

test("framing limits complete and fragmented lines equally", () => {
  const lines = [];
  const framer = createLineFramer((line, truncated) => lines.push([line, truncated]), 4);
  framer.push("123456\n1234\r");
  framer.push("\n12345");
  framer.push("678\nend");
  framer.end();
  assert.deepEqual(lines, [
    ["1234", true],
    ["1234", false],
    ["1234", true],
    ["end", false],
  ]);
});

test("host startup failures retain redacted diagnostics and report spawn errors", async (context) => {
  const launch = startProjectLauncher(
    process.execPath,
    [
      "-e",
      `
console.error("token=" + "secret".repeat(5000));
process.exitCode = 8;`,
    ],
    { stdout: sink(), stderr: sink() },
  );
  await assert.rejects(launch.hostUrlReady, (error) => {
    assert.match(error.message, /token=\[redacted\]/);
    assert.doesNotMatch(error.message, /secret/);
    return true;
  });
  assert.equal((await launch.command).code, 8);
  const missing = startProjectLauncher(join(await fixture(context), "missing-command"), [], {
    stdout: sink(),
    stderr: sink(),
  });
  await Promise.all([
    assert.rejects(missing.hostUrlReady, /ENOENT/),
    assert.rejects(missing.command, /ENOENT/),
  ]);
});

test("browser commands preserve the entire authorized URL on all platforms", () => {
  assert.deepEqual(browserCommand(url, { platform: "darwin" }), { command: "open", args: [url] });
  assert.deepEqual(browserCommand(url, { platform: "linux", env: {}, osRelease: "linux" }), {
    command: "xdg-open",
    args: [url],
  });
  for (const platformOptions of [
    { platform: "win32" },
    { platform: "linux", env: { WSL_INTEROP: "1" } },
    { platform: "linux", env: {}, osRelease: "microsoft-standard-WSL2" },
  ]) {
    const { command, args, env } = browserCommand(url, platformOptions);
    assert.equal(command, "powershell.exe");
    assert.deepEqual(args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
    assert.match(args[3], /Start-Process -FilePath \$env:SQUILLPAD_BROWSER_URL$/);
    assert.ok(!args.join(" ").includes("127.0.0.1"));
    assert.equal(env.SQUILLPAD_BROWSER_URL, url);
    if (platformOptions.platform === "linux") assert.equal(env.WSLENV, "SQUILLPAD_BROWSER_URL");
  }
  assert.equal(
    browserCommand(url, { platform: "linux", env: { WSL_INTEROP: "1", WSLENV: "A/p" } }).env
      .WSLENV,
    "A/p:SQUILLPAD_BROWSER_URL",
  );
});

test("the Windows browser opener is not detached", async () => {
  for (const [platform, detached] of [
    ["win32", false],
    ["darwin", true],
  ]) {
    let spawned;
    await openBrowser(url, {
      platform,
      spawn: (_command, _args, options) => {
        spawned = options;
        return spawn(process.execPath, ["-e", ""]);
      },
    });
    assert.equal(spawned.detached, detached);
  }
});

test("browser launch fallback handles spawn and exit failures without losing the fragment", async (context) => {
  const root = await fixture(context);
  const stderr = sink();
  const options = { platform: "darwin", stderr };
  assert.equal(
    await openBrowser(url, { ...options, spawn: () => spawn(process.execPath, ["-e", ""]) }),
    true,
  );
  assert.equal(stderr.text, "");
  assert.equal(
    await openBrowser(url, {
      ...options,
      spawn: () => spawn(process.execPath, ["-e", "process.exitCode = 2"]),
    }),
    false,
  );
  assert.equal(
    await openBrowser(url, { ...options, spawn: () => spawn(join(root, "missing-opener")) }),
    false,
  );
  assert.equal(await openBrowser(url, { ...options, platform: "unsupported" }), false);
  assert.equal(stderr.text.split(url).length - 1, 3);
});
