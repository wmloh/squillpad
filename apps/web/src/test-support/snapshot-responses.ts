import type {
  RepositoryCommitSummary,
  RepositorySynchronizationComparison,
  RepositorySynchronizationStatus,
} from "@squillpad/core-model";

import type { RepositoryCheck } from "../repository-sync-types";

// Host API payloads for snapshot synchronization views. Hierarchies and pages are the minimal
// shapes the review components read, not complete canonical records.

export const LOCAL_COMMIT = "1234567890abcdef1234567890abcdef12345678";
export const REMOTE_COMMIT = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
export const PAGE_CANVAS_PATH = "sections/section/pages/page/canvas.jsonl";

export function snapshotCommit(
  overrides: Partial<RepositoryCommitSummary> = {},
): RepositoryCommitSummary {
  return {
    commit: LOCAL_COMMIT,
    timestamp: "2026-09-08T12:00:00.000Z",
    author: "Local Author",
    message: "Local snapshot",
    changedPaths: [PAGE_CANVAS_PATH],
    affectedPages: [{ sectionId: "section", pageId: "page", title: "Page" }],
    ...overrides,
  };
}

/** A local commit and a GitHub commit that differ only in identity, author and message. */
export function divergentCommits(
  local: Partial<RepositoryCommitSummary> = {},
  remote: Partial<RepositoryCommitSummary> = {},
): { local: RepositoryCommitSummary; remote: RepositoryCommitSummary } {
  const localCommit = snapshotCommit(local);
  return {
    local: localCommit,
    remote: {
      ...localCommit,
      commit: REMOTE_COMMIT,
      author: "GitHub Author",
      message: "GitHub snapshot",
      ...remote,
    },
  };
}

export function snapshotHierarchy({
  sectionId = "section",
  pageId = "page",
  sectionTitle = "Notes",
} = {}) {
  return {
    notebook: {},
    sections: [
      {
        manifest: { id: sectionId, title: sectionTitle, pageIds: [pageId] },
        pages: [{ id: pageId, title: "Page" }],
      },
    ],
  };
}

export function snapshotPage(canvas: readonly unknown[] = [], id = "page") {
  return { manifest: { id, title: "Page" }, canvas, markdown: {} };
}

export function snapshotShape(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    kind: "shape",
    position: [20, 30],
    z: 0,
    geometry: { kind: "rectangle", width: 80, height: 40 },
    style: { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1 },
    ...overrides,
  };
}

export function repositoryStatus(
  overrides: Partial<RepositorySynchronizationStatus> = {},
): RepositorySynchronizationStatus {
  return {
    available: true,
    configured: true,
    remoteUrl: "https://github.com/example/notebook.git",
    branch: "main",
    ...overrides,
  };
}

export function upToDateCheck(
  message = "Local and GitHub snapshots are up to date.",
): RepositoryCheck {
  return { outcome: "up-to-date", message, remoteUpdateAvailable: false };
}

export function changeComparison(
  outcome: RepositorySynchronizationComparison["outcome"] = "up-to-date",
  publishLocal: readonly [insertions: number, deletions: number] = [0, 0],
  applyRemote: readonly [insertions: number, deletions: number] = [
    publishLocal[1],
    publishLocal[0],
  ],
): RepositorySynchronizationComparison & { readonly configured: true } {
  return {
    configured: true,
    outcome,
    publishLocal: { insertions: publishLocal[0], deletions: publishLocal[1] },
    applyRemote: { insertions: applyRemote[0], deletions: applyRemote[1] },
  };
}
