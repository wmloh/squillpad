import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directories: string[] = [];

/** Creates a temporary directory that `removeTemporaryDirectories` deletes after the test. */
export async function temporaryDirectory(prefix = "squillpad-storage-"): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

/** Returns a not-yet-created project path inside a fresh temporary directory. */
export async function temporaryProjectRoot(prefix?: string): Promise<string> {
  return join(await temporaryDirectory(prefix), "project");
}

/** Deletes every temporary directory created by the current test; call it from `afterEach`. */
export async function removeTemporaryDirectories(): Promise<void> {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) =>
        rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
      ),
  );
}
