import { spawn } from "node:child_process";
import { release } from "node:os";

export function browserCommand(
  url,
  { platform = process.platform, env = process.env, osRelease = release() } = {},
) {
  if (!/^https?:\/\/\S+$/i.test(url) || !["http:", "https:"].includes(new URL(url).protocol))
    throw new Error("Browser URL must be an HTTP or HTTPS URL.");
  const wsl =
    platform === "linux" &&
    (Boolean(env.WSL_INTEROP || env.WSL_DISTRO_NAME) || /microsoft|wsl/i.test(osRelease));
  if (platform === "win32" || wsl) {
    // PowerShell receives executable code via -EncodedCommand. The URL is data
    // encoded independently, so fragments, quotes, and shell syntax stay literal.
    const data = Buffer.from(url, "utf8").toString("base64");
    const script = `$ErrorActionPreference = 'Stop'; Start-Process -FilePath ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${data}')))`;
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
    };
  }
  if (platform === "darwin") return { command: "open", args: [url] };
  if (platform === "linux") return { command: "xdg-open", args: [url] };
  throw new Error("No supported default-browser launcher was found.");
}

export async function openBrowser(url, options = {}) {
  const stderr = options.stderr ?? process.stderr;
  try {
    const { command, args } = browserCommand(url, options);
    const result = await new Promise((resolve, reject) => {
      const child = (options.spawn ?? spawn)(command, args, {
        stdio: "ignore",
        detached: true,
        windowsHide: true,
      });
      child.once("error", reject);
      child.once("close", (code) => resolve(code));
      if (options.unref) child.unref();
    });
    if (result === 0) return true;
  } catch {
    // The announced URL remains usable when the system opener cannot be started.
  }
  stderr.write(`Could not open a browser automatically. Open this URL manually: ${url}\n`);
  return false;
}
