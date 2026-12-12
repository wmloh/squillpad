import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";

import {
  chooseLaunchPort,
  createLineFramer,
  parseLauncherHeader,
  startProjectLauncher,
  validateLauncherMetadata,
} from "./project-manager.mjs";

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
  return startProjectLauncher(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      stdout: sinks.stdout ?? createSink(),
      stderr: sinks.stderr ?? createSink(),
    },
  );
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
  assert.equal(
    parseLauncherHeader("# Project name: Incomplete", "incomplete.sh"),
    undefined,
  );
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
  const framer = createLineFramer(
    (line, truncated) => lines.push([line, truncated]),
    8,
  );
  for (const chunk of ["ab", "c\r", "\nde\n", "0123456789", "xyz\nok", ""])
    framer.push(chunk);
  framer.end();

  assert.deepEqual(lines, [
    ["abc", false],
    ["de", false],
    ["01234567", true],
    ["ok", false],
  ]);
});

test("waits for a complete host announcement split across chunks", async () => {
  const announcement =
    "SquillPad host: http://127.0.0.1:4173/#access_token=fragmented\r\n";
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

  assert.equal(
    await launch.hostUrlReady,
    "http://127.0.0.1:4173/#access_token=fragmented",
  );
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
