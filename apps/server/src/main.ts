import { createInterface } from "node:readline/promises";

import { CanvasMigrationRequiredError } from "@squillpad/storage";

import { startHostService } from "./host-service.js";

const portText = process.env.SQUILLPAD_PORT ?? "4173";
if (!/^\d+$/.test(portText)) throw new Error("Invalid host port");
const port = Number(portText);
const projectPath = process.env.SQUILLPAD_PROJECT;
const webRoot = process.env.SQUILLPAD_WEB_ROOT;
const approveMigration = process.argv.includes("--migrate-canvas");
const openReadOnly = process.argv.includes("--open-canvas-read-only");
const projectManager = process.env.SQUILLPAD_CANVAS_LAUNCHER === "1";
if (approveMigration && openReadOnly) throw new Error("Choose one canvas migration option");

const service = await startHostService({
  ...(projectPath === undefined ? {} : { projectPath }),
  ...(webRoot === undefined ? {} : { webRoot }),
  readOnly: openReadOnly,
  ...(approveMigration || (!projectManager && process.stdin.isTTY)
    ? {
        decideCanvasMigration: async (affectedFiles: number) => {
          if (approveMigration) return "migrate" as const;
          const prompt = createInterface({ input: process.stdin, output: process.stderr });
          try {
            const answer = await prompt.question(
              `Migrate ${affectedFiles} canvas file(s) to the compact format? Original canvas files will be backed up. Older SquillPad hosts cannot open compact files. [y/N, N opens read-only]\n`,
            );
            return /^(y|yes)$/i.test(answer.trim()) ? ("migrate" as const) : ("read-only" as const);
          } finally {
            prompt.close();
          }
        },
      }
    : {}),
  port,
}).catch((error: unknown) => {
  if (!(error instanceof CanvasMigrationRequiredError)) throw error;
  if (projectManager) {
    console.log(`SquillPad canvas migration required: ${error.affectedFiles}`);
  } else {
    console.error(
      "Canvas migration requires approval. Use --migrate-canvas to approve or --open-canvas-read-only to browse saved pages.",
    );
    process.exitCode = 1;
  }
  return undefined;
});

if (service !== undefined) {
  if (service.canvasBackupDirectory !== undefined) {
    console.log(`Original canvas files: ${service.canvasBackupDirectory}`);
  }
  if (service.sharing().enabled) {
    for (const connection of service.sharing().connections) {
      console.log(`Client connect: ${connection.url}`);
    }
  }
  console.log(`SquillPad host: ${service.authorizedUrl}`);

  const stop = () => {
    void service.close().catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
