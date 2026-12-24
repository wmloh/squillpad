import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

import { isWindowsDeviceName } from "@squillpad/core-model";
import type { HostRoute } from "./host-route.js";
import { sendJson } from "./request-io.js";

/** Bundled files named by content hash, which browsers can keep without asking the host again. */
const HASHED_ASSET = /^assets\/.+-[\w-]{8}\.\w+$/;

/** Serves the built browser application, falling back to index.html for client routes. */
export function webApplicationRoute(webRoot: string): HostRoute {
  return {
    matches: (_url, method) => method === "GET" || method === "HEAD",
    handle: (request, response) => serveWebApplication(request, response, webRoot),
  };
}

async function serveWebApplication(
  request: IncomingMessage,
  response: ServerResponse,
  webRoot: string,
): Promise<void> {
  try {
    const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://host").pathname);
    const relativePath = pathname === "/" ? "index.html" : pathname.slice(1);
    let filePath = safeWebPath(webRoot, relativePath);
    try {
      if (!(await stat(filePath)).isFile()) throw new Error("Not a file");
    } catch {
      if (extname(relativePath) !== "") {
        sendJson(response, 404, { error: "Not found" });
        return;
      }
      filePath = safeWebPath(webRoot, "index.html");
    }
    const realRoot = await realpath(webRoot);
    const realFile = await realpath(filePath);
    if (!realFile.startsWith(`${realRoot}${sep}`)) throw new Error("Invalid web asset");
    const contents = await readFile(realFile);
    response.writeHead(200, {
      "content-length": contents.length,
      "content-type": contentType(filePath),
      ...(HASHED_ASSET.test(relativePath)
        ? { "cache-control": "public, max-age=31536000, immutable" }
        : {}),
    });
    response.end(request.method === "HEAD" ? undefined : contents);
  } catch {
    sendJson(response, 404, { error: "Not found" });
  }
}

function safeWebPath(webRoot: string, relativePath: string): string {
  if (
    /[\\:\0]/.test(relativePath) ||
    relativePath.split("/").some((part) => isWindowsDeviceName(part) || /[. ]$/.test(part))
  ) {
    throw new Error("Invalid web asset name");
  }
  const root = resolve(webRoot);
  const candidate = resolve(root, relativePath);
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
    throw new Error("Web asset path escapes the configured root");
  }
  return candidate;
}

function contentType(filePath: string): string {
  switch (extname(filePath)) {
    case ".css":
      return "text/css; charset=utf-8";
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
    case ".mjs":
      return "text/javascript; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".webmanifest":
      return "application/manifest+json";
    case ".svg":
      return "image/svg+xml";
    case ".woff2":
      return "font/woff2";
    default:
      return "application/octet-stream";
  }
}
