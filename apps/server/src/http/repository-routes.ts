import type { IncomingMessage, ServerResponse } from "node:http";

import {
  InvalidSnapshotError,
  RemoteSnapshotFormatError,
  type RepositoryMergePageOverride,
  type RepositorySynchronizationService,
} from "../repository-synchronization.js";
import type { HostRoute } from "./host-route.js";
import {
  assertId,
  errorMessage,
  optionalString,
  readJsonObject,
  requiredArray,
  requiredString,
  requiredStringArray,
  sendJson,
  type JsonBody,
} from "./request-io.js";

const SMALL_BODY_BYTES = 64 * 1024;

/** Git-backed snapshot synchronization, history and conflict review, on the host only. */
export const repositoryRoutes: HostRoute = {
  matches: (url) => url.startsWith("/api/repository-sync"),
  hostTokenRequired: "Repository synchronization is available only on the host",
  handle: (request, response, { options }) =>
    handleRepositorySynchronization(request, response, options.repositorySynchronization),
};

type RepositoryEndpoint = (
  synchronization: RepositorySynchronizationService,
  request: IncomingMessage,
) => Promise<unknown>;

const readEndpoints = new Map<string, RepositoryEndpoint>([
  ["/api/repository-sync/status", (synchronization) => synchronization.status()],
  ["/api/repository-sync/check", (synchronization) => synchronization.check()],
  [
    "/api/repository-sync/comparison",
    async (synchronization) =>
      (await synchronization.status()).configured
        ? { configured: true, ...(await synchronization.comparison()) }
        : { configured: false },
  ],
  [
    "/api/repository-sync/history",
    async (synchronization) => ({ commits: await synchronization.history() }),
  ],
]);

const commandEndpoints = new Map<string, RepositoryEndpoint>([
  [
    "/api/repository-sync/configure",
    withBody((synchronization, body) =>
      synchronization.configure(
        requiredString(body, "url"),
        optionalString(body, "note"),
        optionalString(body, "confirmation"),
      ),
    ),
  ],
  [
    "/api/repository-sync/run",
    withBody((synchronization, body) =>
      synchronization.synchronize(
        optionalString(body, "note"),
        optionalString(body, "confirmation"),
      ),
    ),
  ],
  [
    "/api/repository-sync/page-state",
    withBody((synchronization, body) =>
      synchronization.pageSnapshotState(
        requiredString(body, "sectionId"),
        requiredString(body, "pageId"),
      ),
    ),
  ],
  [
    "/api/repository-sync/apply-remote",
    withBody((synchronization, body) =>
      synchronization.applyRemoteSnapshot(
        requiredString(body, "localCommit"),
        requiredString(body, "remoteCommit"),
      ),
    ),
  ],
  [
    "/api/repository-sync/merge/preview",
    withBody((synchronization, body) =>
      synchronization.mergePreview(
        requiredString(body, "localCommit"),
        requiredString(body, "remoteCommit"),
      ),
    ),
  ],
  [
    "/api/repository-sync/merge/page",
    withBody((synchronization, body) =>
      synchronization.mergeCandidatePage(
        requiredString(body, "candidateId"),
        requiredString(body, "sectionId"),
        requiredString(body, "pageId"),
      ),
    ),
  ],
  [
    "/api/repository-sync/merge/apply",
    // Edited pages can be large, so this body uses the default JSON limit.
    withBody(
      (synchronization, body) =>
        synchronization.applyMergeCandidate(
          requiredString(body, "candidateId"),
          requiredString(body, "localCommit"),
          requiredString(body, "remoteCommit"),
          mergePageOverrides(body),
          requiredStringArray(body, "resolvedConflictPaths"),
        ),
      "page-content",
    ),
  ],
  [
    "/api/repository-sync/resolve",
    withBody((synchronization, body) => {
      const choice = requiredString(body, "choice");
      if (choice !== "local" && choice !== "remote") {
        throw new Error("choice must be local or remote");
      }
      return synchronization.resolveConflict(
        choice,
        requiredString(body, "localCommit"),
        requiredString(body, "remoteCommit"),
      );
    }),
  ],
  [
    "/api/repository-sync/force-push",
    withBody((synchronization, body) =>
      synchronization.forcePublishLocal(
        requiredString(body, "remoteCommit"),
        optionalString(body, "confirmation"),
      ),
    ),
  ],
  [
    "/api/repository-sync/history/snapshot",
    withBody((synchronization, body) =>
      synchronization.historicalSnapshot(
        requiredString(body, "commit"),
        optionalString(body, "compareTo"),
      ),
    ),
  ],
  [
    "/api/repository-sync/history/page",
    withBody((synchronization, body) =>
      synchronization.historicalPage(
        requiredString(body, "commit"),
        requiredString(body, "sectionId"),
        requiredString(body, "pageId"),
      ),
    ),
  ],
  [
    "/api/repository-sync/history/prune",
    withBody((synchronization, body) =>
      synchronization.pruneInvalidSnapshots(optionalString(body, "confirmation")),
    ),
  ],
  [
    "/api/repository-sync/history/restore",
    withBody((synchronization, body) =>
      synchronization.restore(
        requiredString(body, "commit"),
        requiredString(body, "head"),
        optionalString(body, "confirmation"),
      ),
    ),
  ],
]);

async function handleRepositorySynchronization(
  request: IncomingMessage,
  response: ServerResponse,
  synchronization: RepositorySynchronizationService | undefined,
): Promise<void> {
  if (synchronization === undefined) {
    sendJson(response, 503, {
      error: "Open a project on this host before configuring GitHub sync",
    });
    return;
  }
  const url = request.url ?? "";
  const endpoint =
    request.method === "GET"
      ? readEndpoints.get(url)
      : request.method === "POST"
        ? commandEndpoints.get(url)
        : undefined;
  if (endpoint === undefined) {
    sendJson(response, 404, { error: "Not found" });
    return;
  }
  try {
    sendJson(response, 200, await endpoint(synchronization, request));
  } catch (error) {
    sendJson(response, 400, {
      error: errorMessage(error),
      ...(error instanceof RemoteSnapshotFormatError
        ? { remoteSnapshotInvalid: { remoteCommit: error.remoteCommit } }
        : {}),
      ...(error instanceof InvalidSnapshotError
        ? { invalidSnapshot: { commit: error.commit } }
        : {}),
    });
  }
}

function withBody(
  run: (synchronization: RepositorySynchronizationService, body: JsonBody) => Promise<unknown>,
  size: "small" | "page-content" = "small",
): RepositoryEndpoint {
  return async (synchronization, request) =>
    run(
      synchronization,
      size === "small"
        ? await readJsonObject(request, SMALL_BODY_BYTES)
        : await readJsonObject(request),
    );
}

function mergePageOverrides(body: JsonBody): readonly RepositoryMergePageOverride[] {
  return requiredArray(body, "pages").map((value, index) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error(`pages[${index}] must be an object`);
    }
    const override = value as Record<string, unknown>;
    const sectionId = override.sectionId;
    const pageId = override.pageId;
    if (typeof sectionId !== "string" || typeof pageId !== "string") {
      throw new Error(`pages[${index}] must contain sectionId and pageId strings`);
    }
    assertId(sectionId);
    assertId(pageId);
    if (
      typeof override.page !== "object" ||
      override.page === null ||
      Array.isArray(override.page)
    ) {
      throw new Error(`pages[${index}].page must be an object`);
    }
    return { sectionId, pageId, page: override.page };
  });
}
