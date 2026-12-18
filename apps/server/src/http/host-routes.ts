import type { IncomingMessage, ServerResponse } from "node:http";

import { CORE_MODEL_VERSION } from "@squillpad/core-model";
import { isClientLimit, MAX_CLIENT_LIMIT, MIN_CLIENT_LIMIT } from "@squillpad/synchronization";

import type { HostSynchronizationStatus } from "../host-synchronization.js";
import { sharingAuthorizationError } from "./authorization.js";
import { always, type HostRoute, type HostServerOptions } from "./host-route.js";
import { errorMessage, readJsonObject, sendJson, sendMethodNotAllowed } from "./request-io.js";

const PRESENCE_CLIENT_ID_HEADER = "x-squillpad-presence-id";
const PRESENCE_CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const PAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Stops hosting after the response is delivered. */
export const stopHostRoute: HostRoute = {
  matches: (url) => url === "/api/host/stop",
  hostTokenRequired: "Stopping the host requires the current host access token",
  handle: (request, response, { options }) => {
    if (request.method !== "POST") {
      sendMethodNotAllowed(response);
      return;
    }
    const stopHosting = options.stopHosting;
    if (stopHosting === undefined) {
      sendJson(response, 503, { error: "Host shutdown is unavailable" });
      return;
    }
    response.setHeader("connection", "close");
    response.once("finish", () => {
      void stopHosting().catch(() => undefined);
    });
    sendJson(response, 202, { stopping: true });
  },
};

/** Project-wide presence heartbeats and departures. */
export const presenceRoute: HostRoute = {
  matches: (url) => url === "/api/presence",
  handle: (request, response, { options }) => handlePresenceRequest(request, response, options),
};

/** LAN sharing state and the client limit, for local host controls only. */
export const sharingRoute: HostRoute = {
  matches: (url) => url === "/api/sharing",
  localHostControl: true,
  handle: (request, response, { options }) => {
    if (request.method === "GET") {
      sendJson(response, 200, options.sharing?.() ?? { available: false, enabled: false });
      return;
    }
    return handleSharingRequest(request, response, options);
  },
};

/** Unauthenticated identification for project managers probing the LAN while sharing is on. */
export const helloRoute: HostRoute = {
  matches: (url, method) => method === "GET" && url === "/api/host/hello",
  handle: (_request, response, { options }) => {
    const hello = options.hello?.();
    if (hello === undefined) sendJson(response, 404, { error: "Not found" });
    else sendJson(response, 200, hello);
  },
};

export const healthRoute: HostRoute = {
  matches: (url, method) => method === "GET" && url === "/health",
  handle: (_request, response) => {
    sendJson(response, 200, { coreModelVersion: CORE_MODEL_VERSION, status: "ok" });
  },
};

/** Live synchronization status; remote clients do not see host capacity figures. */
export const synchronizationStatusRoute: HostRoute = {
  matches: (url, method) => method === "GET" && url === "/api/sync/status",
  handle: (request, response, { options }) => {
    const status = options.synchronization?.status();
    if (status === undefined) {
      sendJson(response, 200, { activeRooms: 0, connectedClients: 0 });
      return;
    }
    sendJson(
      response,
      200,
      sharingAuthorizationError(options.authentication, request) === undefined
        ? status
        : clientSynchronizationStatus(status),
    );
  },
};

export const storageDiagnosticsRoute: HostRoute = {
  matches: (url) => url === "/api/storage/diagnostics",
  hostTokenRequired: "Storage diagnostics are available only on the host",
  handle: (request, response, { options }) =>
    runHostMaintenance(request, response, "GET", options.storageDiagnostics),
};

export const runtimeCacheCleanupRoute: HostRoute = {
  matches: (url) => url === "/api/storage/runtime-cache/cleanup",
  hostTokenRequired: "Runtime cache cleanup is available only on the host",
  handle: (request, response, { options }) =>
    runHostMaintenance(request, response, "POST", options.cleanupRuntimeCache),
};

/** The notebook health report, readable by every signed-in profile. */
export const notebookHealthRoute: HostRoute = {
  matches: (url) => url === "/api/notebook-health",
  pausedDuringSnapshot: always,
  handle: (request, response, { options }) =>
    runHostMaintenance(request, response, "GET", options.notebookHealth),
};

/** The Health chip's issue count, readable by every signed-in profile. */
export const notebookHealthSummaryRoute: HostRoute = {
  matches: (url) => url === "/api/notebook-health/summary",
  pausedDuringSnapshot: always,
  handle: (request, response, { options }) =>
    runHostMaintenance(request, response, "GET", options.notebookHealthSummary),
};

export const orphanImageCleanupRoute: HostRoute = {
  matches: (url) => url === "/api/notebook-health/orphan-images/cleanup",
  pausedDuringSnapshot: always,
  hostTokenRequired: "Removing orphan images is available only on the host",
  handle: (request, response, { options }) =>
    runHostMaintenance(request, response, "POST", options.cleanupOrphanImages),
};

export const retryPageSaveRoute: HostRoute = {
  matches: (url) => url === "/api/notebook-health/retry-save",
  pausedDuringSnapshot: always,
  hostTokenRequired: "Retrying a save is available only on the host",
  handle: async (request, response, { options }) => {
    if (request.method !== "POST") {
      sendMethodNotAllowed(response);
      return;
    }
    const retry = options.retryPageSave;
    if (retry === undefined) {
      sendJson(response, 503, { error: "No project is open" });
      return;
    }
    let pageId: unknown;
    try {
      pageId = (await readJsonObject(request, 4 * 1024)).pageId;
    } catch (error) {
      sendJson(response, 400, { error: errorMessage(error) });
      return;
    }
    if (typeof pageId !== "string" || !PAGE_ID_PATTERN.test(pageId)) {
      sendJson(response, 400, { error: "pageId must be a page ID" });
      return;
    }
    try {
      await retry(pageId);
      sendJson(response, 200, { saved: true });
    } catch (error) {
      sendJson(response, 409, { error: errorMessage(error) });
    }
  },
};

function handlePresenceRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: HostServerOptions,
): void {
  if (options.projectEvents !== undefined) {
    if (request.method === "GET" || request.method === "POST") {
      sendJson(response, 200, { participants: options.projectEvents.participants() });
    } else sendMethodNotAllowed(response);
    return;
  }
  const synchronization = options.synchronization;
  if (synchronization === undefined) {
    sendJson(response, 200, { participants: [] });
    return;
  }
  const clientId = presenceClientId(request);
  if (request.method === "GET") {
    const username = options.authentication?.status(request).username;
    sendJson(response, 200, {
      participants:
        username === undefined || clientId === undefined
          ? synchronization.listProjectPresence()
          : synchronization.updateProjectPresence(clientId, username, observedIpAddress(request)),
    });
    return;
  }
  if (request.method === "POST") {
    if (clientId === undefined) {
      sendJson(response, 400, { error: "A valid presence client ID is required" });
      return;
    }
    sendJson(response, 200, { participants: synchronization.removeProjectPresence(clientId) });
    return;
  }
  sendMethodNotAllowed(response);
}

function presenceClientId(request: IncomingMessage): string | undefined {
  const value = request.headers[PRESENCE_CLIENT_ID_HEADER];
  if (typeof value !== "string" || !PRESENCE_CLIENT_ID_PATTERN.test(value)) return undefined;
  return value;
}

function observedIpAddress(request: IncomingMessage): string {
  const address = request.socket.remoteAddress?.trim();
  if (address === undefined || address.length === 0) return "unknown";
  return address.startsWith("::ffff:") ? address.slice("::ffff:".length) : address;
}

async function handleSharingRequest(
  request: IncomingMessage,
  response: ServerResponse,
  { setSharingEnabled, setClientLimit, sharing }: HostServerOptions,
): Promise<void> {
  if (request.method !== "POST") {
    sendMethodNotAllowed(response);
    return;
  }
  try {
    const body = await readJsonObject(request, 16 * 1024);
    const enabled = body.enabled;
    const clientLimit = body.clientLimit;
    if (enabled === undefined && clientLimit === undefined) {
      throw new Error("enabled or clientLimit must be provided");
    }
    if (enabled !== undefined && typeof enabled !== "boolean") {
      throw new Error("enabled must be a boolean");
    }
    const parsedClientLimit =
      clientLimit === undefined ? undefined : requiredClientLimit(clientLimit);
    if (enabled !== undefined && setSharingEnabled === undefined) {
      sendJson(response, 503, { error: "LAN sharing is unavailable" });
      return;
    }
    if (parsedClientLimit !== undefined && setClientLimit === undefined) {
      sendJson(response, 503, { error: "The client limit is unavailable" });
      return;
    }
    if (parsedClientLimit !== undefined) await setClientLimit!(parsedClientLimit);
    if (enabled !== undefined) await setSharingEnabled!(enabled);
    const current = sharing?.();
    sendJson(
      response,
      200,
      current ?? {
        ...(enabled === undefined ? {} : { enabled }),
        ...(parsedClientLimit === undefined ? {} : { clientLimit: parsedClientLimit }),
      },
    );
  } catch (error) {
    sendJson(response, 400, { error: errorMessage(error) });
  }
}

function requiredClientLimit(value: unknown): number {
  if (!isClientLimit(value)) {
    throw new Error(
      `clientLimit must be a whole number between ${MIN_CLIENT_LIMIT} and ${MAX_CLIENT_LIMIT}`,
    );
  }
  return value;
}

/** Runs a host maintenance operation that is unavailable until a project is open. */
async function runHostMaintenance(
  request: IncomingMessage,
  response: ServerResponse,
  method: "GET" | "POST",
  operation: (() => Promise<unknown>) | undefined,
): Promise<void> {
  if (request.method !== method) {
    sendMethodNotAllowed(response);
    return;
  }
  if (operation === undefined) {
    sendJson(response, 503, { error: "No project is open" });
    return;
  }
  try {
    sendJson(response, 200, await operation());
  } catch (error) {
    sendJson(response, 500, { error: errorMessage(error) });
  }
}

type ClientSynchronizationStatus = Omit<
  HostSynchronizationStatus,
  "activeRooms" | "connectedClients" | "clientLimit" | "clientSlotsUsed"
>;

function clientSynchronizationStatus(
  status: HostSynchronizationStatus,
): ClientSynchronizationStatus {
  const { activeRooms, connectedClients, clientLimit, clientSlotsUsed, ...clientStatus } = status;
  void activeRooms;
  void connectedClients;
  void clientLimit;
  void clientSlotsUsed;
  return clientStatus;
}
