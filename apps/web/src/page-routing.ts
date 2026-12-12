import type { NotebookHierarchy } from "@squillpad/core-model";
import type { PageRoute, Selection } from "./app-types";

export function containsRoute(hierarchy: NotebookHierarchy, route: PageRoute): boolean {
  const section = hierarchy.sections.find((item) => item.manifest.id === route.sectionId);
  return section !== undefined && section.pages.some((page) => page.id === route.pageId);
}

export function resolveSelection(hierarchy: NotebookHierarchy, candidate: Selection): Selection {
  const parsedRoute = parsePageRoute(location.hash);
  const route = parsedRoute.projectId === hierarchy.notebook.projectId ? parsedRoute : {};
  const stored = readStoredSelection(hierarchy.notebook.projectId);
  for (const selection of [route, candidate, stored]) {
    const section = hierarchy.sections.find((item) => item.manifest.id === selection.sectionId);
    if (section === undefined) continue;
    if (section.pages.some((page) => page.id === selection.pageId)) {
      return { sectionId: section.manifest.id, pageId: selection.pageId as string };
    }
    const firstPageId = section.pages[0]?.id;
    return {
      sectionId: section.manifest.id,
      ...(firstPageId === undefined ? {} : { pageId: firstPageId }),
    };
  }
  const section = hierarchy.sections[0];
  if (section === undefined) return {};
  const pageId = section.pages[0]?.id;
  return { sectionId: section.manifest.id, ...(pageId === undefined ? {} : { pageId }) };
}

export function parsePageRoute(hash: string): PageRoute {
  const match = /^#\/projects\/([0-9a-f-]+)\/sections\/([0-9a-f-]+)\/pages\/([0-9a-f-]+)$/.exec(
    hash,
  );
  const projectId = match?.[1];
  const sectionId = match?.[2];
  const pageId = match?.[3];
  return projectId === undefined || sectionId === undefined || pageId === undefined
    ? {}
    : { projectId, sectionId, pageId };
}

export function pageRoute(projectId: string, selection: Selection): string {
  return selection.sectionId !== undefined && selection.pageId !== undefined
    ? `#/projects/${projectId}/sections/${selection.sectionId}/pages/${selection.pageId}`
    : "#/";
}

function readStoredSelection(projectId: string): Selection {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(selectionKey(projectId)) ?? "null");
    if (typeof value !== "object" || value === null) return {};
    const record = value as Record<string, unknown>;
    return {
      ...(typeof record.sectionId === "string" ? { sectionId: record.sectionId } : {}),
      ...(typeof record.pageId === "string" ? { pageId: record.pageId } : {}),
    };
  } catch {
    return {};
  }
}

export function selectionKey(projectId: string): string {
  return `squillpad:selection:${projectId}`;
}

export function navigateToPage(projectId: string, sectionId: string, pageId: string): void {
  location.hash = pageRoute(projectId, { sectionId, pageId });
}
