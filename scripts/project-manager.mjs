import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, lstat, readFile, readdir, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createNetworkHostStore, defaultProbePorts } from "./network-hosts.mjs";
import {
  assertExistingProject,
  inspectProjectDirectory,
  isRealFile,
  isValidPort,
  launcherDirectory,
  repositoryRoot,
  scriptsDirectory,
} from "./launcher-paths.mjs";
import {
  chooseLaunchPort,
  runCommand,
  startCompiledHost,
  startProjectLauncher,
} from "./launcher-process.mjs";
import { openBrowser } from "./open-browser.mjs";
import { projectDirectoryFormat, selectProjectDirectory } from "./project-directory-picker.mjs";
import { launcherId, readLauncherMetadata } from "./launcher-metadata.mjs";

export { validateLauncherMetadata } from "./launcher-metadata.mjs";

export { chooseLaunchPort, createLineFramer, startProjectLauncher } from "./launcher-process.mjs";

const modulePath = fileURLToPath(import.meta.url);

const uiDirectory = join(scriptsDirectory, "project-manager-ui");
const createProjectScript = join(scriptsDirectory, "create-new-project.mjs");
const maximumBodyBytes = 16 * 1024;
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

async function inspectLegacyLauncher(id) {
  const launcherPath = join(launcherDirectory, `${id}.sh`);
  if (!(await isRealFile(launcherPath))) return "Launcher file is missing or unsafe.";
  try {
    await access(launcherPath, fsConstants.X_OK);
  } catch {
    return "Launcher is not executable.";
  }
  return null;
}

function usesLegacyLauncher(metadata) {
  return metadata.schemaVersion === 1 && process.platform !== "win32";
}

async function loadProject(id, entries) {
  try {
    if (entries.some((entry) => !entry.isFile() || entry.name !== entry.name.toLowerCase())) {
      throw new Error(
        "Launcher files have conflicting names or are unsafe. Regenerate this launcher to repair it.",
      );
    }
    const metadata = await readLauncherMetadata(id);
    const problem =
      (usesLegacyLauncher(metadata) ? await inspectLegacyLauncher(id) : null) ??
      (await inspectProjectDirectory(metadata.projectDirectory));
    return {
      id,
      name: metadata.name,
      projectDirectory: metadata.projectDirectory,
      defaultPort: metadata.defaultPort,
      available: problem === null,
      problem,
    };
  } catch (error) {
    return {
      id,
      name: id,
      projectDirectory: "Unknown",
      defaultPort: 0,
      available: false,
      problem: error instanceof Error ? error.message : "Launcher metadata is invalid.",
    };
  }
}

export async function listProjects() {
  let entries;
  try {
    if (!(await lstat(launcherDirectory)).isDirectory())
      throw new Error("The repository launchers path is not a real directory.");
    entries = await readdir(launcherDirectory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const registrations = new Map();
  for (const entry of entries) {
    const match = /^([a-z0-9][a-z0-9-]{0,63})\.(?:launcher\.json|sh|cmd)$/i.exec(entry.name);
    if (match === null) continue;
    const id = match[1].toLowerCase();
    if (!registrations.has(id)) registrations.set(id, []);
    registrations.get(id).push(entry);
  }
  const projects = await Promise.all(
    [...registrations].map(([id, files]) => loadProject(id, files)),
  );
  return projects.sort((left, right) => left.name.localeCompare(right.name));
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
  if (!isValidPort(port)) throw new Error("Port must be from 0 through 65535.");
  if (typeof passwordsRequired !== "boolean")
    throw new Error("Require profile passwords must be a boolean.");
  if (typeof lanHostingEnabled !== "boolean")
    throw new Error("Allow LAN hosting must be a boolean.");
  return { name, directory, port, passwordsRequired, lanHostingEnabled };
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
  let directoryPickerOpen = false;
  let pendingLaunch;
  let stopping = false;
  const shutdown = new AbortController();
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
      if (requestUrl.pathname === "/api/project-directory") {
        if (request.method === "GET") {
          sendJson(response, 200, projectDirectoryFormat());
          return;
        }
        if (request.method === "POST") {
          if (directoryPickerOpen || creationInProgress || handoffStarted || stopping)
            throw new Error("Another project operation is already in progress.");
          directoryPickerOpen = true;
          try {
            sendJson(response, 200, {
              directory: await selectProjectDirectory({ signal: shutdown.signal }),
            });
          } finally {
            directoryPickerOpen = false;
          }
          return;
        }
      }
      if (requestUrl.pathname.startsWith("/api/network-hosts")) {
        await handleNetworkHostRequest(request, response, requestUrl.pathname, networkHosts);
        return;
      }
      if (request.method === "POST" && requestUrl.pathname === "/api/create") {
        const details = validateCreateRequest(await readJson(request));
        if (directoryPickerOpen || creationInProgress || handoffStarted || stopping)
          throw new Error("Another project operation is already in progress.");
        creationInProgress = true;
        try {
          const result = await runCommand(process.execPath, [
            createProjectScript,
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
          const created =
            projects.find((project) => project.id === launcherId(details.name)) ?? null;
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
        const body = await readJson(request);
        if (body === null || typeof body.id !== "string")
          throw new Error("Project id is required.");
        if (directoryPickerOpen || creationInProgress || handoffStarted || stopping)
          throw new Error("Another project operation is already in progress.");
        handoffStarted = true;
        try {
          const project = (await listProjects()).find((candidate) => candidate.id === body.id);
          if (project === undefined) throw new Error("Project launcher was not found.");
          if (!project.available) throw new Error(project.problem ?? "Project is unavailable.");
          const launchPort = await chooseLaunchPort(project.defaultPort);
          const metadata = await readLauncherMetadata(project.id);
          if (
            metadata.projectDirectory !== project.projectDirectory ||
            metadata.defaultPort !== project.defaultPort
          )
            throw new Error(
              "The launcher changed during startup. Refresh the project list and try again.",
            );
          await assertExistingProject(metadata.projectDirectory);
          const legacy = usesLegacyLauncher(metadata);
          if (legacy) {
            const problem = await inspectLegacyLauncher(project.id);
            if (problem !== null) throw new Error(problem);
          }
          if (stopping) throw new Error("The project manager is stopping.");
          const launch = legacy
            ? startProjectLauncher(
                join(launcherDirectory, `${project.id}.sh`),
                ["--port", String(launchPort.port)],
                { forwardSignals: true, stopSignal: shutdown.signal },
              )
            : await startCompiledHost({
                projectDirectory: metadata.projectDirectory,
                port: launchPort.port,
                interactive: false,
                openBrowserWindow: false,
                stopSignal: shutdown.signal,
              });
          const hostUrl = await launch.hostUrlReady;
          const hostAddress = new URL(hostUrl);
          const actualPort = Number(
            hostAddress.port || (hostAddress.protocol === "https:" ? 443 : 80),
          );
          pendingLaunch = {
            project,
            launchPort: { ...launchPort, port: actualPort },
            command: launch.command,
          };
          sendJson(response, 202, {
            project: project.name,
            ...launchPort,
            port: actualPort,
            url: hostUrl,
          });
          setTimeout(() => server.close(), 350);
        } catch (error) {
          handoffStarted = false;
          throw error;
        }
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
  if (openBrowserWindow) void openBrowser(url, { unref: true });

  const stop = () => {
    stopping = true;
    shutdown.abort();
    server.close();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await new Promise((resolveClose) => server.once("close", resolveClose));
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  if (pendingLaunch !== undefined) {
    console.log(
      `Opening ${pendingLaunch.project.name} on port ${pendingLaunch.launchPort.port}...`,
    );
    const result = await pendingLaunch.command;
    process.exitCode = result.code ?? 1;
  }
  return { url };
}

const isMain =
  process.argv[1] !== undefined &&
  (await realpath(resolve(process.argv[1])).catch(() => undefined)) ===
    (await realpath(modulePath));
if (isMain) {
  if (process.argv.length !== 2) {
    console.error("Usage: node scripts/project-manager.mjs");
    process.exitCode = 2;
  } else {
    await startProjectManager({
      openBrowserWindow: process.env.SQUILLPAD_MANAGER_NO_BROWSER !== "1",
    });
  }
}
