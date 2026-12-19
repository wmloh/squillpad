import { execFile } from "node:child_process";
import { homedir, release } from "node:os";
import { promisify } from "node:util";
import { isNativeAbsolutePath, resolveProjectPath } from "./launcher-paths.mjs";

const run = promisify(execFile);

const windowsDialog = (initialPath) => `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Choose a project directory'
$dialog.SelectedPath = ${initialPath === undefined ? "[Environment]::GetFolderPath('UserProfile')" : `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(initialPath, "utf8").toString("base64")}'))`}
try {
  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Write($dialog.SelectedPath)
  }
} finally { $dialog.Dispose() }
`;

export function projectDirectoryFormat(platform = process.platform) {
  const homePrefix = platform === "win32" ? "~\\" : "~/";
  return { homePrefix, example: `${homePrefix}squillpad-notes` };
}

export async function selectProjectDirectory({
  signal,
  execute = run,
  platform = process.platform,
  osRelease = release(),
  distroName = process.env.WSL_DISTRO_NAME,
} = {}) {
  const wsl = platform === "linux" && /microsoft|wsl/i.test(osRelease);
  const options = { signal, windowsHide: true };
  let selected;
  try {
    if (platform === "win32" || wsl) {
      const initialPath =
        wsl && distroName
          ? `\\\\wsl.localhost\\${distroName}${homedir().replaceAll("/", "\\")}`
          : undefined;
      const { stdout } = await execute(
        "powershell.exe",
        [
          "-NoProfile",
          "-STA",
          "-EncodedCommand",
          Buffer.from(windowsDialog(initialPath), "utf16le").toString("base64"),
        ],
        options,
      );
      if (stdout === "") return null;
      selected = stdout;
      if (wsl) {
        const unc = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(.*)$/i.exec(selected);
        if (unc && unc[1].toLowerCase() === distroName?.toLowerCase()) {
          selected = unc[2].replaceAll("\\", "/") || "/";
        } else {
          selected = (await execute("wslpath", ["-u", selected], options)).stdout.replace(
            /\r?\n$/,
            "",
          );
        }
      }
    } else if (platform === "darwin") {
      selected = (
        await execute(
          "osascript",
          [
            "-e",
            'try\nPOSIX path of (choose folder with prompt "Choose a project directory")\non error number -128\nreturn ""\nend try',
          ],
          options,
        )
      ).stdout.replace(/\r?\n$/, "");
    } else {
      try {
        selected = (
          await execute(
            "zenity",
            ["--file-selection", "--directory", "--title=Choose a project directory"],
            options,
          )
        ).stdout.replace(/\r?\n$/, "");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        selected = (
          await execute(
            "kdialog",
            ["--getexistingdirectory", ".", "--title", "Choose a project directory"],
            options,
          )
        ).stdout.replace(/\r?\n$/, "");
      }
    }
  } catch (error) {
    if (!wsl && platform === "linux" && error.code === 1 && !error.stdout && !error.stderr)
      return null;
    throw new Error(
      "The folder picker could not open or return a host directory. Enter the path manually.",
    );
  }
  if (selected === "") return null;
  if (!isNativeAbsolutePath(selected, platform))
    throw new Error("The folder picker did not return an absolute host path. Enter it manually.");
  return resolveProjectPath(selected, { platform });
}
