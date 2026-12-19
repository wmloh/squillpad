import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { groupPageLineChanges } from "@squillpad/core-model";
import type {
  HistoricalSnapshot,
  NotebookHierarchy,
  RepositoryAffectedPage,
  RepositoryCommitSummary,
  RepositoryLineChanges,
  RepositoryMergeConflict,
  RepositoryMergePreview,
  RepositoryPageSnapshotState,
  RepositorySnapshotReview,
  RepositorySynchronizationCheck,
  RepositorySynchronizationComparison,
  RepositorySynchronizationResult,
  RepositorySynchronizationStatus,
} from "@squillpad/core-model";
import type { StoredPage } from "@squillpad/storage";

import { assertCommit, GitRepository, type GitCommitMetadata } from "./git-repository.js";
import { mergeCanonicalFiles, mergeCanonicalFilesWithGitHubBase } from "./repository-merge.js";
import {
  applyMergePageOverride,
  assertId,
  isAllowedProjectPath,
  loadSnapshotHierarchy,
  loadSnapshotPage,
  readSnapshotFiles,
  readSnapshotPageManifest,
  unexpectedLocalPaths,
  type RepositoryMergePageOverride,
} from "./repository-snapshot-content.js";

export type {
  HistoricalSnapshot,
  RepositoryCommitSummary,
  RepositoryConfirmation,
  RepositoryConflict,
  RepositoryLineChanges,
  RepositoryMergePreview,
  RepositoryPageSnapshotState,
  RepositorySnapshotReview,
  RepositorySynchronizationCheck,
  RepositorySynchronizationComparison,
  RepositorySynchronizationResult,
  RepositorySynchronizationStatus,
} from "@squillpad/core-model";
export type { RepositoryMergePageOverride } from "./repository-snapshot-content.js";

const REMOTE_NAME = "squillpad-sync";
const LOCAL_EXCLUDES = ["/trash/"] as const;
const SYNC_BRANCH_KEY = "squillpad.syncBranch";
const FORCE_PUSH_PHRASE = "FORCE PUSH";
const PRUNE_PHRASE = "DELETE INVALID";

/** A historical snapshot that fails current project validation. */
export class InvalidSnapshotError extends Error {
  readonly commit: string;

  constructor(cause: unknown, commit: string) {
    super(`This snapshot is not in the current project format. ${errorMessage(cause)}`);
    this.name = "InvalidSnapshotError";
    this.commit = commit;
  }
}

/** The GitHub snapshot fails current validation while the local project passes it. */
export class RemoteSnapshotFormatError extends Error {
  readonly remoteCommit: string;

  constructor(cause: unknown, remoteCommit: string) {
    super(`The GitHub snapshot is not in the current project format. ${errorMessage(cause)}`);
    this.name = "RemoteSnapshotFormatError";
    this.remoteCommit = remoteCommit;
  }
}

export interface RepositorySynchronizationOptions {
  readonly projectRoot: string;
  readonly flushCanonical: () => Promise<void>;
  readonly flushProfileSettings?: () => Promise<void>;
  readonly cleanupOrphanImageAssets: () => Promise<unknown>;
  readonly reloadCanonical: (projectId: string) => Promise<void>;
  readonly beginExclusiveCanonicalOperation?: () => Promise<() => void>;
  readonly beginExclusiveProfileOperation?: () => Promise<() => void>;
  readonly allowNonGitHubRemoteForTests?: boolean;
}

interface MergeCandidate {
  readonly id: string;
  readonly localCommit: string;
  readonly remoteCommit: string;
  readonly tree: string;
  readonly files: ReadonlyMap<string, Buffer>;
  readonly hierarchy?: NotebookHierarchy;
  readonly conflicts: readonly RepositoryMergeConflict[];
}

interface WorkingTreePreview {
  readonly tree: string;
  readonly baseHead: string | undefined;
  readonly hierarchy: NotebookHierarchy;
}

/** Synchronizes one open canonical project through a dedicated GitHub repository. */
export class RepositorySynchronizationService {
  readonly #options: RepositorySynchronizationOptions;
  readonly #git: GitRepository;
  readonly #mergeCandidates = new Map<string, MergeCandidate>();
  readonly #workingTreePreviews = new Map<string, WorkingTreePreview>();
  #pending: Promise<unknown> = Promise.resolve();
  #mutationActive = false;

  constructor(options: RepositorySynchronizationOptions) {
    this.#options = options;
    this.#git = new GitRepository(options.projectRoot);
  }

  get mutationActive(): boolean {
    return this.#mutationActive;
  }

  /** Resolves after repository work already requested by the host has settled. */
  async settled(): Promise<void> {
    await this.#pending;
  }

  async status(): Promise<RepositorySynchronizationStatus> {
    if (!(await this.#git.hasRepository())) return { available: true, configured: false };
    const remoteUrl = await this.#git.optional(["remote", "get-url", REMOTE_NAME]);
    if (
      remoteUrl === undefined ||
      (this.#options.allowNonGitHubRemoteForTests !== true && !isGitHubSshUrl(remoteUrl))
    ) {
      return { available: true, configured: false };
    }
    const branch = await this.#git.optional(["config", "--get", SYNC_BRANCH_KEY]);
    return {
      available: true,
      configured: branch !== undefined,
      remoteUrl,
      ...(branch === undefined ? {} : { branch }),
    };
  }

  /** Compares a page's canonical files, including untracked ones, with the last snapshot. */
  pageSnapshotState(sectionId: string, pageId: string): Promise<RepositoryPageSnapshotState> {
    return this.#serialize(async () => {
      assertId(sectionId, "section ID");
      assertId(pageId, "page ID");
      if (!(await this.status()).configured) return { state: "not-configured" };
      const head = await this.#git.head();
      if (head === undefined) return { state: "changed" };
      const changes = await this.#git.run([
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
        "--",
        `sections/${sectionId}/pages/${pageId}`,
      ]);
      const { timestamp } = await this.#git.commitMetadata(head);
      return {
        state: changes.stdout.trim().length > 0 ? "changed" : "unchanged",
        commit: head,
        committedAt: timestamp,
      };
    });
  }

  check(): Promise<RepositorySynchronizationCheck> {
    return this.#serialize(() => this.#inspect(() => this.#check()));
  }

  comparison(): Promise<RepositorySynchronizationComparison> {
    return this.#serialize(() =>
      this.#inspect(async () => {
        await this.#assertConfigured();
        await this.#assertCleanGitOperation();
        await this.#assertDedicatedLocalRoot();
        const branch = await this.#configuredBranch();
        const remote = await this.#git.remoteHead(REMOTE_NAME);
        if (remote === undefined || remote.branch !== branch) {
          throw new Error("The configured GitHub branch changed. Synchronize to review it.");
        }
        await this.#fetchBranch(branch);
        const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, branch);
        await this.#loadRemoteSnapshot(remoteHead);
        const localHead = await this.#git.required(
          ["rev-parse", "--verify", "HEAD"],
          "Git could not inspect the local snapshot",
        );
        assertCommit(localHead);
        const publishLocal = await this.#git.workingTreeLineChanges(remoteHead);
        const applyRemote = {
          insertions: publishLocal.deletions,
          deletions: publishLocal.insertions,
        };
        const dirty = await this.#git.hasWorkingTreeChanges();
        const sameTree = (await this.#git.tree(localHead)) === (await this.#git.tree(remoteHead));

        if (sameTree && !dirty) {
          return { outcome: "up-to-date", publishLocal, applyRemote };
        }
        if (sameTree) return { outcome: "publish-local", publishLocal, applyRemote };
        if (await this.#git.isAncestor(remoteHead, localHead)) {
          return { outcome: "publish-local", publishLocal, applyRemote };
        }
        if (await this.#git.isAncestor(localHead, remoteHead)) {
          if (!dirty) return { outcome: "apply-remote", publishLocal, applyRemote };
          return {
            outcome: "conflict",
            publishLocal,
            applyRemote,
            review: await this.#workingTreeReview(localHead, remoteHead, "conflict"),
          };
        }
        return {
          outcome: "conflict",
          publishLocal,
          applyRemote,
          review: await this.#workingTreeReview(localHead, remoteHead, "conflict"),
        };
      }),
    );
  }

  configure(
    url: string,
    note?: string,
    confirmation?: string,
  ): Promise<RepositorySynchronizationResult> {
    return this.#serialize(() =>
      this.#mutate(async () => {
        const normalizedUrl =
          this.#options.allowNonGitHubRemoteForTests === true ? url.trim() : validateGitHubUrl(url);
        await this.#ensureRepository();
        await this.#assertCleanGitOperation();
        const existingUrl = await this.#git.optional(["remote", "get-url", REMOTE_NAME]);
        if (existingUrl === undefined) {
          await this.#git.run(["remote", "add", REMOTE_NAME, normalizedUrl]);
        } else if (existingUrl !== normalizedUrl) {
          await this.#git.run(["remote", "set-url", REMOTE_NAME, normalizedUrl]);
        }

        const remote = await this.#git.remoteHead(REMOTE_NAME);
        const localHead = await this.#commitCanonicalSnapshot(note);
        if (remote === undefined) {
          const branch = await this.#currentBranch();
          await this.#git.run(["config", SYNC_BRANCH_KEY, branch]);
          await this.#push(localHead, branch);
          return {
            outcome: "synced",
            message: `Published the first project snapshot to ${branch}.`,
          };
        }

        await this.#git.run(["config", SYNC_BRANCH_KEY, remote.branch]);
        await this.#fetchBranch(remote.branch);
        const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, remote.branch);
        await this.#loadRemoteSnapshot(remoteHead);
        return this.#synchronizeHeads(localHead, remoteHead, remote.branch, confirmation);
      }),
    );
  }

  synchronize(note?: string, confirmation?: string): Promise<RepositorySynchronizationResult> {
    return this.#serialize(() =>
      this.#mutate(async () => {
        await this.#assertConfigured();
        await this.#assertCleanGitOperation();
        const branch = await this.#configuredBranch();
        const localHead = await this.#commitCanonicalSnapshot(note);
        const remote = await this.#git.remoteHead(REMOTE_NAME);
        if (remote === undefined) {
          throw new Error(
            "The configured GitHub branch no longer exists. No local files were changed; restore the branch on GitHub or reconnect the repository.",
          );
        }
        if (remote.branch !== branch) {
          throw new Error(
            `GitHub now reports ${remote.branch} as its default branch, but this project is linked to ${branch}. Reconnect deliberately before changing branches.`,
          );
        }
        await this.#fetchBranch(branch);
        const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, branch);
        await this.#loadRemoteSnapshot(remoteHead);
        return this.#synchronizeHeads(localHead, remoteHead, branch, confirmation);
      }),
    );
  }

  applyRemoteSnapshot(
    expectedLocal: string,
    expectedRemote: string,
  ): Promise<RepositorySynchronizationResult> {
    return this.#serialize(() =>
      this.#mutate(async () => {
        assertCommit(expectedLocal);
        assertCommit(expectedRemote);
        await this.#assertConfigured();
        await this.#assertCleanGitOperation();
        const branch = await this.#configuredBranch();
        const materializedLocal = await this.#materializeReviewedLocal(expectedLocal);
        const localHead = materializedLocal.head;
        const remote = await this.#git.remoteHead(REMOTE_NAME);
        if (remote === undefined || remote.branch !== branch) {
          throw new Error("The GitHub branch changed while the snapshot review was open.");
        }
        await this.#fetchBranch(branch);
        const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, branch);
        if (
          (!materializedLocal.preview && localHead !== expectedLocal) ||
          remoteHead !== expectedRemote
        ) {
          return this.#synchronizeHeads(localHead, remoteHead, branch);
        }
        if ((await this.#git.tree(localHead)) === (await this.#git.tree(remoteHead))) {
          await this.#adoptRemoteHead(remoteHead);
          this.#workingTreePreviews.delete(expectedLocal);
          return {
            outcome: "up-to-date",
            message: "Local and GitHub snapshots contain identical project content.",
          };
        }
        const selected = await loadSnapshotHierarchy(this.#git, remoteHead);
        const resolution = await this.#resolutionCommit(
          remoteHead,
          [localHead, remoteHead],
          "Resolve synchronization using GitHub snapshot",
        );
        await this.#applyCommit(resolution, selected.notebook.projectId);
        await this.#push(resolution, branch);
        this.#workingTreePreviews.delete(expectedLocal);
        return {
          outcome: "synced",
          message:
            "Applied the reviewed GitHub project snapshot; both histories remain preserved in a resolution commit.",
          projectReloaded: true,
        };
      }),
    );
  }

  mergePreview(localCommit: string, remoteCommit: string): Promise<RepositoryMergePreview> {
    return this.#serialize(async () => {
      assertCommit(localCommit);
      assertCommit(remoteCommit);
      await this.#assertConfigured();
      await this.#assertCleanGitOperation();
      await this.#assertDedicatedLocalRoot();
      const branch = await this.#configuredBranch();
      const localHead = await this.#git.required(
        ["rev-parse", "--verify", "HEAD"],
        "Git could not inspect the local snapshot",
      );
      assertCommit(localHead);
      const localPreview = this.#workingTreePreviews.get(localCommit);
      if (localPreview === undefined) {
        if (localHead !== localCommit) {
          throw new Error("The local snapshot changed while the conflict review was open.");
        }
      } else {
        await this.#assertWorkingTreePreviewCurrent(localPreview, localHead);
      }
      await this.#fetchBranch(branch);
      const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, branch);
      if (remoteHead !== remoteCommit) {
        throw new Error("The GitHub snapshot changed while the conflict review was open.");
      }
      return this.#createMergeCandidate(
        localPreview === undefined ? localHead : localCommit,
        remoteHead,
      );
    });
  }

  mergeCandidatePage(candidateId: string, sectionId: string, pageId: string): Promise<StoredPage> {
    return this.#serialize(async () => {
      assertId(sectionId, "section ID");
      assertId(pageId, "page ID");
      const candidate = this.#mergeCandidates.get(candidateId);
      if (candidate === undefined || candidate.hierarchy === undefined) {
        throw new Error(
          "The combined snapshot preview is unavailable. Start synchronization again.",
        );
      }
      const section = candidate.hierarchy.sections.find((entry) => entry.manifest.id === sectionId);
      if (!section?.manifest.pageIds.includes(pageId)) {
        throw new Error("That page does not exist in the combined snapshot preview");
      }
      return loadSnapshotPage(this.#git, candidate.tree, sectionId, pageId);
    });
  }

  applyMergeCandidate(
    candidateId: string,
    expectedLocal: string,
    expectedRemote: string,
    pageOverrides: readonly RepositoryMergePageOverride[],
    resolvedConflictPaths: readonly string[],
  ): Promise<RepositorySynchronizationResult> {
    return this.#serialize(() =>
      this.#mutate(async () => {
        assertCommit(expectedLocal);
        assertCommit(expectedRemote);
        await this.#assertConfigured();
        await this.#assertCleanGitOperation();
        await this.#assertDedicatedLocalRoot();
        const candidate = this.#mergeCandidates.get(candidateId);
        if (candidate === undefined || candidate.hierarchy === undefined) {
          throw new Error(
            "The combined snapshot preview is unavailable. Start synchronization again.",
          );
        }
        if (
          candidate.localCommit !== expectedLocal ||
          candidate.remoteCommit !== expectedRemote ||
          candidate.conflicts.some((conflict) => !conflict.editable)
        ) {
          throw new Error("This combined snapshot contains conflicts that cannot be edited here.");
        }
        const requiredConflictPaths = candidate.conflicts.map((conflict) => conflict.path);
        const resolvedPaths = new Set(resolvedConflictPaths);
        if (
          resolvedPaths.size !== resolvedConflictPaths.length ||
          requiredConflictPaths.length !== resolvedPaths.size ||
          requiredConflictPaths.some((path) => !resolvedPaths.has(path))
        ) {
          throw new Error("Resolve every combined snapshot conflict before publishing it.");
        }
        const overrideKeys = new Set(
          pageOverrides.map((override) => `${override.sectionId}:${override.pageId}`),
        );
        if (overrideKeys.size !== pageOverrides.length) {
          throw new Error("Each combined snapshot page may be submitted only once.");
        }
        for (const path of requiredConflictPaths) {
          const identity = conflictPageIdentity(path);
          if (
            identity === undefined ||
            !overrideKeys.has(`${identity.sectionId}:${identity.pageId}`)
          ) {
            throw new Error("Submit the edited page for every resolved snapshot conflict.");
          }
        }
        const branch = await this.#configuredBranch();
        const materializedLocal = await this.#materializeReviewedLocal(expectedLocal);
        const localHead = materializedLocal.head;
        const remote = await this.#git.remoteHead(REMOTE_NAME);
        if (remote === undefined || remote.branch !== branch) {
          throw new Error(
            "The GitHub branch changed while the combined snapshot was being edited.",
          );
        }
        await this.#fetchBranch(branch);
        const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, branch);
        if (
          (!materializedLocal.preview && localHead !== expectedLocal) ||
          remoteHead !== expectedRemote
        ) {
          throw new Error(
            "The local or GitHub snapshot changed while the combined snapshot was being edited.",
          );
        }

        const files = new Map(
          [...candidate.files].map(([path, contents]) => [path, Buffer.from(contents)] as const),
        );
        for (const override of pageOverrides) {
          applyMergePageOverride(files, override);
        }
        const tree = await this.#git.writeTree(files);
        const selected = await loadSnapshotHierarchy(this.#git, tree);
        const resolution = await this.#resolutionCommitTree(
          tree,
          [localHead, remoteHead],
          "Combine local and GitHub snapshots",
        );
        await this.#applyCommit(resolution, selected.notebook.projectId);
        await this.#push(resolution, branch);
        this.#mergeCandidates.delete(candidateId);
        this.#workingTreePreviews.delete(expectedLocal);
        return {
          outcome: "synced",
          message: "Combined the reviewed snapshots and published the result to GitHub.",
          projectReloaded: true,
        };
      }),
    );
  }

  resolveConflict(
    choice: "local" | "remote",
    expectedLocal: string,
    expectedRemote: string,
  ): Promise<RepositorySynchronizationResult> {
    return this.#serialize(() =>
      this.#mutate(async () => {
        assertCommit(expectedLocal);
        assertCommit(expectedRemote);
        await this.#assertConfigured();
        await this.#assertCleanGitOperation();
        const branch = await this.#configuredBranch();
        const materializedLocal = await this.#materializeReviewedLocal(expectedLocal);
        const localHead = materializedLocal.head;
        const remote = await this.#git.remoteHead(REMOTE_NAME);
        if (remote === undefined || remote.branch !== branch) {
          throw new Error(
            "The GitHub branch changed while the conflict dialog was open. Sync again.",
          );
        }
        await this.#fetchBranch(branch);
        const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, branch);
        if (
          (!materializedLocal.preview && localHead !== expectedLocal) ||
          remoteHead !== expectedRemote
        ) {
          return this.#synchronizeHeads(localHead, remoteHead, branch);
        }

        if ((await this.#git.tree(localHead)) === (await this.#git.tree(remoteHead))) {
          await this.#adoptRemoteHead(remoteHead);
          this.#workingTreePreviews.delete(expectedLocal);
          return {
            outcome: "up-to-date",
            message: "Local and GitHub snapshots contain identical project content.",
          };
        }

        if (choice === "local") {
          await this.#forcePush(localHead, branch, remoteHead);
          this.#workingTreePreviews.delete(expectedLocal);
          return {
            outcome: "synced",
            message: "Published the local snapshot to GitHub with a lease-protected replacement.",
          };
        }

        const selectedCommit = remoteHead;
        const selected = await loadSnapshotHierarchy(this.#git, selectedCommit);
        const resolution = await this.#resolutionCommit(
          selectedCommit,
          [localHead, remoteHead],
          `Resolve synchronization using ${choice} snapshot`,
        );
        await this.#applyCommit(resolution, selected.notebook.projectId);
        await this.#push(resolution, branch);
        this.#workingTreePreviews.delete(expectedLocal);
        return {
          outcome: "synced",
          message: `The ${choice} snapshot is now global truth; both histories remain preserved.`,
          projectReloaded: selectedCommit !== localHead,
        };
      }),
    );
  }

  /**
   * Replaces a GitHub snapshot that fails current validation with the local snapshot, using a
   * lease so a branch that changed after the error was reported is never overwritten.
   */
  forcePublishLocal(
    expectedRemote: string,
    confirmation?: string,
  ): Promise<RepositorySynchronizationResult> {
    return this.#serialize(() =>
      this.#mutate(async () => {
        assertCommit(expectedRemote);
        await this.#assertConfigured();
        await this.#assertCleanGitOperation();
        const branch = await this.#configuredBranch();
        const localHead = await this.#commitCanonicalSnapshot();
        const remote = await this.#git.remoteHead(REMOTE_NAME);
        if (remote === undefined || remote.branch !== branch) {
          throw new Error("The configured GitHub branch is unavailable. Nothing was pushed.");
        }
        await this.#fetchBranch(branch);
        const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, branch);
        if (remoteHead !== expectedRemote) {
          throw new Error(
            "The GitHub snapshot changed after its format error was reported. Nothing was pushed; sync again to recheck it.",
          );
        }
        if (await this.#snapshotValid(remoteHead)) {
          throw new Error(
            "The GitHub snapshot now passes validation. Nothing was pushed; sync normally instead.",
          );
        }
        if (confirmation !== FORCE_PUSH_PHRASE) {
          return {
            outcome: "confirmation-required",
            message: `Confirm that you want to replace the GitHub snapshot with this host's project. GitHub commits that this host does not have are dropped from the branch.`,
            confirmation: {
              phrase: FORCE_PUSH_PHRASE,
              deletedPaths: await this.#git.deletedPaths(remoteHead, localHead),
            },
          };
        }
        await this.#forcePush(localHead, branch, remoteHead);
        return {
          outcome: "synced",
          message: "Replaced the GitHub snapshot with this host's project.",
        };
      }),
    );
  }

  history(limit = 100): Promise<readonly RepositoryCommitSummary[]> {
    return this.#serialize(async () => {
      await this.#assertConfigured();
      const boundedLimit = Math.max(1, Math.min(200, Math.floor(limit)));
      const records = await this.#git.log(boundedLimit);
      return Promise.all(
        records.map(({ commit, ...metadata }) => this.#commitSummary(commit, metadata)),
      );
    });
  }

  historicalSnapshot(commit: string, compareTo?: string): Promise<HistoricalSnapshot> {
    return this.#serialize(async () => {
      assertCommit(commit);
      if (compareTo !== undefined) assertCommit(compareTo);
      const preview = this.#workingTreePreviews.get(commit);
      if (preview !== undefined) {
        return {
          commit,
          hierarchy: preview.hierarchy,
          changes:
            compareTo === undefined
              ? await this.#git.workingTreeLineChanges(commit)
              : await this.#git.lineChanges(compareTo, commit),
          pageChanges: await this.#pageChanges(commit, compareTo),
        };
      }
      await this.#assertPreviewReachable(commit);
      if (compareTo !== undefined) await this.#assertPreviewReachable(compareTo);
      return {
        commit,
        hierarchy: await this.#loadHistoricalSnapshot(commit),
        changes:
          compareTo === undefined
            ? await this.#git.workingTreeLineChanges(commit)
            : await this.#git.lineChanges(compareTo, commit),
        pageChanges: await this.#pageChanges(commit, compareTo),
      };
    });
  }

  /** Per-page line changes from `compareTo` to `commit`, or from `commit` to the working tree. */
  async #pageChanges(
    commit: string,
    compareTo: string | undefined,
  ): Promise<Record<string, RepositoryLineChanges>> {
    return groupPageLineChanges(
      compareTo === undefined
        ? await this.#git.lineChangesByPath(commit)
        : await this.#git.lineChangesByPath(compareTo, commit),
    );
  }

  historicalPage(commit: string, sectionId: string, pageId: string): Promise<StoredPage> {
    return this.#serialize(async () => {
      assertCommit(commit);
      assertId(sectionId, "section ID");
      assertId(pageId, "page ID");
      const preview = this.#workingTreePreviews.get(commit);
      if (preview === undefined) await this.#assertPreviewReachable(commit);
      const hierarchy = preview?.hierarchy ?? (await this.#loadHistoricalSnapshot(commit));
      const section = hierarchy.sections.find((entry) => entry.manifest.id === sectionId);
      if (!section?.manifest.pageIds.includes(pageId)) {
        throw new Error("That page does not exist in the selected historical snapshot");
      }
      return loadSnapshotPage(this.#git, commit, sectionId, pageId);
    });
  }

  /**
   * Removes snapshots that fail current validation from the first-parent history on this host and
   * GitHub. Kept snapshots are recreated with their original authors, dates and messages; merged
   * side histories are flattened, and the current project content is unchanged.
   */
  pruneInvalidSnapshots(confirmation?: string): Promise<RepositorySynchronizationResult> {
    return this.#serialize(() =>
      this.#mutate(async () => {
        await this.#assertConfigured();
        await this.#assertCleanGitOperation();
        const branch = await this.#configuredBranch();
        const localHead = await this.#commitCanonicalSnapshot();
        const remote = await this.#git.remoteHead(REMOTE_NAME);
        if (remote === undefined || remote.branch !== branch) {
          throw new Error("The configured GitHub branch is unavailable. No snapshot was deleted.");
        }
        await this.#fetchBranch(branch);
        const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, branch);
        if (!(await this.#git.isAncestor(remoteHead, localHead))) {
          throw new Error(
            "GitHub has snapshots that this host does not have. Sync with GitHub first, then try again. No snapshot was deleted.",
          );
        }

        const line = await this.#git.firstParentLine(localHead);
        const validTrees = new Map<string, boolean>();
        const kept: string[] = [];
        for (const commit of line) {
          const tree = await this.#git.tree(commit);
          let valid = validTrees.get(tree);
          if (valid === undefined) {
            valid = await this.#snapshotValid(tree);
            validTrees.set(tree, valid);
          }
          if (valid) kept.push(commit);
        }
        const removed = line.length - kept.length;
        if (removed === 0) {
          return {
            outcome: "up-to-date",
            message: "Every snapshot passes validation. Snapshot history was not changed.",
          };
        }
        if (confirmation !== PRUNE_PHRASE) {
          return {
            outcome: "confirmation-required",
            message: `Confirm deletion of ${snapshotCount(removed)} that fail validation from this host and GitHub. Later snapshots get new IDs, merged side histories are flattened, and other hosts must resolve a conflict on their next sync.`,
            confirmation: { phrase: PRUNE_PHRASE, deletedPaths: [] },
          };
        }

        await this.#assertCommitIdentity();
        let rewritten: string | undefined;
        for (const commit of kept) {
          const source = await this.#git.commitSource(commit);
          rewritten = await this.#git.commitTree(
            source.tree,
            rewritten === undefined ? [] : [rewritten],
            source.message,
            "Git could not recreate a kept snapshot",
            source.environment,
          );
        }
        // The current snapshot passed validation, so it is always the last kept commit.
        if (
          rewritten === undefined ||
          (await this.#git.tree(rewritten)) !== (await this.#git.tree(localHead))
        ) {
          throw new Error(
            "The rewritten history does not end at the current snapshot. Nothing was pushed.",
          );
        }
        await this.#forcePush(rewritten, branch, remoteHead);
        await this.#adoptRemoteHead(rewritten);
        return {
          outcome: "synced",
          message: `Deleted ${snapshotCount(removed)} that failed validation from this host and GitHub.`,
        };
      }),
    );
  }

  restore(
    commit: string,
    expectedHead: string,
    confirmation: string | undefined,
  ): Promise<RepositorySynchronizationResult> {
    return this.#serialize(() =>
      this.#mutate(async () => {
        assertCommit(commit);
        assertCommit(expectedHead);
        await this.#assertConfigured();
        await this.#assertCleanGitOperation();
        const branch = await this.#configuredBranch();
        const localHead = await this.#commitCanonicalSnapshot();
        const remote = await this.#git.remoteHead(REMOTE_NAME);
        if (remote === undefined || remote.branch !== branch) {
          throw new Error("The configured GitHub branch is unavailable. No snapshot was restored.");
        }
        await this.#fetchBranch(branch);
        const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, branch);
        if (remoteHead !== expectedHead || !(await this.#git.isAncestor(expectedHead, localHead))) {
          throw new Error(
            "The project or GitHub branch changed after history was opened. No remote snapshot was changed; synchronize, reopen Snapshot history, and try again.",
          );
        }
        await this.#assertReachable(commit);
        const phrase = `RESTORE ${commit.slice(0, 7)}`;
        const deletedPaths = await this.#git.deletedPaths(localHead, commit);
        if (confirmation !== phrase) {
          return {
            outcome: "confirmation-required",
            message: `Confirm restoring this snapshot as a new commit.`,
            confirmation: { phrase, deletedPaths },
          };
        }

        const selected = await loadSnapshotHierarchy(this.#git, commit);
        const restored = await this.#resolutionCommit(
          commit,
          [localHead],
          `Restore snapshot ${commit.slice(0, 7)}`,
        );
        await this.#applyCommit(restored, selected.notebook.projectId);
        await this.#push(restored, branch);
        return {
          outcome: "synced",
          message: `Restored ${commit.slice(0, 7)} as a new snapshot without deleting Git history.`,
          projectReloaded: true,
        };
      }),
    );
  }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    // Keep the local recycle bin excluded independently of the snapshot's .gitignore.
    const run = async () => {
      await this.#git.ensureLocalExclude(LOCAL_EXCLUDES);
      return operation();
    };
    const result = this.#pending.then(run, run);
    this.#pending = result.catch(() => undefined);
    return result;
  }

  /**
   * Runs read-only repository work against saved project files. It does not pause project routes,
   * so notebook requests keep working during the GitHub fetch; operations that later act on a
   * reviewed working tree check that it is still current.
   */
  async #inspect<T>(operation: () => Promise<T>): Promise<T> {
    await this.#options.flushCanonical();
    await this.#options.flushProfileSettings?.();
    return operation();
  }

  async #mutate<T>(operation: () => Promise<T>): Promise<T> {
    this.#mutationActive = true;
    let releaseCanonical: (() => void) | undefined;
    let releaseProfile: (() => void) | undefined;
    try {
      releaseCanonical = await this.#options.beginExclusiveCanonicalOperation?.();
      releaseProfile = await this.#options.beginExclusiveProfileOperation?.();
      await this.#options.flushCanonical();
      await this.#options.flushProfileSettings?.();
      await this.#options.cleanupOrphanImageAssets();
      return await operation();
    } finally {
      releaseProfile?.();
      releaseCanonical?.();
      this.#mutationActive = false;
    }
  }

  async #synchronizeHeads(
    localHead: string,
    remoteHead: string,
    branch: string,
    confirmation?: string,
  ): Promise<RepositorySynchronizationResult> {
    if (localHead === remoteHead) {
      return { outcome: "up-to-date", message: "Local and GitHub snapshots are up to date." };
    }
    const sameTree = (await this.#git.tree(localHead)) === (await this.#git.tree(remoteHead));
    if (sameTree) {
      await this.#adoptRemoteHead(remoteHead);
      return {
        outcome: "up-to-date",
        message: "Local and GitHub snapshots contain identical project content.",
      };
    }
    if (await this.#git.isAncestor(remoteHead, localHead)) {
      const deletedPaths = await this.#git.deletedPaths(remoteHead, localHead);
      if (deletedPaths.length > 0 && confirmation !== "PUBLISH DELETIONS") {
        return {
          outcome: "confirmation-required",
          message: "The local snapshot deletes content that currently exists on GitHub.",
          confirmation: { phrase: "PUBLISH DELETIONS", deletedPaths },
        };
      }
      await this.#push(localHead, branch);
      return { outcome: "synced", message: "Published the local snapshot to GitHub." };
    }
    if (await this.#git.isAncestor(localHead, remoteHead)) {
      return {
        outcome: "review-required",
        message: "GitHub has a newer project snapshot ready for visual review.",
        review: await this.#snapshotReview(localHead, remoteHead),
      };
    }
    const review = await this.#snapshotReview(localHead, remoteHead, "conflict");
    return {
      outcome: "conflict",
      message:
        "Local and GitHub both changed. Review the snapshots and choose how to combine them.",
      conflict: {
        local: review.local,
        remote: review.remote,
        publishLocal: review.publishLocal,
        applyRemote: review.applyRemote,
      },
    };
  }

  async #snapshotReview(
    localHead: string,
    remoteHead: string,
    kind: RepositorySnapshotReview["kind"] = "remote-update",
  ): Promise<RepositorySnapshotReview> {
    const [local, remote] = await Promise.all([
      this.#commitSummary(localHead),
      this.#commitSummary(remoteHead),
    ]);
    const publishLocal = await this.#git.lineChanges(remoteHead, localHead);
    return {
      kind,
      local,
      remote,
      publishLocal,
      applyRemote: invertLineChanges(publishLocal),
    };
  }

  async #workingTreeReview(
    localHead: string | undefined,
    remoteHead: string,
    kind: RepositorySnapshotReview["kind"],
    dirty = true,
  ): Promise<RepositorySnapshotReview> {
    const local =
      dirty || localHead === undefined
        ? await this.#workingTreeSummary(localHead)
        : await this.#commitSummary(localHead);
    const remote = await this.#commitSummary(remoteHead);
    const publishLocal = await this.#git.lineChanges(remoteHead, local.commit);
    return {
      kind,
      local,
      remote,
      publishLocal,
      applyRemote: invertLineChanges(publishLocal),
    };
  }

  async #createMergeCandidate(
    localHead: string,
    remoteHead: string,
  ): Promise<RepositoryMergePreview> {
    const commonBase = await this.#git.optional(["merge-base", localHead, remoteHead]);
    const baseCommit = commonBase ?? remoteHead;
    await loadSnapshotHierarchy(this.#git, remoteHead);
    if (commonBase !== undefined) await loadSnapshotHierarchy(this.#git, commonBase);
    const [localFiles, remoteFiles] = await Promise.all([
      readSnapshotFiles(this.#git, localHead),
      readSnapshotFiles(this.#git, remoteHead),
    ]);
    const merged =
      commonBase === undefined
        ? mergeCanonicalFilesWithGitHubBase(localFiles, remoteFiles)
        : mergeCanonicalFiles(
            await readSnapshotFiles(this.#git, commonBase),
            localFiles,
            remoteFiles,
          );
    const tree = await this.#git.writeTree(merged.files);
    let hierarchy: NotebookHierarchy | undefined;
    const conflicts = [...merged.conflicts];
    try {
      hierarchy = await loadSnapshotHierarchy(this.#git, tree);
    } catch (error) {
      conflicts.push({
        kind: "canonical-field",
        path: "project",
        message: `The combined snapshot failed full-project validation: ${errorMessage(error)}`,
        editable: false,
      });
    }
    const candidateId = randomUUID();
    const candidate: MergeCandidate = {
      id: candidateId,
      localCommit: localHead,
      remoteCommit: remoteHead,
      tree,
      files: merged.files,
      conflicts,
      ...(hierarchy === undefined ? {} : { hierarchy }),
    };
    this.#mergeCandidates.set(candidateId, candidate);
    while (this.#mergeCandidates.size > 8) {
      const oldest = this.#mergeCandidates.keys().next().value;
      if (oldest === undefined) break;
      this.#mergeCandidates.delete(oldest);
    }
    const local = await this.#commitSummary(localHead);
    const remote = await this.#commitSummary(remoteHead);
    return {
      candidateId,
      baseCommit,
      local,
      remote,
      conflicts,
      mergeable: hierarchy !== undefined && conflicts.every((conflict) => conflict.editable),
      ...(hierarchy === undefined ? {} : { hierarchy }),
    };
  }

  async #check(): Promise<RepositorySynchronizationCheck> {
    await this.#assertConfigured();
    await this.#assertCleanGitOperation();
    await this.#assertDedicatedLocalRoot();
    const branch = await this.#configuredBranch();
    const remote = await this.#git.remoteHead(REMOTE_NAME);
    if (remote === undefined) {
      throw new Error(
        "The configured GitHub branch no longer exists. No local files were changed; restore the branch on GitHub or reconnect the repository.",
      );
    }
    if (remote.branch !== branch) {
      throw new Error(
        `GitHub now reports ${remote.branch} as its default branch, but this project is linked to ${branch}. Reconnect deliberately before changing branches.`,
      );
    }
    await this.#fetchBranch(branch);
    const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, branch);
    await this.#loadRemoteSnapshot(remoteHead);
    const localHead = await this.#git.optional(["rev-parse", "--verify", "HEAD"]);
    const sameTree =
      localHead !== undefined &&
      (await this.#git.tree(localHead)) === (await this.#git.tree(remoteHead));
    const dirty = await this.#git.hasWorkingTreeChanges();
    const remoteUpdateAvailable =
      localHead === undefined ||
      (!sameTree &&
        localHead !== remoteHead &&
        !(await this.#git.isAncestor(remoteHead, localHead)));
    const review = remoteUpdateAvailable
      ? await this.#workingTreeReview(
          localHead,
          remoteHead,
          localHead !== undefined && (await this.#git.isAncestor(localHead, remoteHead)) && !dirty
            ? "remote-update"
            : "conflict",
          dirty,
        )
      : undefined;
    const reviewFields = review === undefined ? {} : { review };
    if (localHead === undefined || dirty) {
      return {
        outcome: "sync-needed",
        message:
          review?.kind === "conflict"
            ? "Local and GitHub both changed; review the synchronization conflict."
            : remoteUpdateAvailable
              ? "GitHub has a newer project snapshot ready for review."
              : "This host has local project changes ready for synchronization review.",
        remoteUpdateAvailable,
        ...reviewFields,
      };
    }
    if (sameTree) {
      return {
        outcome: "up-to-date",
        message: "Local and GitHub snapshots are up to date.",
        remoteUpdateAvailable: false,
      };
    }
    if (remoteUpdateAvailable) {
      return {
        outcome: "sync-needed",
        message: "GitHub has a newer project snapshot ready for review.",
        remoteUpdateAvailable: true,
        ...reviewFields,
      };
    }
    if (await this.#git.isAncestor(remoteHead, localHead)) {
      return {
        outcome: "sync-needed",
        message: "This host has a newer project snapshot ready for review.",
        remoteUpdateAvailable: false,
      };
    }
    return {
      outcome: "sync-needed",
      message: "Local and GitHub both changed; review the synchronization conflict.",
      remoteUpdateAvailable: false,
    };
  }

  /** Validates a fetched GitHub snapshot, marking failures the local project does not share. */
  async #loadRemoteSnapshot(remoteHead: string): Promise<NotebookHierarchy> {
    try {
      return await loadSnapshotHierarchy(this.#git, remoteHead);
    } catch (error) {
      let localValid = false;
      try {
        localValid = await this.#snapshotValid(
          await this.#git.writeTree(await this.#workingTreeFiles()),
        );
      } catch {
        // An unreadable working tree leaves the original remote error as the reported cause.
      }
      if (!localValid) throw error;
      throw new RemoteSnapshotFormatError(error, remoteHead);
    }
  }

  async #loadHistoricalSnapshot(commit: string): Promise<NotebookHierarchy> {
    try {
      return await loadSnapshotHierarchy(this.#git, commit);
    } catch (error) {
      throw new InvalidSnapshotError(error, commit);
    }
  }

  async #snapshotValid(treeish: string): Promise<boolean> {
    try {
      await loadSnapshotHierarchy(this.#git, treeish);
      return true;
    } catch {
      return false;
    }
  }

  async #ensureRepository(): Promise<void> {
    if (await this.#git.hasRepository()) return;
    await this.#git.run(["init", "--initial-branch=main"]);
    await this.#git.ensureLocalExclude(LOCAL_EXCLUDES);
  }

  async #assertConfigured(): Promise<void> {
    if (!(await this.status()).configured) {
      throw new Error("Connect a dedicated GitHub repository before synchronizing.");
    }
  }

  async #assertCleanGitOperation(): Promise<void> {
    const conflicts = await this.#git.unresolvedConflicts();
    if (conflicts.length > 0) {
      throw new Error(
        `The repository already has unresolved Git conflicts: ${conflicts}. Resolve them outside SquillPad before syncing.`,
      );
    }
    const marker = await this.#git.unfinishedOperation();
    if (marker !== undefined) {
      throw new Error(
        `Git reports an unfinished ${marker.replaceAll("_", " ").toLowerCase()} operation. Finish or abort it outside SquillPad before syncing.`,
      );
    }
  }

  async #commitCanonicalSnapshot(note?: string): Promise<string> {
    await this.#assertDedicatedLocalRoot();
    await this.#git.run(["add", "--all", "--", "."]);
    const head = await this.#git.head();
    const staged = await this.#git.run(["diff", "--cached", "--quiet"], [0, 1]);
    if (head === undefined || staged.code === 1) {
      await this.#assertCommitIdentity();
      await this.#git.run(["commit", "--message", snapshotMessage(note)]);
    }
    const commit = await this.#git.required(["rev-parse", "HEAD"], "Git did not create a snapshot");
    assertCommit(commit);
    await loadSnapshotHierarchy(this.#git, commit);
    return commit;
  }

  async #assertDedicatedLocalRoot(): Promise<void> {
    const unexpected = await unexpectedLocalPaths(this.#options.projectRoot);
    if (unexpected.length > 0) {
      throw new Error(
        `This feature requires a dedicated project repository. Move unrelated root entries elsewhere first: ${unexpected.join(", ")}.`,
      );
    }
  }

  async #assertCommitIdentity(): Promise<void> {
    if (!(await this.#git.hasCommitIdentity())) {
      throw new Error(
        "Git cannot identify snapshot authors. Configure user.name and user.email in Git on this host, then try again.",
      );
    }
  }

  async #push(commit: string, branch: string): Promise<void> {
    try {
      await this.#git.push(REMOTE_NAME, commit, branch);
    } catch (error) {
      throw new Error(
        `GitHub rejected the push, usually because another host updated the branch. No remote history was overwritten. Sync again to review the new state. ${errorMessage(error)}`,
      );
    }
  }

  async #forcePush(commit: string, branch: string, expectedRemote: string): Promise<void> {
    assertCommit(commit);
    assertCommit(expectedRemote);
    try {
      await this.#git.push(REMOTE_NAME, commit, branch, expectedRemote);
    } catch (error) {
      throw new Error(
        `GitHub rejected the lease-protected replacement, usually because another host updated the branch. No remote history was overwritten. Sync again to review the new state. ${errorMessage(error)}`,
      );
    }
  }

  #fetchBranch(branch: string): Promise<void> {
    return this.#git.fetch(REMOTE_NAME, branch);
  }

  async #configuredBranch(): Promise<string> {
    return this.#git.required(
      ["config", "--get", SYNC_BRANCH_KEY],
      "The linked GitHub branch is missing; reconnect the repository",
    );
  }

  async #currentBranch(): Promise<string> {
    return this.#git.required(
      ["symbolic-ref", "--short", "HEAD"],
      "The local repository is detached. Check out a local branch before syncing",
    );
  }

  async #resolutionCommit(
    treeSource: string,
    parents: readonly string[],
    message: string,
  ): Promise<string> {
    const tree = await this.#git.tree(treeSource);
    return this.#resolutionCommitTree(tree, parents, message);
  }

  async #resolutionCommitTree(
    tree: string,
    parents: readonly string[],
    message: string,
  ): Promise<string> {
    await this.#assertCommitIdentity();
    return this.#git.commitTree(
      tree,
      parents,
      message,
      "Git could not create the resolution snapshot",
    );
  }

  async #applyCommit(commit: string, projectId: string): Promise<void> {
    await this.#git.run(["reset", "--hard", commit]);
    await this.#options.reloadCanonical(projectId);
  }

  async #adoptRemoteHead(commit: string): Promise<void> {
    await this.#git.run(["reset", "--mixed", commit]);
  }

  async #assertReachable(commit: string): Promise<void> {
    const head = await this.#git.required(["rev-parse", "HEAD"], "Local Git history is missing");
    if (!(await this.#git.isAncestor(commit, head))) {
      throw new Error("The selected commit is not part of this project's synchronized history");
    }
  }

  async #assertPreviewReachable(commit: string): Promise<void> {
    const head = await this.#git.required(["rev-parse", "HEAD"], "Local Git history is missing");
    if (await this.#git.isAncestor(commit, head)) return;
    await this.#assertConfigured();
    const branch = await this.#configuredBranch();
    await this.#fetchBranch(branch);
    const remoteHead = await this.#git.fetchedHead(REMOTE_NAME, branch);
    if (await this.#git.isAncestor(commit, remoteHead)) return;
    throw new Error("The selected commit is not part of this project's synchronized history");
  }

  async #commitSummary(
    commit: string,
    known?: GitCommitMetadata,
  ): Promise<RepositoryCommitSummary> {
    assertCommit(commit);
    const metadata = known ?? (await this.#git.commitMetadata(commit));
    const paths = await this.#git.changedPaths(commit, await this.#git.parent(commit));
    return {
      commit,
      ...metadata,
      changedPaths: paths,
      affectedPages: await this.#affectedPages(commit, paths),
    };
  }

  async #affectedPages(
    commit: string,
    paths: readonly string[],
  ): Promise<readonly RepositoryAffectedPage[]> {
    const identities = new Map<string, { readonly sectionId: string; readonly pageId: string }>();
    for (const path of paths) {
      const match = /^sections\/([^/]+)\/pages\/([^/]+)\//.exec(path);
      if (match?.[1] === undefined || match[2] === undefined) continue;
      identities.set(`${match[1]}:${match[2]}`, { sectionId: match[1], pageId: match[2] });
    }
    return Promise.all(
      [...identities.values()].map(async ({ sectionId, pageId }) => {
        let title = "Deleted page";
        try {
          title = (await readSnapshotPageManifest(this.#git, commit, sectionId, pageId)).title;
        } catch {
          const parent = await this.#git.parent(commit);
          if (parent !== undefined) {
            try {
              title = (await readSnapshotPageManifest(this.#git, parent, sectionId, pageId)).title;
            } catch {
              // The path still identifies the affected page when its old title is unavailable.
            }
          }
        }
        return { sectionId, pageId, title };
      }),
    );
  }

  async #workingTreeSummary(baseHead: string | undefined): Promise<RepositoryCommitSummary> {
    const preview = await this.#captureWorkingTreePreview(baseHead);
    return this.#commitSummary(preview.commit, {
      timestamp: preview.timestamp,
      author: "Local working tree",
      message: "Current local working tree",
    });
  }

  async #captureWorkingTreePreview(baseHead: string | undefined): Promise<{
    readonly commit: string;
    readonly timestamp: string;
  }> {
    if (baseHead !== undefined) assertCommit(baseHead);
    const files = await this.#workingTreeFiles();
    const tree = await this.#git.writeTree(files);
    const commit = await this.#git.commitTree(
      tree,
      baseHead === undefined ? [] : [baseHead],
      "SquillPad working tree preview",
      "Git could not create a local working-tree preview",
      {
        GIT_AUTHOR_NAME: "SquillPad Preview",
        GIT_AUTHOR_EMAIL: "squillpad-preview@localhost",
        GIT_COMMITTER_NAME: "SquillPad Preview",
        GIT_COMMITTER_EMAIL: "squillpad-preview@localhost",
      },
    );
    const hierarchy = await loadSnapshotHierarchy(this.#git, commit);
    const timestamp = new Date().toISOString();
    this.#workingTreePreviews.set(commit, { tree, baseHead, hierarchy });
    while (this.#workingTreePreviews.size > 16) {
      const oldest = this.#workingTreePreviews.keys().next().value;
      if (oldest === undefined) break;
      this.#workingTreePreviews.delete(oldest);
    }
    return { commit, timestamp };
  }

  async #workingTreeFiles(): Promise<ReadonlyMap<string, Buffer>> {
    const files = new Map<string, Buffer>();
    for (const path of await this.#git.workingTreePaths()) {
      if (!isAllowedProjectPath(path)) {
        throw new Error(`The local working tree contains an unexpected project path: ${path}`);
      }
      try {
        files.set(path, await readFile(join(this.#options.projectRoot, path)));
      } catch (error) {
        if (!isMissingFileError(error)) throw error;
      }
    }
    return files;
  }

  async #assertWorkingTreePreviewCurrent(
    preview: WorkingTreePreview,
    currentHead: string | undefined,
  ): Promise<void> {
    if (preview.baseHead !== currentHead) {
      throw new Error("The local snapshot changed while the conflict review was open.");
    }
    if ((await this.#git.writeTree(await this.#workingTreeFiles())) !== preview.tree) {
      throw new Error("The local working tree changed while the conflict review was open.");
    }
  }

  async #materializeReviewedLocal(expectedLocal: string): Promise<{
    readonly head: string;
    readonly preview: boolean;
  }> {
    assertCommit(expectedLocal);
    const currentHead = await this.#git.optional(["rev-parse", "--verify", "HEAD"]);
    const localPreview = this.#workingTreePreviews.get(expectedLocal);
    if (localPreview !== undefined) {
      await this.#assertWorkingTreePreviewCurrent(localPreview, currentHead);
      const head = await this.#commitCanonicalSnapshot();
      if ((await this.#git.tree(head)) !== localPreview.tree) {
        throw new Error("The local working tree changed while the conflict review was open.");
      }
      return { head, preview: true };
    }
    return { head: await this.#commitCanonicalSnapshot(), preview: false };
  }
}

function validateGitHubUrl(value: string): string {
  const url = value.trim();
  if (!isGitHubSshUrl(url)) {
    throw new Error(
      "Use an SSH GitHub repository URL in the form git@github.com:owner/repository.git or git@github.company.com:owner/repository.git.",
    );
  }
  return url;
}

// Accepts github.com and GitHub Enterprise hosts such as github.company.com.
const GITHUB_SSH_URL =
  /^git@github(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/;

function isGitHubSshUrl(value: string): boolean {
  return GITHUB_SSH_URL.test(value.trim());
}

function snapshotMessage(note: string | undefined): string {
  const suffix = note?.trim().replace(/\s+/g, " ");
  if ((suffix?.length ?? 0) > 200)
    throw new Error("Snapshot notes must be 200 characters or fewer");
  const base = `SquillPad snapshot ${new Date().toISOString()}`;
  return suffix === undefined || suffix.length === 0 ? base : `${base}\n\n${suffix}`;
}

function snapshotCount(count: number): string {
  return count === 1 ? "1 snapshot" : `${count} snapshots`;
}

function invertLineChanges(changes: RepositoryLineChanges): RepositoryLineChanges {
  return { insertions: changes.deletions, deletions: changes.insertions };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function conflictPageIdentity(
  path: string,
): { readonly sectionId: string; readonly pageId: string } | undefined {
  const match = /^sections\/([^/]+)\/pages\/([^/]+)\/(?:canvas\.jsonl|markdown\/)/.exec(path);
  return match?.[1] === undefined || match[2] === undefined
    ? undefined
    : { sectionId: match[1], pageId: match[2] };
}
