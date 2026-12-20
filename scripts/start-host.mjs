import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  assertExistingProject,
  parsePort,
  repositoryRoot,
  resolveProjectPath,
} from "./launcher-paths.mjs";
import { buildRuntime, startCompiledHost } from "./launcher-process.mjs";

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  const usage = `Usage: node scripts/start-host.mjs ${mode === "browser" || mode === "lan" ? mode : "browser|lan"} [project-directory]`;
  if ([mode, args[0]].some((arg) => arg === "--help" || arg === "-h")) {
    console.log(
      `${usage}\nBuilds SquillPad and starts the host, creating a starter project if the directory is absent.\nDefaults to SQUILLPAD_PROJECT or ../sp-test. Keep the terminal open while hosting.`,
    );
    return;
  }
  if (!["browser", "lan"].includes(mode) || args.length > 1) {
    console.error(usage);
    process.exitCode = 2;
    return;
  }
  const projectDirectory = resolveProjectPath(
    args[0] || process.env.SQUILLPAD_PROJECT || resolve(repositoryRoot, "../sp-test"),
  );
  const port = parsePort(process.env.SQUILLPAD_PORT || 4173);
  const status = await lstat(projectDirectory).catch((error) => {
    if (error?.code !== "ENOENT") throw error;
  });
  if (status !== undefined) await assertExistingProject(projectDirectory);
  console.log(`Project: ${projectDirectory}\nBuilding SquillPad...`);
  await buildRuntime();
  if (status === undefined) {
    console.log("Project does not exist; creating a starter project...");
    const { prepareProject } = await import("../apps/server/scripts/prepare-project.mjs");
    await prepareProject(projectDirectory, {
      name: "Untitled Project",
      passwordsRequired: false,
      lanHostingEnabled: true,
    });
  }
  console.log("Starting LAN host. Keep this terminal open.");
  const launch = await startCompiledHost({
    projectDirectory,
    port,
    openBrowserWindow: mode === "browser",
  });
  void launch.hostUrlReady.catch(() => {});
  const result = await launch.command;
  process.exitCode = result.code ?? 1;
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
