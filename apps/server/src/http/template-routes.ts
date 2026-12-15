import type { IncomingMessage, ServerResponse } from "node:http";

import type { CanvasLayer, CanvasRecord } from "@squillpad/core-model";
import { HierarchyError, type ProjectTemplateService } from "@squillpad/storage";

import { always, type HostRoute } from "./host-route.js";
import {
  assertId,
  errorMessage,
  optionalString,
  readJsonObject,
  requiredArray,
  requiredString,
  requiredStringRecord,
  sendJson,
  sendMethodNotAllowed,
  sendNotFound,
} from "./request-io.js";

/** Shared project templates: listing, content, assets, saving, renaming and deletion. */
export const templateRoutes: HostRoute = {
  matches: (url) => url === "/api/templates" || url.startsWith("/api/templates/"),
  pausedDuringSnapshot: always,
  handle: (request, response, { options }) =>
    handleTemplateRequest(request, response, options.hierarchy?.templates),
};

const TEMPLATE_URL =
  /^\/api\/templates\/([0-9a-f-]+)(?:\/(assets\/[0-9a-f]{64}\.(?:png|jpe?g|gif|webp)))?$/;

async function handleTemplateRequest(
  request: IncomingMessage,
  response: ServerResponse,
  templates: ProjectTemplateService | undefined,
): Promise<void> {
  if (templates === undefined) {
    sendJson(response, 503, { error: "No project is open" });
    return;
  }
  try {
    if (request.url === "/api/templates") {
      if (request.method === "GET") {
        sendJson(response, 200, { templates: await templates.catalog() });
      } else if (request.method === "POST") {
        sendJson(response, 201, await templates.save(await readSaveRequest(request)));
      } else {
        sendMethodNotAllowed(response);
      }
      return;
    }
    const match = TEMPLATE_URL.exec(request.url ?? "");
    if (match === null) {
      sendNotFound(response);
      return;
    }
    const templateId = match[1] as string;
    assertId(templateId);
    const asset = match[2];
    if (asset !== undefined) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        sendMethodNotAllowed(response);
        return;
      }
      const bytes = await templates.loadAsset(templateId, asset);
      response.writeHead(200, {
        "cache-control": "private, max-age=31536000, immutable",
        "content-length": bytes.byteLength,
        "content-type": imageContentType(asset),
      });
      response.end(request.method === "HEAD" ? undefined : bytes);
      return;
    }
    if (request.method === "GET") {
      sendJson(response, 200, await templates.load(templateId));
    } else if (request.method === "PATCH") {
      const body = await readJsonObject(request, 16 * 1024);
      sendJson(response, 200, await templates.rename(templateId, requiredString(body, "name")));
    } else if (request.method === "DELETE") {
      await templates.delete(templateId);
      sendJson(response, 200, { deleted: templateId });
    } else {
      sendMethodNotAllowed(response);
    }
  } catch (error) {
    const status =
      error instanceof HierarchyError
        ? error.code === "not-found"
          ? 404
          : 409
        : isMissingFile(error)
          ? 404
          : 400;
    sendJson(response, status, { error: errorMessage(error) });
  }
}

async function readSaveRequest(request: IncomingMessage) {
  const body = await readJsonObject(request);
  const scope = requiredString(body, "scope");
  if (scope !== "page" && scope !== "selection") throw new Error("scope must be page or selection");
  const replaceId = optionalString(body, "replaceId");
  const source = body.source;
  let pageSource: { sectionId: string; pageId: string } | undefined;
  if (source !== undefined) {
    if (typeof source !== "object" || source === null || Array.isArray(source)) {
      throw new Error("source must name a section and page");
    }
    const record = source as Record<string, unknown>;
    pageSource = {
      sectionId: requiredString(record, "sectionId"),
      pageId: requiredString(record, "pageId"),
    };
  }
  if (body.layers !== undefined && !Array.isArray(body.layers)) {
    throw new Error("layers must be an array");
  }
  // Storage validates the records, layers and Markdown sources before writing.
  return {
    name: requiredString(body, "name"),
    scope,
    canvas: requiredArray(body, "canvas") as unknown as readonly CanvasRecord[],
    markdown: requiredStringRecord(body, "markdown"),
    ...(body.layers === undefined ? {} : { layers: body.layers as readonly CanvasLayer[] }),
    ...(pageSource === undefined ? {} : { source: pageSource }),
    ...(replaceId === undefined ? {} : { replaceId }),
  } as const;
}

function imageContentType(filename: string): string {
  if (filename.endsWith(".png")) return "image/png";
  if (/\.jpe?g$/.test(filename)) return "image/jpeg";
  if (filename.endsWith(".gif")) return "image/gif";
  return "image/webp";
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
