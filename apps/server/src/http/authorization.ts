import type { IncomingMessage } from "node:http";

import { AuthenticationError, type AuthenticationService } from "../authentication.js";
import { isLoopbackAddress } from "../security.js";

/** Requires the current host access token. */
export function requireHostAuthorization(
  authentication: AuthenticationService,
  request: IncomingMessage,
): void {
  if (!authentication.isHostRequest(request)) {
    throw new AuthenticationError(403, "The current host access token is required");
  }
}

/** Requires a loopback connection, plus the host access token when accounts are enabled. */
export function requireProjectSettingsHostAuthorization(
  authentication: AuthenticationService | undefined,
  request: IncomingMessage,
): void {
  if (authentication !== undefined) {
    const error = localHostAuthorizationError(authentication, request);
    if (error !== undefined) throw error;
    return;
  }
  if (!isLoopbackAddress(request.socket.remoteAddress)) {
    throw new AuthenticationError(403, "Project settings are available only on the host");
  }
}

export function requireSharingAuthorization(
  authentication: AuthenticationService | undefined,
  request: IncomingMessage,
): void {
  const error = sharingAuthorizationError(authentication, request);
  if (error !== undefined) throw error;
}

/** Returns why a request may not use local host controls such as LAN sharing, if it may not. */
export function sharingAuthorizationError(
  authentication: AuthenticationService | undefined,
  request: IncomingMessage,
): AuthenticationError | undefined {
  if (authentication !== undefined) return localHostAuthorizationError(authentication, request);
  if (!isLoopbackAddress(request.socket.remoteAddress)) {
    return new AuthenticationError(403, "LAN sharing controls require a local host connection");
  }
  return undefined;
}

function localHostAuthorizationError(
  authentication: AuthenticationService,
  request: IncomingMessage,
): AuthenticationError | undefined {
  if (!isLoopbackAddress(request.socket.remoteAddress)) {
    return new AuthenticationError(403, "This host control requires a local host connection");
  }
  if (!authentication.isHostRequest(request)) {
    return new AuthenticationError(403, "The current host access token is required");
  }
  return undefined;
}
