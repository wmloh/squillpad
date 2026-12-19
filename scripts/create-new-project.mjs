import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { assertExistingProject, parsePort, resolveProjectPath } from "./launcher-paths.mjs";
import { buildRuntime } from "./launcher-process.mjs";
import { launcherId } from "./launcher-metadata.mjs";
import { inspectLauncherTargets, publishLauncher } from "./launcher-publication.mjs";

const usage = `Usage: node scripts/create-new-project.mjs [options]

Creates a SquillPad project and portable launchers under launchers/. With
--launcher-only, validates an existing project and creates only its launchers.

Options:
  --name NAME                 Project title and launcher-name source
  --directory PATH            Project directory; ~ and relative paths are supported
  --port PORT                 Default host port (0-65535, default: 4173)
  --passwords | --no-passwords
                              Require profile passwords (default: off)
  --lan-hosting | --no-lan-hosting
                              Allow hosting on the local network (default: on)
  --launcher-only             Do not create project files
  --replace-launcher          Allow replacing an existing launcher (launcher-only)
  -h, --help                  Show this help

The workspace must already have its dependencies installed. Creation and registration
run pnpm build; generated launchers use the compiled runtime without rebuilding.
In a terminal, omitted access choices are prompted for.`;

async function readOptions() {
  const { values, tokens } = parseArgs({
    options: {
      name: { type: "string" },
      directory: { type: "string" },
      port: { type: "string" },
      passwords: { type: "boolean" },
      "no-passwords": { type: "boolean" },
      "lan-hosting": { type: "boolean" },
      "no-lan-hosting": { type: "boolean" },
      "launcher-only": { type: "boolean" },
      "replace-launcher": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    tokens: true,
  });
  if (values.help) {
    console.log(usage);
    return null;
  }
  const launcherOnly = Boolean(values["launcher-only"]);
  const replace = Boolean(values["replace-launcher"]);
  const choice = (positive, negative) => {
    const token = tokens.findLast((token) => token.name === positive || token.name === negative);
    return token === undefined ? undefined : token.name === positive;
  };
  let passwordsRequired = choice("passwords", "no-passwords");
  let lanHostingEnabled = choice("lan-hosting", "no-lan-hosting");
  if (replace && !launcherOnly) throw new Error("--replace-launcher requires --launcher-only.");
  if (launcherOnly && (passwordsRequired !== undefined || lanHostingEnabled !== undefined))
    throw new Error("Password and LAN hosting flags apply only when creating a project.");

  let lines;
  let reader;
  const prompt = async (message) => {
    if (reader === undefined) {
      reader = createInterface({
        input: process.stdin,
        output: process.stdout,
        terminal: Boolean(process.stdin.isTTY),
      });
      lines = reader[Symbol.asyncIterator]();
    }
    process.stdout.write(message);
    const { value, done } = await lines.next();
    if (done) throw new Error("Input ended before all project details were provided.");
    return value;
  };
  const promptBoolean = async (message, defaultValue) => {
    for (;;) {
      const answer = (await prompt(message)).toLowerCase();
      if (answer === "") return defaultValue;
      if (["y", "yes"].includes(answer)) return true;
      if (["n", "no"].includes(answer)) return false;
      console.log("Enter yes or no.");
    }
  };
  try {
    const name = values.name || (await prompt("Name of project: "));
    const directory = values.directory || (await prompt("Directory to save to: "));
    const port = parsePort(values.port || (await prompt("Default host port [4173]: ")) || "4173");
    if (name.trim() === "" || /[\0\r\n]/.test(name))
      throw new Error("Project name cannot be blank or contain a line break.");
    const projectDirectory = resolveProjectPath(directory);
    if (!launcherOnly && process.stdin.isTTY) {
      passwordsRequired ??= await promptBoolean("Require profile passwords? [y/N]: ", false);
      lanHostingEnabled ??= await promptBoolean("Allow LAN hosting? [Y/n]: ", true);
    }
    return {
      name,
      projectDirectory,
      port,
      launcherOnly,
      replace,
      passwordsRequired: passwordsRequired ?? false,
      lanHostingEnabled: lanHostingEnabled ?? true,
    };
  } finally {
    reader?.close();
  }
}

async function main() {
  const options = await readOptions();
  if (options === null) return;
  const { name, projectDirectory, port, launcherOnly, replace } = options;
  const id = launcherId(name);
  await inspectLauncherTargets(id, replace);
  if (launcherOnly) await assertExistingProject(projectDirectory);
  console.log("Preparing the SquillPad runtime with pnpm build...");
  await buildRuntime();
  const { prepareProject } = await import("../apps/server/scripts/prepare-project.mjs");
  const access = await prepareProject(projectDirectory, options);
  try {
    await publishLauncher(
      { schemaVersion: 2, id, name, projectDirectory, defaultPort: port },
      { replace },
    );
  } catch (error) {
    throw new Error(
      `${error.message}\nThe notebook is preserved at ${projectDirectory}. Register it again with --launcher-only --replace-launcher and the same name, directory and port.`,
    );
  }
  console.log(
    launcherOnly ? `Rebuilt launchers: ${id}` : `Created project directory: ${projectDirectory}`,
  );
  console.log(
    `Profile passwords: ${access.passwordsRequired ? "required" : "off"}; LAN hosting: ${access.lanHostingEnabled ? "enabled" : "loopback-only"}`,
  );
  console.log(`Run: ./launchers/${id}.sh (or launchers\\${id}.cmd on Windows)`);
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
