import { access, lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

export const scriptsDirectory = dirname(fileURLToPath(import.meta.url));
export const repositoryRoot = resolve(scriptsDirectory, "..");
export const launcherDirectory = join(repositoryRoot, "launchers");

export function runtimePaths(root = repositoryRoot) {
  return {
    serverEntry: join(root, "apps", "server", "dist", "main.js"),
    webRoot: join(root, "apps", "web", "dist"),
  };
}

export function isValidPort(value) {
  return Number.isInteger(value) && value >= 0 && value <= 65535;
}

export function parsePort(value) {
  const number = typeof value === "string" && /^\d{1,5}$/.test(value) ? Number(value) : value;
  if (!isValidPort(number)) throw new Error("Port must be a number from 0 through 65535.");
  return number;
}

// The launcher validates paths before there is a compiled storage package.
function validWindowsComponents(value) {
  return value
    .replace(/^[a-z]:/i, "")
    .split(/[\\/]/)
    .every(
      (part) =>
        part === "." ||
        part === ".." ||
        (!/[<>:"|?*]|[. ]$/.test(part) &&
          !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$) *(?:\.|$)/i.test(part)),
    );
}

export function isNativeAbsolutePath(value, platform = process.platform) {
  if (typeof value !== "string" || /[\0\r\n]/.test(value)) return false;
  if (platform !== "win32") return posix.isAbsolute(value);
  if (!validWindowsComponents(value)) return false;
  // A drive or complete UNC share is required; a bare slash depends on the current drive.
  return /^[a-z]:[\\/]/i.test(value) || /^[\\/]{2}[^\\/?.][^\\/?]*[\\/][^\\/]+/.test(value);
}

export function resolveProjectPath(
  input,
  { platform = process.platform, cwd = process.cwd(), home = homedir() } = {},
) {
  if (typeof input !== "string" || input === "" || /[\0\r\n]/.test(input))
    throw new Error("Project directory must be a nonempty path without line breaks.");
  if (platform === "win32" && !validWindowsComponents(input))
    throw new Error(
      "Choose an absolute location or relative path without Windows device names, invalid characters, trailing periods or spaces.",
    );
  const path = platform === "win32" ? win32 : posix;
  const homeRelative = input.startsWith("~/") || (platform === "win32" && input.startsWith("~\\"));
  if (input === "~" || homeRelative) {
    if (!isNativeAbsolutePath(home, platform)) throw new Error("Home directory is unavailable.");
    return path.resolve(path.join(home, input.slice(2)));
  }
  if (input.startsWith("~")) throw new Error("Only ~ and paths relative to ~ are supported.");
  if (isNativeAbsolutePath(input, platform)) return path.resolve(input);
  if (
    /^[a-z]:/i.test(input) ||
    input.startsWith("\\\\") ||
    (platform === "win32" && path.isAbsolute(input))
  )
    throw new Error(
      "Project path must identify an absolute location on this system or be relative to the invocation directory.",
    );
  if (!isNativeAbsolutePath(cwd, platform))
    throw new Error("Invocation directory must be absolute.");
  return path.resolve(cwd, input);
}

export async function isRealFile(path) {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

export async function inspectProjectDirectory(directory) {
  if (!isNativeAbsolutePath(directory)) return "Project path must be absolute on this system.";
  directory = resolve(directory);
  try {
    if (!(await lstat(directory)).isDirectory()) return "Project path is not a real directory.";
  } catch (error) {
    if (error?.code === "ENOENT") return "Project directory is missing.";
    return "Project directory could not be inspected.";
  }
  if (!(await isRealFile(join(directory, "notebook.json"))))
    return "Project does not contain a regular notebook.json file.";
  return null;
}

export async function assertExistingProject(directory) {
  const problem = await inspectProjectDirectory(directory);
  if (problem !== null)
    throw new Error(
      `${problem} ${directory} Regenerate this launcher with --launcher-only after moving the project.`,
    );
}

export function assertNodeVersion(version = process.versions.node) {
  const match = /^v?(\d+)\.(\d+)\.\d+(?:[-+].*)?$/.exec(version);
  if (match === null || Number(match[1]) < 22 || (Number(match[1]) === 22 && Number(match[2]) < 12))
    throw new Error(`Node.js 22.12 or newer is required; found ${version}.`);
}

export async function assertWorkspaceDependencies(root = repositoryRoot) {
  try {
    await access(join(root, "apps", "server", "node_modules", "@squillpad", "storage"));
  } catch {
    throw new Error(
      "Workspace dependencies are missing. Run pnpm install from the repository root.",
    );
  }
}

export async function assertRuntimeArtifacts(root = repositoryRoot) {
  const { serverEntry, webRoot } = runtimePaths(root);
  if (!(await isRealFile(serverEntry)) || !(await isRealFile(join(webRoot, "index.html"))))
    throw new Error(
      "Compiled runtime artifacts are missing. Run pnpm build from the repository root.",
    );
}
