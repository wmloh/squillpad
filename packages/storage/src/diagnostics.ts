import { lstat, readdir, rm, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { validateCanvasLines } from "@squillpad/core-model";

import { parseJsonLines, readUtf8 } from "./canonical-documents.js";

const RUNTIME_DIRECTORY = ".squillpad-runtime";
const RUNTIME_SYNC_DIRECTORY = "sync";
const TRASH_DIRECTORY = "trash";

export interface ProjectStorageDiagnostics {
  readonly canonicalBytes: number;
  readonly canonicalFileCount: number;
  readonly runtimeCacheBytes: number;
  readonly runtimeCacheFileCount: number;
  /** Recycle bin contents, counted apart from the live project files. */
  readonly trashBytes: number;
  readonly trashFileCount: number;
  readonly measuredAt: string;
}

export interface RuntimeCacheCleanupResult {
  readonly removedBytes: number;
  readonly removedFileCount: number;
}

export interface OrphanAssetCleanupResult {
  readonly removedBytes: number;
  readonly removedFileCount: number;
}

/** Asset files this recent may belong to an image still being placed, so they are not orphans. */
export const ORPHAN_IMAGE_GRACE_MS = 10 * 60 * 1000;

export interface OrphanImageCleanupOptions {
  /** Image assets referenced by loaded live rooms, by page ID; these are kept. */
  readonly liveImageAssets?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Keeps asset files modified at or after this time, in epoch milliseconds. */
  readonly modifiedBefore?: number;
}

/** Removes only page-local image assets not referenced by that page's canvas JSONL. */
export async function cleanupOrphanImageAssets(
  projectRoot: string,
  options: OrphanImageCleanupOptions = {},
): Promise<OrphanAssetCleanupResult> {
  const root = await validateProjectRoot(projectRoot);
  const sections = await readOptionalDirectory(join(root, "sections"));
  const orphaned: { readonly path: string; readonly size: number }[] = [];
  for (const section of sections) {
    if (!section.isDirectory() || !UUID_PATTERN.test(section.name)) continue;
    const pagesDirectory = join(root, "sections", section.name, "pages");
    await assertOptionalRealDirectory(pagesDirectory, root);
    for (const page of await readOptionalDirectory(pagesDirectory)) {
      if (!page.isDirectory() || !UUID_PATTERN.test(page.name)) continue;
      const pageDirectory = join(pagesDirectory, page.name);
      const canvasPath = join(pageDirectory, "canvas.jsonl");
      const validation = validateCanvasLines(
        parseJsonLines(await readUtf8(canvasPath), canvasPath),
      );
      if (!validation.success) {
        throw new Error(`Cannot safely clean image assets because ${canvasPath} is invalid`);
      }
      const referenced = new Set<string>();
      for (const record of validation.data.canvas) {
        if (record.kind === "image") referenced.add(record.asset);
      }
      await assertOptionalRealDirectory(join(pageDirectory, "assets"), root);
      orphaned.push(
        ...(await orphanAssets(
          pageDirectory,
          referenced,
          options.liveImageAssets?.get(page.name),
          options.modifiedBefore,
        )),
      );
    }
  }
  for (const asset of orphaned) await unlink(asset.path);
  return {
    removedBytes: orphaned.reduce((total, asset) => total + asset.size, 0),
    removedFileCount: orphaned.length,
  };
}

/**
 * Lists a page's asset files that no canonical or live image references, optionally only those
 * modified before a time. Shared by the health report and cleanup so both agree on orphans.
 */
export async function orphanAssets(
  pageDirectory: string,
  referenced: ReadonlySet<string>,
  liveAssets: ReadonlySet<string> | undefined,
  modifiedBefore?: number,
): Promise<{ readonly path: string; readonly size: number }[]> {
  return (await listAssetFiles(pageDirectory))
    .filter(
      (file) =>
        !referenced.has(file.asset) &&
        liveAssets?.has(file.asset) !== true &&
        (modifiedBefore === undefined || file.mtimeMs < modifiedBefore),
    )
    .map(({ path, size }) => ({ path, size }));
}

export interface AssetFile {
  /** Page-relative asset name, as image records reference it. */
  readonly asset: string;
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
}

/** Lists a page's image asset files: the candidates for orphan detection. */
export async function listAssetFiles(pageDirectory: string): Promise<AssetFile[]> {
  const assetsDirectory = join(pageDirectory, "assets");
  const files: AssetFile[] = [];
  for (const entry of await readOptionalDirectory(assetsDirectory)) {
    if (!entry.isFile() || !ASSET_FILENAME_PATTERN.test(entry.name)) continue;
    const path = join(assetsDirectory, entry.name);
    const stats = await lstat(path);
    files.push({ asset: `assets/${entry.name}`, path, size: stats.size, mtimeMs: stats.mtimeMs });
  }
  return files;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ASSET_FILENAME_PATTERN = /^[0-9a-f]{64}\.(?:png|jpe?g|gif|webp)$/;

/** Measures canonical project files, the recycle bin and disposable runtime files independently. */
export async function inspectProjectStorage(
  projectRoot: string,
): Promise<ProjectStorageDiagnostics> {
  const root = await validateProjectRoot(projectRoot);
  const canonical = await measureDirectory(root, true);
  const runtime = await measureOptionalDirectory(join(root, RUNTIME_DIRECTORY));
  const trash = await measureOptionalDirectory(join(root, TRASH_DIRECTORY));
  return {
    canonicalBytes: canonical.bytes,
    canonicalFileCount: canonical.fileCount,
    runtimeCacheBytes: runtime.bytes,
    runtimeCacheFileCount: runtime.fileCount,
    trashBytes: trash.bytes,
    trashFileCount: trash.fileCount,
    measuredAt: new Date().toISOString(),
  };
}

/** Removes only synchronization history below the disposable runtime directory. */
export async function cleanupRuntimeCache(
  projectRoot: string,
  preservedFiles: ReadonlySet<string> = new Set(),
): Promise<RuntimeCacheCleanupResult> {
  const root = await validateProjectRoot(projectRoot);
  const runtime = join(root, RUNTIME_DIRECTORY);
  const sync = join(runtime, RUNTIME_SYNC_DIRECTORY);
  await assertOptionalRealDirectory(runtime, root);
  await assertOptionalRealDirectory(sync, root);
  await measureOptionalDirectory(sync);
  let removedBytes = 0;
  let removedFileCount = 0;
  const entries = await readOptionalDirectory(sync);
  for (const entry of entries) {
    if (isPreservedRuntimeFile(entry.name, preservedFiles)) continue;
    if (entry.isSymbolicLink()) {
      throw new Error(
        `Runtime cache cleanup will not follow symbolic links: ${join(sync, entry.name)}`,
      );
    }
    const path = join(sync, entry.name);
    const size = entry.isDirectory() ? await measureDirectory(path, false) : await fileSize(path);
    await rm(path, { force: true, recursive: true });
    removedBytes += size.bytes;
    removedFileCount += size.fileCount;
  }
  return { removedBytes, removedFileCount };
}

interface SizeTotal {
  readonly bytes: number;
  readonly fileCount: number;
}

/** Keeps the named files and the temporary files that are about to replace them. */
function isPreservedRuntimeFile(name: string, preserved: ReadonlySet<string>): boolean {
  return preserved.has(name.replace(/\.\d+\.\d+\.tmp$/, ""));
}

/** Measures one file, counting nothing when a concurrent save has already replaced it. */
async function fileSize(path: string): Promise<SizeTotal> {
  try {
    return { bytes: (await lstat(path)).size, fileCount: 1 };
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return { bytes: 0, fileCount: 0 };
    throw error;
  }
}

async function measureDirectory(directory: string, skipRuntimeAtRoot: boolean): Promise<SizeTotal> {
  let bytes = 0;
  let fileCount = 0;
  for (const entry of await readOptionalDirectory(directory)) {
    if (skipRuntimeAtRoot && (entry.name === RUNTIME_DIRECTORY || entry.name === TRASH_DIRECTORY)) {
      continue;
    }
    if (entry.name === ".git") continue;
    const entryPath = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Storage diagnostics do not follow symbolic links: ${entryPath}`);
    }
    if (entry.isDirectory()) {
      const nested = await measureDirectory(entryPath, false);
      bytes += nested.bytes;
      fileCount += nested.fileCount;
    } else if (entry.isFile()) {
      const file = await fileSize(entryPath);
      bytes += file.bytes;
      fileCount += file.fileCount;
    }
  }
  return { bytes, fileCount };
}

async function measureOptionalDirectory(directory: string): Promise<SizeTotal> {
  try {
    const stats = await lstat(directory);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error(`Storage diagnostics path must be a real directory: ${directory}`);
    }
    return measureDirectory(directory, false);
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return { bytes: 0, fileCount: 0 };
    throw error;
  }
}

async function readOptionalDirectory(directory: string) {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return [];
    throw error;
  }
}

async function assertOptionalRealDirectory(directory: string, root: string): Promise<void> {
  if (!isWithin(root, directory)) throw new Error("Cleanup path escaped the project root");
  try {
    const stats = await lstat(directory);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error(`Cleanup path must be a real directory: ${directory}`);
    }
  } catch (error) {
    if (!isFileSystemError(error, "ENOENT")) throw error;
  }
}

async function validateProjectRoot(projectRoot: string): Promise<string> {
  if (!isAbsolute(projectRoot)) throw new Error("Project root must be an absolute path");
  const root = resolve(projectRoot);
  const stats = await lstat(root);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error("Project root must be a real directory");
  }
  return root;
}

function isWithin(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate);
  return (
    pathFromRoot === "" ||
    (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== ".." && !isAbsolute(pathFromRoot))
  );
}

function isFileSystemError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
