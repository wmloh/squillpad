import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { authenticationRoutes, profileSettingsRoutes } from "./http/account-routes.js";
import { sharingAuthorizationError } from "./http/authorization.js";
import type { HostRoute, HostRouteContext, HostServerOptions } from "./http/host-route.js";
import {
  healthRoute,
  helloRoute,
  notebookHealthRoute,
  orphanImageCleanupRoute,
  presenceRoute,
  retryPageSaveRoute,
  runtimeCacheCleanupRoute,
  sharingRoute,
  stopHostRoute,
  storageDiagnosticsRoute,
  synchronizationStatusRoute,
} from "./http/host-routes.js";
import { hierarchyRoutes, pageRoutes, projectSettingsRoutes } from "./http/project-routes.js";
import { repositoryRoutes } from "./http/repository-routes.js";
import { sendJson } from "./http/request-io.js";
import { templateRoutes } from "./http/template-routes.js";
import { webApplicationRoute } from "./http/web-assets.js";
import { createRequestGuard } from "./security.js";

export type { HostServerOptions } from "./http/host-route.js";

const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'";

/** API route groups in match order; the first matching group handles a request. */
const API_ROUTES: readonly HostRoute[] = [
  authenticationRoutes,
  profileSettingsRoutes,
  projectSettingsRoutes,
  stopHostRoute,
  presenceRoute,
  sharingRoute,
  helloRoute,
  healthRoute,
  repositoryRoutes,
  synchronizationStatusRoute,
  storageDiagnosticsRoute,
  runtimeCacheCleanupRoute,
  notebookHealthRoute,
  orphanImageCleanupRoute,
  retryPageSaveRoute,
  hierarchyRoutes,
  pageRoutes,
  templateRoutes,
];

/**
 * Creates the host HTTP server. Every request receives the security headers and passes the
 * request guard here; route groups then declare their snapshot pause and host-only access, which
 * are also enforced here before a handler runs.
 */
export function createHostServer(options: HostServerOptions = {}): Server {
  const guard = createRequestGuard({
    ...options,
    ...(options.authentication === undefined
      ? {}
      : {
          authenticate: (
            _credential: string | undefined,
            request: IncomingMessage,
            websocket: boolean,
          ) =>
            options.readOnly === true
              ? options.authentication!.isHostRequest(request, websocket)
              : options.authentication!.acceptsRequest(request, websocket),
        }),
  });
  const context: HostRouteContext = { options, loginAttempts: new Map() };
  const routes =
    options.webRoot === undefined
      ? API_ROUTES
      : [...API_ROUTES, webApplicationRoute(options.webRoot)];
  const server = createServer((request, response) => {
    setSecurityHeaders(request, response, options.allowedOrigins);
    const rejection = guard(request);
    if (rejection !== undefined) {
      sendJson(response, rejection, { error: "Request denied" });
      return;
    }
    const url = request.url ?? "";
    const route = routes.find((candidate) => candidate.matches(url, request.method ?? ""));
    if (route === undefined) {
      sendJson(response, 404, { error: "Not found" });
      return;
    }
    if (!admitRoute(route, request, response, options)) return;
    void Promise.resolve()
      .then(() => route.handle(request, response, context))
      .catch(() => {
        if (!response.headersSent) sendJson(response, 500, { error: "Internal server error" });
        else response.destroy();
      });
  });
  options.synchronization?.attach(server, guard, options.authentication);
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}

function setSecurityHeaders(
  request: IncomingMessage,
  response: ServerResponse,
  allowedOrigins: readonly string[] | undefined,
): void {
  const requestOrigin = request.headers.origin;
  if (requestOrigin !== undefined && allowedOrigins?.includes(requestOrigin)) {
    response.setHeader("access-control-allow-origin", requestOrigin);
    response.setHeader("vary", "origin");
  }
  response.setHeader("cache-control", "no-store");
  response.setHeader("referrer-policy", "no-referrer");
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("x-frame-options", "DENY");
  response.setHeader("cross-origin-opener-policy", "same-origin");
  response.setHeader("cross-origin-resource-policy", "same-origin");
  response.setHeader("content-security-policy", CONTENT_SECURITY_POLICY);
}

/** Applies a route's declared access checks, answering the request when one fails. */
function admitRoute(
  route: HostRoute,
  request: IncomingMessage,
  response: ServerResponse,
  options: HostServerOptions,
): boolean {
  if (
    options.readOnly === true &&
    request.method !== "GET" &&
    request.method !== "HEAD" &&
    route !== stopHostRoute
  ) {
    sendJson(response, 403, { error: "This notebook is open read-only pending canvas migration" });
    return false;
  }
  if (
    options.repositorySynchronization?.mutationActive === true &&
    route.pausedDuringSnapshot?.(request.url ?? "") === true
  ) {
    sendJson(response, 409, { error: "Repository snapshot operation in progress; retry shortly" });
    return false;
  }
  if (
    route.hostTokenRequired !== undefined &&
    options.authentication !== undefined &&
    !options.authentication.isHostRequest(request)
  ) {
    sendJson(response, 403, { error: route.hostTokenRequired });
    return false;
  }
  if (route.localHostControl === true) {
    const error = sharingAuthorizationError(options.authentication, request);
    if (error !== undefined) {
      sendJson(response, error.status, { error: error.message });
      return false;
    }
  }
  return true;
}
