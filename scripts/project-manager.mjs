import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, lstat, readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";

import { createNetworkHostStore, defaultProbePorts } from "./network-hosts.mjs";

const modulePath = fileURLToPath(import.meta.url);
const scriptsDirectory = dirname(modulePath);
const repositoryRoot = resolve(scriptsDirectory, "..");
const launcherDirectory = join(repositoryRoot, "launchers");
const uiDirectory = join(scriptsDirectory, "project-manager-ui");
const createProjectScript = join(scriptsDirectory, "create-new-project.sh");
const maximumBodyBytes = 16 * 1024;
const maximumLineLength = 8 * 1024;
const commandOutputLimit = 64 * 1024;
const launcherDiagnosticLimit = 16 * 1024;
const networkHostsFile = join(launcherDirectory, "network-hosts.json");

const contentTypes = {
  "/": [join(uiDirectory, "index.html"), "text/html; charset=utf-8"],
  "/app.js": [join(uiDirectory, "app.js"), "text/javascript; charset=utf-8"],
  "/styles.css": [join(uiDirectory, "styles.css"), "text/css; charset=utf-8"],
  "/theme-tokens.css": [
    join(repositoryRoot, "apps/web/src/styles/tokens.css"),
    "text/css; charset=utf-8",
  ],
  "/brand/light.svg": [join(repositoryRoot, "apps/web/public/brand/light.svg"), "image/svg+xml"],
  "/brand/dark.svg": [join(repositoryRoot, "apps/web/public/brand/dark.svg"), "image/svg+xml"],
};

export function parseLauncherHeader(source, launcherFile) {
  const values = new Map();
  for (const line of source.split(/\r?\n/, 24)) {
    const match = /^# (Project name|Resolved project directory|Default host port): (.*)$/.exec(
      line,
    );
    if (match !== null) values.set(match[1], match[2]);
  }
  const name = values.get("Project name");
  const projectDirectory = values.get("Resolved project directory");
  const defaultPort = Number(values.get("Default host port"));
  if (
    name === undefined ||
    projectDirectory === undefined ||
    !Number.isInteger(defaultPort) ||
    defaultPort < 0 ||
    defaultPort > 65535
  ) {
    return undefined;
  }
  return {
    schemaVersion: 1,
    launcher: launcherFile,
    name,
    projectDirectory,
    defaultPort,
    legacyMetadata: true,
  };
}

export function validateLauncherMetadata(value, expectedLauncher) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Metadata must be a JSON object.");
  }
  const { schemaVersion, launcher, name, projectDirectory, defaultPort } = value;
  if (schemaVersion !== 1) throw new Error("Unsupported metadata version.");
  if (launcher !== expectedLauncher) throw new Error("Metadata does not match its launcher.");
  if (typeof name !== "string" || name.trim() === "") throw new Error("Project name is missing.");
  if (typeof projectDirectory !== "string" || !isAbsolute(projectDirectory)) {
    throw new Error("Project path must be absolute.");
  }
  if (!Number.isInteger(defaultPort) || defaultPort < 0 || defaultPort > 65535) {
    throw new Error("Default port is invalid.");
  }
  return { schemaVersion, launcher, name, projectDirectory, defaultPort };
}

async function isRealFile(path) {
  try {
    const stats = await lstat(path);
    return stats.isFile() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}

async function inspectProject(metadata) {
  const launcherPath = join(launcherDirectory, metadata.launcher);
  const problems = [];
  if (!(await isRealFile(launcherPath))) problems.push("Launcher file is missing or unsafe.");
  else {
    try {
      await access(launcherPath, fsConstants.X_OK);
    } catch {
      problems.push("Launcher is not executable.");
    }
  }
  try {
    const projectStats = await lstat(metadata.projectDirectory);
    if (!projectStats.isDirectory() || projectStats.isSymbolicLink()) {
      problems.push("Project path is not a real directory.");
    } else if (!(await isRealFile(join(metadata.projectDirectory, "notebook.json")))) {
      problems.push("Project does not contain a regular notebook.json file.");
    }
  } catch {
    problems.push("Project directory is missing.");
  }
  return {
    id: basename(metadata.launcher, ".sh"),
    name: metadata.name,
    projectDirectory: metadata.projectDirectory,
    defaultPort: metadata.defaultPort,
    legacyMetadata: metadata.legacyMetadata === true,
    available: problems.length === 0,
    problem: problems[0] ?? null,
  };
}

async function loadProject(launcherFile) {
  const metadataFile = join(launcherDirectory, `${basename(launcherFile, ".sh")}.launcher.json`);
  let metadata;
  if (await isRealFile(metadataFile)) {
    try {
      metadata = validateLauncherMetadata(
        JSON.parse(await readFile(metadataFile, "utf8")),
        launcherFile,
      );
    } catch (error) {
      return {
        id: basename(launcherFile, ".sh"),
        name: basename(launcherFile, ".sh"),
        projectDirectory: "Unknown",
        defaultPort: 0,
        available: false,
        legacyMetadata: false,
        problem: error instanceof Error ? error.message : "Launcher metadata is invalid.",
      };
    }
  } else {
    metadata = parseLauncherHeader(
      await readFile(join(launcherDirectory, launcherFile), "utf8"),
      launcherFile,
    );
    if (metadata === undefined) {
      return {
        id: basename(launcherFile, ".sh"),
        name: basename(launcherFile, ".sh"),
        projectDirectory: "Unknown",
        defaultPort: 0,
        available: false,
        legacyMetadata: true,
        problem: "Launcher metadata is missing. Regenerate this launcher to repair it.",
      };
    }
  }
  return inspectProject(metadata);
}

export async function listProjects() {
  let entries;
  try {
    entries = await readdir(launcherDirectory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const launcherFiles = entries
    .filter(
      (entry) =>
        entry.isFile() && !entry.isSymbolicLink() && /^[a-z0-9][a-z0-9-]*\.sh$/.test(entry.name),
    )
    .map((entry) => entry.name);
  const projects = await Promise.all(launcherFiles.map(loadProject));
  return projects.sort((left, right) => left.name.localeCompare(right.name));
}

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

function sendJson(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(`${JSON.stringify(body)}\n`);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximumBodyBytes) throw new Error("Request body is too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
}

/**
 * Splits streamed text into complete lines without a trailing CR. A line
 * longer than `maxLength` is delivered once, cut to that length and flagged as
 * truncated; the rest of it is discarded up to the next line break.
 */
export function createLineFramer(onLine, maxLength = maximumLineLength) {
  let pending = "";
  let discarding = false;
  const emit = (line, truncated) =>
    onLine(line.endsWith("\r") ? line.slice(0, -1) : line, truncated);
  return {
    push(text) {
      let start = 0;
      for (;;) {
        const end = text.indexOf("\n", start);
        if (end === -1) break;
        if (discarding) discarding = false;
        else emit(pending + text.slice(start, end), false);
        pending = "";
        start = end + 1;
      }
      if (discarding) return;
      pending += text.slice(start);
      if (pending.length > maxLength) {
        emit(pending.slice(0, maxLength), true);
        pending = "";
        discarding = true;
      }
    },
    end() {
      if (!discarding && pending !== "") emit(pending, false);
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

function runCommand(command, args, options = {}) {
  return new Promise((resolveCommand, rejectCommand) => {
    const pipeOutput =
      !options.inherit || options.onStdout !== undefined || options.onStderr !== undefined;
    const child = spawn(command, args, {
      cwd: repositoryRoot,
      env: options.env ?? process.env,
      stdio: pipeOutput ? ["ignore", "pipe", "pipe"] : "inherit",
    });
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

function validateCreateRequest(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body))
    throw new Error("Invalid request.");
  const { name, directory, port, passwordsRequired = false, lanHostingEnabled = true } = body;
  if (typeof name !== "string" || name.trim() === "") throw new Error("Project name is required.");
  if (name.includes("\n") || name.includes("\r"))
    throw new Error("Project name cannot contain a line break.");
  if (typeof directory !== "string" || directory === "")
    throw new Error("Project directory is required.");
  if (directory.includes("\n") || directory.includes("\r"))
    throw new Error("Project directory cannot contain a line break.");
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("Port must be from 0 through 65535.");
  if (typeof passwordsRequired !== "boolean")
    throw new Error("Require profile passwords must be a boolean.");
  if (typeof lanHostingEnabled !== "boolean")
    throw new Error("Allow LAN hosting must be a boolean.");
  return { name, directory, port, passwordsRequired, lanHostingEnabled };
}

async function openBrowser(url) {
  let command;
  let args;
  const isWsl = process.env.WSL_INTEROP !== undefined || process.env.WSL_DISTRO_NAME !== undefined;
  if (isWsl) {
    command = "powershell.exe";
    args = ["-NoProfile", "-NonInteractive", "-Command", "Start-Process", "-FilePath", url];
  } else if (process.platform === "darwin") {
    command = "open";
    args = [url];
  } else if (process.platform === "win32") {
    command = "cmd.exe";
    args = ["/c", "start", "", url];
  } else {
    command = "xdg-open";
    args = [url];
  }
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.once("error", () => {
    console.error(`Could not open a browser automatically. Open this URL manually: ${url}`);
  });
  child.unref();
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
 * with a complete host announcement or a migration request after host exit.
 * Keeps only a bounded output tail for failures.
 */
export function startProjectLauncher(command, args, options = {}) {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const diagnostics = createTextTail(launcherDiagnosticLimit);
  let hostUrl;
  let migrationFiles;
  let exited = false;
  let resolveHostUrl;
  let rejectHostUrl;
  const hostUrlReady = new Promise((resolve, reject) => {
    resolveHostUrl = resolve;
    rejectHostUrl = reject;
  });
  const observeLine = (line, truncated) => {
    if (hostUrl !== undefined) return;
    diagnostics.append(`${line}${truncated ? "…" : ""}\n`);
    // An unterminated final line may be cut short, and its host is gone.
    if (truncated || exited) return;
    const migration = /^SquillPad canvas migration required: ([1-9]\d*)$/.exec(line.trimEnd());
    if (migration !== null) {
      migrationFiles = Number(migration[1]);
      return;
    }
    const url = parseHostAnnouncement(line);
    if (url === undefined) return;
    hostUrl = url;
    diagnostics.clear();
    resolveHostUrl(url);
  };
  const framers = [createLineFramer(observeLine), createLineFramer(observeLine)];
  const forward = (target, framer) => (text) => {
    target.write(text);
    if (hostUrl === undefined) framer.push(text);
  };
  const result = runCommand(command, args, {
    env: {
      ...process.env,
      SQUILLPAD_OPEN_BROWSER: "0",
      SQUILLPAD_CANVAS_LAUNCHER: "1",
      ...options.env,
    },
    outputLimit: 0,
    onStdout: forward(stdout, framers[0]),
    onStderr: forward(stderr, framers[1]),
  });
  result
    .then(({ code }) => {
      exited = true;
      for (const framer of framers) framer.end();
      if (hostUrl !== undefined) return;
      if (code === 0 && Number.isSafeInteger(migrationFiles)) {
        diagnostics.clear();
        resolveHostUrl({ migrationFiles });
        return;
      }
      const details = redactCredentials(diagnostics.toString().trim());
      diagnostics.clear();
      rejectHostUrl(
        new Error(
          details === ""
            ? "The project launcher exited before reporting its authorized host URL."
            : `The project launcher did not report its authorized host URL:\n${details}`,
        ),
      );
    })
    .catch(rejectHostUrl);
  return {
    command: result,
    hostUrlReady,
    get retainedDiagnosticLength() {
      return diagnostics.length;
    },
  };
}

async function handleNetworkHostRequest(request, response, pathname, networkHosts) {
  if (request.method === "GET" && pathname === "/api/network-hosts") {
    sendJson(response, 200, { hosts: await networkHosts.list() });
    return;
  }
  if (request.method === "POST" && pathname === "/api/network-hosts") {
    const body = await readJson(request);
    if (body === null || typeof body !== "object") throw new Error("Invalid request.");
    sendJson(response, 201, await networkHosts.add({ address: body.address, port: body.port }));
    return;
  }
  if (request.method === "POST" && pathname === "/api/network-hosts/refresh") {
    sendJson(response, 200, { hosts: await networkHosts.refresh() });
    return;
  }
  if (request.method === "POST" && pathname === "/api/network-hosts/remove") {
    const body = await readJson(request);
    if (body === null || typeof body.id !== "string")
      throw new Error("Network host id is required.");
    sendJson(response, 200, { hosts: await networkHosts.remove(body.id) });
    return;
  }
  sendJson(response, 404, { error: "Not found." });
}

export async function startProjectManager({ openBrowserWindow = true } = {}) {
  const token = randomBytes(24).toString("base64url");
  let handoffStarted = false;
  let creationInProgress = false;
  let pendingLaunch;
  const networkHosts = createNetworkHostStore(networkHostsFile, {
    ports: async () =>
      defaultProbePorts((await listProjects()).map((project) => project.defaultPort)),
  });
  const server = createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method === "GET" && contentTypes[requestUrl.pathname] !== undefined) {
        const [file, contentType] = contentTypes[requestUrl.pathname];
        const body = await readFile(file);
        response.writeHead(200, {
          "Content-Type": contentType,
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "DENY",
        });
        response.end(body);
        return;
      }
      if (request.headers["x-squillpad-manager-token"] !== token) {
        sendJson(response, 403, {
          error: "This project manager session is not authorized.",
        });
        return;
      }
      if (request.method === "GET" && requestUrl.pathname === "/api/projects") {
        sendJson(response, 200, { projects: await listProjects() });
        return;
      }
      if (requestUrl.pathname.startsWith("/api/network-hosts")) {
        await handleNetworkHostRequest(request, response, requestUrl.pathname, networkHosts);
        return;
      }
      if (request.method === "POST" && requestUrl.pathname === "/api/create") {
        if (creationInProgress || handoffStarted)
          throw new Error("Another project operation is already in progress.");
        const details = validateCreateRequest(await readJson(request));
        creationInProgress = true;
        try {
          const result = await runCommand(createProjectScript, [
            "--name",
            details.name,
            "--directory",
            details.directory,
            "--port",
            String(details.port),
            details.passwordsRequired ? "--passwords" : "--no-passwords",
            details.lanHostingEnabled ? "--lan-hosting" : "--no-lan-hosting",
          ]);
          if (result.code !== 0) {
            sendJson(response, 400, {
              error: result.output.trim() || "Project creation failed.",
            });
            return;
          }
          const projects = await listProjects();
          const created = projects.find((project) => project.name === details.name) ?? null;
          sendJson(response, 201, {
            project: created,
            output: result.output.trim(),
          });
        } finally {
          creationInProgress = false;
        }
        return;
      }
      if (request.method === "POST" && requestUrl.pathname === "/api/open") {
        if (creationInProgress || handoffStarted)
          throw new Error("Another project operation is already in progress.");
        const body = await readJson(request);
        if (body === null || typeof body.id !== "string")
          throw new Error("Project id is required.");
        if (
          body.canvasMigration !== undefined &&
          body.canvasMigration !== "migrate" &&
          body.canvasMigration !== "read-only"
        ) {
          throw new Error("Invalid canvas migration choice.");
        }
        const projects = await listProjects();
        const project = projects.find((candidate) => candidate.id === body.id);
        if (project === undefined) throw new Error("Project launcher was not found.");
        if (!project.available) throw new Error(project.problem ?? "Project is unavailable.");
        const launchPort = await chooseLaunchPort(project.defaultPort);
        if (creationInProgress || handoffStarted)
          throw new Error("Another project operation is already in progress.");
        handoffStarted = true;
        const launch = startProjectLauncher(join(launcherDirectory, `${project.id}.sh`), [
          "--port",
          String(launchPort.port),
          ...(body.canvasMigration === "migrate" ? ["--migrate-canvas"] : []),
          ...(body.canvasMigration === "read-only" ? ["--open-canvas-read-only"] : []),
        ]);
        pendingLaunch = { project, launchPort, command: launch.command };
        try {
          const hostUrl = await launch.hostUrlReady;
          if (typeof hostUrl !== "string") {
            pendingLaunch = undefined;
            handoffStarted = false;
            sendJson(response, 200, hostUrl);
            return;
          }
          sendJson(response, 202, {
            project: project.name,
            ...launchPort,
            url: hostUrl,
          });
        } catch (error) {
          server.close();
          throw error;
        }
        setTimeout(() => server.close(), 350);
        return;
      }
      sendJson(response, 404, { error: "Not found." });
    } catch (error) {
      sendJson(response, 400, {
        error: error instanceof Error ? error.message : "Request failed.",
      });
    }
  });
  server.on("clientError", (_error, socket) => socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"));
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Project manager did not acquire a port.");
  const url = `http://127.0.0.1:${address.port}/#token=${token}`;
  console.log(`SquillPad project manager: ${url}`);
  if (openBrowserWindow) await openBrowser(url);

  await new Promise((resolveClose) => server.once("close", resolveClose));
  if (pendingLaunch !== undefined) {
    console.log(
      `Opening ${pendingLaunch.project.name} on port ${pendingLaunch.launchPort.port}...`,
    );
    const result = await pendingLaunch.command;
    if (result.signal !== null) process.kill(process.pid, result.signal);
    process.exitCode = result.code ?? 1;
  }
  return { url };
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === modulePath;
if (isMain) {
  await startProjectManager({
    openBrowserWindow: process.env.SQUILLPAD_MANAGER_NO_BROWSER !== "1",
  });
}
