import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, rename, rm, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

/** Project-relative directory holding staged data for multi-file canonical operations. */
export const RECOVERY_DIRECTORY = ".squillpad-runtime/recovery";

const JOURNAL_FILENAME = "journal.json";
const JOURNAL_VERSION = 1;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const OPERATION_DIRECTORY_PATTERN = new RegExp(`^\\d{13}-${UUID}$`);
const PAGE_DIRECTORY_PATTERN = new RegExp(`^sections/(${UUID})/pages/(${UUID})$`);
const SECTION_DIRECTORY_PATTERN = new RegExp(`^sections/(${UUID})$`);
const TRASHED_PAGE_PATTERN = new RegExp(`^trash/pages/(${UUID})$`);
const TRASHED_SECTION_PATTERN = new RegExp(`^trash/sections/(${UUID})$`);
export const CANVAS_MIGRATION_MARKER = ".squillpad-runtime/canvas-format.json";
const MIGRATION_FILE_PATTERNS = [
  new RegExp(`^sections/${UUID}/pages/${UUID}/canvas\\.jsonl$`),
  new RegExp(`^templates/${UUID}/canvas\\.jsonl$`),
  new RegExp(`^trash/pages/${UUID}/canvas\\.jsonl$`),
  new RegExp(`^trash/sections/${UUID}/pages/${UUID}/canvas\\.jsonl$`),
];
const JOURNAL_FILE_PATTERNS = [
  /^notebook\.json$/,
  /^trash\/manifest\.json$/,
  new RegExp(`^sections/${UUID}/section\\.json$`),
  new RegExp(`^sections/${UUID}/pages/${UUID}/(?:page\\.json|canvas\\.jsonl)$`),
  new RegExp(`^sections/${UUID}/pages/${UUID}/markdown/${UUID}\\.md$`),
];
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const STAGED_PATTERN = /^staged-\d+$/;

export type JournaledOperationKind =
  | "page-save"
  | "page-move"
  | "trash-move"
  | "trash-restore"
  | "canvas-migration";

const OPERATION_LABELS: Readonly<Record<JournaledOperationKind, string>> = {
  "page-save": "page save",
  "page-move": "page move",
  "trash-move": "move to the recycle bin",
  "trash-restore": "restore from the recycle bin",
  "canvas-migration": "canvas migration",
};

/** Boundary reported before each durable step, used by tests to simulate interruption. */
export interface OperationStep {
  readonly operation: JournaledOperationKind;
  readonly phase: "stage" | "commit" | "apply" | "complete";
  readonly path?: string;
}

export type OperationStepHook = (step: OperationStep) => void | Promise<void>;

/** The SHA-256 digest of a file's exact bytes, used when its prior bytes are not held. */
export interface FileDigest {
  readonly sha256: string;
}

/**
 * A replacement of one canonical text file; `after` undefined removes it, and `before` undefined
 * means the file is absent. `afterDigest` may carry a digest the planner already computed.
 */
export interface PlannedFileChange {
  readonly path: string;
  readonly before: Uint8Array | FileDigest | undefined;
  readonly after: string | undefined;
  readonly afterDigest?: string;
}

/** A page or section directory moved between sections or the recycle bin before manifests change. */
export interface PlannedDirectoryMove {
  readonly from: string;
  readonly to: string;
}

interface FileEntry {
  readonly type: "file";
  readonly path: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly staged: string | null;
}

interface MoveEntry {
  readonly type: "directory-move";
  readonly from: string;
  readonly to: string;
}

type JournalEntry = FileEntry | MoveEntry;

interface Journal {
  readonly version: typeof JOURNAL_VERSION;
  readonly id: string;
  readonly operation: JournaledOperationKind;
  readonly createdAt: string;
  readonly entries: readonly JournalEntry[];
}

/** A committed operation whose journal is durable and whose replacements may be incomplete. */
export interface PreparedOperation {
  readonly directory: string;
  readonly journal: Journal;
}

/** Raised when an interrupted operation cannot be finished without overwriting other changes. */
export class OperationRecoveryError extends Error {
  readonly filePath: string;
  readonly operationDirectory: string;

  constructor(message: string, filePath: string, operationDirectory: string) {
    super(message);
    this.name = "OperationRecoveryError";
    this.filePath = filePath;
    this.operationDirectory = operationDirectory;
  }
}

/**
 * Stages every replacement and durably commits the journal. Nothing canonical changes here, so a
 * failure removes the uncommitted directory.
 */
export async function prepareOperation(
  root: string,
  operation: JournaledOperationKind,
  files: readonly PlannedFileChange[],
  move: PlannedDirectoryMove | undefined,
  hooks: {
    readonly beforeStage?: (change: PlannedFileChange) => void | Promise<void>;
    readonly beforeStep?: OperationStepHook | undefined;
  } = {},
): Promise<PreparedOperation> {
  const recoveryRoot = await ensureRecoveryDirectory(root);
  const id = randomUUID();
  const directory = join(recoveryRoot, `${Date.now()}-${id}`);
  await mkdir(directory, { mode: 0o700 });
  try {
    const entries: JournalEntry[] = [];
    if (move !== undefined) entries.push({ type: "directory-move", from: move.from, to: move.to });
    const seen = new Set<string>();
    for (const [index, change] of files.entries()) {
      if (seen.has(change.path)) throw new Error(`Duplicate journaled path ${change.path}`);
      seen.add(change.path);
      await hooks.beforeStage?.(change);
      await hooks.beforeStep?.({ operation, phase: "stage", path: change.path });
      let staged: string | null = null;
      if (change.after !== undefined) {
        staged = `staged-${index}`;
        await writeDurable(join(directory, staged), Buffer.from(change.after, "utf8"));
      }
      entries.push({
        type: "file",
        path: change.path,
        before: change.before === undefined ? null : beforeHash(change.before),
        after:
          change.after === undefined
            ? null
            : (change.afterDigest ?? hashBytes(Buffer.from(change.after, "utf8"))),
        staged,
      });
    }
    const journal: Journal = {
      version: JOURNAL_VERSION,
      id,
      operation,
      createdAt: new Date().toISOString(),
      entries,
    };
    validateJournal(journal, directory);
    await hooks.beforeStep?.({ operation, phase: "commit" });
    const pendingJournal = join(directory, `${JOURNAL_FILENAME}.tmp`);
    await writeDurable(pendingJournal, Buffer.from(`${JSON.stringify(journal)}\n`, "utf8"));
    await rename(pendingJournal, join(directory, JOURNAL_FILENAME));
    await syncDirectory(directory);
    await syncDirectory(recoveryRoot);
    return { directory, journal };
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Finishes a committed operation idempotently. In live mode an operation that has not replaced
 * anything yet is abandoned when another change got there first; recovery mode always reports it.
 */
export async function completeOperation(
  root: string,
  prepared: PreparedOperation,
  options: {
    readonly mode: "live" | "recovery";
    readonly beforeStep?: OperationStepHook | undefined;
  },
): Promise<boolean> {
  const { directory, journal } = prepared;
  const pending = await pendingEntries(root, prepared, options.mode);
  if (pending === undefined) {
    await rm(directory, { recursive: true, force: true });
    return false;
  }
  const touched = new Set<string>();
  for (const entry of pending) {
    if (entry.type === "directory-move") {
      await options.beforeStep?.({ operation: journal.operation, phase: "apply", path: entry.to });
      await ensureRealParent(root, entry.to, directory);
      await rename(join(root, entry.from), join(root, entry.to));
      touched.add(dirname(join(root, entry.from)));
      touched.add(dirname(join(root, entry.to)));
      continue;
    }
    await options.beforeStep?.({ operation: journal.operation, phase: "apply", path: entry.path });
    const target = join(root, entry.path);
    if (entry.staged === null) {
      await unlink(target).catch((error: unknown) => {
        if (!isFileSystemError(error, "ENOENT")) throw error;
      });
    } else {
      await ensureRealParent(root, entry.path, directory);
      await rename(join(directory, entry.staged), target);
    }
    touched.add(dirname(target));
  }
  for (const touchedDirectory of touched) await syncDirectory(touchedDirectory);
  await options.beforeStep?.({ operation: journal.operation, phase: "complete" });
  await unlink(join(directory, JOURNAL_FILENAME));
  await syncDirectory(directory);
  await rm(directory, { recursive: true, force: true });
  return true;
}

/** Reports whether a prepared operation still has a committed journal awaiting completion. */
export async function isOperationCommitted(prepared: PreparedOperation): Promise<boolean> {
  return (await readOptional(join(prepared.directory, JOURNAL_FILENAME))) !== undefined;
}

/**
 * Completes committed operations left by an interrupted host, in creation order, and discards
 * uncommitted staging. Must run under the project lock before other recovery or file watching.
 */
export async function recoverInterruptedOperations(
  root: string,
  options: { readonly beforeStep?: OperationStepHook } = {},
): Promise<void> {
  const recoveryRoot = join(root, RECOVERY_DIRECTORY);
  if (!(await isOptionalRealDirectory(dirname(recoveryRoot), recoveryRoot))) return;
  if (!(await isOptionalRealDirectory(recoveryRoot, recoveryRoot))) return;
  const names = (await readdir(recoveryRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && OPERATION_DIRECTORY_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    const directory = join(recoveryRoot, name);
    const source = await readOptional(join(directory, JOURNAL_FILENAME));
    if (source === undefined) {
      await rm(directory, { recursive: true, force: true });
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(source));
    } catch {
      throw new OperationRecoveryError(
        `The recovery record in ${directory} is unreadable, so an interrupted page operation could not be completed. Inspect the page files it names, then remove that directory before reopening.`,
        directory,
        directory,
      );
    }
    const journal = validateJournal(parsed, directory);
    await completeOperation(root, { directory, journal }, { mode: "recovery", ...options });
  }
  await syncDirectory(recoveryRoot);
}

async function pendingEntries(
  root: string,
  prepared: PreparedOperation,
  mode: "live" | "recovery",
): Promise<readonly JournalEntry[] | undefined> {
  const { directory, journal } = prepared;
  const pending: JournalEntry[] = [];
  let done = 0;
  let conflict: { readonly path: string; readonly reason: string } | undefined;
  for (const entry of journal.entries) {
    if (entry.type === "directory-move") {
      const fromExists = await realDirectoryExists(root, entry.from, directory);
      const toExists = await realDirectoryExists(root, entry.to, directory);
      if (fromExists && !toExists) pending.push(entry);
      else if (!fromExists && toExists) done += 1;
      else
        conflict ??= {
          path: entry.to,
          reason: "the directory exists in both or neither location",
        };
      continue;
    }
    const current = await currentFileHash(root, entry.path, directory);
    if (current === entry.after) {
      done += 1;
    } else if (current === entry.before) {
      if (entry.staged !== null) {
        const staged = await readOptional(join(directory, entry.staged));
        if (staged === undefined || hashBytes(staged) !== entry.after) {
          conflict ??= { path: entry.path, reason: "its staged replacement is missing or damaged" };
          continue;
        }
      }
      pending.push(entry);
    } else {
      conflict ??= { path: entry.path, reason: "it changed after the operation began" };
    }
  }
  if (conflict === undefined) return pending;
  if (mode === "live" && done === 0) return undefined;
  throw new OperationRecoveryError(
    `An interrupted ${OPERATION_LABELS[journal.operation]} could not be completed because ${conflict.path} ${conflict.reason}. Its staged revision was kept in ${directory}. Keep the intended page files, then remove that directory before reopening.`,
    join(root, conflict.path),
    directory,
  );
}

function validateJournal(value: unknown, directory: string): Journal {
  const invalid = () =>
    new OperationRecoveryError(
      `The recovery record in ${directory} is invalid, so an interrupted page operation could not be completed. Inspect the page files it names, then remove that directory before reopening.`,
      directory,
      directory,
    );
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid();
  const journal = value as Record<string, unknown>;
  if (
    journal.version !== JOURNAL_VERSION ||
    typeof journal.id !== "string" ||
    !new RegExp(`^${UUID}$`).test(journal.id) ||
    typeof journal.operation !== "string" ||
    !Object.hasOwn(OPERATION_LABELS, journal.operation) ||
    typeof journal.createdAt !== "string" ||
    !Array.isArray(journal.entries) ||
    journal.entries.length === 0
  ) {
    throw invalid();
  }
  const paths = new Set<string>();
  for (const [index, entry] of (journal.entries as unknown[]).entries()) {
    if (typeof entry !== "object" || entry === null) throw invalid();
    const record = entry as Record<string, unknown>;
    if (record.type === "directory-move") {
      if (index !== 0 || !isAllowedDirectoryMove(journal.operation, record)) {
        throw invalid();
      }
      continue;
    }
    if (
      record.type !== "file" ||
      typeof record.path !== "string" ||
      !isAllowedFileChange(journal.operation, record.path, index, journal.entries.length) ||
      paths.has(record.path) ||
      !isOptionalHash(record.before) ||
      !isOptionalHash(record.after) ||
      (journal.operation === "canvas-migration" &&
        (record.after === null ||
          (record.path !== CANVAS_MIGRATION_MARKER && record.before === null))) ||
      record.before === record.after ||
      !(
        record.staged === null ||
        (typeof record.staged === "string" && STAGED_PATTERN.test(record.staged))
      ) ||
      (record.after === null) !== (record.staged === null)
    ) {
      throw invalid();
    }
    paths.add(record.path);
  }
  return value as Journal;
}

function isAllowedFileChange(
  operation: string,
  path: string,
  index: number,
  total: number,
): boolean {
  if (operation !== "canvas-migration") {
    return JOURNAL_FILE_PATTERNS.some((pattern) => pattern.test(path));
  }
  return index === total - 1
    ? path === CANVAS_MIGRATION_MARKER
    : MIGRATION_FILE_PATTERNS.some((pattern) => pattern.test(path));
}

/** Page moves stay between sections; recycle bin moves keep the page or section ID. */
function isAllowedDirectoryMove(operation: string, record: Record<string, unknown>): boolean {
  if (typeof record.from !== "string" || typeof record.to !== "string") return false;
  const { from, to } = record;
  if (operation === "page-move") {
    const source = PAGE_DIRECTORY_PATTERN.exec(from);
    const target = PAGE_DIRECTORY_PATTERN.exec(to);
    return source !== null && target !== null && source[1] !== target[1] && source[2] === target[2];
  }
  const [live, trashed] = operation === "trash-move" ? [from, to] : [to, from];
  if (operation !== "trash-move" && operation !== "trash-restore") return false;
  const page = PAGE_DIRECTORY_PATTERN.exec(live);
  if (page !== null) return TRASHED_PAGE_PATTERN.exec(trashed)?.[1] === page[2];
  const section = SECTION_DIRECTORY_PATTERN.exec(live);
  return section !== null && TRASHED_SECTION_PATTERN.exec(trashed)?.[1] === section[1];
}

function isOptionalHash(value: unknown): boolean {
  return value === null || (typeof value === "string" && HASH_PATTERN.test(value));
}

async function ensureRecoveryDirectory(root: string): Promise<string> {
  const recoveryRoot = join(root, RECOVERY_DIRECTORY);
  await mkdir(recoveryRoot, { recursive: true, mode: 0o700 });
  for (const path of [dirname(recoveryRoot), recoveryRoot]) {
    const status = await lstat(path);
    if (status.isSymbolicLink() || !status.isDirectory()) {
      throw new Error(`Runtime recovery path must be a real directory: ${path}`);
    }
  }
  return recoveryRoot;
}

async function isOptionalRealDirectory(path: string, operationDirectory: string): Promise<boolean> {
  try {
    const status = await lstat(path);
    if (status.isSymbolicLink() || !status.isDirectory()) {
      throw new OperationRecoveryError(
        `Runtime recovery path must be a real directory: ${path}`,
        path,
        operationDirectory,
      );
    }
    return true;
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return false;
    throw error;
  }
}

/** Hash of a canonical file, or null when absent; rejects links along the path. */
async function currentFileHash(
  root: string,
  relativePath: string,
  operationDirectory: string,
): Promise<string | null> {
  let current = root;
  const segments = relativePath.split("/");
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment);
    let status;
    try {
      status = await lstat(current);
    } catch (error) {
      if (isFileSystemError(error, "ENOENT")) return null;
      throw error;
    }
    const last = index === segments.length - 1;
    if (
      status.isSymbolicLink() ||
      (!last && !status.isDirectory()) ||
      (last && (!status.isFile() || status.nlink !== 1))
    ) {
      throw new OperationRecoveryError(
        `Canonical path ${relativePath} must contain only real directories and an unlinked regular file`,
        current,
        operationDirectory,
      );
    }
  }
  return hashBytes(await readFile(current));
}

async function realDirectoryExists(
  root: string,
  relativePath: string,
  operationDirectory: string,
): Promise<boolean> {
  let current = root;
  for (const segment of relativePath.split("/")) {
    current = join(current, segment);
    try {
      const status = await lstat(current);
      if (status.isSymbolicLink() || !status.isDirectory()) {
        throw new OperationRecoveryError(
          `Canonical path ${relativePath} must contain only real directories`,
          current,
          operationDirectory,
        );
      }
    } catch (error) {
      if (isFileSystemError(error, "ENOENT")) return false;
      throw error;
    }
  }
  return true;
}

/** Creates missing parent directories of a canonical path without following links. */
async function ensureRealParent(
  root: string,
  relativePath: string,
  operationDirectory: string,
): Promise<void> {
  let current = root;
  for (const segment of relativePath.split("/").slice(0, -1)) {
    current = join(current, segment);
    try {
      await mkdir(current);
    } catch (error) {
      if (!isFileSystemError(error, "EEXIST")) throw error;
    }
    const status = await lstat(current);
    if (status.isSymbolicLink() || !status.isDirectory()) {
      throw new OperationRecoveryError(
        `Canonical path ${relativePath} must contain only real directories`,
        current,
        operationDirectory,
      );
    }
  }
}

export async function writeDurable(filePath: string, contents: Uint8Array): Promise<void> {
  const handle = await open(
    filePath,
    fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
    0o600,
  );
  try {
    await handle.writeFile(contents);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Persists directory entries where the platform supports synchronizing directories. */
export async function syncDirectory(directory: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(directory, fsConstants.O_RDONLY);
    await handle.sync();
  } catch (error) {
    if (
      !["EISDIR", "EINVAL", "EPERM", "EBADF", "ENOTSUP"].some((code) =>
        isFileSystemError(error, code),
      )
    ) {
      throw error;
    }
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readOptional(filePath: string): Promise<Buffer | undefined> {
  try {
    return await readFile(filePath);
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return undefined;
    throw error;
  }
}

function beforeHash(before: Uint8Array | FileDigest): string {
  return before instanceof Uint8Array ? hashBytes(before) : before.sha256;
}

function hashBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isFileSystemError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
