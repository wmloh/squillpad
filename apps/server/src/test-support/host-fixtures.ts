import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

import type {
  InkCanvasRecord,
  MarkdownCanvasRecord,
  ShapeCanvasRecord,
} from "@squillpad/core-model";
import {
  createProject,
  ProjectHierarchyService,
  type CreateProjectOptions,
  type ProjectSession,
} from "@squillpad/storage";
import { createPageDocument, PageSyncClient } from "@squillpad/synchronization";

import { createHostServer, type HostServerOptions } from "../app.js";
import {
  HostSynchronizationService,
  type HostSynchronizationOptions,
} from "../host-synchronization.js";

export const MARKDOWN_ID = "323e4567-e89b-42d3-a456-426614174002";
export const INK_ID = "423e4567-e89b-42d3-a456-426614174003";
export const PASSPHRASE = "a secure passphrase";

const cleanups: (() => unknown)[] = [];

/** Registers a cleanup that `releaseTestResources` runs after the current test. */
export function onTestCleanup(cleanup: () => unknown): void {
  cleanups.push(cleanup);
}

/** Releases registered resources newest first; call it from `afterEach`. */
export async function releaseTestResources(): Promise<void> {
  let failure: unknown;
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup();
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure instanceof Error) throw failure;
  if (failure !== undefined) throw new Error("Test cleanup failed", { cause: failure });
}

/** Creates a temporary directory that is removed after the test. */
export async function temporaryDirectory(prefix = "squillpad-server-"): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  onTestCleanup(() =>
    rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );
  return directory;
}

export interface DisposableProject {
  readonly directory: string;
  readonly root: string;
  readonly session: ProjectSession;
  readonly hierarchy: ProjectHierarchyService;
  readonly projectId: string;
  readonly sectionId: string;
  readonly pageId: string;
}

/** Creates an open starter project whose session and files are removed after the test. */
export async function disposableProject(
  options: CreateProjectOptions = {},
): Promise<DisposableProject> {
  const directory = await temporaryDirectory();
  const root = join(directory, "project");
  const session = await createProject(root, options);
  onTestCleanup(() => session.close());
  const hierarchy = new ProjectHierarchyService(session);
  const tree = await hierarchy.load();
  const section = tree.sections[0];
  const page = section?.pages[0];
  if (section === undefined || page === undefined) throw new Error("Missing starter page");
  return {
    directory,
    root,
    session,
    hierarchy,
    projectId: tree.notebook.projectId,
    sectionId: section.manifest.id,
    pageId: page.id,
  };
}

/** Starts a ready synchronization service for a project and closes it after the test. */
export async function hostSynchronization(
  project: DisposableProject,
  options: Partial<HostSynchronizationOptions> = {},
): Promise<HostSynchronizationService> {
  const synchronization = new HostSynchronizationService({
    hierarchy: project.hierarchy,
    projectId: project.projectId,
    projectRoot: project.root,
    ...options,
  });
  onTestCleanup(() => synchronization.close());
  await synchronization.ready();
  return synchronization;
}

/** Listens on an ephemeral loopback port and returns the HTTP origin. */
export async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestCleanup(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Missing server address");
  return `http://127.0.0.1:${address.port}`;
}

/** Creates and starts a host server, returning its HTTP origin. */
export function startServer(options: HostServerOptions = {}): Promise<string> {
  return listen(createHostServer(options));
}

/** Registers a profile with the host token and returns its session cookie. */
export async function registerProfile(
  base: string,
  token: string,
  username: string,
  password = PASSPHRASE,
): Promise<string> {
  const response = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (response.status !== 201 || cookie === undefined) {
    throw new Error(`Profile registration failed with status ${response.status}`);
  }
  return cookie;
}

/** Posts a JSON request to a host endpoint. */
export function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export interface LiveClientTarget {
  readonly url: string;
  readonly projectId: string;
  readonly pageId: string;
  readonly synchronizationGeneration: string;
  readonly accessToken?: string;
  /** Extra upgrade headers, such as a profile session cookie. */
  readonly headers?: Record<string, string>;
}

/** Connects a Node page client that is destroyed after the test. */
export function liveClient(target: LiveClientTarget): PageSyncClient {
  const headers = target.headers;
  const Socket =
    headers === undefined
      ? WebSocket
      : class extends WebSocket {
          constructor(address: string, protocols?: string | string[]) {
            super(address, protocols, { headers });
          }
        };
  const value = new PageSyncClient({
    document: createPageDocument(),
    projectId: target.projectId,
    pageId: target.pageId,
    synchronizationGeneration: target.synchronizationGeneration,
    serverUrl: target.url,
    disableIndexedDb: true,
    WebSocketPolyfill: Socket as unknown as typeof globalThis.WebSocket,
    ...(target.accessToken === undefined ? {} : { accessToken: target.accessToken }),
  });
  onTestCleanup(() => {
    value.destroy();
    value.document.destroy();
  });
  return value;
}

/** Resolves when a client reports synchronization, or rejects when its socket closes. */
export function synced(value: PageSyncClient): Promise<void> {
  if (value.status === "synchronized") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () =>
        reject(
          new Error(
            `Client did not synchronize (${value.status}, connected=${value.provider.wsconnected}, connecting=${value.provider.wsconnecting}, url=${value.provider.url})`,
          ),
        ),
      4_000,
    );
    value.provider.on("closed", (event: { code: number; reason: string }) => {
      clearTimeout(timeout);
      reject(new Error(`Synchronization closed (${event.code}): ${event.reason}`));
    });
    const unsubscribe = value.subscribe((status) => {
      if (status !== "synchronized") return;
      clearTimeout(timeout);
      unsubscribe();
      resolve();
    });
  });
}

/** Polls a condition until it holds or four seconds pass. */
export async function eventually(check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!(await check())) {
    if (Date.now() >= deadline) throw new Error("Condition did not become true");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Resolves with the HTTP status of a WebSocket upgrade that must be refused. */
export function rejectedSocket(
  url: string,
  headers: Record<string, string> = {},
  protocols: string[] = [],
): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, protocols, { headers });
    socket.on("unexpected-response", (_request, response) => {
      response.resume();
      socket.terminate();
      resolve(response.statusCode ?? 0);
    });
    socket.on("open", () => {
      socket.terminate();
      reject(new Error("Rejected connection unexpectedly opened"));
    });
    socket.on("error", () => undefined);
  });
}

export function markdownRecord(
  overrides: Partial<MarkdownCanvasRecord> = {},
): MarkdownCanvasRecord {
  const id = overrides.id ?? MARKDOWN_ID;
  return {
    id,
    kind: "markdown",
    position: [0, 0],
    z: 0,
    width: 320,
    height: 160,
    source: `markdown/${id}.md`,
    ...overrides,
  };
}

export function inkRecord(overrides: Partial<InkCanvasRecord> = {}): InkCanvasRecord {
  return {
    id: INK_ID,
    kind: "ink",
    position: [0, 20],
    z: 1,
    points: [
      [0, 0],
      [20, 10],
    ],
    style: { color: "#000000", width: 3, opacity: 1, highlighter: false },
    ...overrides,
  };
}

export function lineRecord(overrides: Partial<ShapeCanvasRecord> = {}): ShapeCanvasRecord {
  return {
    id: "523e4567-e89b-42d3-a456-426614174004",
    kind: "shape",
    position: [20, 30],
    z: 0,
    geometry: { kind: "line", start: [0, 0], end: [100, 80] },
    style: { strokeColor: "#111111", strokeWidth: 2, fillColor: null, opacity: 1 },
    ...overrides,
  };
}
