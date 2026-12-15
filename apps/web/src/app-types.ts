import type {
  CanvasElement,
  CanvasLayer,
  NotebookHierarchy,
  PageManifest,
  ProfileDrawingPalettes,
  ProfileSettings,
} from "@squillpad/core-model";
import type { createPageDocument, PageSyncClient } from "@squillpad/synchronization";

export type HierarchyCommand = Readonly<Record<string, unknown>> & { readonly action: string };

/** A hierarchy command response; create and duplicate commands also name the item they added. */
export type HierarchyCommandResult = NotebookHierarchy & { readonly createdId?: string };

/**
 * The open section and page. `home` opens the notebook dashboard instead of a page; its section
 * stays selected in the sidebar so pages can still be created there.
 */
export interface Selection {
  readonly sectionId?: string;
  readonly pageId?: string;
  readonly home?: true;
}

export interface PageRoute extends Selection {
  readonly projectId?: string;
}

export interface PageData {
  readonly layers?: readonly CanvasLayer[];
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

/** When a page last changed and who changed it, from the host's activity index. */
export interface PageActivityEntry {
  readonly pageId: string;
  readonly modifiedAt: string;
  readonly editor: string | null;
}

export interface PageActivityResponse {
  readonly revision: number;
  readonly pages: readonly PageActivityEntry[];
}

/** An unchecked task item in a Markdown block, as the host lists it. */
export interface NotebookTask {
  readonly sectionId: string;
  readonly pageId: string;
  readonly objectId: string;
  readonly line: number;
  readonly text: string;
}

export interface NotebookTasksResponse {
  readonly tasks: readonly NotebookTask[];
  readonly truncated: boolean;
}

/** A board card that is overdue or due soon, outside its board's Done column. */
export interface NotebookDueCard {
  readonly sectionId: string;
  readonly pageId: string;
  readonly boardId: string;
  readonly cardId: string;
  readonly title: string;
  readonly boardTitle: string;
  readonly columnName: string;
  readonly due: string;
  readonly state: "overdue" | "soon";
}

export interface NotebookDueCardsResponse {
  readonly cards: readonly NotebookDueCard[];
  readonly truncated: boolean;
}
