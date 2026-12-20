import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { launcherDirectory } from "./launcher-paths.mjs";
import { validateLauncherMetadata } from "./launcher-metadata.mjs";

async function assertLauncherDirectory(directory) {
  await mkdir(directory, { recursive: true });
  if (!(await lstat(directory)).isDirectory())
    throw new Error(`The repository launchers path is not a real directory: ${directory}`);
}

function launcherFilenames(id) {
  return [`${id}.sh`, `${id}.cmd`, `${id}.launcher.json`];
}

export async function inspectLauncherTargets(id, replace, directory = launcherDirectory) {
  await assertLauncherDirectory(directory);
  const names = launcherFilenames(id);
  const existing = new Set();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!names.includes(entry.name.toLowerCase())) continue;
    if (!replace)
      throw new Error(
        `A launcher already exists at ${join(directory, entry.name)}. Use --launcher-only --replace-launcher to replace it explicitly.`,
      );
    if (!names.includes(entry.name) || !entry.isFile())
      throw new Error(
        `Launcher target has a conflicting name or is unsafe: ${join(directory, entry.name)}`,
      );
    existing.add(entry.name);
  }
  return existing;
}

async function staleLock(ownerPath) {
  if (!(await lstat(ownerPath)).isFile()) return false;
  const owner = JSON.parse(await readFile(ownerPath, "utf8"));
  if (owner.hostname !== hostname() || !Number.isSafeInteger(owner.pid) || owner.pid <= 0)
    return false;
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (error) {
    return error?.code === "ESRCH";
  }
}

async function removeEmptyLock(lock) {
  // Another publisher may already have replaced the empty directory with its own lock.
  await rmdir(lock).catch((error) => {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error?.code)) throw error;
  });
}

async function recoverPublicationLock(lock) {
  try {
    if (!(await lstat(lock)).isDirectory()) return false;
    const entries = await readdir(lock);
    if (entries.length > 0) {
      const [owner] = entries;
      if (entries.length !== 1 || !/^owner-[0-9a-f-]+\.json$/.test(owner)) return false;
      const ownerPath = join(lock, owner);
      if (!(await staleLock(ownerPath))) return false;
      // The unique owner filename prevents a second stale-lock recovery from deleting a new owner.
      await unlink(ownerPath);
    }
    await removeEmptyLock(lock);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return true;
    throw error;
  }
}

async function acquirePublicationLock(candidate, lock, replace) {
  try {
    // Publish the nonempty owner directory atomically. An active owner cannot be replaced.
    await rename(candidate, lock);
  } catch (error) {
    if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(error?.code)) throw error;
    if (!replace || !(await recoverPublicationLock(lock)))
      throw new Error(
        `Launcher publication is already in progress or needs explicit regeneration: ${lock}`,
      );
    await rename(candidate, lock);
  }
}

export function launcherWrappers(id) {
  return [
    `#!/usr/bin/env bash\nset -euo pipefail\nscript_dir="$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd -P)"\nexec node "$script_dir/../scripts/launch-project.mjs" ${id} "$@"\n`,
    `@echo off\r\nsetlocal DisableDelayedExpansion\r\nnode "%~dp0..\\scripts\\launch-project.mjs" ${id} %*\r\nexit /b %errorlevel%\r\n`,
  ];
}

/** Publish wrappers first and the authoritative metadata last. Both wrappers can read legacy metadata. */
export async function publishLauncher(
  metadata,
  { replace = false, directory = launcherDirectory } = {},
) {
  const { id } = validateLauncherMetadata(metadata, metadata.id);
  await assertLauncherDirectory(directory);
  const stage = await mkdtemp(join(directory, `.${id}-`));
  const lock = join(directory, `.${id}.lock`);
  const candidate = join(stage, "lock");
  const owner = `owner-${randomUUID()}.json`;
  let locked = false;
  let preserveStage = false;
  try {
    await mkdir(candidate);
    await writeFile(
      join(candidate, owner),
      JSON.stringify({ hostname: hostname(), pid: process.pid }),
      {
        mode: 0o600,
        flush: true,
      },
    );
    await acquirePublicationLock(candidate, lock, replace);
    locked = true;
    const existing = await inspectLauncherTargets(id, replace, directory);
    const filenames = launcherFilenames(id);
    const contents = [...launcherWrappers(id), `${JSON.stringify(metadata, null, 2)}\n`];
    for (const [index, filename] of filenames.entries()) {
      await writeFile(join(stage, filename), contents[index], {
        flag: "wx",
        mode: index === 0 ? 0o755 : 0o600,
        flush: true,
      });
      if (index === 0) await chmod(join(stage, filename), 0o755);
      if (existing.has(filename) && index < 2)
        await copyFile(join(directory, filename), join(stage, `${filename}.previous`));
    }
    const published = [];
    try {
      for (const filename of filenames) {
        const target = join(directory, filename);
        if (existing.has(filename)) await rename(join(stage, filename), target);
        else await link(join(stage, filename), target);
        published.push(filename);
      }
    } catch (error) {
      // Metadata has not been published, so restore any wrappers already changed.
      try {
        for (const filename of published.reverse()) {
          const target = join(directory, filename);
          if (existing.has(filename)) await rename(join(stage, `${filename}.previous`), target);
          else await unlink(target);
        }
      } catch (rollbackError) {
        preserveStage = true;
        throw new Error(
          `Launcher publication failed: ${error.message}. Previous wrappers are retained in ${stage}: ${rollbackError.message}`,
        );
      }
      throw error;
    }
  } finally {
    if (locked) {
      await unlink(join(lock, owner));
      await removeEmptyLock(lock);
    }
    if (!preserveStage) await rm(stage, { recursive: true, force: true });
  }
}
