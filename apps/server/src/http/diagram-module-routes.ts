import { HierarchyError } from "@squillpad/storage";
import { always, type HostRoute } from "./host-route.js";
import {
  assertId,
  errorMessage,
  readJsonObject,
  sendJson,
  sendMethodNotAllowed,
  sendNotFound,
} from "./request-io.js";

export const diagramModuleRoutes: HostRoute = {
  matches: (url) => url === "/api/diagram-modules" || url.startsWith("/api/diagram-modules/"),
  pausedDuringSnapshot: always,
  async handle(request, response, { options }) {
    const library = options.hierarchy?.diagramModules;
    if (!library) return sendJson(response, 503, { error: "No project is open" });
    try {
      if (request.url === "/api/diagram-modules") {
        if (request.method === "GET")
          return sendJson(response, 200, { modules: await library.catalog() });
        if (request.method === "POST") {
          const body = await readJsonObject(request);
          return sendJson(response, 201, await library.save(body.name, body.document));
        }
        return sendMethodNotAllowed(response);
      }
      const id = /^\/api\/diagram-modules\/([^/]+)$/.exec(request.url ?? "")?.[1];
      if (!id) return sendNotFound(response);
      assertId(id);
      if (request.method === "GET") return sendJson(response, 200, await library.load(id));
      if (request.method === "PUT" || request.method === "PATCH") {
        const body = await readJsonObject(request);
        const definition =
          request.method === "PUT"
            ? await library.save(body.name, body.document, { id, revision: body.revision })
            : await library.rename(id, body.revision, body.name);
        return sendJson(response, 200, definition);
      }
      if (request.method === "DELETE") {
        const body = await readJsonObject(request, 1024);
        await library.delete(id, body.revision);
        return sendJson(response, 200, { deleted: id });
      }
      sendMethodNotAllowed(response);
    } catch (error) {
      sendJson(
        response,
        error instanceof HierarchyError ? (error.code === "not-found" ? 404 : 409) : 400,
        { error: errorMessage(error) },
      );
    }
  },
};
