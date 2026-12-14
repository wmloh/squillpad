import type {
  CanvasElement,
  NotebookHierarchy,
  PageManifest,
  ProfileDrawingPalettes,
  ProfileSettings,
} from "@squillpad/core-model";
import type { createPageDocument, PageSyncClient } from "@squillpad/synchronization";

export type HierarchyCommand = Readonly<Record<string, unknown>> & { readonly action: string };

/** A hierarchy command response; create and duplicate commands also name the item they added. */
export type HierarchyCommandResult = NotebookHierarchy & { readonly createdId?: string };

export interface Selection {
  readonly sectionId?: string;
  readonly pageId?: string;
}

export interface PageRoute extends Selection {
  readonly projectId?: string;
}

export interface PageData {
  readonly canvas: readonly CanvasElement[];
  readonly manifest: PageManifest;
  readonly markdown: Readonly<Record<string, string>>;
}

export interface LivePage {
  readonly client: PageSyncClient;
  readonly document: ReturnType<typeof createPageDocument>;
  readonly disposeObserver: () => void;
}

export type SaveStatus = "saving" | "saved" | "error";

export interface SaveSnapshot {
  readonly status: SaveStatus;
  readonly dirty: boolean;
  readonly error?: string;
  readonly manualFailure?: boolean;
}

export interface SynchronizationStatusResponse {
  readonly synchronizationGeneration: string;
}

export interface StorageDiagnosticsResponse {
  readonly canonicalBytes: number;
  readonly canonicalFileCount: number;
  readonly runtimeCacheBytes: number;
  readonly runtimeCacheFileCount: number;
  readonly trashBytes: number;
  readonly trashFileCount: number;
}

export interface RuntimeCacheCleanupResponse {
  readonly removedBytes: number;
  readonly removedFileCount: number;
}

export interface AuthenticationStatusResponse {
  readonly authenticated: boolean;
  readonly canRegister?: boolean;
  readonly hostAuthorized: boolean;
  readonly passwordsRequired?: boolean;
  readonly projectId?: string;
  readonly profileSettingsAvailable?: boolean;
  readonly profileSettings?: ProfileSettings;
  readonly palmRejection?: boolean;
  readonly drawingPalettes?: ProfileDrawingPalettes;
  readonly username?: string;
  readonly toolbarHeight?: number;
}

export interface ProjectPresenceMember {
  readonly id: string;
  readonly username: string;
  readonly ipAddress: string;
}

export interface ProjectPresenceResponse {
  readonly participants: readonly ProjectPresenceMember[];
}

export type CanvasFullscreenPhase = "closed" | "opening" | "open" | "closing";
