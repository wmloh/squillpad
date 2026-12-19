import { createServer } from "node:net";
import { createInterface } from "node:readline";

import { startHostService } from "./host-service.js";

function parsePort(text: string): number | undefined {
  const port = Number(text);
  return /^\d+$/.test(text) && port <= 65535 ? port : undefined;
}

function probePort(port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(port, host, () => {
      const address = probe.address();
      probe.close((error) => {
        if (error !== undefined) reject(error);
        else if (address === null || typeof address === "string") {
          reject(new Error("Could not determine an available port."));
        } else resolve(address.port);
      });
    });
  });
}

async function suggestPort(port: number, host: string): Promise<number> {
  for (let candidate = port + 1; candidate <= Math.min(port + 10, 65535); candidate++) {
    try {
      return await probePort(candidate, host);
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          "code" in error &&
          (error.code === "EADDRINUSE" || error.code === "EACCES")
        )
      )
        throw error;
    }
  }
  return probePort(0, host);
}

async function askForPort(port: number, host: string): Promise<number | undefined> {
  console.error(`Port ${port} is already in use.`);
  const suggested = await suggestPort(port, host);
  if (!process.stdin.isTTY) {
    console.error(`Run again with SQUILLPAD_PORT=${suggested} to use an available port.`);
    return undefined;
  }

  const input = createInterface({ input: process.stdin });
  // Startup scripts forward complete output lines while waiting for the host URL.
  const prompt = `Enter another port (0-65535, 0 for automatic), press Enter for ${suggested}, or type q to quit.`;
  try {
    console.error(prompt);
    for await (const line of input) {
      const answer = line.trim();
      if (answer === "") return suggested;
      if (answer.toLowerCase() === "q") return undefined;
      const chosen = parsePort(answer);
      if (chosen !== undefined) return chosen;
      console.error(`Invalid port. ${prompt}`);
    }
    return undefined;
  } finally {
    input.close();
  }
}

async function main(): Promise<void> {
  let port = parsePort(process.env.SQUILLPAD_PORT ?? "4173");
  if (port === undefined) throw new Error("Invalid host port");
  const projectPath = process.env.SQUILLPAD_PROJECT;
  const webRoot = process.env.SQUILLPAD_WEB_ROOT;

  while (port !== undefined) {
    let service;
    try {
      service = await startHostService({
        ...(projectPath === undefined ? {} : { projectPath }),
        ...(webRoot === undefined ? {} : { webRoot }),
        port,
      });
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          "code" in error &&
          error.code === "EADDRINUSE" &&
          "address" in error &&
          typeof error.address === "string"
        )
      )
        throw error;
      port = await askForPort(port, error.address);
      continue;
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
    return;
  }
  if (!process.stdin.isTTY) process.exitCode = 1;
}

await main();
