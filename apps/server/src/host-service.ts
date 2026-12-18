import { hostname, networkInterfaces } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import QRCode from "qrcode";

import {
  DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
  DEFAULT_LAN_SHARING_ENABLED,
  readAutosaveIntervalSeconds,
  readEfficiencyMode,
  readLanHostingEnabled,
  readLanSharingDefault,
  readPasswordsRequired,
  type NotebookHierarchy,
  type NotebookManifest,
} from "@squillpad/core-model";
import {
  openProject,
  ProfileSettingsStore,
  ProjectHierarchyService,
  type ProjectSession,
  type OpenProjectOptions,
} from "@squillpad/storage";
import { DEFAULT_CLIENT_LIMIT } from "@squillpad/synchronization";

import { createHostServer } from "./app.js";
import { AuthenticationService } from "./authentication.js";
import { ProjectEvents } from "./project-events.js";
import { HostSynchronizationService } from "./host-synchronization.js";
import { LanAutoOff } from "./lan-auto-off.js";
import { NotebookHealthMonitor, projectMaintenanceOptions } from "./notebook-health.js";
import { RepositorySynchronizationService } from "./repository-synchronization.js";
import { createAccessToken } from "./security.js";
import { consoleLogger, type StructuredLogger } from "./logging.js";

export interface HostConnection {
  readonly url: string;
  readonly qr: string;
}

export interface HostSharing {
  readonly available: boolean;
  readonly enabled: boolean;
  readonly defaultEnabled?: boolean;
  readonly clientLimit?: number;
  readonly connectedClients?: number;
  readonly clientSlotsUsed?: number;
  readonly connectedLanBrowsers?: number;
  readonly connections: readonly HostConnection[];
}

export interface HostServiceOptions {
  readonly projectPath?: string;
  readonly readOnly?: boolean;
  readonly decideCanvasMigration?: OpenProjectOptions["decideCanvasMigration"];
  readonly port?: number;
  readonly webRoot?: string;
  readonly logger?: StructuredLogger;
  /** Overrides the Efficiency-mode LAN auto-off delay; intended for tests. */
  readonly lanAutoOffDelayMs?: number;
}

export interface HostService {
  readonly origin: string;
  readonly authorizedUrl: string;
  readonly port: number;
  readonly projectPath?: string;
  readonly projectId?: string;
  readonly accessToken?: string;
  readonly canvasBackupDirectory?: string;
  readonly sharing: () => HostSharing;
  flush(): Promise<void>;
  close(): Promise<void>;
}

/** Starts one host server and owns its project and synchronization lifecycles. */
export async function startHostService(options: HostServiceOptions = {}): Promise<HostService> {
  const port = options.port ?? 0;
  const canvasRecordEncoding = "compact";
  assertPort(port);
  const allowedOrigins: string[] = ["http://127.0.0.1:5173", "http://localhost:5173"];

  let session: ProjectSession | undefined;
  let notebook: NotebookManifest | undefined;
  let token: string | undefined;
  let profileSettings: ProfileSettingsStore | undefined;
  let synchronization: HostSynchronizationService | undefined;
  let projectEvents: ProjectEvents | undefined;
  let lanAutoOff: LanAutoOff | undefined;
  let server: ReturnType<typeof createHostServer> | undefined;
  let todoTimer: ReturnType<typeof setTimeout> | undefined;
  let rescheduleTodo: (() => void) | undefined;
  let todoStopped = false;
  let todoPass: Promise<void> | undefined;

  try {
    if (options.projectPath !== undefined) {
      session = await openProject(options.projectPath, {
        canvasRecordEncoding,
        readOnly: options.readOnly === true,
        ...(options.decideCanvasMigration === undefined
          ? {}
          : { decideCanvasMigration: options.decideCanvasMigration }),
      });
    }
    notebook = session === undefined ? undefined : await session.loadNotebook();
    const projectOpen = session !== undefined && notebook !== undefined;
    const readOnly = session?.readOnly === true;
    const lanHostingAvailable =
      !readOnly && notebook !== undefined && readLanHostingEnabled(notebook.settings.metadata);
    profileSettings =
      projectOpen && !readOnly ? await ProfileSettingsStore.open(session!.projectRoot) : undefined;
    const defaultSharingEnabled = projectOpen
      ? (readLanSharingDefault(notebook!.settings.metadata) ?? DEFAULT_LAN_SHARING_ENABLED)
      : false;
    token = projectOpen ? createAccessToken() : undefined;
    let projectName = notebook?.title ?? "";
    let sharing: HostSharing = lanHostingAvailable
      ? {
          available: true,
          enabled: defaultSharingEnabled,
          defaultEnabled: defaultSharingEnabled,
          clientLimit: DEFAULT_CLIENT_LIMIT,
          connectedClients: 0,
          clientSlotsUsed: 1,
          connections: [],
        }
      : { available: false, enabled: false, connections: [] };
    const authentication =
      session === undefined || token === undefined || notebook === undefined
        ? undefined
        : await AuthenticationService.open(session.projectRoot, token, profileSettings, {
            projectId: notebook.projectId,
            passwordsRequired: readPasswordsRequired(notebook.settings.metadata),
          });
    projectEvents =
      authentication === undefined
        ? undefined
        : new ProjectEvents({
            onLanBrowsersChange: (remoteBrowsers) => lanAutoOff?.update({ remoteBrowsers }),
          });
    profileSettings?.onChange((username, domain) => {
      projectEvents?.invalidate([domain], username);
      if (domain === "todo") rescheduleTodo?.();
    });
    const hierarchy = session === undefined ? undefined : new ProjectHierarchyService(session);
    const health =
      session === undefined
        ? undefined
        : new NotebookHealthMonitor(
            session,
            () => synchronization,
            () => projectEvents?.invalidate(["health"]),
          );
    synchronization =
      readOnly || session === undefined || hierarchy === undefined || notebook === undefined
        ? undefined
        : new HostSynchronizationService({
            hierarchy,
            projectId: notebook.projectId,
            projectRoot: session.projectRoot,
            canvasRecordEncoding,
            sharingEnabled: sharing.enabled,
            onProjectChange: (domains) => projectEvents?.invalidate(domains),
            onHealthChange: (change) => health?.invalidate(change),
            autosaveIntervalSeconds:
              readAutosaveIntervalSeconds(notebook.settings.metadata) ??
              DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
            ...(options.logger === undefined ? {} : { logger: options.logger }),
          });
    await synchronization?.ready();
    const projectSession = session;
    const repositorySynchronization: RepositorySynchronizationService | undefined =
      projectSession === undefined || synchronization === undefined || hierarchy === undefined
        ? undefined
        : new RepositorySynchronizationService({
            projectRoot: projectSession.projectRoot,
            canvasRecordEncoding,
            flushCanonical: () => synchronization!.flush(),
            flushProfileSettings: () => profileSettings?.flush() ?? Promise.resolve(),
            cleanupOrphanImageAssets: () => projectSession.cleanupOrphanImageAssets(),
            reloadCanonical: async (projectId) => {
              try {
                const restored = await projectSession.loadNotebook();
                projectName = restored.title;
                lanAutoOff?.update({
                  efficiencyMode: readEfficiencyMode(restored.settings.metadata),
                });
                await authentication?.updatePasswordPolicy(
                  readPasswordsRequired(restored.settings.metadata),
                  () => Promise.resolve(),
                );
                await synchronization!.reloadCanonicalProject(projectId);
                await profileSettings?.reload();
              } finally {
                // Publish after the repository operation releases its canonical/profile gates,
                // including when canonical files were replaced but reloading them failed.
                void repositorySynchronization?.settled().then(() => {
                  rescheduleTodo?.();
                  projectEvents?.invalidate([
                    "hierarchy",
                    "sharing",
                    "activity",
                    "persistence",
                    "health",
                    "templates",
                    "profiles",
                    "profile",
                    "todo",
                    "repository",
                  ]);
                });
              }
            },
            beginExclusiveProfileOperation: async () =>
              profileSettings === undefined
                ? () => undefined
                : profileSettings.beginRepositoryOperation(),
            beginExclusiveCanonicalOperation: async () => {
              const release = await synchronization!.beginRepositoryOperation();
              try {
                await hierarchy.settled();
                return release;
              } catch (error) {
                release();
                throw error;
              }
            },
          });

    let closePromise: Promise<void> | undefined;
    const close = (notifyClients = false): Promise<void> => {
      if (closePromise !== undefined) return closePromise;
      closePromise = (async () => {
        let failure: unknown;
        try {
          todoStopped = true;
          clearTimeout(todoTimer);
          lanAutoOff?.close();
          health?.close();
          projectEvents?.close(notifyClients);
          await todoPass;
          await repositorySynchronization?.settled();
          await synchronization?.close({ notifyClients });
          await profileSettings?.flush();
        } catch (error) {
          failure = error;
        }
        try {
          if (server !== undefined) await closeServer(server);
        } catch (error) {
          failure ??= error;
        }
        try {
          await session?.close();
        } catch (error) {
          failure ??= error;
        }
        if (failure !== undefined) {
          if (failure instanceof Error) throw failure;
          throw new Error("Host close failed with a non-Error value");
        }
      })();
      return closePromise;
    };

    let sharingTransition: Promise<void> = Promise.resolve();
    const makeConnections = async (connectionPort: number): Promise<readonly HostConnection[]> => {
      if (authentication === undefined) return [];
      const connections = await Promise.all(
        discoverLanAddresses().map(async (host) => {
          const connectionOrigin = `http://${host}:${connectionPort}`;
          if (!allowedOrigins.includes(connectionOrigin)) allowedOrigins.push(connectionOrigin);
          const url = `${connectionOrigin}/#access_token=${authentication.invitationToken}`;
          return {
            url,
            qr: await QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 4 }),
          };
        }),
      );
      return connections;
    };
    const queueSharingTransition = async (change: () => Promise<void> | void): Promise<void> => {
      const transition = sharingTransition.then(change);
      sharingTransition = transition.catch(() => undefined);
      await transition;
    };
    const disableSharing = async (): Promise<void> => {
      sharing = { ...sharing, enabled: false, connections: [] };
      lanAutoOff?.update({ sharingEnabled: false });
      projectEvents?.disconnectRemote();
      projectEvents?.invalidate(["sharing"]);
      await synchronization?.setSharingEnabled(false);
    };
    const setSharingEnabled = (enabled: boolean): Promise<void> =>
      queueSharingTransition(async () => {
        if (!projectOpen) throw new Error("LAN sharing requires an open project");
        if (sharing.enabled === enabled) return;
        if (!enabled) {
          await disableSharing();
          return;
        }
        const address = server?.address();
        if (address === undefined || address === null || typeof address === "string") {
          throw new Error("The host is not listening");
        }
        const connections = await makeConnections(address.port);
        await synchronization?.setSharingEnabled(true);
        sharing = { ...sharing, enabled: true, connections };
        lanAutoOff?.update({ sharingEnabled: true });
        projectEvents?.invalidate(["sharing"]);
      });
    if (lanHostingAvailable) {
      lanAutoOff = new LanAutoOff({
        ...(options.lanAutoOffDelayMs === undefined ? {} : { delayMs: options.lanAutoOffDelayMs }),
        // Revalidated in sharing order, so an admitted browser or manual change wins the race.
        expire: (stillDue) =>
          queueSharingTransition(async () => {
            if (!stillDue() || closePromise !== undefined || !sharing.enabled) return;
            await disableSharing();
          }),
        onError: (error) =>
          (options.logger ?? consoleLogger).warn("lan-sharing-auto-disable-failed", {
            error: error instanceof Error ? error.message : String(error),
          }),
      });
    }
    const setClientLimit = (limit: number): Promise<void> =>
      queueSharingTransition(() => {
        if (!projectOpen || synchronization === undefined) {
          throw new Error("Client limits require an open project");
        }
        synchronization.setClientLimit(limit);
        sharing = { ...sharing, clientLimit: limit };
        projectEvents?.invalidate(["sharing"]);
      });
    const onHierarchyMutation = (action: string, next: NotebookManifest | undefined): void => {
      if (next === undefined) return;
      projectName = next.title;
      projectEvents?.invalidate(["hierarchy", "activity", "health", "persistence"]);
      if (
        [
          "save-card-template",
          "delete-card-template",
          "save-markdown-template",
          "delete-markdown-template",
          "import-project-settings",
        ].includes(action)
      ) {
        projectEvents?.invalidate(["templates"]);
      }
      if (
        lanHostingAvailable &&
        (action === "update-lan-sharing-default" || action === "import-project-settings")
      ) {
        sharing = {
          ...sharing,
          defaultEnabled:
            readLanSharingDefault(next.settings.metadata) ?? DEFAULT_LAN_SHARING_ENABLED,
        };
        projectEvents?.invalidate(["sharing"]);
      }
      if (action === "update-autosave-frequency" || action === "import-project-settings") {
        synchronization?.setAutosaveIntervalSeconds(
          readAutosaveIntervalSeconds(next.settings.metadata) ?? DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
        );
      }
      if (action === "update-efficiency-mode" || action === "import-project-settings") {
        lanAutoOff?.update({ efficiencyMode: readEfficiencyMode(next.settings.metadata) });
      }
    };
    const defaultWebRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
    const currentSharing = (): HostSharing => {
      if (!sharing.available) return sharing;
      const synchronizationStatus = synchronization?.status();
      return {
        ...sharing,
        connectedLanBrowsers: projectEvents?.connectedLanBrowsers ?? 0,
        ...(synchronizationStatus === undefined
          ? {}
          : {
              clientLimit: synchronizationStatus.clientLimit,
              connectedClients: synchronizationStatus.connectedClients,
              clientSlotsUsed: synchronizationStatus.clientSlotsUsed,
            }),
      };
    };
    server = createHostServer({
      readOnly,
      ...(projectEvents === undefined ? {} : { projectEvents }),
      ...(token === undefined ? {} : { token }),
      ...(authentication === undefined
        ? {}
        : {
            authentication,
            authenticate: (credential) => authentication.acceptsCredential(credential),
          }),
      allowedOrigins,
      sharing: currentSharing,
      hello: () =>
        sharing.enabled && authentication !== undefined
          ? {
              service: "squillpad",
              version: 1,
              projectName,
              machineName: hostname(),
              passwordsRequired: authentication.passwordsRequired,
            }
          : undefined,
      ...(projectOpen
        ? {
            sharingEnabled: () => sharing.enabled,
            ...(lanHostingAvailable ? { setSharingEnabled, setClientLimit } : {}),
            onHierarchyMutation: (action: string, next: NotebookHierarchy) => {
              onHierarchyMutation(action, next.notebook);
            },
          }
        : {}),
      ...(hierarchy === undefined ? {} : { hierarchy }),
      ...(projectSession === undefined
        ? {}
        : projectMaintenanceOptions(projectSession, hierarchy, synchronization, health)),
      ...(synchronization === undefined ? {} : { synchronization }),
      ...(repositorySynchronization === undefined ? {} : { repositorySynchronization }),
      stopHosting: () => close(true),
      webRoot: options.webRoot ?? defaultWebRoot,
    });
    await listen(server, port, lanHostingAvailable ? "0.0.0.0" : "127.0.0.1");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing host address");
    const actualPort = address.port;
    const origin = `http://127.0.0.1:${actualPort}`;
    if (projectOpen && sharing.enabled) {
      sharing = { ...sharing, connections: await makeConnections(actualPort) };
    }
    lanAutoOff?.update({
      efficiencyMode: notebook !== undefined && readEfficiencyMode(notebook.settings.metadata),
      sharingEnabled: sharing.enabled,
      remoteBrowsers: projectEvents?.connectedLanBrowsers ?? 0,
    });

    if (profileSettings !== undefined) {
      const settings = profileSettings;
      rescheduleTodo = () => {
        clearTimeout(todoTimer);
        if (todoStopped || todoPass !== undefined) return;
        const deadline = settings.nextScheduledTodoClear();
        if (deadline === undefined) return;
        const checkDeadline = () => {
          if (todoStopped) return;
          const remaining = deadline - Date.now();
          if (remaining > 0) {
            // Check only the clock while waiting, including after sleep or a clock adjustment.
            todoTimer = setTimeout(checkDeadline, Math.min(remaining, 60_000));
            todoTimer.unref();
            return;
          }
          todoPass = settings.clearScheduledTodos().then(
            () => {
              todoPass = undefined;
              rescheduleTodo?.();
            },
            (error: unknown) => {
              todoPass = undefined;
              if (todoStopped) return;
              if (
                !(error instanceof Error && error.message.includes("Repository snapshot operation"))
              )
                (options.logger ?? consoleLogger).warn("todo-scheduled-clear-failed", {
                  error: error instanceof Error ? error.message : String(error),
                });
              todoTimer = setTimeout(() => rescheduleTodo?.(), 5_000);
              todoTimer.unref();
            },
          );
        };
        checkDeadline();
      };
      rescheduleTodo();
    }
    const flush = async (): Promise<void> => {
      await repositorySynchronization?.settled();
      await synchronization?.flush();
      await profileSettings?.flush();
    };

    return {
      origin,
      authorizedUrl: token === undefined ? origin : `${origin}/#access_token=${token}`,
      port: actualPort,
      ...(session === undefined ? {} : { projectPath: session.projectRoot }),
      ...(session?.canvasBackupDirectory === undefined
        ? {}
        : { canvasBackupDirectory: session.canvasBackupDirectory }),
      ...(notebook === undefined ? {} : { projectId: notebook.projectId }),
      ...(token === undefined ? {} : { accessToken: token }),
      sharing: currentSharing,
      flush,
      close,
    };
  } catch (error) {
    lanAutoOff?.close();
    projectEvents?.close();
    todoStopped = true;
    clearTimeout(todoTimer);
    await todoPass;
    await synchronization?.close().catch(() => undefined);
    if (server !== undefined) await closeServer(server).catch(() => undefined);
    await session?.close().catch(() => undefined);
    throw error;
  }
}

function discoverLanAddresses(): readonly string[] {
  return [
    ...new Set(
      Object.values(networkInterfaces()).flatMap((entries) =>
        (entries ?? [])
          .filter((entry) => entry.family === "IPv4" && !entry.internal)
          .map((entry) => entry.address),
      ),
    ),
  ];
}

function assertPort(port: number): void {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("Invalid host port");
  }
}

async function listen(
  server: ReturnType<typeof createHostServer>,
  port: number,
  host: string,
): Promise<void> {
  await new Promise<void>((resolveListen, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      resolveListen();
    });
  });
}

async function closeServer(server: ReturnType<typeof createHostServer>): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolveClose, reject) => {
    server.close((error) => (error === undefined ? resolveClose() : reject(error)));
    server.closeAllConnections();
  });
}
