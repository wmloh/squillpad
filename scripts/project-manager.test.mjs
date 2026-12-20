import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { promisify } from "node:util";
import { launcherId } from "./launcher-metadata.mjs";
import { launcherWrappers, publishLauncher } from "./launcher-publication.mjs";
import { selectProjectDirectory } from "./project-directory-picker.mjs";

import {
  chooseLaunchPort,
  createLineFramer,
  startProjectLauncher,
  validateLauncherMetadata,
} from "./project-manager.mjs";

const runFile = promisify(execFile);

test("folder selection returns native absolute paths and preserves cancellation", async () => {
  for (const [platform, osRelease, selected, expected, command] of [
    [
      "win32",
      "",
      "C:\\Users\\Test\\Café & notes",
      "C:\\Users\\Test\\Café & notes",
      "powershell.exe",
    ],
    [
      "linux",
      "Microsoft WSL",
      "\\\\wsl.localhost\\Ubuntu\\home\\test\\notes",
      "/home/test/notes",
      "powershell.exe",
    ],
    ["linux", "Linux", "/home/test/notes\n", "/home/test/notes", "zenity"],
    ["darwin", "Darwin", "/Users/test/notes/\n", "/Users/test/notes", "osascript"],
  ]) {
    const directory = await selectProjectDirectory({
      platform,
      osRelease,
      distroName: "Ubuntu",
      execute: async (actualCommand) => {
        assert.equal(actualCommand, command);
        return { stdout: selected };
      },
    });
    assert.equal(directory, expected);
  }
  assert.equal(
    await selectProjectDirectory({ platform: "win32", execute: async () => ({ stdout: "" }) }),
    null,
  );
});

async function creationFixture(context) {
  const root = await mkdtemp(join(tmpdir(), "SquillPad creation café & (fixture) "));
  context.after(() => rm(root, { recursive: true, force: true }));
  const scripts = join(root, "scripts");
  const storage = join(root, "apps/server/node_modules/@squillpad/storage");
  const coreModel = join(root, "apps/server/node_modules/@squillpad/core-model");
  const pnpm = join(root, "pnpm.cjs");
  for (const directory of [
    scripts,
    storage,
    coreModel,
    join(root, "apps/server/scripts"),
    join(root, "node_modules"),
    join(root, "apps/server/dist"),
    join(root, "apps/web/dist"),
  ]) {
    await mkdir(directory, { recursive: true });
  }
  for (const filename of [
    "create-new-project.mjs",
    "launcher-metadata.mjs",
    "launcher-publication.mjs",
    "launch-project.mjs",
    "start-host.mjs",
    "project-manager.mjs",
    "project-directory-picker.mjs",
    "network-hosts.mjs",
    "launcher-paths.mjs",
    "launcher-process.mjs",
    "open-browser.mjs",
  ]) {
    await copyFile(new URL(filename, import.meta.url), join(scripts, filename));
  }

  // Stand in for pnpm and the compiled packages without relying on a shell.
  await copyFile(
    new URL("../apps/server/scripts/prepare-project.mjs", import.meta.url),
    join(root, "apps/server/scripts/prepare-project.mjs"),
  );
  await writeFile(
    pnpm,
    `if (process.argv[2] === "--version") console.log("11.25.0");
else if (process.argv[2] !== "build" || process.env.FAIL_BUILD) process.exit(1);`,
  );
  await writeFile(
    join(root, "apps/server/dist/main.js"),
    `console.log(JSON.stringify({
  projectDirectory: process.env.SQUILLPAD_PROJECT,
  port: process.env.SQUILLPAD_PORT,
  args: process.argv.slice(2),
})); console.log("SquillPad host: http://127.0.0.1:4173/#access_token=fixture");`,
  );
  await writeFile(join(root, "apps/web/dist/index.html"), "");
  for (const directory of [storage, coreModel]) {
    await writeFile(join(directory, "package.json"), '{"type":"module","exports":"./index.js"}');
  }
  await writeFile(
    join(coreModel, "index.js"),
    `
export const readPasswordsRequired = (metadata) => metadata.passwordsRequired !== false;
export const readLanHostingEnabled = (metadata) => metadata.lanHostingEnabled !== false;
`,
  );
  await writeFile(
    join(storage, "index.js"),
    `
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
export async function openProject(root) {
  return {
    loadNotebook: async () => JSON.parse(await readFile(join(root, "notebook.json"), "utf8")),
    close: async () => { if (process.env.INTERRUPT_CREATION) process.exit(47); },
  };
}
export async function createProject(root, { title, ...metadata }) {
  await mkdir(root);
  await writeFile(join(root, "notebook.json"), JSON.stringify({ title, settings: { metadata } }));
  await writeFile(join(root, "content.md"), "# Existing notebook contents\\n");
  if (process.env.COLLIDE_ON_CREATE) await mkdir(join(process.cwd(), "launchers", "collision.cmd"));
  return openProject(root);
}
`,
  );
  return {
    root,
    script: join(scripts, "create-new-project.mjs"),
    manager: join(scripts, "project-manager.mjs"),
    env: {
      ...process.env,
      npm_execpath: pnpm,
      SQUILLPAD_OPEN_BROWSER: "0",
      SQUILLPAD_MANAGER_NO_BROWSER: "1",
    },
  };
}

async function assertCreation(root, name, passwordsRequired, lanHostingEnabled) {
  const notebook = JSON.parse(await readFile(join(root, name, "notebook.json"), "utf8"));
  assert.deepEqual(notebook.settings.metadata, { passwordsRequired, lanHostingEnabled });
  const metadata = JSON.parse(
    await readFile(join(root, "launchers", `${name}.launcher.json`), "utf8"),
  );
  assert.deepEqual(metadata, {
    schemaVersion: 2,
    id: name,
    name,
    projectDirectory: join(root, name),
    defaultPort: 0,
  });
  const shell = await readFile(join(root, "launchers", `${name}.sh`), "utf8");
  const cmd = await readFile(join(root, "launchers", `${name}.cmd`), "utf8");
  assert.match(shell, /launch-project\.mjs/);
  assert.match(cmd, /launch-project\.mjs/);
  assert.ok(!shell.includes(root) && !cmd.includes(root));
}

test("creation script writes default and explicit access choices to the notebook and launcher", async (context) => {
  const { root, script, env } = await creationFixture(context);
  async function run(name, ...flags) {
    return runFile(
      process.execPath,
      [script, "--name", name, "--directory", join(root, name), "--port", "0", ...flags],
      { env },
    );
  }
  await run("default");
  await assertCreation(root, "default", false, true);
  await run("explicit", "--passwords", "--no-lan-hosting");
  await assertCreation(root, "explicit", true, false);

  const notebookPath = join(root, "explicit", "notebook.json");
  const notebookBefore = await readFile(notebookPath, "utf8");
  await run("explicit", "--launcher-only", "--replace-launcher");
  await assertCreation(root, "explicit", true, false);
  assert.equal(await readFile(notebookPath, "utf8"), notebookBefore);
  await assert.rejects(
    run("explicit", "--launcher-only", "--replace-launcher", "--lan-hosting"),
    /apply only when creating a project/,
  );
});

test("creation accepts prompted values and the default port from noninteractive input", async (context) => {
  const { root, script, env } = await creationFixture(context);
  const projectDirectory = join(root, "prompted notes");
  const child = spawn(process.execPath, [script], { env, stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  child.stdin.end(`Prompted\n${projectDirectory}\n\n`);
  const [code] = await once(child, "close");
  assert.equal(code, 0, output);
  assert.match(output, /Name of project:.*Directory to save to:.*Default host port/s);
  const metadata = JSON.parse(
    await readFile(join(root, "launchers/prompted.launcher.json"), "utf8"),
  );
  assert.equal(metadata.defaultPort, 4173);
  assert.equal(metadata.projectDirectory, projectDirectory);
  const notebook = JSON.parse(await readFile(join(projectDirectory, "notebook.json"), "utf8"));
  assert.deepEqual(notebook.settings.metadata, {
    passwordsRequired: false,
    lanHostingEnabled: true,
  });
});

test("portable metadata validates native Windows paths and reserves device names", () => {
  const metadata = {
    schemaVersion: 2,
    id: "portable",
    name: "Café & NOTES",
    projectDirectory: "D:\\Notes\\A & %literal%",
    defaultPort: 65535,
  };
  assert.deepEqual(validateLauncherMetadata(metadata, "portable", "win32"), metadata);
  for (const projectDirectory of ["D:notes", "/notes", "\\notes"]) {
    assert.throws(
      () => validateLauncherMetadata({ ...metadata, projectDirectory }, "portable", "win32"),
      /absolute/,
    );
  }
  assert.throws(
    () => validateLauncherMetadata({ ...metadata, id: "other" }, "portable", "win32"),
    /does not match/,
  );
  assert.throws(
    () => validateLauncherMetadata({ ...metadata, id: "nul" }, "nul", "win32"),
    /does not match/,
  );
  for (const name of ["CON", "Prn", "AUX", "NUL", "COM1", "LPT9"]) {
    assert.equal(launcherId(name), `project-${name.toLowerCase()}`);
  }
  assert.equal(launcherId("你好"), "project");
  assert.equal(launcherId("  A & Café  "), "a-caf");
  assert.equal(launcherId("A".repeat(80)).length, 64);
});

test("generated launchers retain literal project paths and launch the compiled runtime", async (context) => {
  const { root, script, env } = await creationFixture(context);
  const projectDirectory = join(root, "café & %literal% (notes)");
  const result = await runFile(
    process.execPath,
    [script, "--name=CON", "--directory", projectDirectory, "--port=00000"],
    { env },
  );
  assert.match(result.stdout, /project-con/);
  const metadata = JSON.parse(
    await readFile(join(root, "launchers/project-con.launcher.json"), "utf8"),
  );
  assert.deepEqual(metadata, {
    schemaVersion: 2,
    id: "project-con",
    name: "CON",
    projectDirectory,
    defaultPort: 0,
  });
  const launch = (args) =>
    runFile(process.execPath, [join(root, "scripts/launch-project.mjs"), "project-con", ...args], {
      env: { ...env, FAIL_BUILD: "1", SQUILLPAD_PORT: "49152" },
    });
  const direct = await launch(["--port=0", "--", "--example", "literal & value"]);
  assert.deepEqual(JSON.parse(direct.stdout.split("\n")[0]), {
    projectDirectory,
    port: "0",
    args: ["--example", "literal & value"],
  });
  assert.equal(JSON.parse((await launch([])).stdout.split("\n")[0]).port, "49152");
  const cwd = join(root, "launchers");
  const shell =
    process.platform === "win32"
      ? await runFile(
          process.env.ComSpec || "cmd.exe",
          ["/d", "/s", "/c", "project-con.cmd", "--port", "1234"],
          { cwd, env },
        )
      : await runFile(join(cwd, "project-con.sh"), ["--port", "1234"], { cwd, env });
  assert.deepEqual(JSON.parse(shell.stdout.split("\n")[0]), {
    projectDirectory,
    port: "1234",
    args: [],
  });
});

test("creation protects existing notebooks, case aliases and independent launcher files", async (context) => {
  const { root, script, env } = await creationFixture(context);
  const launchers = join(root, "launchers");
  const project = join(root, "notes");
  const create = (name, directory, ...flags) =>
    runFile(
      process.execPath,
      [script, "--name", name, "--directory", directory, "--port", "0", ...flags],
      { env },
    );
  await mkdir(launchers);
  await writeFile(join(launchers, "NOTES.CMD"), "custom launcher");
  await assert.rejects(create("notes", project), /launcher already exists/);
  await assert.rejects(
    create("notes", project, "--launcher-only", "--replace-launcher"),
    /conflicting name or is unsafe/,
  );
  assert.equal(await readFile(join(launchers, "NOTES.CMD"), "utf8"), "custom launcher");
  assert.ok(!(await readdir(root)).includes("notes"));
  await mkdir(project);
  await writeFile(join(project, "keep.txt"), "untouched");
  await assert.rejects(create("new-name", project), /EEXIST/);
  assert.equal(await readFile(join(project, "keep.txt"), "utf8"), "untouched");
  await assert.rejects(create("missing", project, "--launcher-only"), /notebook.json/);
  await assert.rejects(
    create("new-name", project, "--replace-launcher"),
    /requires --launcher-only/,
  );
  await assert.rejects(
    runFile(
      process.execPath,
      [script, "--name", "bad-build", "--directory", join(root, "bad-build"), "--port", "0"],
      { env: { ...env, FAIL_BUILD: "1" } },
    ),
    /pnpm build failed/,
  );
  assert.ok(!(await readdir(root)).includes("bad-build"));
});

test("legacy metadata and interrupted launcher publication can be explicitly regenerated", async (context) => {
  const { root, script, env } = await creationFixture(context);
  const previous = join(root, "old notebook");
  const project = join(root, "moved notebook");
  const launchers = join(root, "launchers");
  const create = (directory, ...flags) =>
    runFile(
      process.execPath,
      [script, "--name", "notes", "--directory", directory, "--port", "0", ...flags],
      { env },
    );
  await create(previous, "--passwords", "--no-lan-hosting");
  const metadataFile = join(launchers, "notes.launcher.json");
  const oldMetadata = JSON.stringify({
    schemaVersion: 1,
    launcher: "notes.sh",
    name: "notes",
    projectDirectory: previous,
    defaultPort: 4173,
  });
  await writeFile(metadataFile, oldMetadata);
  await writeFile(join(launchers, "notes.sh"), "# Custom legacy wrapper\n");
  await assert.rejects(create(previous, "--launcher-only"), /launcher already exists/);
  assert.equal(await readFile(metadataFile, "utf8"), oldMetadata);
  assert.equal(await readFile(join(launchers, "notes.sh"), "utf8"), "# Custom legacy wrapper\n");
  await rename(previous, project);
  const canonical = await Promise.all(
    ["notebook.json", "content.md"].map((file) => readFile(join(project, file))),
  );
  // Simulate a process interrupted after publishing a wrapper, before metadata commit.
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await once(child, "exit");
  const lock = join(launchers, ".notes.lock");
  await mkdir(lock);
  await writeFile(
    join(lock, "owner-1234.json"),
    JSON.stringify({ hostname: hostname(), pid: child.pid }),
  );
  await writeFile(join(launchers, "notes.sh"), launcherWrappers("notes")[0]);
  assert.equal(await readFile(metadataFile, "utf8"), oldMetadata);
  const result = await create(project, "--launcher-only", "--replace-launcher");
  assert.match(result.stdout, /Profile passwords: required; LAN hosting: loopback-only/);
  assert.deepEqual(JSON.parse(await readFile(metadataFile, "utf8")), {
    schemaVersion: 2,
    id: "notes",
    name: "notes",
    projectDirectory: project,
    defaultPort: 0,
  });
  assert.deepEqual(
    await Promise.all(["notebook.json", "content.md"].map((file) => readFile(join(project, file)))),
    canonical,
  );
  assert.ok(!(await readdir(launchers)).includes(".notes.lock"));
});

test("concurrent publication preserves a complete registration and respects a live lock", async (context) => {
  const { root } = await creationFixture(context);
  const directory = join(root, "launchers");
  const metadata = {
    schemaVersion: 2,
    id: "notes",
    name: "notes",
    projectDirectory: join(root, "notes"),
    defaultPort: 0,
  };
  await publishLauncher(metadata, { directory });
  const lock = join(directory, ".notes.lock");
  await mkdir(lock);
  await writeFile(
    join(lock, "owner-1234.json"),
    JSON.stringify({ hostname: hostname(), pid: process.pid }),
  );
  const metadataPath = join(directory, "notes.launcher.json");
  await assert.rejects(
    publishLauncher({ ...metadata, defaultPort: 4173 }, { directory, replace: true }),
    /already in progress/,
  );
  assert.deepEqual(JSON.parse(await readFile(metadataPath, "utf8")), metadata);
  // Remove the fixture's simulated lock before racing two actual publishers.
  await rm(lock, { recursive: true });
  const replacements = [4173, 4174].map((defaultPort) => ({ ...metadata, defaultPort }));
  const results = await Promise.allSettled(
    replacements.map((replacement) => publishLauncher(replacement, { directory, replace: true })),
  );
  const published = JSON.parse(await readFile(metadataPath, "utf8"));
  assert.ok(
    replacements.some(
      (replacement, index) =>
        results[index].status === "fulfilled" && replacement.defaultPort === published.defaultPort,
    ),
  );
  assert.deepEqual(
    await Promise.all(
      ["notes.sh", "notes.cmd"].map((name) => readFile(join(directory, name), "utf8")),
    ),
    launcherWrappers("notes"),
  );
  assert.deepEqual((await readdir(directory)).sort(), [
    "notes.cmd",
    "notes.launcher.json",
    "notes.sh",
  ]);
});

test("interrupted creation and publication errors preserve the notebook for registration", async (context) => {
  const { root, script, env } = await creationFixture(context);
  const projectDirectory = join(root, "notes");
  const args = [script, "--name", "notes", "--directory", projectDirectory, "--port", "0"];
  await assert.rejects(
    runFile(process.execPath, args, { env: { ...env, INTERRUPT_CREATION: "1" } }),
    { code: 47 },
  );
  const notebook = await readFile(join(projectDirectory, "notebook.json"));
  assert.ok(!(await readdir(join(root, "launchers"))).includes("notes.launcher.json"));
  await runFile(process.execPath, [...args, "--launcher-only"], { env });
  assert.deepEqual(await readFile(join(projectDirectory, "notebook.json")), notebook);

  const collision = join(root, "collision");
  const collisionArgs = [script, "--name", "collision", "--directory", collision, "--port", "0"];
  await assert.rejects(
    runFile(process.execPath, collisionArgs, {
      env: { ...env, COLLIDE_ON_CREATE: "1" },
      cwd: root,
    }),
    /notebook is preserved.*--launcher-only/s,
  );
  assert.equal(
    JSON.parse(await readFile(join(collision, "notebook.json"), "utf8")).title,
    "collision",
  );
  assert.ok(!(await readdir(join(root, "launchers"))).includes("collision.launcher.json"));
});

/** Starts the project manager from a fixture and returns its URL and session token. */
async function launchManager(context, manager, env) {
  const child = spawn(process.execPath, [manager], { env, stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(child, "exit");
  context.after(async () => {
    child.kill();
    await exited;
  });
  const lines = createInterface({ input: child.stdout });
  const [announcement] = await Promise.race([
    once(lines, "line"),
    exited.then(() => assert.fail("Project manager exited before announcing its URL.")),
  ]);
  const url = new URL(announcement.slice("SquillPad project manager: ".length));
  return { url, child, exited, token: new URLSearchParams(url.hash.slice(1)).get("token") };
}

test("project manager starts through a symlinked parent directory", async (context) => {
  const { root, env } = await creationFixture(context);
  const alias = join(root, "alias");
  await symlink(root, alias, process.platform === "win32" ? "junction" : "dir");
  const { url } = await launchManager(context, join(alias, "scripts", "project-manager.mjs"), env);
  assert.equal(url.hostname, "127.0.0.1");
});

test("project manager validates access choices and passes default and explicit flags", async (context) => {
  const { root, manager, env } = await creationFixture(context);
  const { url, token } = await launchManager(context, manager, env);
  const directoryFormat = await fetch(new URL("/api/project-directory", url), {
    headers: { "X-SquillPad-Manager-Token": token },
  });
  const homePrefix = process.platform === "win32" ? "~\\" : "~/";
  assert.deepEqual(await directoryFormat.json(), {
    homePrefix,
    example: `${homePrefix}squillpad-notes`,
  });
  assert.equal(
    (await fetch(new URL("/api/project-directory", url), { method: "POST" })).status,
    403,
  );
  {
    const create = (name, choices = {}) =>
      fetch(new URL("/api/create", url), {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SquillPad-Manager-Token": token },
        body: JSON.stringify({ name, directory: join(root, name), port: 0, ...choices }),
      });

    for (const choices of [{ passwordsRequired: "false" }, { lanHostingEnabled: null }]) {
      const response = await create("invalid", choices);
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /must be a boolean/);
    }
    const defaultResponse = await create("default");
    assert.equal(defaultResponse.status, 201);
    assert.equal((await defaultResponse.json()).project.name, "default");
    await assertCreation(root, "default", false, true);
    const explicitResponse = await create("explicit", {
      passwordsRequired: true,
      lanHostingEnabled: false,
    });
    assert.equal(explicitResponse.status, 201);
    assert.equal((await explicitResponse.json()).project.name, "explicit");
    await assertCreation(root, "explicit", true, false);
    const listed = await fetch(new URL("/api/projects", url), {
      headers: { "X-SquillPad-Manager-Token": token },
    });
    assert.equal(listed.status, 200);
    assert.deepEqual(
      (await listed.json()).projects.map(({ name, projectDirectory, defaultPort, available }) => ({
        name,
        projectDirectory,
        defaultPort,
        available,
      })),
      [
        {
          name: "default",
          projectDirectory: join(root, "default"),
          defaultPort: 0,
          available: true,
        },
        {
          name: "explicit",
          projectDirectory: join(root, "explicit"),
          defaultPort: 0,
          available: true,
        },
      ],
    );
  }
});

test("chooser discovers metadata records once and flags broken or unsafe registrations", async (context) => {
  const { root, script, manager, env } = await creationFixture(context);
  const directory = join(root, "notes");
  await runFile(
    process.execPath,
    [script, "--name", "notes", "--directory", directory, "--port", "0"],
    { env },
  );
  const launchers = join(root, "launchers");
  const record = (id, extra = {}) =>
    JSON.stringify({
      schemaVersion: 2,
      id,
      name: id,
      projectDirectory: directory,
      defaultPort: 0,
      ...extra,
    });
  await writeFile(join(launchers, "metadata-only.launcher.json"), record("metadata-only"));
  await writeFile(join(launchers, "orphan.cmd"), "orphan wrapper");
  await writeFile(join(launchers, "wrong-id.launcher.json"), record("other"));
  await writeFile(
    join(launchers, "moved.launcher.json"),
    record("moved", { projectDirectory: join(root, "missing") }),
  );
  await writeFile(join(launchers, "malformed.launcher.json"), "{");
  await writeFile(join(launchers, "alias.launcher.json"), record("alias"));
  await writeFile(join(launchers, "ALIAS.CMD"), "conflicting wrapper");
  await symlink(
    directory,
    join(launchers, "unsafe.launcher.json"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await writeFile(
    join(launchers, "legacy.launcher.json"),
    JSON.stringify({
      schemaVersion: 1,
      launcher: "legacy.sh",
      name: "legacy",
      projectDirectory: directory,
      defaultPort: 0,
    }),
  );
  await writeFile(join(launchers, "legacy.sh"), "#!/bin/sh\n");
  if (process.platform !== "win32") await chmod(join(launchers, "legacy.sh"), 0o755);
  const { url, token } = await launchManager(context, manager, env);
  const response = await fetch(new URL("/api/projects", url), {
    headers: { "X-SquillPad-Manager-Token": token },
  });
  const { projects } = await response.json();
  assert.deepEqual(
    projects
      .filter((project) => project.available)
      .map(({ id }) => id)
      .sort(),
    ["legacy", "metadata-only", "notes"],
  );
  assert.equal(projects.length, 9);
  for (const id of ["alias", "malformed", "moved", "orphan", "unsafe", "wrong-id"]) {
    assert.ok(projects.find((project) => project.id === id).problem, id);
  }
});

test("chooser retries a failed launch, hands off the authorized URL and waits for host shutdown", async (context) => {
  const { root, script, manager, env } = await creationFixture(context);
  const occupied = createServer();
  occupied.listen(0, "127.0.0.1");
  await once(occupied, "listening");
  context.after(() => occupied.close());
  const port = occupied.address().port;
  const directory = join(root, "notes");
  await runFile(
    process.execPath,
    [script, "--name", "notes", "--directory", directory, "--port", String(port)],
    { env },
  );
  const serverEntry = join(root, "apps/server/dist/main.js");
  await writeFile(
    serverEntry,
    'console.error("startup failed access_token=secret"); process.exitCode = 3;',
  );
  const { url, token, exited } = await launchManager(context, manager, env);
  const open = (authorized = true) =>
    fetch(new URL("/api/open", url), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(authorized ? { "X-SquillPad-Manager-Token": token } : {}),
      },
      body: JSON.stringify({ id: "notes" }),
    });
  assert.equal((await open(false)).status, 403);
  const failed = await open();
  assert.equal(failed.status, 400);
  const failure = (await failed.json()).error;
  assert.match(failure, /startup failed access_token=\[redacted\]/);
  assert.doesNotMatch(failure, /secret/);
  // No wrapper is needed for portable metadata, and the chooser never opens another browser.
  await writeFile(join(root, "launchers/notes.sh"), "invalid shell launcher");
  await writeFile(
    serverEntry,
    `
const { createServer } = require("node:http");
const server = createServer((request, response) => {
  response.end(process.env.SQUILLPAD_OPEN_BROWSER);
  if (request.url === "/stop") server.close();
});
server.listen(Number(process.env.SQUILLPAD_PORT), "127.0.0.1", () => {
  console.log("SquillPad host: http://127.0.0.1:" + server.address().port + "/#access_token=fixture");
});
process.on("message", message => { if (message.type === "stop-host") server.close(); });
process.on("disconnect", () => server.close());
process.channel?.unref();`,
  );
  const opened = await open();
  assert.equal(opened.status, 202);
  const handoff = await opened.json();
  assert.equal(handoff.overridden, true);
  assert.notEqual(handoff.port, port);
  assert.equal(handoff.url, `http://127.0.0.1:${handoff.port}/#access_token=fixture`);
  assert.equal(await (await fetch(handoff.url)).text(), "0");
  assert.equal(await (await fetch(new URL("/stop", handoff.url))).text(), "0");
  assert.deepEqual(await exited, [0, null]);
});

test("chooser retains legacy shell launchers on POSIX and uses metadata on Windows", async (context) => {
  const { root, script, manager, env } = await creationFixture(context);
  const directory = join(root, "notes");
  await runFile(
    process.execPath,
    [script, "--name", "notes", "--directory", directory, "--port", "0"],
    { env },
  );
  await writeFile(
    join(root, "launchers/notes.launcher.json"),
    JSON.stringify({
      schemaVersion: 1,
      launcher: "notes.sh",
      name: "notes",
      projectDirectory: directory,
      defaultPort: 0,
    }),
  );
  const wrapper = join(root, "launchers/notes.sh");
  await writeFile(
    wrapper,
    '#!/bin/sh\nprintf "SquillPad host: http://127.0.0.1:12345/#access_token=legacy\\n"\n',
  );
  if (process.platform !== "win32") await chmod(wrapper, 0o755);
  const { url, token, exited } = await launchManager(context, manager, env);
  const response = await fetch(new URL("/api/open", url), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-SquillPad-Manager-Token": token },
    body: JSON.stringify({ id: "notes" }),
  });
  assert.equal(response.status, 202);
  const handoff = await response.json();
  assert.equal(
    handoff.url,
    process.platform === "win32"
      ? "http://127.0.0.1:4173/#access_token=fixture"
      : "http://127.0.0.1:12345/#access_token=legacy",
  );
  assert.deepEqual(await exited, [0, null]);
});

test("build-and-start CLI creates a starter and reopens without altering its contents", async (context) => {
  const { root, env } = await creationFixture(context);
  const script = join(root, "scripts/start-host.mjs");
  const directory = join(root, "starter café & notes");
  const launch = () =>
    runFile(process.execPath, [script, "lan", directory], { env: { ...env, SQUILLPAD_PORT: "0" } });
  const first = await launch();
  assert.match(first.stdout, /creating a starter project/);
  assert.match(first.stdout, /SquillPad host:/);
  const content = await readFile(join(directory, "notebook.json"));
  assert.equal(JSON.parse(content).title, "Untitled Project");
  const second = await launch();
  assert.doesNotMatch(second.stdout, /creating a starter project/);
  assert.deepEqual(await readFile(join(directory, "notebook.json")), content);
  await assert.rejects(
    runFile(process.execPath, [script, "lan", join(root, "scripts")], { env }),
    /notebook.json/,
  );
  await assert.rejects(
    runFile(process.execPath, [script, "lan", directory], { env: { ...env, FAIL_BUILD: "1" } }),
    /pnpm build failed/,
  );
});

test("project manager adds, refreshes, opens and removes a network host", async (context) => {
  const { root, manager, env } = await creationFixture(context);
  const { url, token } = await launchManager(context, manager, env);
  const call = async (path, body) => {
    const response = await fetch(new URL(path, url), {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", "X-SquillPad-Manager-Token": token },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const hello = {
    service: "squillpad",
    version: 1,
    machineName: "studio",
    passwordsRequired: true,
  };
  const host = createHttpServer((_request, response) => {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ ...hello, projectName: "Studio notes" }));
  });
  host.listen(0, "127.0.0.1");
  await once(host, "listening");
  context.after(() => host.close());
  const { port } = host.address();

  assert.deepEqual((await call("/api/network-hosts")).body, { hosts: [] });
  const rejected = await call("/api/network-hosts", { address: "8.8.8.8", port });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /not a private network address/);

  const added = await call("/api/network-hosts", { address: `127.0.0.1:${port}`, port: null });
  assert.equal(added.status, 201);
  assert.equal(added.body.host.url, `http://127.0.0.1:${port}/`);
  assert.equal(added.body.host.online, true);
  assert.equal(added.body.host.projectName, "Studio notes");
  const saved = JSON.parse(await readFile(join(root, "launchers/network-hosts.json"), "utf8"));
  assert.equal(saved.hosts.length, 1);
  assert.equal(saved.hosts[0].url, undefined);
  assert.equal(saved.hosts[0].online, undefined);

  // Adding the same host again updates it instead of duplicating it.
  assert.equal(
    (await call("/api/network-hosts", { address: "127.0.0.1", port })).body.hosts.length,
    1,
  );

  host.closeAllConnections();
  await new Promise((resolve) => host.close(resolve));
  const offline = await call("/api/network-hosts/refresh", {});
  assert.equal(offline.body.hosts[0].online, false);
  assert.ok(offline.body.hosts[0].problem);
  assert.equal(offline.body.hosts[0].projectName, "Studio notes");

  const id = offline.body.hosts[0].id;
  assert.deepEqual((await call("/api/network-hosts/remove", { id })).body, { hosts: [] });
  assert.equal((await call("/api/network-hosts/remove", { id })).status, 400);
});

function createSink() {
  return {
    text: "",
    write(chunk) {
      this.text += chunk;
    },
  };
}

// Runs a Node.js script as a stand-in for a project launcher.
function simulateLauncher(script, sinks = {}) {
  return startProjectLauncher(process.execPath, ["--input-type=module", "-e", script], {
    stdout: sinks.stdout ?? createSink(),
    stderr: sinks.stderr ?? createSink(),
  });
}

const writeHelpers = `
const pause = () => new Promise((resolve) => setTimeout(resolve, 1));
const write = (stream, data) =>
  new Promise((resolve) => stream.write(data, resolve));
`;

test("validates machine-readable launcher metadata", () => {
  assert.deepEqual(
    validateLauncherMetadata(
      {
        schemaVersion: 1,
        launcher: "field-notes.sh",
        name: "Field Notes",
        projectDirectory: join(tmpdir(), "field-notes"),
        defaultPort: 0,
      },
      "field-notes.sh",
    ),
    {
      schemaVersion: 1,
      launcher: "field-notes.sh",
      name: "Field Notes",
      projectDirectory: join(tmpdir(), "field-notes"),
      defaultPort: 0,
    },
  );
});

test("rejects metadata that points at another launcher", () => {
  assert.throws(
    () =>
      validateLauncherMetadata(
        {
          schemaVersion: 1,
          launcher: "other.sh",
          name: "Field Notes",
          projectDirectory: join(tmpdir(), "field-notes"),
          defaultPort: 4173,
        },
        "field-notes.sh",
      ),
    /does not match/,
  );
});

test("chooses a temporary override when a configured port is occupied", async (context) => {
  const occupied = createServer();
  await new Promise((resolve, reject) => {
    occupied.once("error", reject);
    occupied.listen(0, "127.0.0.1", resolve);
  });
  context.after(() => new Promise((resolve) => occupied.close(resolve)));
  const address = occupied.address();
  assert.notEqual(address, null);
  assert.equal(typeof address, "object");

  const result = await chooseLaunchPort(address.port);

  assert.equal(result.overridden, true);
  assert.notEqual(result.port, address.port);
  assert.ok(result.port > 0 && result.port <= 65535);
});

test("frames lines across chunks, CRLF and overlong input", () => {
  const lines = [];
  const framer = createLineFramer((line, truncated) => lines.push([line, truncated]), 8);
  for (const chunk of ["ab", "c\r", "\nde\n", "0123456789", "xyz\nok", ""]) framer.push(chunk);
  framer.end();

  assert.deepEqual(lines, [
    ["abc", false],
    ["de", false],
    ["01234567", true],
    ["ok", false],
  ]);
});

test("waits for a complete host announcement split across chunks", async () => {
  const announcement = "SquillPad host: http://127.0.0.1:4173/#access_token=fragmented\r\n";
  const stdout = createSink();
  const stderr = createSink();
  const launch = simulateLauncher(
    `${writeHelpers}
const bytes = Buffer.from("caf\u00e9 ready?\\n" + ${JSON.stringify(announcement)});
for (const byte of bytes) {
  await write(process.stdout, Buffer.of(byte));
  await write(process.stderr, ".");
  await pause();
}`,
    { stdout, stderr },
  );

  assert.equal(await launch.hostUrlReady, "http://127.0.0.1:4173/#access_token=fragmented");
  const result = await launch.command;
  assert.equal(result.code, 0);
  assert.equal(stdout.text, `caf\u00e9 ready?\n${announcement}`);
  assert.match(stderr.text, /^\.+$/);
  assert.equal(launch.retainedDiagnosticLength, 0);
});

test("reports a bounded, redacted tail when the launcher exits early", async () => {
  const launch = simulateLauncher(`${writeHelpers}
const noise = "noise ".repeat(100) + "\\n";
for (let index = 0; index < 2000; index += 1) await write(process.stdout, noise);
await write(process.stderr, "failed with access_token=secret-value\\n");
await write(process.stdout, "SquillPad host: http://127.0.0.1:41");
process.exit(3);`);

  const error = await launch.hostUrlReady.then(
    () => assert.fail("Expected the launch to fail."),
    (reason) => reason,
  );
  assert.match(error.message, /did not report its authorized host URL/);
  assert.match(error.message, /access_token=\[redacted\]/);
  assert.doesNotMatch(error.message, /secret-value/);
  assert.match(error.message, /SquillPad host: http:\/\/127\.0\.0\.1:41$/);
  assert.ok(error.message.length < 17 * 1024, `${error.message.length} chars`);
  const result = await launch.command;
  assert.equal(result.code, 3);
  assert.equal(result.output, "");
});

test("reports a failed launch when no host URL is announced", async () => {
  const launch = simulateLauncher(
    'console.log("SquillPad host stopped before startup completed.");',
  );
  await assert.rejects(launch.hostUrlReady, /did not report its authorized host URL/);
  assert.equal((await launch.command).code, 0);
});

test("forwards sustained output after readiness without retaining it", async () => {
  const stdout = createSink();
  const stderr = createSink();
  const launch = simulateLauncher(
    `${writeHelpers}
await write(process.stdout, "SquillPad host: http://127.0.0.1:4173/\\n");
const block = "log ".repeat(16 * 1024);
for (let index = 0; index < 64; index += 1) {
  await write(process.stdout, block);
  await write(process.stderr, block);
}`,
    { stdout, stderr },
  );

  assert.equal(await launch.hostUrlReady, "http://127.0.0.1:4173/");
  const result = await launch.command;
  assert.equal(result.code, 0);
  assert.equal(result.output, "");
  assert.equal(launch.retainedDiagnosticLength, 0);
  assert.equal(stderr.text.length, 64 * 64 * 1024);
  assert.ok(stdout.text.endsWith("log "));
});
