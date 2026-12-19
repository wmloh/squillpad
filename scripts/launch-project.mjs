import { parsePort } from "./launcher-paths.mjs";
import { readLauncherMetadata } from "./launcher-metadata.mjs";
import { startCompiledHost } from "./launcher-process.mjs";

async function main() {
  const [id, ...args] = process.argv.slice(2);
  if (id === "--help" || id === "-h") {
    console.log("Usage: node scripts/launch-project.mjs ID [--port PORT] [--] [server options]");
    return;
  }
  let port = process.env.SQUILLPAD_PORT || undefined;
  const forwarded = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--") {
      forwarded.push(...args.slice(index + 1));
      break;
    }
    if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/launch-project.mjs ID [--port PORT] [--] [server options]");
      return;
    }
    if (arg === "--port") {
      port = args[++index];
      if (port === undefined) throw new Error("--port requires a value.");
    } else if (arg.startsWith("--port=")) port = arg.slice(7);
    else forwarded.push(arg);
  }
  const metadata = await readLauncherMetadata(id);
  const launch = await startCompiledHost({
    projectDirectory: metadata.projectDirectory,
    port: parsePort(port ?? metadata.defaultPort),
    args: forwarded,
    openBrowserWindow:
      !process.env.SQUILLPAD_OPEN_BROWSER || process.env.SQUILLPAD_OPEN_BROWSER === "1",
  });
  // The host's own diagnostics and exit status are forwarded by the runner.
  void launch.hostUrlReady.catch(() => {});
  const result = await launch.command;
  process.exitCode = result.code ?? 1;
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
