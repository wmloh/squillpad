import type { NotebookHierarchy, NotebookSection } from "@squillpad/core-model";
import type { PageRoute, Selection } from "./app-types";
import { isSectionArchived, listedPages } from "./hierarchy-visibility";

export function containsRoute(hierarchy: NotebookHierarchy, route: PageRoute): boolean {
  const section = hierarchy.sections.find((item) => item.manifest.id === route.sectionId);
  return section !== undefined && section.pages.some((page) => page.id === route.pageId);
}

export function resolveSelection(hierarchy: NotebookHierarchy, candidate: Selection): Selection {
  const parsedRoute = parsePageRoute(location.hash);
  const route = parsedRoute.projectId === hierarchy.notebook.projectId ? parsedRoute : {};
  const stored = readStoredSelection(hierarchy.notebook.projectId);
  if (route.todo === true) {
    const { sectionId } = homeSelection(hierarchy, candidate.sectionId ?? stored.sectionId);
    return { ...(sectionId === undefined ? {} : { sectionId }), todo: true };
  }
  if (route.home === true) {
    return homeSelection(hierarchy, candidate.sectionId ?? stored.sectionId);
  }
  for (const selection of [route, candidate, stored]) {
    if (selection.todo === true) {
      const { sectionId } = homeSelection(hierarchy, selection.sectionId);
      return { ...(sectionId === undefined ? {} : { sectionId }), todo: true };
    }
    if (selection.home === true) return homeSelection(hierarchy, selection.sectionId);
    const section = hierarchy.sections.find((item) => item.manifest.id === selection.sectionId);
    if (section === undefined) continue;
    // A selected archived page stays open; only fallbacks skip archived items.
    if (section.pages.some((page) => page.id === selection.pageId)) {
      return { sectionId: section.manifest.id, pageId: selection.pageId as string };
    }
    const firstPageId = defaultPageId(section);
    return {
      sectionId: section.manifest.id,
      ...(firstPageId === undefined ? {} : { pageId: firstPageId }),
    };
  }
  // A notebook opened afresh in this tab starts on Home.
  return homeSelection(hierarchy, undefined);
}

/** Home, keeping `sectionId` selected when it still exists, else the first listed section. */
function homeSelection(hierarchy: NotebookHierarchy, sectionId: string | undefined): Selection {
  const section =
    hierarchy.sections.find((item) => item.manifest.id === sectionId) ??
    hierarchy.sections.find((item) => !isSectionArchived(item)) ??
    hierarchy.sections[0];
  return section === undefined ? { home: true } : { sectionId: section.manifest.id, home: true };
}

/** The first page normal navigation lists, or the first page of an archived section. */
function defaultPageId(section: NotebookSection): string | undefined {
  return isSectionArchived(section) ? section.pages[0]?.id : listedPages(section, "active")[0]?.id;
}

export function parsePageRoute(hash: string): PageRoute {
  const todo = /^#\/projects\/([0-9a-f-]+)\/todo$/.exec(hash)?.[1];
  if (todo !== undefined) return { projectId: todo, todo: true };
  const home = /^#\/projects\/([0-9a-f-]+)\/home$/.exec(hash)?.[1];
  if (home !== undefined) return { projectId: home, home: true };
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
  if (selection.todo === true) return `#/projects/${projectId}/todo`;
  if (selection.home === true) return homeRoute(projectId);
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
      ...(record.home === true ? { home: true } : {}),
      ...(record.todo === true ? { todo: true } : {}),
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

export function homeRoute(projectId: string): string {
  return `#/projects/${projectId}/home`;
}

/** Opens the notebook dashboard through the route, so Back returns to the previous page. */
export function navigateToHome(projectId: string): void {
  location.hash = homeRoute(projectId);
}

export function navigateToTodo(projectId: string): void {
  location.hash = pageRoute(projectId, { todo: true });
}
