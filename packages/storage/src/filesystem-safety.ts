import { lstat, rename } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { isWindowsDeviceName } from "@squillpad/core-model";

export function isProjectRoot(path: string): boolean {
  if (!isAbsolute(path) || path.includes("\0")) return false;
  if (process.platform !== "win32") return true;
  if (!/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]+)/i.test(path)) return false;
  return path
    .replace(/^[a-z]:/i, "")
    .split(/[\\/]/)
    .every(
      (part) =>
        part === "." ||
        part === ".." ||
        (!/[<>:"|?*]|[. ]$/.test(part) && !isWindowsDeviceName(part)),
    );
}

export async function assertRegularFile(path: string, optional = false): Promise<void> {
  try {
    const status = await lstat(path);
    if (!status.isFile() || status.nlink !== 1) {
      throw new Error("Expected a regular file without links: " + path);
    }
  } catch (error) {
    if (!optional || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** A Windows reader can temporarily deny delete sharing. Never unlink the destination. */
export async function retrySharingViolation<T>(
  operation: () => Promise<T>,
  revalidate: () => Promise<void>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (process.platform !== "win32" || attempt >= 5 || (code !== "EPERM" && code !== "EBUSY"))
        throw error;
      await delay(10 * 2 ** attempt);
      await revalidate();
    }
  }
}

export async function replaceFile(
  source: string,
  target: string,
  checkPath: () => Promise<void>,
): Promise<void> {
  await retrySharingViolation(
    () => rename(source, target),
    async () => {
      await checkPath();
      await assertRegularFile(source);
      await assertRegularFile(target, true);
    },
  );
}
