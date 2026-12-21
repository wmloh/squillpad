// Public storage API. Implementations live in the modules re-exported here.
export { replaceFile, assertRegularFile } from "./filesystem-safety.js";
export { CanonicalStorageError } from "./canonical-documents.js";
export {
  contentDigest,
  observeCanonicalFile,
  type CanonicalFileObservation,
} from "./canonical-file-observation.js";
export {
  FileSystemProjectStorage,
  type FileSystemProjectStorageOptions,
  type ProjectStorage,
} from "./filesystem-storage.js";
export {
  canonicalMarkdown,
  type CanonicalPageSaveOptions,
  type SavedCanvasRevision,
  serializePageContentFiles,
  validatePageContent,
  type PageContentValidation,
  type StoredPage,
  type StoredPageContent,
  type StoredTemplate,
} from "./page-content.js";
export * from "./project-lifecycle.js";
export * from "./hierarchy.js";
export { ProjectTemplateService, type TemplateSaveRequest } from "./templates.js";
export * from "./diagnostics.js";
export {
  NotebookHealthCache,
  inspectNotebookHealth,
  type NotebookHealthChange,
  type NotebookHealthInputs,
  type NotebookHealthOptions,
  type NotebookHealthResult,
  type NotebookHealthSource,
} from "./notebook-health.js";
export * from "./profile-settings.js";
export {
  OperationRecoveryError,
  type JournaledOperationKind,
  type OperationStep,
  type OperationStepHook,
} from "./operation-journal.js";

export { ProjectDiagramModuleService } from "./diagram-modules.js";
