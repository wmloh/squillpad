import type {
  BoardCanvasRecord,
  CanvasElement,
  CanvasLayer,
  NotebookHierarchy,
  PageManifest,
  ProfileSettings,
} from "@squillpad/core-model";
import type { createPageDocument, PageSyncClient } from "@squillpad/synchronization";

export type HierarchyCommand = Readonly<Record<string, unknown>> & { readonly action: string };

/** A hierarchy command response; create and duplicate commands also name the item they added. */
export type HierarchyCommandResult = NotebookHierarchy & {
  readonly createdId?: string;
  readonly tagRewriteFailures?: TagRewriteFailures;
};

/** What a page ID or tag ID change could not update: page titles and a count of profiles. */
export interface TagRewriteFailures {
  readonly pages: readonly string[];
  readonly profiles: number;
}

/**
 * The open section and page. `home` opens the notebook dashboard instead of a page; its section
 * stays selected in the sidebar so pages can still be created there.
 */
export interface Selection {
  readonly sectionId?: string;
  readonly pageId?: string;
  readonly home?: true;
  readonly todo?: true;
}

export interface PageRoute extends Selection {
  readonly projectId?: string;
}

export interface PageData {
  readonly layers?: readonly CanvasLayer[];
  readonly pageSlots?: readonly string[];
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

/** A task to select, scroll to and focus once To-Do shows it. */
export interface TodoFocusRequest {
  readonly groupId: string;
  readonly taskId: string;
}

export interface TodoWorkspaceStatus {
  readonly loaded: boolean;
  readonly saving: boolean;
  readonly saveError: string | undefined;
  readonly refreshing: boolean;
  readonly refreshError: string | undefined;
}

export interface SaveSnapshot {
  readonly status: SaveStatus;
  readonly dirty: boolean;
  readonly error?: string;
  readonly manualFailure?: boolean;
}

export interface SynchronizationStatusResponse {
  readonly synchronizationGeneration?: string;
}

export interface AuthenticationStatusResponse {
  readonly authenticated: boolean;
  readonly canRegister?: boolean;
  readonly hostAuthorized: boolean;
  readonly passwordsRequired?: boolean;
  readonly projectId?: string;
  readonly profileSettingsAvailable?: boolean;
  readonly profileSettings?: ProfileSettings;
  readonly username?: string;
}

export type { ProjectPresenceMember } from "@squillpad/synchronization";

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

/** Current contents of a board pinned to Home, including searchable card notes. */
export interface NotebookPinnedBoard {
  readonly sectionId: string;
  readonly pageId: string;
  readonly board: BoardCanvasRecord;
  readonly notes: Readonly<Record<string, string>>;
}

export interface NotebookPinnedBoardsResponse {
  readonly boards: readonly NotebookPinnedBoard[];
}
