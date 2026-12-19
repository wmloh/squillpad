import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { promisify } from "node:util";

import {
  chooseLaunchPort,
  createLineFramer,
  parseLauncherHeader,
  startProjectLauncher,
  validateLauncherMetadata,
} from "./project-manager.mjs";

const runFile = promisify(execFile);

async function creationFixture(context) {
  const root = await mkdtemp(join(tmpdir(), "squillpad-creation-test-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const scripts = join(root, "scripts");
  const storage = join(root, "apps/server/node_modules/@squillpad/storage");
  const coreModel = join(root, "apps/server/node_modules/@squillpad/core-model");
  const bin = join(root, "bin");
  for (const directory of [
    scripts,
    storage,
    coreModel,
    bin,
    join(root, "node_modules"),
    join(root, "apps/server/dist"),
    join(root, "apps/web/dist"),
  ]) {
    await mkdir(directory, { recursive: true });
  }
  for (const filename of ["create-new-project.sh", "project-manager.mjs", "network-hosts.mjs"]) {
    await copyFile(new URL(filename, import.meta.url), join(scripts, filename));
  }

  // Stand in for pnpm build and the compiled packages so these script tests need no build.
  await writeFile(join(bin, "pnpm"), '#!/usr/bin/env bash\n[[ "$1" == build ]]\n', { mode: 0o755 });
  await writeFile(join(root, "apps/server/dist/main.js"), "");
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
    close: async () => {},
  };
}
export async function createProject(root, { title, ...metadata }) {
  await mkdir(root);
  await writeFile(join(root, "notebook.json"), JSON.stringify({ title, settings: { metadata } }));
  return openProject(root);
}
`,
  );
  return {
    root,
    script: join(scripts, "create-new-project.sh"),
    manager: join(scripts, "project-manager.mjs"),
    env: {
      ...process.env,
      PATH: [bin, process.env.PATH].join(delimiter),
      SQUILLPAD_MANAGER_NO_BROWSER: "1",
    },
  };
}

async function assertCreation(root, name, passwordsRequired, lanHostingEnabled) {
  const notebook = JSON.parse(await readFile(join(root, name, "notebook.json"), "utf8"));
  assert.deepEqual(notebook.settings.metadata, { passwordsRequired, lanHostingEnabled });
  const launcher = await readFile(join(root, "launchers", `${name}.sh`), "utf8");
  assert.ok(
    launcher.includes(
      `# Profile passwords at generation: ${passwordsRequired ? "required" : "off"}\n`,
    ),
  );
  assert.ok(
    launcher.includes(
      `# LAN hosting at generation: ${lanHostingEnabled ? "enabled" : "loopback-only"}\n`,
    ),
  );
}

test("creation script writes default and explicit access choices to the notebook and launcher", async (context) => {
  const { root, script, env } = await creationFixture(context);
  async function run(name, ...flags) {
    return runFile(
      "bash",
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
  return { url, token: new URLSearchParams(url.hash.slice(1)).get("token") };
}

test("project manager validates access choices and passes default and explicit flags", async (context) => {
  const { root, manager, env } = await creationFixture(context);
  const { url, token } = await launchManager(context, manager, env);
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
  }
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

test("parses metadata from a generated legacy launcher header", () => {
  const metadata = parseLauncherHeader(
    [
      "#!/usr/bin/env bash",
      "",
      "# SquillPad project launcher",
      "# Project name: Field Notes",
      "# Directory entered: ~/field-notes",
      "# Resolved project directory: /home/example/field-notes",
      "# Host port response: 4173",
      "# Default host port: 4173",
    ].join("\n"),
    "field-notes.sh",
  );

  assert.deepEqual(metadata, {
    schemaVersion: 1,
    launcher: "field-notes.sh",
    name: "Field Notes",
    projectDirectory: "/home/example/field-notes",
    defaultPort: 4173,
    legacyMetadata: true,
  });
});

test("rejects incomplete launcher headers", () => {
  assert.equal(parseLauncherHeader("# Project name: Incomplete", "incomplete.sh"), undefined);
});

test("validates machine-readable launcher metadata", () => {
  assert.deepEqual(
    validateLauncherMetadata(
      {
        schemaVersion: 1,
        launcher: "field-notes.sh",
        name: "Field Notes",
        projectDirectory: "/srv/field-notes",
        defaultPort: 0,
      },
      "field-notes.sh",
    ),
    {
      schemaVersion: 1,
      launcher: "field-notes.sh",
      name: "Field Notes",
      projectDirectory: "/srv/field-notes",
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
          projectDirectory: "/srv/field-notes",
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
  const launch = simulateLauncher('console.log("SquillPad canvas migration required: 4");');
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
