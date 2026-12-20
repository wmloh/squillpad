import { readFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { isNativeAbsolutePath, isValidPort, launcherDirectory } from "./launcher-paths.mjs";

const idPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const reservedId = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function launcherId(name) {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64)
      .replace(/-$/, "") || "project";
  return reservedId.test(slug) ? `project-${slug}` : slug;
}

export function validateLauncherMetadata(value, expectedLauncher, platform = process.platform) {
  if (typeof expectedLauncher !== "string") throw new Error("Invalid launcher ID.");
  const id = expectedLauncher.replace(/\.sh$/, "");
  if (!idPattern.test(id)) throw new Error("Invalid launcher ID.");
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Metadata must be a JSON object.");
  const { schemaVersion, launcher, name, projectDirectory, defaultPort } = value;
  if (schemaVersion === 1) {
    if (launcher !== `${id}.sh`) throw new Error("Metadata does not match its launcher.");
  } else if (schemaVersion === 2) {
    if (value.id !== id || reservedId.test(id))
      throw new Error("Metadata does not match its launcher.");
  } else {
    throw new Error("Unsupported metadata version.");
  }
  if (typeof name !== "string" || name.trim() === "" || /[\0\r\n]/.test(name))
    throw new Error("Project name is missing or invalid.");
  if (!isNativeAbsolutePath(projectDirectory, platform))
    throw new Error(
      "Project path must be absolute on this system. Regenerate this launcher to repair it.",
    );
  if (!isValidPort(defaultPort)) throw new Error("Default port is invalid.");
  return schemaVersion === 1
    ? { schemaVersion, launcher, name, projectDirectory, defaultPort }
    : { schemaVersion, id, name, projectDirectory, defaultPort };
}

export async function readLauncherMetadata(id, directory = launcherDirectory) {
  if (typeof id !== "string" || !idPattern.test(id)) throw new Error("Invalid launcher ID.");
  const filename = join(directory, `${id}.launcher.json`);
  const directoryStatus = await lstat(directory).catch((error) => {
    if (error?.code !== "ENOENT") throw error;
  });
  const fileStatus = directoryStatus?.isDirectory()
    ? await lstat(filename).catch((error) => {
        if (error?.code !== "ENOENT") throw error;
      })
    : undefined;
  if (!fileStatus?.isFile())
    throw new Error(
      "Launcher metadata is missing or unsafe. Regenerate this launcher to repair it.",
    );
  return validateLauncherMetadata(JSON.parse(await readFile(filename, "utf8")), id);
}
