export * from "./canonical-format.js";
export * from "./ink-point-codec.js";
export * from "./card-template-format.js";
export * from "./card-templates.js";
export * from "./canvas-elements.js";
export * from "./canvas-stamps.js";
export * from "./bounded-canvas.js";
export * from "./pdf-background.js";
export * from "./shape-geometry.js";
export * from "./path-geometry.js";
export * from "./label-geometry.js";
export * from "./canvas-spatial-index.js";
export * from "./hierarchy.js";
export * from "./kanban-board.js";
export * from "./kanban-workflow.js";
export * from "./markdown-interoperability.js";
export * from "./markdown-tasks.js";
export * from "./markdown-templates.js";
export * from "./notebook-organization.js";
export * from "./page-links.js";
export * from "./page-tags.js";
export * from "./profile-preferences.js";
export * from "./recycle-bin.js";
export * from "./templates.js";
export * from "./starter-templates.js";
export * from "./profile-settings.js";
export * from "./keyboard-shortcuts.js";
export * from "./project-preferences.js";
export * from "./project-settings.js";
export * from "./value-normalization.js";
export type * from "./repository-snapshots.js";
export { groupPageLineChanges } from "./repository-snapshots.js";
export * from "./notebook-health.js";

/** A position in the shared page world coordinate system. */
export interface WorldPoint {
  readonly x: number;
  readonly y: number;
}

/** The minimal identity and stacking contract shared by every page object. */
export interface CanvasObjectIdentity {
  readonly id: string;
  readonly position: WorldPoint;
  readonly z: number;
}

export const CORE_MODEL_VERSION = 2;
export * from "./canvas-measurement.js";

export * from "./todo.js";
export * from "./diagram-model.js";
export * from "./diagram-colors.js";
export * from "./diagram-validation.js";
export * from "./diagram-commands.js";
export * from "./diagram-anchors.js";
export * from "./diagram-path.js";
export * from "./diagram-routing.js";
export { suggestDiagramModuleInsertion } from "./diagram-connection-commands.js";
export type {
  DiagramConnection,
  DiagramConnectionCommand,
  DiagramModuleEndpoint,
} from "./diagram-connection-commands.js";
export * from "./diagram-history.js";
export * from "./diagram-projection.js";
export * from "./diagram-preset-builder.js";
export { DIAGRAM_AUTHORING_SCALE, authoredDiagramStyle } from "./diagram-scale.js";
export * from "./diagram-catalog.js";
export {
  diagramEdgePorts,
  diagramPolygon,
  diagramRectangle,
  diagramRegularPolygon,
} from "./diagram-catalog-shapes.js";
export {
  DIAGRAM_MATRIX_LIMITS,
  assertDiagramMatrixSpec,
  buildDiagramMatrix,
  buildDiagramTensor,
  createDiagramMatrix,
  createDiagramMatrixSpec,
  createDiagramTensor,
  diagramMaskActive,
  DIAGRAM_MASK_VARIABLES,
  diagramMatrixCellFill,
  resizeDiagramMatrix,
  updateDiagramMatrixCells,
} from "./diagram-matrices.js";
export type {
  DiagramMaskPattern,
  DiagramMatrixCell,
  DiagramMatrixCellPatch,
  DiagramMatrixMask,
  DiagramMatrixRegion,
  DiagramMatrixSpec,
  DiagramTensorSpec,
} from "./diagram-matrices.js";

export { minimalTextChange, type TextChange } from "./text-change.js";

export * from "./diagram-modules.js";
export * from "./diagram-native.js";
export * from "./diagram-fixtures.js";
