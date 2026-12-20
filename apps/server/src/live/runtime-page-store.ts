import { constants as fsConstants } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { replaceFile } from "@squillpad/storage";
import { isWindowsDeviceName } from "@squillpad/core-model";
import { createPageDocument, materializePageDocument } from "@squillpad/synchronization";
import * as Y from "yjs";

// Runtime Yjs state under .squillpad-runtime/. It lets a returning client continue the same
// document history; canonical project files remain the durable record.

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const UUID_GENERATION_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A room's snapshot and append-only update journal. */
export interface RuntimeFiles {
  readonly projectRoot: string;
  readonly snapshotPath: string;
  readonly updatesPath: string;
}

/** Returns the runtime file names for a room, which cache cleanup must preserve while loaded. */
export function runtimeFileNames(roomId: string): readonly [string, string] {
  const key = createHash("sha256").update(roomId).digest("hex");
  return [`${key}.snapshot`, `${key}.updates`];
}

/** Resolves and checks a room's runtime paths, creating the runtime directory if needed. */
export async function prepareRuntimeFiles(
  projectRoot: string,
  roomId: string,
): Promise<RuntimeFiles> {
  const directory = join(projectRoot, ".squillpad-runtime", "sync");
  await assertRuntimePath(projectRoot, directory);
  await mkdir(directory, { recursive: true });
  const [snapshotName, updatesName] = runtimeFileNames(roomId);
  const files = {
    projectRoot,
    snapshotPath: join(directory, snapshotName),
    updatesPath: join(directory, updatesName),
  };
  await assertRuntimePath(projectRoot, files.snapshotPath);
  await assertRuntimePath(projectRoot, files.updatesPath);
  return files;
}

/** Restores a room document from runtime state, or hydrates it from canonical content. */
export async function loadRuntimeDocument(
  files: RuntimeFiles,
  canonical: Parameters<typeof createPageDocument>[0],
): Promise<Y.Doc> {
  const snapshot = await readOptional(files.snapshotPath);
  const updates = await readOptional(files.updatesPath);
  if (snapshot === undefined && updates === undefined) return createPageDocument(canonical);
  const document = new Y.Doc();
  if (snapshot !== undefined && snapshot.length > 0) Y.applyUpdate(document, snapshot);
  if (updates !== undefined) {
    for (const update of parseUpdateFrames(updates)) Y.applyUpdate(document, update);
  }
  materializePageDocument(document);
  return document;
}

/** Moves unreadable runtime state aside so the room can be rebuilt from canonical files. */
export async function quarantineRuntimeFiles(files: RuntimeFiles): Promise<void> {
  await quarantine(files.snapshotPath);
  await quarantine(files.updatesPath);
}

/** Replaces the snapshot with the full document state and empties the update journal. */
export async function compactRuntimeFiles(files: RuntimeFiles, state: Uint8Array): Promise<void> {
  await assertRuntimePath(files.projectRoot, files.snapshotPath);
  await assertRuntimePath(files.projectRoot, files.updatesPath);
  await atomicWrite(files.projectRoot, files.snapshotPath, state);
  await atomicWrite(files.projectRoot, files.updatesPath, new Uint8Array());
}

/** Appends one length-prefixed update to the journal. */
export async function appendRuntimeUpdate(files: RuntimeFiles, update: Uint8Array): Promise<void> {
  await assertRuntimePath(files.projectRoot, files.updatesPath);
  const handle = await open(
    files.updatesPath,
    fsConstants.O_CREAT | fsConstants.O_APPEND | fsConstants.O_WRONLY | fsConstants.O_NOFOLLOW,
    0o600,
  );
  try {
    const status = await handle.stat();
    if (!status.isFile() || status.nlink !== 1) {
      throw new Error("Runtime journals must be regular files without hard links");
    }
    await handle.writeFile(frameUpdate(update));
  } finally {
    await handle.close();
  }
}

/** Reads the stored room-generation ID that invalidates browser rooms from older loads. */
export async function readSynchronizationGeneration(
  projectRoot: string,
): Promise<string | undefined> {
  const path = synchronizationGenerationPath(projectRoot);
  await assertRuntimePath(projectRoot, path);
  const stored = await readOptional(path);
  const generation = stored === undefined ? undefined : UTF8_DECODER.decode(stored).trim();
  return generation !== undefined && UUID_GENERATION_PATTERN.test(generation)
    ? generation
    : undefined;
}

export async function writeSynchronizationGeneration(
  projectRoot: string,
  generation: string,
): Promise<void> {
  const path = synchronizationGenerationPath(projectRoot);
  await assertRuntimePath(projectRoot, path);
  await mkdir(join(projectRoot, ".squillpad-runtime"), { recursive: true });
  await assertRuntimePath(projectRoot, path);
  await atomicWrite(projectRoot, path, new TextEncoder().encode(`${generation}\n`));
}

/** Reads a file directly under `.squillpad-runtime`, or undefined when it does not exist. */
export async function readRuntimeFile(
  projectRoot: string,
  name: string,
): Promise<Uint8Array | undefined> {
  const path = runtimeFilePath(projectRoot, name);
  await assertRuntimePath(projectRoot, path);
  return readOptional(path);
}

/** Atomically replaces a file directly under `.squillpad-runtime`. */
export async function writeRuntimeFile(
  projectRoot: string,
  name: string,
  bytes: Uint8Array,
): Promise<void> {
  const path = runtimeFilePath(projectRoot, name);
  await assertRuntimePath(projectRoot, path);
  await mkdir(join(projectRoot, ".squillpad-runtime"), { recursive: true });
  await assertRuntimePath(projectRoot, path);
  await atomicWrite(projectRoot, path, bytes);
}

function runtimeFilePath(projectRoot: string, name: string): string {
  if (!/^[a-z0-9_-]+\.json$/.test(name) || isWindowsDeviceName(name))
    throw new Error("Invalid runtime filename");
  return join(projectRoot, ".squillpad-runtime", name);
}

function synchronizationGenerationPath(projectRoot: string): string {
  return join(projectRoot, ".squillpad-runtime", "synchronization-generation");
}

async function atomicWrite(
  projectRoot: string,
  filePath: string,
  bytes: Uint8Array,
): Promise<void> {
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await replaceFile(temporaryPath, filePath, () => assertRuntimePath(projectRoot, filePath));
    await syncDirectory(filePath);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

async function syncDirectory(filePath: string): Promise<void> {
  try {
    const directory = await open(resolve(filePath, ".."), "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch {
    // Directory fsync is unavailable on some supported platforms and is best effort for runtime data.
  }
}

async function readOptional(filePath: string): Promise<Uint8Array | undefined> {
  try {
    return await readFile(filePath);
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return undefined;
    throw error;
  }
}

async function quarantine(filePath: string): Promise<void> {
  try {
    await rename(filePath, `${filePath}.corrupt-${Date.now()}`);
  } catch (error) {
    if (!isFileSystemError(error, "ENOENT")) throw error;
  }
}

function frameUpdate(update: Uint8Array): Uint8Array {
  const frame = new Uint8Array(4 + update.length);
  new DataView(frame.buffer).setUint32(0, update.length);
  frame.set(update, 4);
  return frame;
}

function parseUpdateFrames(bytes: Uint8Array): readonly Uint8Array[] {
  const result: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 4 > bytes.length) throw new Error("Truncated synchronization update header");
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0);
    offset += 4;
    if (length === 0 || offset + length > bytes.length) {
      throw new Error("Truncated synchronization update payload");
    }
    result.push(bytes.slice(offset, offset + length));
    offset += length;
  }
  return result;
}

/** Rejects runtime paths that leave the project or pass through links or hard-linked files. */
async function assertRuntimePath(root: string, path: string): Promise<void> {
  const pathFromRoot = relative(root, path);
  if (pathFromRoot.startsWith(`..${sep}`) || pathFromRoot === ".." || isAbsolute(pathFromRoot)) {
    throw new Error("Runtime path escaped the project root");
  }
  let current = root;
  const segments = pathFromRoot.split(sep);
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment);
    try {
      const status = await lstat(current);
      if (
        status.isSymbolicLink() ||
        (status.isFile() && status.nlink !== 1) ||
        (index < segments.length - 1
          ? !status.isDirectory()
          : !status.isDirectory() && !status.isFile())
      ) {
        throw new Error("Runtime synchronization paths must be real files and directories");
      }
    } catch (error) {
      if (!isFileSystemError(error, "ENOENT")) throw error;
    }
  }
}

function isFileSystemError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
