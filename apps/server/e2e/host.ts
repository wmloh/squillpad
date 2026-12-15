import QRCode from "qrcode";

import { createServer } from "node:http";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
  readAutosaveIntervalSeconds,
  readLanHostingEnabled,
  readPasswordsRequired,
} from "@squillpad/core-model";
import {
  createProject,
  openProject,
  ProfileSettingsStore,
  ProjectHierarchyService,
} from "@squillpad/storage";
import { createHostServer } from "../src/app.js";
import { projectMaintenanceOptions } from "../src/notebook-health.js";
import { AuthenticationService } from "../src/authentication.js";
import { HostSynchronizationService } from "../src/host-synchronization.js";

const directory = resolve("../../.squillpad-runtime/e2e");
await mkdir(directory, { recursive: true });
let root = await temporaryProjectRoot("phase6-");
let session = await createProject(root);
let synchronization!: HostSynchronizationService;
let sharingEnabled = true;
let saveGate:
  | { reached: boolean; release: () => void; fail: () => void; wait: Promise<void> }
  | undefined;
let host = await createE2eHost();
const server = createServer((request, response) => {
  if (request.url === "/e2e/reset" && request.method === "POST") {
    // Gives the next browser case its own notebook, secured project and default host settings.
    void (async () => {
      saveGate?.release();
      saveGate = undefined;
      await synchronization.close();
      await session.close();
      await secured.close();
      root = await temporaryProjectRoot("phase6-");
      session = await createProject(root);
      sharingEnabled = true;
      host = await createE2eHost();
      secured = await createSecuredHost();
      response.end("Reset notebook");
    })().catch((error: unknown) => {
      response.statusCode = 500;
      response.end(String(error));
    });
    return;
  }
  if (request.url === "/e2e/save-gate/fail" && request.method === "POST") {
    // Fails the held save and every later one until the gate is removed.
    saveGate?.fail();
    response.end(String(saveGate?.reached ?? false));
    return;
  }
  if (request.url === "/e2e/save-gate") {
    if (request.method === "POST") {
      saveGate?.release();
      let release: () => void = () => undefined;
      let fail: () => void = () => undefined;
      const wait = new Promise<void>((resolve, reject) => {
        release = resolve;
        fail = () => reject(new Error("Injected save failure"));
      });
      wait.catch(() => undefined);
      saveGate = { reached: false, release, fail, wait };
    } else if (request.method === "DELETE") {
      saveGate?.release();
      saveGate = undefined;
    }
    response.end(String(saveGate?.reached ?? false));
    return;
  }
  if (request.url === "/e2e/flush" && request.method === "POST") {
    void synchronization.flush().then(
      () => response.end("Flushed"),
      (error: unknown) => {
        response.statusCode = 500;
        response.end(String(error));
      },
    );
    return;
  }
  if (request.url === "/e2e/cleanup-assets" && request.method === "POST") {
    // Mirrors the flush and orphan-image cleanup each repository snapshot operation runs first.
    void (async () => {
      await synchronization.flush();
      response.end(JSON.stringify(await session.cleanupOrphanImageAssets()));
    })().catch((error: unknown) => {
      response.statusCode = 500;
      response.end(String(error));
    });
    return;
  }
  if (request.url !== "/e2e/reopen") {
    host.emit("request", request, response);
    return;
  }
  void (async () => {
    await synchronization.close();
    await session.close();
    session = await openProject(root);
    host = await createE2eHost();
    response.end("Reopened canonical project");
  })().catch((error: unknown) => {
    response.statusCode = 500;
    response.end(String(error));
  });
});
server.on("upgrade", (request, socket, head) => host.emit("upgrade", request, socket, head));
let secured = await createSecuredHost();
const securedServer = createServer((request, response) =>
  secured.host.emit("request", request, response),
);
securedServer.on("upgrade", (request, socket, head) =>
  secured.host.emit("upgrade", request, socket, head),
);
securedServer.listen(4274, "127.0.0.1", () => server.listen(4273, "127.0.0.1"));
process.on("SIGTERM", () => {
  server.close();
  securedServer.close();
  void synchronization.close().then(() => session.close());
  void secured.close();
});

async function temporaryProjectRoot(prefix: string): Promise<string> {
  return join(await mkdtemp(join(directory, prefix)), "project");
}

async function createSecuredHost() {
  const testToken = "e".repeat(43);
  const securedSession = await createProject(await temporaryProjectRoot("security-"), {
    passwordsRequired: true,
  });
  const securedHierarchy = new ProjectHierarchyService(securedSession);
  const notebook = await securedSession.loadNotebook();
  const securedSynchronization = new HostSynchronizationService({
    hierarchy: securedHierarchy,
    projectId: notebook.projectId,
    projectRoot: securedSession.projectRoot,
  });
  const securedAuthentication = await AuthenticationService.open(
    securedSession.projectRoot,
    testToken,
    await ProfileSettingsStore.open(securedSession.projectRoot),
    {
      projectId: notebook.projectId,
      passwordsRequired: readPasswordsRequired(notebook.settings.metadata),
    },
  );
  const connectionUrl = `http://127.0.0.1:4274/#access_token=${securedAuthentication.invitationToken}`;
  const qr = await QRCode.toDataURL(connectionUrl);
  const securedHost = createHostServer({
    authentication: securedAuthentication,
    authenticate: (credential) => securedAuthentication.acceptsCredential(credential),
    hierarchy: securedHierarchy,
    synchronization: securedSynchronization,
    token: testToken,
    webRoot: resolve(process.env.SQUILLPAD_E2E_WEB_ROOT ?? "../web/dist"),
    sharing: () => ({ enabled: true, connections: [{ url: connectionUrl, qr }] }),
  });
  return {
    host: securedHost,
    close: async () => {
      await securedSynchronization.close();
      await securedSession.close();
    },
  };
}

async function createE2eHost() {
  const hierarchy = new ProjectHierarchyService(session);
  const notebook = await session.loadNotebook();
  const lanHostingAvailable = readLanHostingEnabled(notebook.settings.metadata);
  synchronization = new HostSynchronizationService({
    hierarchy,
    projectId: notebook.projectId,
    projectRoot: session.projectRoot,
    sharingEnabled: lanHostingAvailable && sharingEnabled,
    // Short enough for browser checks to observe idle room release.
    idleRoomReleaseMs: 1_000,
    autosaveIntervalSeconds:
      readAutosaveIntervalSeconds(notebook.settings.metadata) ?? DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
    materializePage: async (sectionId, pageId, content) => {
      const gate = saveGate;
      if (gate !== undefined) {
        gate.reached = true;
        await gate.wait;
      }
      await hierarchy.savePageContent(
        sectionId,
        pageId,
        content.canvas,
        content.markdown,
        content.layers,
      );
    },
  });
  return createHostServer({
    hierarchy,
    synchronization,
    ...projectMaintenanceOptions(session, hierarchy, synchronization),
    sharing: () => ({
      available: lanHostingAvailable,
      enabled: lanHostingAvailable && sharingEnabled,
      clientLimit: synchronization.status().clientLimit,
      connectedClients: synchronization.status().connectedClients,
      clientSlotsUsed: synchronization.status().clientSlotsUsed,
      connections: [],
    }),
    setSharingEnabled: async (enabled) => {
      await synchronization.setSharingEnabled(enabled);
      sharingEnabled = enabled;
    },
    onHierarchyMutation: (action, next) => {
      if (action !== "update-autosave-frequency") return;
      const interval = readAutosaveIntervalSeconds(next.notebook.settings.metadata);
      if (interval !== undefined) synchronization.setAutosaveIntervalSeconds(interval);
    },
    setClientLimit: async (limit) => synchronization.setClientLimit(limit),
    allowedOrigins: ["http://127.0.0.1:5273"],
  });
}
