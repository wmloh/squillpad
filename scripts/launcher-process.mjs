import { spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { posix, win32 } from "node:path";

import {
  assertNodeVersion,
  isNativeAbsolutePath,
  assertRuntimeArtifacts,
  assertWorkspaceDependencies,
  assertExistingProject,
  parsePort,
  repositoryRoot,
  resolveProjectPath,
  runtimePaths,
} from "./launcher-paths.mjs";
import { openBrowser } from "./open-browser.mjs";

const maximumLineLength = 8 * 1024;
const commandOutputLimit = 64 * 1024;
const launcherDiagnosticLimit = 16 * 1024;

async function portIsAvailable(port) {
  if (port === 0) return true;
  return new Promise((resolveAvailability) => {
    const probe = createNetServer();
    probe.unref();
    probe.once("error", () => resolveAvailability(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolveAvailability(true)));
  });
}

export async function chooseLaunchPort(configuredPort) {
  configuredPort = parsePort(configuredPort);
  if (await portIsAvailable(configuredPort)) return { port: configuredPort, overridden: false };
  return new Promise((resolvePort, rejectPort) => {
    const probe = createNetServer();
    probe.once("error", rejectPort);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        probe.close();
        rejectPort(new Error("Could not allocate a launch port."));
        return;
      }
      const port = address.port;
      probe.close(() => resolvePort({ port, overridden: true }));
    });
  });
}

/**
 * Splits streamed text into complete lines without a trailing CR. A line
 * longer than `maxLength` is delivered once, cut to that length and flagged as
 * truncated; the rest of it is discarded up to the next line break.
 */
export function createLineFramer(onLine, maxLength = maximumLineLength) {
  let pending = "";
  let discarding = false;
  const emit = (line) => {
    const content = line.endsWith("\r") ? line.slice(0, -1) : line;
    onLine(content.slice(0, maxLength), content.length > maxLength);
  };
  return {
    push(text) {
      let start = 0;
      for (;;) {
        const end = text.indexOf("\n", start);
        if (end === -1) break;
        if (discarding) discarding = false;
        else emit(pending + text.slice(start, end));
        pending = "";
        start = end + 1;
      }
      if (discarding) return;
      pending += text.slice(start);
      if (
        pending.length > maxLength &&
        !(pending.length === maxLength + 1 && pending.endsWith("\r"))
      ) {
        onLine(pending.slice(0, maxLength), true);
        pending = "";
        discarding = true;
      }
    },
    end() {
      if (!discarding && pending !== "") emit(pending);
      pending = "";
      discarding = false;
    },
  };
}

function createTextTail(limit) {
  let text = "";
  let truncated = false;
  return {
    append(value) {
      text += value;
      if (text.length > limit) {
        text = text.slice(-limit);
        truncated = true;
      }
    },
    clear() {
      text = "";
      truncated = false;
    },
    get length() {
      return text.length;
    },
    toString() {
      return truncated ? `…${text}` : text;
    },
  };
}

function redactCredentials(text) {
  return text.replace(/((?:access_)?token=)[^\s&#]+/g, "$1[redacted]");
}

export function runCommand(command, args, options = {}) {
  return new Promise((resolveCommand, rejectCommand) => {
    const pipeOutput =
      options.cooperativeShutdown ||
      !options.inherit ||
      options.onStdout !== undefined ||
      options.onStderr !== undefined;
    const stdio = pipeOutput
      ? [options.interactive ? "inherit" : "ignore", "pipe", "pipe"]
      : "inherit";
    const child = spawn(command, args, {
      cwd: options.cwd ?? repositoryRoot,
      env: options.env ?? process.env,
      stdio: options.cooperativeShutdown ? [...stdio, "ipc"] : stdio,
      windowsVerbatimArguments: options.windowsVerbatimArguments ?? false,
    });
    // The Windows console delivers Ctrl+C to the host as well as its launcher.
    // Keep the launcher alive until the host finishes flushing and releases its lock.
    const stop = (signal) => {
      if (options.cooperativeShutdown) {
        if (child.connected) child.send({ type: "stop-host" }, () => {});
      } else if (options.forwardSignals && process.platform !== "win32") {
        child.kill(signal);
      }
    };
    if (options.cooperativeShutdown || options.forwardSignals) {
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      const cleanup = () => {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        options.stopSignal?.removeEventListener("abort", abort);
      };
      const abort = () => stop("SIGTERM");
      child.once("close", cleanup);
      if (options.stopSignal?.aborted) abort();
      else options.stopSignal?.addEventListener("abort", abort, { once: true });
    }
    const outputLimit = options.outputLimit ?? commandOutputLimit;
    const output = createTextTail(outputLimit);
    const observe = (stream, forward) => {
      if (stream === null) return;
      // Decoding on the stream keeps multibyte characters split across chunks.
      stream.setEncoding("utf8");
      stream.on("data", (text) => {
        if (outputLimit > 0) output.append(text);
        forward?.(text);
      });
    };
    observe(child.stdout, options.onStdout);
    observe(child.stderr, options.onStderr);
    child.once("error", rejectCommand);
    // "close" follows the end of both output streams, unlike "exit".
    child.once("close", (code, signal) =>
      resolveCommand({ code, signal, output: output.toString() }),
    );
  });
}

function parseHostAnnouncement(line) {
  // Runners such as pnpm may prefix the host's line.
  const match = /(?:^|\s)SquillPad host:\s+(\S+)\s*$/.exec(line);
  if (match === null) return undefined;
  try {
    const url = new URL(match[1]);
    return url.protocol === "http:" || url.protocol === "https:" ? match[1] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs a project launcher, forwarding its output, and resolves `hostUrlReady`
 * with a complete host announcement.
 * Keeps only a bounded output tail for failures.
 */
export function startProjectLauncher(command, args, options = {}) {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  // Output from the two pipes can arrive in different orders on different hosts.
  const diagnostics = [
    createTextTail(launcherDiagnosticLimit / 2),
    createTextTail(launcherDiagnosticLimit / 2),
  ];
  const clearDiagnostics = () => diagnostics.forEach((tail) => tail.clear());
  let hostUrl;
  let exited = false;
  let resolveHostUrl;
  let rejectHostUrl;
  const hostUrlReady = new Promise((resolve, reject) => {
    resolveHostUrl = resolve;
    rejectHostUrl = reject;
  });
  const observeLine = (tail, line, truncated) => {
    if (hostUrl !== undefined) return;
    tail.append(`${redactCredentials(line)}${truncated ? "…" : ""}\n`);
    // An unterminated final line may be cut short, and its host is gone.
    if (truncated || exited) return;
    const url = parseHostAnnouncement(line);
    if (url === undefined) return;
    hostUrl = url;
    clearDiagnostics();
    resolveHostUrl(url);
  };
  const framers = diagnostics.map((tail) =>
    createLineFramer((line, truncated) => observeLine(tail, line, truncated)),
  );
  const forward = (target, framer) => (text) => {
    target.write(text);
    if (hostUrl === undefined) framer.push(text);
  };
  const result = runCommand(command, args, {
    env: {
      ...process.env,
      SQUILLPAD_OPEN_BROWSER: "0",
      ...options.env,
    },
    cwd: options.cwd,
    interactive: options.interactive,
    cooperativeShutdown: options.cooperativeShutdown,
    forwardSignals: options.forwardSignals,
    stopSignal: options.stopSignal,
    outputLimit: 0,
    onStdout: forward(stdout, framers[0]),
    onStderr: forward(stderr, framers[1]),
  });
  result
    .then(() => {
      exited = true;
      for (const framer of framers) framer.end();
      if (hostUrl !== undefined) return;
      const details = [diagnostics[1], diagnostics[0]]
        .map((tail) => tail.toString().trim())
        .filter(Boolean)
        .join("\n");
      clearDiagnostics();
      rejectHostUrl(
        new Error(
          details === ""
            ? "The project launcher exited before reporting its authorized host URL."
            : `The project launcher did not report its authorized host URL:\n${details}`,
        ),
      );
    })
    .catch((error) => {
      clearDiagnostics();
      rejectHostUrl(error);
    });
  return {
    command: result,
    hostUrlReady,
    get retainedDiagnosticLength() {
      return diagnostics.reduce((length, tail) => length + tail.length, 0);
    },
  };
}

/** Only fixed pnpm operations may pass through the Windows command shim. */
export function pnpmCommand(operation, { platform = process.platform, env = process.env } = {}) {
  if (operation !== "build" && operation !== "--version")
    throw new Error("Unsupported pnpm operation.");
  const entry = env.npm_execpath;
  const path = platform === "win32" ? win32 : posix;
  if (isNativeAbsolutePath(entry, platform) && /^pnpm\.(?:cjs|mjs|js)$/i.test(path.basename(entry)))
    return { command: process.execPath, args: [entry, operation] };
  if (platform === "win32")
    return {
      command: env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", "pnpm", operation],
      windowsVerbatimArguments: true,
    };
  return { command: "pnpm", args: [operation] };
}

export async function checkToolchain(options = {}) {
  assertNodeVersion();
  const { command, args, windowsVerbatimArguments } = pnpmCommand("--version", options);
  let result;
  try {
    result = await runCommand(command, args, {
      cwd: options.cwd,
      env: options.env,
      windowsVerbatimArguments,
    });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    throw new Error("pnpm was not found. Activate pnpm 11 in this terminal.");
  }
  const version = result.output.trim();
  if (
    result.code !== 0 ||
    !/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(version) ||
    Number(version.split(".")[0]) < 11
  )
    throw new Error(
      `pnpm 11 or newer is required; version check returned ${version || "no output"}.`,
    );
}

export async function buildRuntime(options = {}) {
  const cwd = options.cwd ?? repositoryRoot;
  await checkToolchain({ ...options, cwd });
  await assertWorkspaceDependencies(cwd);
  const { command, args, windowsVerbatimArguments } = pnpmCommand("build", options);
  const result = await runCommand(command, args, {
    cwd,
    env: options.env,
    windowsVerbatimArguments,
    inherit: options.inherit ?? true,
  });
  if (result.code !== 0)
    throw new Error(
      `pnpm build failed (${result.signal ?? result.code}). ${result.output.trim()}`.trim(),
    );
  await assertRuntimeArtifacts(cwd);
  return result;
}

/** Launches an installed runtime without rebuilding it. */
export async function startCompiledHost({
  projectDirectory,
  env = process.env,
  port = env.SQUILLPAD_PORT || 4173,
  args = [],
  cwd = repositoryRoot,
  interactive = Boolean(process.stdin.isTTY),
  openBrowserWindow = env.SQUILLPAD_OPEN_BROWSER === undefined ||
    env.SQUILLPAD_OPEN_BROWSER === "1",
  stdout,
  stderr,
  stopSignal,
}) {
  assertNodeVersion();
  const directory = resolveProjectPath(projectDirectory);
  const hostPort = parsePort(port);
  await assertExistingProject(directory);
  await assertWorkspaceDependencies(cwd);
  await assertRuntimeArtifacts(cwd);
  const { serverEntry } = runtimePaths(cwd);
  const launch = startProjectLauncher(process.execPath, [serverEntry, ...args], {
    cwd,
    interactive,
    cooperativeShutdown: true,
    stopSignal,
    stdout,
    stderr,
    env: {
      ...env,
      SQUILLPAD_PROJECT: directory,
      SQUILLPAD_PORT: String(hostPort),
      SQUILLPAD_OPEN_BROWSER: openBrowserWindow ? "1" : "0",
    },
  });
  if (openBrowserWindow)
    void launch.hostUrlReady.then(
      (url) => openBrowser(url, { stderr, unref: true }),
      () => {},
    );
  return launch;
}
