/** Relative canonical file locations inside a project root. */

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function sectionManifestPath(sectionId: string): string {
  return `sections/${sectionId}/section.json`;
}

export function pageDirectory(sectionId: string, pageId: string): string {
  return `sections/${sectionId}/pages/${pageId}`;
}

export function pageManifestPath(sectionId: string, pageId: string): string {
  return `${pageDirectory(sectionId, pageId)}/page.json`;
}

export function canvasPath(sectionId: string, pageId: string): string {
  return `${pageDirectory(sectionId, pageId)}/canvas.jsonl`;
}

export function markdownPath(sectionId: string, pageId: string, objectId: string): string {
  return `${pageDirectory(sectionId, pageId)}/markdown/${objectId}.md`;
}

/** Returns whether an asset reference is content-addressed and page-local. */
export function isImageAssetPath(asset: string): boolean {
  return /^assets\/[0-9a-f]{64}\.(?:png|jpe?g|gif|webp)$/.test(asset);
}

export function templateDirectory(templateId: string): string {
  return `templates/${templateId}`;
}

export function templateManifestPath(templateId: string): string {
  return `${templateDirectory(templateId)}/template.json`;
}

export const DIAGRAM_MODULES_DIRECTORY = "diagram-modules";

export function diagramModulePath(id: string): string {
  return `${DIAGRAM_MODULES_DIRECTORY}/${id}.json`;
}
