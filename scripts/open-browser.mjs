import { spawn } from "node:child_process";
import { release } from "node:os";

const URL_VARIABLE = "SQUILLPAD_BROWSER_URL";
const WINDOWS_OPEN_SCRIPT = `$ErrorActionPreference = 'Stop'; Start-Process -FilePath $env:${URL_VARIABLE}`;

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
    // The fixed script reads the URL from the environment, so fragments, quotes,
    // and shell syntax stay literal. Embedding an encoded URL in the script is
    // blocked by Windows security heuristics as a download-cradle pattern.
    return {
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_OPEN_SCRIPT],
      env: {
        ...env,
        [URL_VARIABLE]: url,
        ...(wsl && {
          WSLENV: [env.WSLENV, URL_VARIABLE].filter(Boolean).join(":"),
        }),
      },
    };
  }
  if (platform === "darwin") return { command: "open", args: [url] };
  if (platform === "linux") return { command: "xdg-open", args: [url] };
  throw new Error("No supported default-browser launcher was found.");
}

export async function openBrowser(url, options = {}) {
  const stderr = options.stderr ?? process.stderr;
  try {
    const { command, args, env } = browserCommand(url, options);
    const result = await new Promise((resolve, reject) => {
      const child = (options.spawn ?? spawn)(command, args, {
        ...(env && { env }),
        stdio: "ignore",
        // On Windows, detaching gives PowerShell no console, and it then exits
        // successfully without running the script.
        detached: (options.platform ?? process.platform) !== "win32",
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
