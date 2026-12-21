import type {
  DiagramDocument,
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
}

export interface DiagramEditorServices {
  /** Changes when the notebook, page or owning profile changes. */
  readonly scope: string;
  readonly drafts: DiagramDraftStore;
  readonly library?: DiagramModuleLibrary;
  readonly selectedDiagram?: DiagramEditTarget;
  /** Resolves only after insertion or application has been accepted. Rejection retains the draft. */
  readonly commit?: (draft: DiagramDraft, targetId: string | null) => Promise<void>;
}

export interface DiagramModuleLibrary {
  readonly revision: number;
  list(): Promise<readonly DiagramModuleSummary[]>;
  load(id: string): Promise<DiagramModuleDefinition>;
  save(name: string, document: DiagramDocument, replace?: DiagramModuleSummary): Promise<unknown>;
  rename(module: DiagramModuleSummary, name: string): Promise<unknown>;
  delete(module: DiagramModuleSummary): Promise<unknown>;
}
