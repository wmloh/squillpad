import { randomUUID } from "node:crypto";
import { execFile, type ExecFileException } from "node:child_process";
import { appendFile, lstat, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import type { RepositoryLineChanges } from "@squillpad/core-model";

const GIT_OUTPUT_LIMIT = 128 * 1024 * 1024;
const GIT_TIMEOUT_MS = 120_000;
const UNTRACKED_DIFF_CONCURRENCY = 8;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;

export interface GitResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

export interface GitTreeEntry {
  readonly mode: string;
  readonly type: string;
  readonly path: string;
}

export interface GitCommitMetadata {
  readonly timestamp: string;
  readonly author: string;
  readonly message: string;
  readonly note?: string;
}

export interface GitRemoteHead {
  readonly branch: string;
  readonly commit: string;
}

type Environment = Readonly<Record<string, string>>;

/**
 * Runs Git commands in one project working tree with hooks and prompts disabled. It knows Git, not
 * SquillPad snapshot policy: callers decide which operations to combine and what failures mean.
 */
export class GitRepository {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  get root(): string {
    return this.#root;
  }

  run(
    args: readonly string[],
    allowedCodes: readonly number[] = [0],
    environment: Environment = {},
  ): Promise<GitResult> {
    return runGit(this.#root, args, allowedCodes, environment);
  }

  /** Returns trimmed output, or undefined when the command fails in an expected way or is empty. */
  async optional(args: readonly string[]): Promise<string | undefined> {
    const result = await this.run(args, [0, 1, 2, 128]);
    if (result.code !== 0) return undefined;
    const value = result.stdout.trim();
    return value.length === 0 ? undefined : value;
  }

  /** Returns trimmed output, prefixing any failure with the caller's explanation. */
  async required(
    args: readonly string[],
    failure: string,
    environment: Environment = {},
  ): Promise<string> {
    try {
      return (await this.run(args, [0], environment)).stdout.trim();
    } catch (error) {
      throw new Error(`${failure}: ${errorMessage(error)}`);
    }
  }

  async requiredInput(args: readonly string[], input: Buffer, failure: string): Promise<string> {
    try {
      return (await runGitInput(this.#root, args, input, [0])).stdout.trim();
    } catch (error) {
      throw new Error(`${failure}: ${errorMessage(error)}`);
    }
  }

  async hasRepository(): Promise<boolean> {
    try {
      return (await lstat(join(this.#root, ".git"))).isDirectory();
    } catch (error) {
      if (isFileSystemError(error, "ENOENT")) return false;
      throw error;
    }
  }

  /** Adds missing patterns to the repository's untracked `info/exclude` file. */
  async ensureLocalExclude(patterns: readonly string[]): Promise<void> {
    if (!(await this.hasRepository())) return;
    const path = resolve(
      this.#root,
      await this.required(
        ["rev-parse", "--git-path", "info/exclude"],
        "Git exclude file is missing",
      ),
    );
    let current = "";
    try {
      current = await readFile(path, "utf8");
    } catch (error) {
      if (!isFileSystemError(error, "ENOENT")) throw error;
    }
    const lines = new Set(current.split(/\r?\n/).map((line) => line.trim()));
    const missing = patterns.filter((pattern) => !lines.has(pattern));
    if (missing.length === 0) return;
    await mkdir(dirname(path), { recursive: true });
    const separator = current.length > 0 && !current.endsWith("\n") ? "\n" : "";
    await appendFile(path, `${separator}${missing.join("\n")}\n`, "utf8");
  }

  head(): Promise<string | undefined> {
    return this.optional(["rev-parse", "--verify", "HEAD"]);
  }

  tree(commit: string): Promise<string> {
    return this.required(["rev-parse", `${commit}^{tree}`], "Git snapshot tree is missing");
  }

  parent(commit: string): Promise<string | undefined> {
    return this.optional(["rev-parse", `${commit}^`]);
  }

  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    return (
      (await this.run(["merge-base", "--is-ancestor", ancestor, descendant], [0, 1])).code === 0
    );
  }

  showBytes(commit: string, path: string): Promise<Buffer> {
    // Unlike `show`, `cat-file` does not resolve this object name as a possible worktree path.
    return runGitBuffer(this.#root, ["cat-file", "blob", `${commit}:${path}`]);
  }

  async showText(commit: string, path: string): Promise<string> {
    try {
      const bytes = await this.showBytes(commit, path);
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      throw new Error(
        `Git snapshot is missing or has invalid UTF-8 in ${path}: ${errorMessage(error)}`,
      );
    }
  }

  async treeEntries(commit: string): Promise<readonly GitTreeEntry[]> {
    const output = (await this.run(["ls-tree", "-r", "-z", commit])).stdout;
    return splitNull(output).map((line) => {
      const match = /^(\d+) ([^ ]+) [0-9a-f]+\t([\s\S]+)$/.exec(line);
      if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) {
        throw new Error("Git returned a malformed project tree");
      }
      return { mode: match[1], type: match[2], path: match[3] };
    });
  }

  async hasWorkingTreeChanges(): Promise<boolean> {
    const status = await this.run(["status", "--porcelain=v1", "--untracked-files=all", "--", "."]);
    return status.stdout.trim().length > 0;
  }

  /** Lists tracked and untracked, non-ignored paths in the working tree. */
  async workingTreePaths(): Promise<readonly string[]> {
    const output = await this.run([
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      ".",
    ]);
    return splitNull(output.stdout);
  }

  async commitMetadata(commit: string): Promise<GitCommitMetadata> {
    const output = await this.required(
      ["show", "--no-patch", "--format=%cI%x1f%an%x1f%s%x1f%b", commit],
      "Git snapshot metadata is missing",
    );
    const [timestamp, author, message, body] = output.split("\u001f");
    if (timestamp === undefined || author === undefined || message === undefined) {
      throw new Error("Git returned malformed snapshot metadata");
    }
    return withNote({ timestamp, author, message }, body);
  }

  /** Lists the first-parent line ending at `head`, oldest first. */
  async firstParentLine(head: string): Promise<readonly string[]> {
    const output = await this.run(["rev-list", "--first-parent", "--reverse", head]);
    return output.stdout.split(/\r?\n/).filter((line) => line.length > 0);
  }

  /** Reads what is needed to recreate a commit on another parent with its identity and message. */
  async commitSource(commit: string): Promise<{
    readonly tree: string;
    readonly message: string;
    readonly environment: Environment;
  }> {
    const output = await this.required(
      ["show", "--no-patch", "--format=%T%x1f%an%x1f%ae%x1f%aI%x1f%cn%x1f%ce%x1f%cI%x1f%B", commit],
      "Git snapshot metadata is missing",
    );
    const [
      tree,
      authorName,
      authorEmail,
      authorDate,
      committerName,
      committerEmail,
      committerDate,
      message,
    ] = output.split("\u001f");
    if (
      tree === undefined ||
      authorName === undefined ||
      authorEmail === undefined ||
      authorDate === undefined ||
      committerName === undefined ||
      committerEmail === undefined ||
      committerDate === undefined ||
      message === undefined
    ) {
      throw new Error("Git returned malformed snapshot metadata");
    }
    return {
      tree,
      message: message.trim(),
      environment: {
        GIT_AUTHOR_NAME: authorName,
        GIT_AUTHOR_EMAIL: authorEmail,
        GIT_AUTHOR_DATE: authorDate,
        GIT_COMMITTER_NAME: committerName,
        GIT_COMMITTER_EMAIL: committerEmail,
        GIT_COMMITTER_DATE: committerDate,
      },
    };
  }

  /** Returns commits reachable from HEAD in topological order with their metadata. */
  async log(limit: number): Promise<readonly (GitCommitMetadata & { commit: string })[]> {
    const output = await this.run([
      "log",
      `--max-count=${limit}`,
      "--topo-order",
      "--format=%H%x1f%cI%x1f%an%x1f%s%x1f%b%x1e",
      "HEAD",
    ]);
    return output.stdout
      .split("\u001e")
      .map((record) => record.trim())
      .filter((record) => record.length > 0)
      .map((record) => {
        const [commit, timestamp, author, message, body] = record.split("\u001f");
        if (
          commit === undefined ||
          timestamp === undefined ||
          author === undefined ||
          message === undefined
        ) {
          throw new Error("Git returned malformed history metadata");
        }
        return withNote({ commit, timestamp, author, message }, body);
      });
  }

  /** Lists paths changed by a commit, relative to its first parent or to the empty tree. */
  async changedPaths(commit: string, parent: string | undefined): Promise<readonly string[]> {
    const result =
      parent === undefined
        ? await this.run([
            "diff-tree",
            "--root",
            "--no-commit-id",
            "--name-only",
            "-r",
            "-z",
            commit,
          ])
        : await this.run(["diff", "--name-only", "-z", parent, commit]);
    return splitNull(result.stdout);
  }

  async deletedPaths(from: string, to: string): Promise<readonly string[]> {
    const result = await this.run(["diff", "--diff-filter=D", "--name-only", "-z", from, to]);
    return splitNull(result.stdout);
  }

  async lineChanges(from: string, to: string): Promise<RepositoryLineChanges> {
    return parseNumstat((await this.run(["diff", "--numstat", from, to, "--", "."])).stdout);
  }

  /**
   * Counts line changes per file from a commit to another commit, or to the working tree
   * (including untracked files) when `to` is omitted. Renames count as a delete plus an add.
   */
  async lineChangesByPath(
    from: string,
    to?: string,
  ): Promise<ReadonlyMap<string, RepositoryLineChanges>> {
    const range = to === undefined ? [from] : [from, to];
    const result = await this.run(["diff", "--numstat", "--no-renames", "-z", ...range, "--", "."]);
    const changes = new Map<string, RepositoryLineChanges>();
    for (const record of splitNull(result.stdout)) {
      const [, insertions, deletions, path] = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(record) ?? [];
      if (insertions === undefined || deletions === undefined || path === undefined) continue;
      changes.set(path, { insertions: safeCount(insertions), deletions: safeCount(deletions) });
    }
    if (to !== undefined) return changes;
    for (const [path, insertions] of await this.#untrackedInsertions()) {
      changes.set(path, { insertions, deletions: 0 });
    }
    return changes;
  }

  /** Counts line changes from a commit to the working tree, including untracked files. */
  async workingTreeLineChanges(base: string): Promise<RepositoryLineChanges> {
    const changes = parseNumstat((await this.run(["diff", "--numstat", base, "--", "."])).stdout);
    let insertions = changes.insertions;
    for (const count of (await this.#untrackedInsertions()).values()) insertions += count;
    return { insertions, deletions: changes.deletions };
  }

  /** Counts the lines of each untracked file, running a bounded number of Git processes. */
  async #untrackedInsertions(): Promise<ReadonlyMap<string, number>> {
    const untracked = await this.run([
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      ".",
    ]);
    const insertions = new Map<string, number>();
    const paths = splitNull(untracked.stdout).values();
    const countNext = async () => {
      for (const path of paths) {
        const added = await this.run(
          ["diff", "--no-index", "--numstat", "--", "/dev/null", path],
          [0, 1],
        );
        insertions.set(path, parseNumstat(added.stdout).insertions);
      }
    };
    await Promise.all(Array.from({ length: UNTRACKED_DIFF_CONCURRENCY }, countNext));
    return insertions;
  }

  async unresolvedConflicts(): Promise<string> {
    return (await this.run(["diff", "--name-only", "--diff-filter=U"])).stdout.trim();
  }

  /** Returns the marker name of an unfinished merge, cherry-pick, revert or bisect, if any. */
  async unfinishedOperation(): Promise<string | undefined> {
    for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG"]) {
      const path = await this.optional(["rev-parse", "--git-path", marker]);
      if (path === undefined) continue;
      try {
        await lstat(resolve(this.#root, path));
        return marker;
      } catch (error) {
        if (!isFileSystemError(error, "ENOENT")) throw error;
      }
    }
    return undefined;
  }

  async hasCommitIdentity(): Promise<boolean> {
    const name = await this.optional(["config", "--get", "user.name"]);
    const email = await this.optional(["config", "--get", "user.email"]);
    return name !== undefined && email !== undefined;
  }

  /** Reads a remote's symbolic HEAD; undefined means the remote has no commits. */
  async remoteHead(remote: string): Promise<GitRemoteHead | undefined> {
    const result = await this.run(["ls-remote", "--symref", remote, "HEAD"]);
    const lines = result.stdout.split(/\r?\n/).filter((line) => line.length > 0);
    const symbolic = lines.find((line) => line.startsWith("ref: refs/heads/"));
    const head = lines.find((line) => /^[0-9a-f]{40}\tHEAD$/.test(line));
    if (symbolic === undefined && head === undefined) return undefined;
    if (symbolic === undefined || head === undefined) {
      throw new Error(
        "The GitHub repository has commits but no valid default branch. Set its default branch on GitHub and try again.",
      );
    }
    const branch = symbolic.slice("ref: refs/heads/".length).split("\t")[0]?.trim();
    const commit = head.split("\t")[0];
    if (branch === undefined || branch.length === 0 || commit === undefined) {
      throw new Error("GitHub returned malformed default-branch information");
    }
    assertCommit(commit);
    return { branch, commit };
  }

  async fetch(remote: string, branch: string): Promise<void> {
    await this.run([
      "fetch",
      "--prune",
      remote,
      `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`,
    ]);
  }

  fetchedHead(remote: string, branch: string): Promise<string> {
    return this.required(
      ["rev-parse", `refs/remotes/${remote}/${branch}`],
      "The fetched GitHub branch has no commit",
    );
  }

  async push(
    remote: string,
    commit: string,
    branch: string,
    expectedRemote?: string,
  ): Promise<void> {
    await this.run([
      "push",
      "--porcelain",
      ...(expectedRemote === undefined
        ? []
        : [`--force-with-lease=refs/heads/${branch}:${expectedRemote}`]),
      remote,
      `${commit}:refs/heads/${branch}`,
    ]);
  }

  async commitTree(
    tree: string,
    parents: readonly string[],
    message: string,
    failure: string,
    environment: Environment = {},
  ): Promise<string> {
    const commit = await this.required(
      ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent]), "-m", message],
      failure,
      environment,
    );
    assertCommit(commit);
    return commit;
  }

  /** Writes files into an object-database tree through a temporary index, leaving HEAD alone. */
  async writeTree(files: ReadonlyMap<string, Buffer>): Promise<string> {
    const indexPath = join(this.#root, ".squillpad-runtime", `merge-index-${randomUUID()}`);
    const index = { GIT_INDEX_FILE: indexPath };
    try {
      await this.run(["read-tree", "--empty"], [0], index);
      for (const [path, contents] of [...files].sort(([left], [right]) =>
        left.localeCompare(right),
      )) {
        const blob = await this.requiredInput(
          ["hash-object", "-w", "--stdin"],
          contents,
          "Git could not store a combined project file",
        );
        assertCommit(blob);
        await this.required(
          ["update-index", "--add", "--cacheinfo", "100644", blob, path],
          "Git could not stage a combined project file",
          index,
        );
      }
      return await this.required(
        ["write-tree"],
        "Git could not write the combined project tree",
        index,
      );
    } finally {
      await rm(indexPath, { force: true });
      await rm(`${indexPath}.lock`, { force: true });
    }
  }
}

/** Throws unless the value is a full hexadecimal object ID. */
export function assertCommit(value: string): void {
  if (!COMMIT_PATTERN.test(value)) throw new Error("Invalid Git commit identifier");
}

export function splitNull(value: string): readonly string[] {
  return value.split("\0").filter((entry) => entry.length > 0);
}

function safeCount(value: string): number {
  const count = Number(value);
  return Number.isSafeInteger(count) ? count : 0;
}

function parseNumstat(output: string): RepositoryLineChanges {
  return output.split("\n").reduce<RepositoryLineChanges>(
    (total, line) => {
      const [insertions, deletions] = line.split("\t", 2);
      if (insertions === undefined || deletions === undefined) return total;
      const inserted = Number(insertions);
      const deleted = Number(deletions);
      return {
        insertions: total.insertions + (Number.isSafeInteger(inserted) ? inserted : 0),
        deletions: total.deletions + (Number.isSafeInteger(deleted) ? deleted : 0),
      };
    },
    { insertions: 0, deletions: 0 },
  );
}

function gitOptions(root: string, environment: Environment) {
  return {
    cwd: root,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...environment },
    maxBuffer: GIT_OUTPUT_LIMIT,
    timeout: GIT_TIMEOUT_MS,
  };
}

function runGit(
  root: string,
  args: readonly string[],
  allowedCodes: readonly number[],
  environment: Environment,
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      safeGitArguments(root, args),
      { ...gitOptions(root, environment), encoding: "utf8" },
      (error, stdout, stderr) =>
        settleGit(args, allowedCodes, error, stdout, stderr, resolve, reject),
    );
  });
}

function runGitInput(
  root: string,
  args: readonly string[],
  input: Buffer,
  allowedCodes: readonly number[],
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      safeGitArguments(root, args),
      { ...gitOptions(root, {}), encoding: "utf8" },
      (error, stdout, stderr) =>
        settleGit(args, allowedCodes, error, stdout, stderr, resolve, reject),
    );
    // Git can exit before reading its input; its exit status reports the failure.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

function runGitBuffer(root: string, args: readonly string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      safeGitArguments(root, args),
      { ...gitOptions(root, {}), encoding: "buffer" },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout);
          return;
        }
        const detail = stderr.toString("utf8").trim() || error.message;
        reject(new Error(`Git ${args[0] ?? "command"} failed: ${detail}`));
      },
    );
  });
}

function settleGit(
  args: readonly string[],
  allowedCodes: readonly number[],
  error: ExecFileException | null,
  stdout: string,
  stderr: string,
  resolve: (result: GitResult) => void,
  reject: (error: Error) => void,
): void {
  const code = error === null ? 0 : typeof error.code === "number" ? error.code : -1;
  if (allowedCodes.includes(code)) {
    resolve({ stdout, stderr, code });
    return;
  }
  const detail = stderr.trim() || stdout.trim() || error?.message || "unknown Git error";
  reject(new Error(`Git ${args[0] ?? "command"} failed: ${detail}`));
}

function safeGitArguments(root: string, args: readonly string[]): string[] {
  const disabledHooks = join(root, ".squillpad-runtime", "disabled-git-hooks");
  // Snapshot previews hash raw canonical bytes, so index and checkout operations must use
  // those same bytes regardless of the host's Git line-ending configuration.
  return [
    "-c",
    `core.hooksPath=${disabledHooks}`,
    "-c",
    "core.autocrlf=false",
    "-c",
    "core.eol=lf",
    "-c",
    "core.longpaths=true",
    ...args,
  ];
}

function isFileSystemError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Attaches a trimmed commit body as the snapshot note, omitting empty bodies. */
function withNote<T extends GitCommitMetadata>(metadata: T, body: string | undefined): T {
  const note = body?.trim();
  return note === undefined || note.length === 0 ? metadata : { ...metadata, note };
}
