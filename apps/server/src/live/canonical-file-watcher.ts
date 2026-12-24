import { watch, type FSWatcher } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  contentDigest,
  observeCanonicalFile,
  serializePageContentFiles,
  validatePageContent,
  type CanonicalFileObservation,
} from "@squillpad/storage";
import type { SynchronizedPageContent } from "@squillpad/synchronization";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const CANONICAL_PATH = new RegExp(
  `^(?:notebook\\.json|sections/${UUID}/section\\.json|sections/${UUID}/pages/${UUID}/(?:page\\.json|canvas\\.jsonl)|sections/${UUID}/pages/${UUID}/markdown/${UUID}\\.md)$`,
);
const PAGE_FILE = new RegExp(
  `^sections/(${UUID})/pages/(${UUID})/(?:page\\.json|canvas\\.jsonl|markdown/${UUID}\\.md)$`,
);

/** A canonical file's presence, the SHA-256 of its exact bytes or its read error. */
export interface CanonicalFileState {
  readonly exists: boolean;
  readonly digest?: string;
  readonly readError?: string;
  readonly observation?: CanonicalFileObservation;
}

/** Canonical file states keyed by project-relative path. */
export type CanonicalFileMap = Map<string, CanonicalFileState>;

/** Changes found by one rescan, ready for the owner to reconcile with loaded rooms. */
export interface CanonicalRescan {
  readonly changed: readonly string[];
  /** Several files or a manifest changed, so every affected room is reloaded in full. */
  readonly massChange: boolean;
  readonly current: CanonicalFileMap;
}

export interface CanonicalFileWatcherOptions {
  readonly projectRoot: string;
  readonly rescanDelayMs: number;
  /** Whether events still matter; the owner stops reacting before it closes the watcher. */
  readonly isActive: () => boolean;
  /** Called for every relevant event, before the debounced rescan is due. */
  readonly onEvent: () => void;
  /** Called when a debounced rescan should run. */
  readonly onRescanDue: () => void;
  /** Reports a directory that could not be watched for a reason other than its removal. */
  readonly onWatchError: (directory: string, message: string) => void;
  /** Reports that a failed directory is watched again or no longer exists. */
  readonly onWatchRecovered: (directory: string) => void;
}

/**
 * Watches canonical project files for external changes. It owns the directory watchers, the
 * debounce timer, the last scanned file states and the writes the host expects to observe; its
 * owner decides when to rescan and how to apply the changes.
 */
export class CanonicalFileWatcher {
  readonly #options: CanonicalFileWatcherOptions;
  readonly #watchers = new Map<string, FSWatcher>();
  readonly #failedWatches = new Set<string>();
  readonly #files: CanonicalFileMap = new Map();
  readonly #expectedWrites = new Map<
    string,
    { readonly expected: CanonicalFileState; readonly previous: CanonicalFileState }
  >();
  readonly #invalidated = new Set<string>();
  #pendingEvents = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #rescanPending = false;
  #rescanRunning = false;
  #closed = false;

  constructor(options: CanonicalFileWatcherOptions) {
    this.#options = options;
  }

  /** True from the first unprocessed event until its rescan has finished. */
  get busy(): boolean {
    return this.#rescanPending || this.#rescanRunning;
  }

  /** Records the current canonical files and starts watching their directories. */
  async start(): Promise<void> {
    const current = await scanCanonicalFiles(this.#options.projectRoot);
    for (const [path, state] of current) this.#files.set(path, state);
    await this.#refreshWatchers();
  }

  /** Marks a rescan as running and returns the event paths it covers. */
  beginRescan(): readonly string[] {
    this.#clearTimer();
    this.#rescanRunning = true;
    const eventPaths = [...this.#pendingEvents];
    this.#pendingEvents.clear();
    return eventPaths;
  }

  /** Scans the project, refreshes directory watches and filters out the host's own writes. */
  async scan(eventPaths: readonly string[]): Promise<CanonicalRescan> {
    const root = this.#options.projectRoot;
    const invalidated = new Set(this.#invalidated);
    for (const path of eventPaths) invalidated.add(canonicalRelativePath(path, root));
    this.#invalidated.clear();
    const current = await scanCanonicalFiles(root, this.#files, invalidated);
    await this.#refreshWatchers();
    const changed = changedCanonicalPaths(this.#files, current).filter((path) => {
      const expected = this.#expectedWrites.get(path);
      if (expected === undefined) return true;
      const state = current.get(path) ?? missingFileState();
      return !sameFileState(state, expected.expected) && !sameFileState(state, expected.previous);
    });
    const massChange =
      eventPaths.length > 1 ||
      changed.length > 1 ||
      eventPaths.some((path) => isManifestPath(canonicalRelativePath(path, root)));
    return { changed, massChange, current };
  }

  /** Adopts a reconciled scan as the baseline for the next comparison. */
  accept(current: CanonicalFileMap): void {
    this.#files.clear();
    for (const [path, state] of current) this.#files.set(path, state);
  }

  /** Ends a rescan; returns true when events arrived meanwhile and another rescan is scheduled. */
  finishRescan(): boolean {
    this.#rescanRunning = false;
    this.#rescanPending = false;
    if (this.#pendingEvents.size === 0) return false;
    this.#rescanPending = true;
    this.#schedule();
    return true;
  }

  /** Registers the files a page save will write so the rescan does not report them as external. */
  expectPageWrite(
    sectionId: string,
    pageId: string,
    content: SynchronizedPageContent,
    previous: SynchronizedPageContent,
  ): CanonicalFileMap {
    return this.#expectFiles(expectedPageFiles(sectionId, pageId, content, previous));
  }

  observedFile(path: string): CanonicalFileObservation | undefined {
    if (this.#rescanRunning || pathWasInvalidated(path, this.#invalidated)) return undefined;
    return this.#files.get(path)?.observation;
  }

  expectWrites(
    changes: readonly {
      readonly path: string;
      readonly after: string | undefined;
      readonly afterDigest?: string;
    }[],
  ) {
    const files: CanonicalFileMap = new Map();
    for (const { path, after, afterDigest } of changes) {
      files.set(
        path,
        after === undefined
          ? missingFileState()
          : presentFileState(afterDigest ?? contentDigest(after)),
      );
    }
    return this.#expectFiles(files);
  }

  #expectFiles(expected: CanonicalFileMap): CanonicalFileMap {
    for (const [path, state] of expected) {
      this.#expectedWrites.set(path, {
        expected: state,
        previous: this.#files.get(path) ?? missingFileState(),
      });
    }
    return expected;
  }

  /** Clears expectations for a finished save and, when it succeeded, adopts the written files. */
  completeWrites(expected: CanonicalFileMap, success: boolean): void {
    for (const [path, value] of expected) {
      const expectedWrite = this.#expectedWrites.get(path);
      if (expectedWrite !== undefined && sameFileState(expectedWrite.expected, value)) {
        this.#expectedWrites.delete(path);
      }
      if (!success) {
        this.#invalidated.add(path);
        continue;
      }
      if (value.exists) this.#files.set(path, value);
      else this.#files.delete(path);
    }
  }

  /** Forgets all state and stops watching, before `start` is called for a replaced project tree. */
  reset(): void {
    this.#clearTimer();
    this.#pendingEvents.clear();
    this.#rescanPending = false;
    this.#rescanRunning = false;
    this.#closeWatchers();
    this.#failedWatches.clear();
    this.#files.clear();
    this.#expectedWrites.clear();
    this.#invalidated.clear();
  }

  /** Stops watching permanently. */
  close(): void {
    this.#closed = true;
    this.#clearTimer();
    this.#closeWatchers();
  }

  async #refreshWatchers(): Promise<void> {
    const directories = new Set<string>();
    // NTFS refuses to move a page while a watcher holds its Markdown subdirectory.
    const recursive = process.platform === "win32";
    if (recursive) directories.add(this.#options.projectRoot);
    else await collectWatchDirectories(this.#options.projectRoot, directories);
    for (const [directory, watcher] of this.#watchers) {
      if (directories.has(directory)) continue;
      watcher.close();
      this.#watchers.delete(directory);
    }
    for (const directory of this.#failedWatches) {
      if (!directories.has(directory)) this.#watchRecovered(directory);
    }
    for (const directory of directories) {
      if (this.#watchers.has(directory) || this.#closed) continue;
      try {
        // Windows can report long paths for events even when the watch used an 8.3 alias.
        const watchDirectory = recursive ? await realpath(directory) : directory;
        if (this.#closed) continue;
        const watcher = watch(
          watchDirectory,
          { persistent: false, recursive },
          (eventType, filename) => {
            // A replacement directory can have the same path but a different watch handle.
            if (!recursive && eventType === "rename" && filename !== null) {
              const path = resolve(directory, filename.toString());
              if (this.#watchers.has(path)) {
                for (const [watched, handle] of this.#watchers) {
                  if (!isWithin(path, watched)) continue;
                  handle.close();
                  this.#watchers.delete(watched);
                }
              }
            }
            this.#handleEvent(directory, filename);
          },
        );
        watcher.on("error", (error) => {
          if (this.#watchers.get(directory) !== watcher) return;
          watcher.close();
          this.#watchers.delete(directory);
          this.#watchFailed(directory, error);
          this.#handleEvent(directory, null);
        });
        this.#watchers.set(directory, watcher);
        this.#watchRecovered(directory);
      } catch (error) {
        if (isFileSystemError(error, "ENOENT")) this.#watchRecovered(directory);
        else this.#watchFailed(directory, error);
      }
    }
  }

  #watchFailed(directory: string, error: unknown): void {
    this.#failedWatches.add(directory);
    this.#options.onWatchError(directory, errorMessage(error));
  }

  #watchRecovered(directory: string): void {
    if (this.#failedWatches.delete(directory)) this.#options.onWatchRecovered(directory);
  }

  #handleEvent(directory: string, filename: string | Buffer | null): void {
    if (this.#closed || !this.#options.isActive()) return;
    const root = this.#options.projectRoot;
    const candidate = filename === null ? directory : resolve(directory, filename.toString());
    if (!isWithin(root, candidate) || isIgnoredPath(candidate, root)) return;
    this.#invalidated.add(canonicalRelativePath(candidate, root));
    this.#pendingEvents.add(candidate);
    this.#rescanPending = true;
    this.#options.onEvent();
    this.#schedule();
  }

  #schedule(): void {
    this.#clearTimer();
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#options.onRescanDue();
    }, this.#options.rescanDelayMs);
  }

  #clearTimer(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #closeWatchers(): void {
    for (const watcher of this.#watchers.values()) watcher.close();
    this.#watchers.clear();
  }
}

/** Identifies the page a canonical page file belongs to. */
export function pageIdentityFromCanonicalPath(
  path: string,
  projectRoot: string,
): { sectionId: string; pageId: string } | undefined {
  const match = PAGE_FILE.exec(canonicalRelativePath(path, projectRoot));
  if (match === null) return undefined;
  return { sectionId: match[1] as string, pageId: match[2] as string };
}

/** Returns whether a project-relative path is a notebook, section or page manifest. */
export function isManifestPath(relativePath: string): boolean {
  return (
    relativePath === "notebook.json" ||
    relativePath.endsWith("/section.json") ||
    relativePath.endsWith("/page.json")
  );
}

export function canonicalRelativePath(path: string, projectRoot: string): string {
  const local = isAbsolute(path) ? relative(projectRoot, path) : path;
  return canonicalCase(local.split(sep).join("/"));
}

function canonicalCase(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

export function isWithin(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate);
  return (
    pathFromRoot === "" ||
    (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== ".." && !isAbsolute(pathFromRoot))
  );
}

/**
 * Predicts the files a page save writes, using the storage serialization. Markdown files of the
 * previous content that the new content drops are expected to disappear.
 */
function expectedPageFiles(
  sectionId: string,
  pageId: string,
  content: SynchronizedPageContent,
  previous: SynchronizedPageContent,
): CanonicalFileMap {
  const files: CanonicalFileMap = new Map();
  const valid = validatePageContent(content);
  // Storage rejects invalid content before writing, so it produces no file changes to expect.
  if (!valid.success) return files;
  for (const [path, contents] of serializePageContentFiles(sectionId, pageId, valid.data)) {
    files.set(path, presentFileState(contentDigest(contents)));
  }
  for (const objectId of Object.keys(previous.markdown)) {
    const path = `sections/${sectionId}/pages/${pageId}/markdown/${objectId}.md`;
    if (!files.has(path)) files.set(path, missingFileState());
  }
  return files;
}

async function scanCanonicalFiles(
  projectRoot: string,
  previous?: CanonicalFileMap,
  invalidated = new Set<string>(),
): Promise<CanonicalFileMap> {
  const files: CanonicalFileMap = new Map();
  await visit(projectRoot, "");
  return files;

  async function visit(directory: string, relativeDirectory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (isUnwatchedEntry(entry.name, relativeDirectory)) continue;
      const absolutePath = join(directory, entry.name);
      const relativePath = canonicalCase(join(relativeDirectory, entry.name).split(sep).join("/"));
      if (entry.isDirectory()) {
        await visit(absolutePath, relativePath);
      } else if (entry.isFile() && CANONICAL_PATH.test(relativePath)) {
        try {
          const known = pathWasInvalidated(relativePath, invalidated)
            ? undefined
            : previous?.get(relativePath);
          const { digest, observation } = await observeCanonicalFile(
            absolutePath,
            known?.observation,
          );
          const state =
            observation !== undefined && observation === known?.observation
              ? known
              : presentFileState(digest, observation);
          files.set(relativePath, state);
        } catch (error) {
          files.set(relativePath, { exists: true, readError: errorMessage(error) });
        }
      }
    }
  }
}

function pathWasInvalidated(path: string, invalidated: ReadonlySet<string>): boolean {
  while (path !== "") {
    if (invalidated.has(path)) return true;
    const parent = path.lastIndexOf("/");
    path = parent === -1 ? "" : path.slice(0, parent);
  }
  return invalidated.has("");
}

async function collectWatchDirectories(
  root: string,
  result: Set<string>,
  relativeDirectory = "",
): Promise<void> {
  result.add(root);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (isUnwatchedEntry(entry.name, relativeDirectory) || !entry.isDirectory()) continue;
    await collectWatchDirectories(
      join(root, entry.name),
      result,
      join(relativeDirectory, entry.name),
    );
  }
}

/** Runtime state, Git data and the recycle bin hold no live canonical files. */
function isUnwatchedEntry(entry: string, relativeDirectory: string): boolean {
  const name = canonicalCase(entry);
  return (
    name === ".squillpad-runtime" ||
    name === ".git" ||
    (relativeDirectory === "" && name === "trash")
  );
}

function changedCanonicalPaths(
  previous: CanonicalFileMap,
  current: CanonicalFileMap,
): readonly string[] {
  const paths = new Set([...previous.keys(), ...current.keys()]);
  return [...paths].filter(
    (path) =>
      !sameFileState(
        previous.get(path) ?? missingFileState(),
        current.get(path) ?? missingFileState(),
      ),
  );
}

function presentFileState(
  digest: string,
  observation?: CanonicalFileObservation,
): CanonicalFileState {
  return { exists: true, digest, ...(observation === undefined ? {} : { observation }) };
}

function missingFileState(): CanonicalFileState {
  return { exists: false };
}

function sameFileState(left: CanonicalFileState, right: CanonicalFileState): boolean {
  return (
    left.exists === right.exists &&
    left.digest === right.digest &&
    left.readError === right.readError
  );
}

function isIgnoredPath(path: string, root: string): boolean {
  const relativePath = canonicalRelativePath(path, root);
  return (
    relativePath === ".squillpad-runtime" ||
    relativePath.startsWith(".squillpad-runtime/") ||
    relativePath === ".git" ||
    relativePath.startsWith(".git/") ||
    relativePath === "trash" ||
    relativePath.startsWith("trash/")
  );
}

function isFileSystemError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
