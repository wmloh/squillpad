import type {
  CanvasElement,
  CanvasLayer,
  PageManifest,
  RepositoryConflict as HostRepositoryConflict,
  RepositorySnapshotReview as HostRepositorySnapshotReview,
  RepositorySynchronizationCheck,
} from "@squillpad/core-model";

// Response shapes come from the browser-safe core model shared with the host API.
export type {
  RepositoryAffectedPage,
  RepositoryCommitSummary,
  RepositoryConfirmation,
  RepositoryLineChanges,
  RepositoryMergeConflict,
  RepositoryMergePreview,
  RepositorySynchronizationResult,
} from "@squillpad/core-model";

export type RepositoryCheck = RepositorySynchronizationCheck;

/** Line counts are optional because review views also render reviews without them. */
type WithOptionalLineChanges<T extends { publishLocal: unknown; applyRemote: unknown }> = Omit<
  T,
  "publishLocal" | "applyRemote"
> &
  Partial<Pick<T, "publishLocal" | "applyRemote">>;

export type RepositorySnapshotReview = WithOptionalLineChanges<HostRepositorySnapshotReview>;
export type RepositoryConflict = WithOptionalLineChanges<HostRepositoryConflict>;

/** A snapshot page as the browser edits it before submitting a combined snapshot. */
export interface RepositoryPreviewPage {
  readonly manifest: PageManifest;
  readonly layers?: readonly CanvasLayer[];
  readonly pageSlots?: readonly string[];
  readonly canvas: readonly CanvasElement[];
  readonly markdown: Readonly<Record<string, string>>;
}

export interface RepositoryMergePageOverride {
  readonly sectionId: string;
  readonly pageId: string;
  readonly page: RepositoryPreviewPage;
}
