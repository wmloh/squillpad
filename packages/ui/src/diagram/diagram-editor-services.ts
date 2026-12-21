import type {
  DiagramDocument,
  DiagramLibraryState,
  DiagramConnectorPreferences,
  CanvasRecord,
  CanvasLayer,
  DiagramModuleSummary,
  DiagramModuleDefinition,
} from "@squillpad/core-model";

/** The source revision is retained with a draft for later guarded Apply. */
export interface DiagramEditTarget {
  readonly id: string;
  readonly document: DiagramDocument;
  readonly revision: string;
}

export interface DiagramDraft {
  readonly document: DiagramDocument;
  readonly baseRevision: string | null;
}

export interface DiagramDraftStore {
  load(targetId: string | null): Promise<DiagramDraft | undefined>;
  save(targetId: string | null, draft: DiagramDraft): Promise<void>;
  discard(targetId: string | null): Promise<void>;
  /** Copies recovery work to an unused new-diagram draft slot. */
  saveAsNew?(draft: DiagramDraft): Promise<void>;
}

export interface DiagramCanvasState {
  readonly canvas: readonly CanvasRecord[];
  readonly layers?: readonly CanvasLayer[];
  readonly pageSlots?: readonly string[];
  readonly markdown: Readonly<Record<string, string>>;
}

export interface DiagramLibraryPreferences {
  read(targetId: string | null): DiagramLibraryState;
  load(targetId: string | null): Promise<DiagramLibraryState>;
  save(targetId: string | null, state: DiagramLibraryState): void;
  clearDraft(): void;
  promoteDraft(targetId: string): void;
}

export interface DiagramEditorServices {
  /** Changes when the notebook, page or owning profile changes. */
  readonly scope: string;
  readonly drafts: DiagramDraftStore;
  readonly libraryPreferences?: DiagramLibraryPreferences;
  readonly connectorPreferences?: DiagramConnectorPreferences;
  readonly onConnectorPreferencesChange?: (preferences: DiagramConnectorPreferences) => void;
  readonly library?: DiagramModuleLibrary;
  readonly selectedDiagram?: DiagramEditTarget;
  readonly allowOfflineDrafts?: boolean;
  /** Opens an editing reservation; local draft editing remains possible while disconnected. */
  readonly openReservation?: (
    target: DiagramEditTarget,
    onStatus: (status: string) => void,
  ) => DiagramEditingReservation;
  /** Resolves only after insertion or application has been accepted. Rejection retains the draft. */
  readonly placementActive?: boolean;
  readonly hasNativeDiagramSelection?: boolean;
  readonly stageInsert?: (draft: DiagramDraft) => void;
  readonly mutateCanvas?: (
    before: DiagramCanvasState,
    after: DiagramCanvasState,
  ) => Promise<readonly CanvasRecord[]>;
  readonly detach?: () => void;
  readonly commit?: (draft: DiagramDraft, targetId: string | null) => Promise<void>;
}

export interface DiagramEditingReservation {
  apply(draft: DiagramDraft): Promise<readonly CanvasRecord[] | void>;
  close(): void;
}

export interface DiagramModuleLibrary {
  readonly revision: number;
  list(): Promise<readonly DiagramModuleSummary[]>;
  load(id: string): Promise<DiagramModuleDefinition>;
  save(name: string, document: DiagramDocument, replace?: DiagramModuleSummary): Promise<unknown>;
  rename(module: DiagramModuleSummary, name: string): Promise<unknown>;
  delete(module: DiagramModuleSummary): Promise<unknown>;
}
