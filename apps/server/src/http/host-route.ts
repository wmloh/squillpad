import type { IncomingMessage, ServerResponse } from "node:http";

import type {
  NotebookHealthCleanupResult,
  NotebookHealthReport,
  NotebookHealthSummary,
  NotebookHierarchy,
} from "@squillpad/core-model";
import type {
  NotebookHealthChange,
  ProjectHierarchyService,
  ProjectStorageDiagnostics,
  RuntimeCacheCleanupResult,
} from "@squillpad/storage";

import type { ProjectEvents } from "../project-events.js";
import type { AuthenticationService } from "../authentication.js";
import type { HostSynchronizationService } from "../host-synchronization.js";
import type { RepositorySynchronizationService } from "../repository-synchronization.js";
import type { HostSecurityOptions } from "../security.js";

/** Public identification for project managers on the LAN; never includes credentials. */
export interface HostHello {
  readonly service: "squillpad";
  readonly version: 1;
  readonly projectName: string;
  readonly machineName: string;
  readonly passwordsRequired: boolean;
}

export interface HostServerOptions extends HostSecurityOptions {
  readonly readOnly?: boolean;
  readonly projectEvents?: ProjectEvents;
  readonly cleanupRuntimeCache?: () => Promise<RuntimeCacheCleanupResult>;
  readonly authentication?: AuthenticationService;
  readonly sharing?: () => unknown;
  /** Unauthenticated host identification; undefined while LAN sharing is off. */
  readonly hello?: () => HostHello | undefined;
  readonly setSharingEnabled?: (enabled: boolean) => Promise<void>;
  readonly setClientLimit?: (limit: number) => Promise<void>;
  readonly onHierarchyMutation?: (
    action: string,
    hierarchy: NotebookHierarchy,
  ) => Promise<void> | void;
  readonly stopHosting?: () => Promise<void>;
  readonly hierarchy?: ProjectHierarchyService;
  readonly storageDiagnostics?: () => Promise<ProjectStorageDiagnostics>;
  /** Builds the notebook health report; readable by every signed-in profile. */
  readonly notebookHealth?: () => Promise<NotebookHealthReport>;
  /** The Health chip's issue count from cached summaries; readable by every signed-in profile. */
  readonly notebookHealthSummary?: () => Promise<NotebookHealthSummary>;
  /** Reports changes the cached health summaries must measure again. */
  readonly invalidateNotebookHealth?: (change: NotebookHealthChange) => void;
  /** Removes unreferenced image assets older than the grace period; host only. */
  readonly cleanupOrphanImages?: () => Promise<NotebookHealthCleanupResult>;
  /** Saves one loaded page again after a failed save; host only. */
  readonly retryPageSave?: (pageId: string) => Promise<void>;
  readonly synchronization?: HostSynchronizationService;
  readonly repositorySynchronization?: RepositorySynchronizationService;
  readonly webRoot?: string;
}

/** Per-server state shared by route handlers. */
export interface HostRouteContext {
  readonly options: HostServerOptions;
  /** Recent failed login timestamps by remote address. */
  readonly loginAttempts: Map<string, readonly number[]>;
}

/**
 * One group of related endpoints. `createHostServer` applies the declared access checks before
 * calling `handle`, so handlers only enforce rules that depend on the request body.
 */
export interface HostRoute {
  /** Selects the group; the first matching route in the table handles the request. */
  readonly matches: (url: string, method: string) => boolean;
  /** Answers 409 while a repository snapshot mutation is replacing project files. */
  readonly pausedDuringSnapshot?: (url: string) => boolean;
  /** Answers 403 with this message unless the request has the current host access token. */
  readonly hostTokenRequired?: string;
  /** Answers 403 unless the request may use local host controls such as LAN sharing. */
  readonly localHostControl?: boolean;
  readonly handle: (
    request: IncomingMessage,
    response: ServerResponse,
    context: HostRouteContext,
  ) => void | Promise<void>;
}

export const always = (): boolean => true;
