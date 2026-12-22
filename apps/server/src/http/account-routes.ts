import type { IncomingMessage, ServerResponse } from "node:http";

import {
  isProfileSettings,
  isProfileSettingsExport,
  todoReminders,
  type ProfileSettings,
  type ProfileSettingsExport,
} from "@squillpad/core-model";

import {
  AuthenticationError,
  expiredSessionCookieHeader,
  sessionCookieHeader,
  type AuthenticationService,
} from "../authentication.js";
import { requireHostAuthorization } from "./authorization.js";
import { always, type HostRoute } from "./host-route.js";
import {
  errorMessage,
  optionalString,
  readJsonObject,
  requiredString,
  sendJson,
  type JsonBody,
} from "./request-io.js";

const LOGIN_WINDOW_MS = 60_000;
const LOGIN_ATTEMPTS_PER_WINDOW = 5;

/** Login, registration, sessions, account administration. */
export const authenticationRoutes: HostRoute = {
  matches: (url) => url.startsWith("/api/auth/"),
  handle: (request, response, { options, loginAttempts }) => {
    return handleAuthenticationRequest(request, response, options.authentication, loginAttempts);
  },
};

/** Profile settings for the signed-in account, and host-wide profile listing. */
export const profileSettingsRoutes: HostRoute = {
  matches: (url) => url.startsWith("/api/profile/"),
  pausedDuringSnapshot: always,
  handle: (request, response, { options }) =>
    handleProfileSettingsRequest(request, response, options.authentication),
};

async function handleAuthenticationRequest(
  request: IncomingMessage,
  response: ServerResponse,
  authentication: AuthenticationService | undefined,
  loginAttempts: Map<string, readonly number[]>,
): Promise<void> {
  if (authentication === undefined) {
    sendJson(response, 503, { error: "No project is open" });
    return;
  }
  try {
    if (request.method === "GET" && request.url === "/api/auth/status") {
      sendJson(response, 200, authentication.status(request));
      return;
    }
    if (request.method === "GET" && request.url === "/api/auth/profiles") {
      sendJson(response, 200, { profiles: authentication.listProfileNames() });
      return;
    }
    if (request.method === "POST" && request.url === "/api/auth/login") {
      const body = await readJsonObject(request, 16 * 1024);
      const username = requiredString(body, "username");
      const setInitialPassword = body.setInitialPassword === true;
      if (setInitialPassword && !authentication.hasProfileInvitation(request)) {
        throw new AuthenticationError(
          403,
          "A current invitation or local host access token is required",
        );
      }
      const attemptKey = request.socket.remoteAddress ?? "unknown";
      enforceLoginRateLimit(loginAttempts, attemptKey);
      recordLoginFailure(loginAttempts, attemptKey);
      const sessionToken = await authentication.login(
        username,
        optionalString(body, "password"),
        setInitialPassword,
      );
      loginAttempts.delete(attemptKey);
      response.setHeader("set-cookie", sessionCookieHeader(sessionToken, requestIsSecure(request)));
      sendJson(response, 200, { authenticated: true });
      return;
    }
    if (request.method === "POST" && request.url === "/api/auth/register") {
      const body = await readJsonObject(request, 16 * 1024);
      const sessionToken = await authentication.register(
        requiredString(body, "username"),
        optionalString(body, "password"),
        request,
      );
      response.setHeader("set-cookie", sessionCookieHeader(sessionToken, requestIsSecure(request)));
      sendJson(response, 201, { authenticated: true });
      return;
    }
    if (request.method === "POST" && request.url === "/api/auth/logout") {
      await authentication.logout(request);
      response.setHeader("set-cookie", expiredSessionCookieHeader());
      sendJson(response, 200, { loggedOut: true });
      return;
    }
    if (request.method === "GET" && request.url === "/api/auth/accounts") {
      requireHostAuthorization(authentication, request);
      sendJson(response, 200, { accounts: authentication.listAccounts() });
      return;
    }
    if (request.method === "POST" && request.url === "/api/auth/reset-password") {
      requireHostAuthorization(authentication, request);
      const body = await readJsonObject(request, 16 * 1024);
      await authentication.resetPassword(
        requiredString(body, "username"),
        requiredString(body, "password"),
      );
      sendJson(response, 200, { reset: true });
      return;
    }
    if (request.method === "POST" && request.url === "/api/auth/remove-account") {
      requireHostAuthorization(authentication, request);
      const body = await readJsonObject(request, 16 * 1024);
      await authentication.removeAccount(requiredString(body, "username"));
      sendJson(response, 200, { removed: true });
      return;
    }
    sendJson(response, 404, { error: "Not found" });
  } catch (error) {
    sendJson(response, error instanceof AuthenticationError ? error.status : 400, {
      error: errorMessage(error),
      ...(error instanceof AuthenticationError && error.code !== undefined
        ? { code: error.code }
        : {}),
    });
  }
}

async function handleProfileSettingsRequest(
  request: IncomingMessage,
  response: ServerResponse,
  authentication: AuthenticationService | undefined,
): Promise<void> {
  if (authentication === undefined) {
    sendJson(response, 503, { error: "No project is open" });
    return;
  }
  try {
    if (request.url === "/api/profile/diagram-library" && request.method === "POST") {
      const body = await readJsonObject(request, 16 * 1024);
      sendJson(response, 200, {
        state: await authentication.diagramLibraryState(
          request,
          requiredString(body, "expectedUsername"),
          requiredString(body, "diagramId"),
          body.state,
          optionalString(body, "expectedProjectId"),
        ),
      });
      return;
    }
    // Only the waiting reminders, so browsers on any page can schedule them without every task.
    if (request.method === "GET" && request.url?.startsWith("/api/profile/todo/reminders?")) {
      const username = new URL(request.url, "http://localhost").searchParams.get("username");
      const todo = await authentication.updateTodo(request, username ?? undefined);
      sendJson(response, 200, { reminders: todoReminders(todo) });
      return;
    }
    if (request.url === "/api/profile/todo" || request.url?.startsWith("/api/profile/todo?")) {
      if (request.method === "GET") {
        sendJson(response, 200, {
          todo: await authentication.updateTodo(
            request,
            new URL(request.url, "http://localhost").searchParams.get("username") ?? undefined,
          ),
        });
        return;
      }
      if (request.method === "POST") {
        const body = await readJsonObject(request, 256 * 1024);
        sendJson(response, 200, {
          todo: await authentication.updateTodo(
            request,
            requiredString(body, "expectedUsername"),
            body.command ?? null,
          ),
        });
        return;
      }
    }
    if (request.method === "GET" && request.url === "/api/profile/settings") {
      sendJson(response, 200, { settings: authentication.profileSettings(request) });
      return;
    }
    if (request.method === "GET" && request.url === "/api/profile/settings/export") {
      sendJson(response, 200, authentication.profileSettingsExport(request));
      return;
    }
    if (request.method === "GET" && request.url === "/api/profile/settings/all") {
      requireHostAuthorization(authentication, request);
      sendJson(response, 200, { profiles: authentication.listProfileSettings() });
      return;
    }
    if (request.method === "PUT" && request.url === "/api/profile/settings") {
      const body = await readJsonObject(request, 256 * 1024);
      sendJson(response, 200, {
        settings: await authentication.saveProfileSettings(
          request,
          requiredProfileSettings(body),
          optionalString(body, "expectedUsername"),
        ),
      });
      return;
    }
    if (request.method === "POST" && request.url === "/api/profile/settings/import") {
      const body = await readJsonObject(request, 256 * 1024);
      const exported = requiredProfileSettingsExport(body);
      sendJson(response, 200, {
        settings: await authentication.mergeProfileSettings(
          request,
          exported.settings,
          optionalString(body, "expectedUsername"),
        ),
      });
      return;
    }
    sendJson(response, 404, { error: "Not found" });
  } catch (error) {
    sendJson(response, profileSettingsErrorStatus(error), {
      error: errorMessage(error),
    });
  }
}

function profileSettingsErrorStatus(error: unknown): number {
  if (error instanceof AuthenticationError) return error.status;
  return errorMessage(error).includes("Repository snapshot operation") ? 409 : 400;
}

function requestIsSecure(request: IncomingMessage): boolean {
  return (
    ("encrypted" in request.socket && request.socket.encrypted === true) ||
    request.headers.origin?.startsWith("https://") === true
  );
}

function enforceLoginRateLimit(attempts: Map<string, readonly number[]>, key: string): void {
  const cutoff = Date.now() - LOGIN_WINDOW_MS;
  const recent = (attempts.get(key) ?? []).filter((timestamp) => timestamp >= cutoff);
  attempts.set(key, recent);
  if (recent.length >= LOGIN_ATTEMPTS_PER_WINDOW) {
    throw new AuthenticationError(429, "Too many login attempts; wait one minute and try again");
  }
}

function recordLoginFailure(attempts: Map<string, readonly number[]>, key: string): void {
  attempts.set(key, [...(attempts.get(key) ?? []), Date.now()]);
}

function requiredProfileSettings(body: JsonBody): ProfileSettings {
  if (!isProfileSettings(body.settings)) throw new Error("settings has an invalid profile shape");
  return body.settings;
}

function requiredProfileSettingsExport(body: JsonBody): ProfileSettingsExport {
  if (!isProfileSettingsExport(body.export)) {
    throw new Error("export is not a valid SquillPad profile-settings file");
  }
  return body.export;
}
