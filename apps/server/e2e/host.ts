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
import { NotebookHealthMonitor, projectMaintenanceOptions } from "../src/notebook-health.js";
import { AuthenticationService } from "../src/authentication.js";
import { ProjectEvents } from "../src/project-events.js";
import { HostSynchronizationService } from "../src/host-synchronization.js";
import { canvasBaselineStorage, seedCanvasBaseline } from "./canvas-baseline.js";

const directory = resolve("../../.squillpad-runtime/e2e");
const canvasRecordEncoding =
  process.env.SQUILLPAD_CANVAS_FORMAT === "compact" ? "compact" : "legacy";
const lanAddress = process.env.SQUILLPAD_E2E_LAN_ADDRESS;
const lanToken = process.env.SQUILLPAD_E2E_LAN_TOKEN;
if (lanAddress !== undefined && lanToken === undefined) {
  throw new Error("SQUILLPAD_E2E_LAN_TOKEN is required for the LAN test listener");
}
await mkdir(directory, { recursive: true });
let root = await temporaryProjectRoot("phase6-");
let session = await createE2eProject();
let synchronization!: HostSynchronizationService;
let localProjectEvents: ProjectEvents | undefined;
let sharingEnabled = true;
let saveGate:
  | { reached: boolean; release: () => void; fail: () => void; wait: Promise<void> }
  | undefined;
let baselineSeed: Awaited<ReturnType<typeof seedCanvasBaseline>> | undefined;
const baselineKnownIds = new Set<string>();
const baselineWrites: Record<string, number> = {};
let lanHost: ReturnType<typeof createHostServer> | undefined;
let host = await createE2eHost();
const server = createServer((request, response) => {
  if (request.url === "/e2e/reset" && request.method === "POST") {
    // Gives the next browser case its own notebook, secured project and default host settings.
    void (async () => {
      saveGate?.release();
      saveGate = undefined;
      baselineSeed = undefined;
      baselineKnownIds.clear();
      for (const id of Object.keys(baselineWrites)) delete baselineWrites[id];
      localProjectEvents?.close();
      await synchronization.close();
      await session.close();
      await secured.close();
      root = await temporaryProjectRoot("phase6-");
      session = await createE2eProject();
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
  if (request.url === "/e2e/canvas-baseline" && process.env.SQUILLPAD_CANVAS_BASELINE === "1") {
    void (async () => {
      if (request.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        baselineSeed = await seedCanvasBaseline(
          session,
          JSON.parse(Buffer.concat(chunks).toString()),
        );
        const seeded = await session.loadPage(baselineSeed.sectionId, baselineSeed.pageIds[0]!);
        for (const { id } of seeded.canvas) baselineKnownIds.add(id);
      }
      if (baselineSeed === undefined) throw new Error("Seed the fixture before measuring");
      const storage = await canvasBaselineStorage(session, baselineSeed);
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ ...storage, canonicalWrites: baselineWrites }));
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
    localProjectEvents?.close(false);
    await synchronization.close();
    await session.close();
    session = await openProject(root, { canvasRecordEncoding });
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
const lanServer =
  lanAddress === undefined
    ? undefined
    : createServer((request, response) => lanHost!.emit("request", request, response));
lanServer?.on("upgrade", (request, socket, head) =>
  lanHost!.emit("upgrade", request, socket, head),
);
if (lanAddress !== undefined) lanServer?.listen(4273, lanAddress);
securedServer.listen(4274, "127.0.0.1", () => server.listen(4273, "127.0.0.1"));
process.on("SIGTERM", () => {
  server.close();
  securedServer.close();
  lanServer?.close();
  localProjectEvents?.close();
  void synchronization.close().then(() => session.close());
  void secured.close();
});

async function temporaryProjectRoot(prefix: string): Promise<string> {
  return join(await mkdtemp(join(directory, prefix)), "project");
}

async function createE2eProject() {
  const created = await createProject(root);
  if (canvasRecordEncoding === "legacy") return created;
  await created.close();
  return openProject(root, { canvasRecordEncoding, decideCanvasMigration: () => "migrate" });
}

async function createSecuredHost() {
  const testToken = "e".repeat(43);
  const securedSession = await createProject(await temporaryProjectRoot("security-"), {
    passwordsRequired: true,
  });
  const securedHierarchy = new ProjectHierarchyService(securedSession);
  const notebook = await securedSession.loadNotebook();
  const projectEvents = new ProjectEvents();
  const securedSynchronization = new HostSynchronizationService({
    hierarchy: securedHierarchy,
    projectId: notebook.projectId,
    projectRoot: securedSession.projectRoot,
    onProjectChange: (domains) => projectEvents.invalidate(domains),
  });
  const profileSettings = await ProfileSettingsStore.open(securedSession.projectRoot);
  profileSettings.onChange((username, domain) => projectEvents.invalidate([domain], username));
  const securedAuthentication = await AuthenticationService.open(
    securedSession.projectRoot,
    testToken,
    profileSettings,
    {
      projectId: notebook.projectId,
      passwordsRequired: readPasswordsRequired(notebook.settings.metadata),
    },
  );
  const connectionUrl = `http://127.0.0.1:4274/#access_token=${securedAuthentication.invitationToken}`;
  const qr = await QRCode.toDataURL(connectionUrl);
  const securedHost = createHostServer({
    projectEvents,
    onHierarchyMutation: () => projectEvents.invalidate(["hierarchy", "health", "activity"]),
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
      projectEvents.close();
      await securedSynchronization.close();
      await securedSession.close();
    },
  };
}

async function createE2eHost() {
  const hierarchy = new ProjectHierarchyService(session);
  const saveLivePageContent = hierarchy.saveLivePageContent.bind(hierarchy);
  hierarchy.saveLivePageContent = async (sectionId, pageId, content, options) => {
    const gate = saveGate;
    if (gate !== undefined) {
      gate.reached = true;
      await gate.wait;
    }
    const started = baselineSeed?.pageIds[0] === pageId ? performance.now() : undefined;
    const saved = await saveLivePageContent(sectionId, pageId, content, options);
    if (started !== undefined) {
      const writeMs = performance.now() - started;
      for (const { id } of content.canvas) {
        if (!baselineKnownIds.has(id)) baselineWrites[id] = writeMs;
        baselineKnownIds.add(id);
      }
    }
    return saved;
  };
  const notebook = await session.loadNotebook();
  const lanHostingAvailable = readLanHostingEnabled(notebook.settings.metadata);
  const projectEvents = new ProjectEvents();
  localProjectEvents = projectEvents;
  const health = new NotebookHealthMonitor(
    session,
    () => synchronization,
    () => projectEvents.invalidate(["health"]),
  );
  synchronization = new HostSynchronizationService({
    hierarchy,
    projectId: notebook.projectId,
    projectRoot: session.projectRoot,
    canvasRecordEncoding,
    sharingEnabled: lanHostingAvailable && sharingEnabled,
    onProjectChange: (domains) => projectEvents.invalidate(domains),
    onHealthChange: (change) => health.invalidate(change),
    // Short enough for browser checks to observe idle room release.
    idleRoomReleaseMs: 1_000,
    autosaveIntervalSeconds:
      readAutosaveIntervalSeconds(notebook.settings.metadata) ?? DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
  });
  const hostOptions = {
    projectEvents,
    hierarchy,
    synchronization,
    ...projectMaintenanceOptions(session, hierarchy, synchronization, health),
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
      if (!enabled) projectEvents.disconnectRemote();
      projectEvents.invalidate(["sharing"]);
    },
    onHierarchyMutation: (action, next) => {
      projectEvents.invalidate(["hierarchy", "activity", "health", "persistence"]);
      if (action === "update-lan-sharing-default") projectEvents.invalidate(["sharing"]);
      if (action !== "update-autosave-frequency") return;
      const interval = readAutosaveIntervalSeconds(next.notebook.settings.metadata);
      if (interval !== undefined) synchronization.setAutosaveIntervalSeconds(interval);
    },
    setClientLimit: async (limit) => synchronization.setClientLimit(limit),
    allowedOrigins: ["http://127.0.0.1:5273"],
  } satisfies Parameters<typeof createHostServer>[0];
  if (lanAddress !== undefined && lanToken !== undefined) {
    lanHost = createHostServer({
      ...hostOptions,
      token: lanToken,
      sharingEnabled: () => lanHostingAvailable && sharingEnabled,
      allowedOrigins: [`http://${lanAddress}:4273`],
      webRoot: resolve(process.env.SQUILLPAD_E2E_WEB_ROOT ?? "../web/dist"),
    });
  }
  return createHostServer(hostOptions);
}
