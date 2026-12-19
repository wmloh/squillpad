import type { NotebookHierarchy } from "./hierarchy.js";

// Repository snapshot response shapes shared by the host API and the browser. Type-only, so the
// browser build can use them without importing host code.

export interface RepositorySynchronizationStatus {
  readonly available: true;
  readonly configured: boolean;
  readonly remoteUrl?: string;
  readonly branch?: string;
}

/** Whether one page's canonical files match the last snapshot commit. */
export type RepositoryPageSnapshotState =
  | { readonly state: "not-configured" }
  | {
      readonly state: "unchanged" | "changed";
      /** Absent when snapshots are configured but none has been taken yet. */
      readonly commit?: string;
      readonly committedAt?: string;
    };

export interface RepositoryAffectedPage {
  readonly sectionId: string;
  readonly pageId: string;
  readonly title: string;
}

export interface RepositoryCommitSummary {
  readonly commit: string;
  readonly timestamp: string;
  readonly author: string;
  readonly message: string;
  /** Optional note the host typed when recording the snapshot (the commit body). */
  readonly note?: string;
  readonly changedPaths: readonly string[];
  readonly affectedPages: readonly RepositoryAffectedPage[];
}

export interface RepositoryLineChanges {
  readonly insertions: number;
  readonly deletions: number;
}

export interface RepositorySnapshotReview {
  readonly kind: "remote-update" | "conflict";
  readonly local: RepositoryCommitSummary;
  readonly remote: RepositoryCommitSummary;
  readonly publishLocal: RepositoryLineChanges;
  readonly applyRemote: RepositoryLineChanges;
}

export interface RepositorySynchronizationCheck {
  readonly outcome: "up-to-date" | "sync-needed";
  readonly message: string;
  readonly remoteUpdateAvailable: boolean;
  readonly review?: RepositorySnapshotReview;
}

export interface RepositorySynchronizationComparison {
  readonly outcome: "up-to-date" | "publish-local" | "apply-remote" | "conflict";
  readonly publishLocal: RepositoryLineChanges;
  readonly applyRemote: RepositoryLineChanges;
  readonly review?: RepositorySnapshotReview;
}

export interface RepositoryConflict {
  readonly local: RepositoryCommitSummary;
  readonly remote: RepositoryCommitSummary;
  readonly publishLocal: RepositoryLineChanges;
  readonly applyRemote: RepositoryLineChanges;
}

export interface RepositoryConfirmation {
  readonly phrase: string;
  readonly deletedPaths: readonly string[];
}

export interface RepositorySynchronizationResult {
  readonly outcome:
    | "synced"
    | "up-to-date"
    | "conflict"
    | "confirmation-required"
    | "review-required";
  readonly message: string;
  readonly projectReloaded?: boolean;
  readonly conflict?: RepositoryConflict;
  readonly confirmation?: RepositoryConfirmation;
  readonly review?: RepositorySnapshotReview;
}

export type RepositoryMergeConflictKind = "canonical-file" | "canonical-field" | "canvas-record";

export interface RepositoryMergeConflict {
  readonly kind: RepositoryMergeConflictKind;
  readonly path: string;
  readonly message: string;
  readonly editable: boolean;
}

export interface RepositoryMergePreview {
  readonly candidateId: string;
  readonly baseCommit: string;
  readonly local: RepositoryCommitSummary;
  readonly remote: RepositoryCommitSummary;
  readonly conflicts: readonly RepositoryMergeConflict[];
  readonly mergeable: boolean;
  readonly hierarchy?: NotebookHierarchy;
}

export interface HistoricalSnapshot {
  readonly commit: string;
  readonly hierarchy: NotebookHierarchy;
  readonly changes: RepositoryLineChanges;
  /** Line changes per page, keyed by `sectionId/pageId`; pages without changes are omitted. */
  readonly pageChanges?: Readonly<Record<string, RepositoryLineChanges>>;
}

/** Groups per-file line changes by the page folder each file belongs to. */
export function groupPageLineChanges(
  changes: ReadonlyMap<string, RepositoryLineChanges>,
): Record<string, RepositoryLineChanges> {
  const pages: Record<string, RepositoryLineChanges> = {};
  for (const [path, change] of changes) {
    const match = /^sections\/([^/]+)\/pages\/([^/]+)\//.exec(path);
    if (match === null) continue;
    const key = `${match[1]}/${match[2]}`;
    const total = pages[key] ?? { insertions: 0, deletions: 0 };
    pages[key] = {
      insertions: total.insertions + change.insertions,
      deletions: total.deletions + change.deletions,
    };
  }
  return pages;
}
