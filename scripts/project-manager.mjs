import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createNetworkHostStore, defaultProbePorts } from "./network-hosts.mjs";
import {
  inspectProjectDirectory,
  isNativeAbsolutePath,
  isRealFile,
  isValidPort,
  launcherDirectory,
  repositoryRoot,
  scriptsDirectory,
} from "./launcher-paths.mjs";
import { chooseLaunchPort, runCommand, startProjectLauncher } from "./launcher-process.mjs";
import { openBrowser } from "./open-browser.mjs";

export { chooseLaunchPort, createLineFramer, startProjectLauncher } from "./launcher-process.mjs";

const modulePath = fileURLToPath(import.meta.url);

const uiDirectory = join(scriptsDirectory, "project-manager-ui");
const createProjectScript = join(scriptsDirectory, "create-new-project.sh");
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

export function validateLauncherMetadata(value, expectedLauncher) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Metadata must be a JSON object.");
  }
  const { schemaVersion, launcher, name, projectDirectory, defaultPort } = value;
  if (schemaVersion !== 1) throw new Error("Unsupported metadata version.");
  if (launcher !== expectedLauncher) throw new Error("Metadata does not match its launcher.");
  if (typeof name !== "string" || name.trim() === "") throw new Error("Project name is missing.");
  if (!isNativeAbsolutePath(projectDirectory)) {
    throw new Error(
      "Project path must be absolute on this system. Regenerate this launcher to repair it.",
    );
  }
  if (!isValidPort(defaultPort)) {
    throw new Error("Default port is invalid.");
  }
  return { schemaVersion, launcher, name, projectDirectory, defaultPort };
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
  const projectProblem = await inspectProjectDirectory(metadata.projectDirectory);
  if (projectProblem !== null) problems.push(projectProblem);
  return {
    id: basename(metadata.launcher, ".sh"),
    name: metadata.name,
    projectDirectory: metadata.projectDirectory,
    defaultPort: metadata.defaultPort,
    available: problems.length === 0,
    problem: problems[0] ?? null,
  };
}

async function loadProject(launcherFile) {
  const metadataFile = join(launcherDirectory, `${basename(launcherFile, ".sh")}.launcher.json`);
  try {
    if (!(await isRealFile(metadataFile))) {
      throw new Error(
        "Launcher metadata is missing or unsafe. Regenerate this launcher to repair it.",
      );
    }
    const metadata = validateLauncherMetadata(
      JSON.parse(await readFile(metadataFile, "utf8")),
      launcherFile,
    );
    return inspectProject(metadata);
  } catch (error) {
    return {
      id: basename(launcherFile, ".sh"),
      name: basename(launcherFile, ".sh"),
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
        ]);
        pendingLaunch = { project, launchPort, command: launch.command };
        try {
          const hostUrl = await launch.hostUrlReady;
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
  if (openBrowserWindow) void openBrowser(url, { unref: true });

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
