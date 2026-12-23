import type { IncomingMessage, ServerResponse } from "node:http";

import {
  CANVAS_PAGE_PRESETS,
  HOME_BOARD_PINS_MAX,
  createProjectSettingsExport,
  isAutosaveIntervalSeconds,
  isCardTemplate,
  isCanvasStamp,
  isNativeDiagramMember,
  isMarkdownTemplate,
  isLaserPointerSettings,
  isMarkdownBoxAppearance,
  isMarkdownColorStyleLibrary,
  isProjectSettingsExport,
  isNotebookIconValue,
  isPageKey,
  isPdfColorMode,
  isSectionColor,
  isSourceTagColor,
  isSynchronizedInkColors,
  MARKDOWN_FONT_SIZE_MAX,
  MAX_PDF_BYTES,
  parsePdfPageRange,
  MARKDOWN_FONT_SIZE_MIN,
  type AutosaveIntervalSeconds,
  type CardTemplate,
  type MarkdownTemplate,
  type CanvasRecord,
  type CanvasLayer,
  type LaserPointerSettings,
  type MarkdownBoxAppearance,
  type MarkdownColorStyleLibrary,
  type NotebookHierarchy,
  type ProjectSettingsExport,
  type SynchronizedInkColors,
  type TagRegistrySnapshot,
} from "@squillpad/core-model";
import {
  HierarchyError,
  type CreatedHierarchy,
  type ProjectHierarchyService,
  type StoredPageContent,
} from "@squillpad/storage";

import { AuthenticationError, type AuthenticationService } from "../authentication.js";
import type { HostSynchronizationService } from "../host-synchronization.js";
import { collectPinnedBoards } from "../notebook-tasks.js";
import { PAGE_LINK_REWRITING_ACTIONS, rewritePageLinksAfterChange } from "../page-link-rewrite.js";
import {
  editSourceTag,
  pageKeyRename,
  rewriteTagReferences,
  type TagReferenceRewriteResult,
} from "../tag-reference-rewrite.js";
import {
  requireProjectSettingsHostAuthorization,
  requireSharingAuthorization,
} from "./authorization.js";
import { always, type HostRoute } from "./host-route.js";
import {
  assertId,
  errorMessage,
  optionalInteger,
  optionalString,
  readJsonObject,
  readRequestBytes,
  requiredArray,
  requiredBoolean,
  requiredString,
  requiredStringArray,
  requiredStringRecord,
  sendJson,
  type JsonBody,
} from "./request-io.js";

const MAX_IMAGE_ASSET_BYTES = 25 * 1024 * 1024;
const NO_PROJECT_MESSAGE =
  "No project is open. Set SQUILLPAD_PROJECT to an existing project directory.";

type HierarchyMutationListener = (
  action: string,
  hierarchy: NotebookHierarchy,
) => Promise<void> | void;

/** Portable project settings export and import, available only on the host. */
export const projectSettingsRoutes: HostRoute = {
  matches: (url) => url.startsWith("/api/project/settings"),
  pausedDuringSnapshot: always,
  handle: (request, response, { options }) =>
    handleProjectSettingsRequest(
      request,
      response,
      options.hierarchy,
      options.authentication,
      options.onHierarchyMutation,
    ),
};

/** Notebook hierarchy reads and section/page/project-setting commands. */
export const hierarchyRoutes: HostRoute = {
  matches: (url) => url.startsWith("/api/hierarchy"),
  pausedDuringSnapshot: always,
  handle: (request, response, { options }) =>
    handleHierarchyRequest(
      request,
      response,
      options.hierarchy,
      options.authentication,
      options.onHierarchyMutation,
      options.synchronization,
    ),
};

/** Canonical page content and page-local image assets. */
export const pageRoutes: HostRoute = {
  matches: (url) => url.startsWith("/api/pages/"),
  pausedDuringSnapshot: always,
  handle: (request, response, { options }) =>
    handlePageRequest(
      request,
      response,
      options.hierarchy,
      options.synchronization,
      options.authentication,
    ),
};

async function handleProjectSettingsRequest(
  request: IncomingMessage,
  response: ServerResponse,
  hierarchy: ProjectHierarchyService | undefined,
  authentication: AuthenticationService | undefined,
  onHierarchyMutation: HierarchyMutationListener | undefined,
): Promise<void> {
  if (hierarchy === undefined) {
    sendJson(response, 503, { error: "No project is open" });
    return;
  }
  try {
    requireProjectSettingsHostAuthorization(authentication, request);
    if (request.method === "GET" && request.url === "/api/project/settings/export") {
      const current = await hierarchy.load();
      sendJson(response, 200, createProjectSettingsExport(current.notebook.settings));
      return;
    }
    const importing = request.method === "POST" && request.url === "/api/project/settings/import";
    const updatingPasswords =
      request.method === "PUT" && request.url === "/api/project/settings/passwords";
    if (importing || updatingPasswords) {
      const body = await readJsonObject(request, 256 * 1024);
      const settings = updatingPasswords
        ? { passwordsRequired: requiredBoolean(body, "passwordsRequired") }
        : requiredProjectSettingsExport(body).settings;
      const save = () => hierarchy.importProjectSettings(settings);
      const next =
        settings.passwordsRequired !== undefined && authentication !== undefined
          ? await authentication.updatePasswordPolicy(settings.passwordsRequired, save)
          : await save();
      await onHierarchyMutation?.("import-project-settings", next);
      sendJson(response, 200, next);
      return;
    }
    sendJson(response, 404, { error: "Not found" });
  } catch (error) {
    sendJson(response, error instanceof AuthenticationError ? error.status : 400, {
      error: errorMessage(error),
    });
  }
}

async function handlePageRequest(
  request: IncomingMessage,
  response: ServerResponse,
  hierarchy: ProjectHierarchyService | undefined,
  synchronization: HostSynchronizationService | undefined,
  authentication: AuthenticationService | undefined,
): Promise<void> {
  if (hierarchy === undefined) {
    sendJson(response, 503, { error: NO_PROJECT_MESSAGE });
    return;
  }

  try {
    const assetMatch =
      /^\/api\/pages\/([0-9a-f-]+)\/([0-9a-f-]+)\/assets(?:\/([0-9a-f]{64}\.(?:png|jpe?g|gif|webp)))?$/.exec(
        request.url ?? "",
      );
    if (assetMatch !== null) {
      const sectionId = assetMatch[1] as string;
      const pageId = assetMatch[2] as string;
      assertId(sectionId);
      assertId(pageId);
      const filename = assetMatch[3];
      if (request.method === "PUT" && filename === undefined) {
        const bytes = await readRequestBytes(request, MAX_IMAGE_ASSET_BYTES);
        sendJson(response, 201, {
          asset: await hierarchy.saveImageAsset(sectionId, pageId, bytes),
        });
        return;
      }
      if ((request.method === "GET" || request.method === "HEAD") && filename !== undefined) {
        const bytes = await hierarchy.loadImageAsset(sectionId, pageId, `assets/${filename}`);
        response.writeHead(200, {
          "cache-control": "private, max-age=31536000, immutable",
          "content-length": bytes.byteLength,
          "content-type": imageContentType(filename),
        });
        response.end(request.method === "HEAD" ? undefined : bytes);
        return;
      }
      sendJson(response, 405, { error: "Method not allowed" });
      return;
    }
    const pdfMatch = /^\/api\/pages\/([0-9a-f-]+)\/([0-9a-f-]+)\/(assets\/[0-9a-f]{64}\.pdf)$/.exec(
      request.url ?? "",
    );
    if (pdfMatch !== null) {
      if (request.method !== "GET") {
        sendJson(response, 405, { error: "Method not allowed" });
        return;
      }
      const [, sectionId, pageId, asset] = pdfMatch as unknown as [string, string, string, string];
      assertId(sectionId);
      assertId(pageId);
      const bytes = await hierarchy.loadPdfAsset(sectionId, pageId, asset);
      response.writeHead(200, {
        "cache-control": "private, max-age=31536000, immutable",
        "content-length": bytes.byteLength,
        "content-type": "application/pdf",
      });
      response.end(bytes);
      return;
    }
    const match = /^\/api\/pages\/([0-9a-f-]+)\/([0-9a-f-]+)$/.exec(request.url ?? "");
    if (match === null) {
      sendJson(response, 404, { error: "Not found" });
      return;
    }
    const sectionId = match[1] as string;
    const pageId = match[2] as string;
    assertId(sectionId);
    assertId(pageId);
    if (request.method === "GET") {
      sendJson(response, 200, await hierarchy.loadPage(sectionId, pageId));
      return;
    }
    if (request.method === "PUT") {
      const body = await readJsonObject(request);
      // Storage validates the records and their Markdown sources before writing.
      const canvas = requiredArray(body, "canvas") as unknown as readonly CanvasRecord[];
      const markdown = requiredStringRecord(body, "markdown");
      const layers = body.layers as readonly CanvasLayer[] | undefined;
      const slots = body.pageSlots as readonly string[] | undefined;
      if (
        !synchronization &&
        (canvas.some(isNativeDiagramMember) ||
          (await hierarchy.loadPage(sectionId, pageId)).canvas.some(isNativeDiagramMember))
      )
        throw new Error("Pages with attached diagrams require live guarded editing.");
      const saved = synchronization
        ? await synchronization.saveOrdinaryPageContent(
            sectionId,
            pageId,
            canvas,
            markdown,
            layers,
            slots,
          )
        : await hierarchy.savePageContent(sectionId, pageId, canvas, markdown, layers, slots);
      synchronization?.pageActivity.record(pageId, authentication?.status(request).username);
      synchronization?.tagRegistry.invalidate({ pageIds: [pageId] });
      sendJson(response, 200, saved);
      return;
    }
    sendJson(response, 405, { error: "Method not allowed" });
  } catch (error) {
    const status = error instanceof HierarchyError && error.code === "not-found" ? 404 : 400;
    sendJson(response, status, { error: errorMessage(error) });
  }
}

function imageContentType(filename: string): string {
  if (filename.endsWith(".png")) return "image/png";
  if (/\.jpe?g$/.test(filename)) return "image/jpeg";
  if (filename.endsWith(".gif")) return "image/gif";
  return "image/webp";
}

async function handleHierarchyRequest(
  request: IncomingMessage,
  response: ServerResponse,
  hierarchy: ProjectHierarchyService | undefined,
  authentication: AuthenticationService | undefined,
  onHierarchyMutation: HierarchyMutationListener | undefined,
  synchronization: HostSynchronizationService | undefined,
): Promise<void> {
  if (hierarchy === undefined) {
    sendJson(response, 503, { error: NO_PROJECT_MESSAGE });
    return;
  }

  try {
    if (request.method === "GET" && request.url === "/api/hierarchy") {
      sendJson(
        response,
        200,
        await (synchronization === undefined ? hierarchy.load() : hierarchy.loadCached()),
      );
      return;
    }
    if (request.method === "GET" && request.url === "/api/hierarchy/trash") {
      sendJson(response, 200, {
        items: await hierarchy.loadTrash(),
        canPurge: hostPurgeAuthorized(authentication, request),
      });
      return;
    }
    if (request.method === "GET" && request.url === "/api/hierarchy/activity") {
      const current = await (synchronization === undefined
        ? hierarchy.load()
        : hierarchy.loadCached());
      const pages = (await synchronization?.pageActivity.list(current)) ?? [];
      sendJson(response, 200, { revision: synchronization?.pageActivity.revision ?? 0, pages });
      return;
    }
    if (request.method === "GET" && request.url === "/api/hierarchy/tags") {
      const registry: TagRegistrySnapshot = (await synchronization?.tagRegistry.snapshot()) ?? {
        revision: 0,
        pages: [],
        references: {},
      };
      sendJson(response, 200, registry);
      return;
    }
    if (request.method === "GET" && request.url?.startsWith("/api/hierarchy/pinned-boards?")) {
      const pins = new URL(request.url, "http://localhost").searchParams.getAll("pin");
      if (pins.length > HOME_BOARD_PINS_MAX) throw new Error("Too many pinned boards");
      for (const pin of pins) {
        const [pageId, boardId, extra] = pin.split(":");
        if (pageId === undefined || boardId === undefined || extra !== undefined) {
          throw new Error("Invalid pinned board");
        }
        assertId(pageId);
        assertId(boardId);
      }
      sendJson(response, 200, await collectPinnedBoards(hierarchy, synchronization, new Set(pins)));
      return;
    }
    if (request.method === "POST" && request.url?.startsWith("/api/hierarchy/pdf-pages?")) {
      const create = await readPdfPageRequest(request, hierarchy);
      const result = await (synchronization === undefined
        ? create()
        : synchronization.runHierarchyMutation(create));
      await onHierarchyMutation?.("create-page", result);
      sendJson(response, 200, result);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/hierarchy/commands") {
      sendJson(response, 404, { error: "Not found" });
      return;
    }

    const body = await readJsonObject(request);
    const action = requiredString(body, "action");
    if (action === "update-lan-sharing-default") {
      requireSharingAuthorization(authentication, request);
    } else if (
      action === "update-autosave-frequency" ||
      action === "update-efficiency-mode" ||
      action === "update-lan-hosting" ||
      action === "purge-trash-item" ||
      action === "empty-trash"
    ) {
      requireProjectSettingsHostAuthorization(authentication, request);
    }
    if (action === "duplicate-page" || action === "duplicate-section") {
      const result = await duplicateLiveContent(hierarchy, synchronization, action, body);
      await onHierarchyMutation?.(action, result);
      sendJson(response, 200, result);
      return;
    }
    const deletedBy = authentication?.status(request).username ?? null;
    const rewriteTodos =
      authentication === undefined
        ? undefined
        : (rewrite: (description: string) => string | undefined) =>
            authentication.rewriteTodoDescriptions(rewrite);
    const execute = async () => {
      if (action === "rename-source-tag") {
        const color = body.color;
        if (color !== undefined && !isSourceTagColor(color)) {
          throw new Error("Unknown source tag color");
        }
        const pageId = requiredString(body, "pageId");
        const rename = await editSourceTag(hierarchy, synchronization, {
          sectionId: requiredString(body, "sectionId"),
          pageId,
          elementId: requiredString(body, "elementId"),
          // Tag IDs are kebab-case, not the UUIDs that other `...Id` fields hold.
          tagId: typeof body.tagId === "string" ? body.tagId : "",
          header: optionalString(body, "header"),
          ...(color === undefined ? {} : { color }),
        });
        synchronization?.tagRegistry.invalidate({ pageIds: [pageId] });
        const result = await hierarchy.load();
        return rename === undefined
          ? result
          : withTagRewriteFailures(
              result,
              await rewriteTagReferences(hierarchy, synchronization, rewriteTodos, result, rename),
            );
      }
      const keepsReferences = PAGE_LINK_REWRITING_ACTIONS.has(action) || action === "set-page-key";
      const before = keepsReferences ? await hierarchy.load() : undefined;
      const result = await executeHierarchyCommand(
        hierarchy,
        action,
        body,
        deletedBy,
        synchronization,
      );
      if (before === undefined) return result;
      if (PAGE_LINK_REWRITING_ACTIONS.has(action)) {
        await rewritePageLinksAfterChange(hierarchy, synchronization, before, result);
        return result;
      }
      const rename = pageKeyRename(before, result, requiredString(body, "pageId"));
      return rename === undefined
        ? result
        : withTagRewriteFailures(
            result,
            await rewriteTagReferences(hierarchy, synchronization, rewriteTodos, result, rename),
          );
    };
    const deletion =
      body.confirmed === true && (action === "delete-section" || action === "delete-page")
        ? {
            sectionId: requiredString(body, "sectionId"),
            ...(action === "delete-page" ? { pageId: requiredString(body, "pageId") } : {}),
          }
        : undefined;
    const result =
      synchronization === undefined
        ? await execute()
        : await synchronization.runHierarchyMutation(execute, deletion);
    await onHierarchyMutation?.(action, result);
    sendJson(response, 200, result);
  } catch (error) {
    const status =
      error instanceof AuthenticationError
        ? error.status
        : error instanceof HierarchyError && error.code === "not-found"
          ? 404
          : 400;
    sendJson(response, status, { error: errorMessage(error) });
  }
}

/**
 * Adds what a tag reference rewrite could not reach to a command result: page titles and the
 * number of profiles whose To-Do tasks still use the previous ID.
 */
function withTagRewriteFailures<T extends NotebookHierarchy>(
  result: T,
  rewrite: TagReferenceRewriteResult,
): T {
  if (rewrite.failedPageIds.length === 0 && rewrite.failedProfiles.length === 0) return result;
  const failed = new Set(rewrite.failedPageIds);
  const pages = result.sections.flatMap((section) =>
    section.pages.filter((page) => failed.has(page.id)).map((page) => page.title),
  );
  return { ...result, tagRewriteFailures: { pages, profiles: rewrite.failedProfiles.length } };
}

/** Duplicates from loaded live rooms where available, without saving the source pages. */
function duplicateLiveContent(
  hierarchy: ProjectHierarchyService,
  synchronization: HostSynchronizationService | undefined,
  action: "duplicate-page" | "duplicate-section",
  body: JsonBody,
): Promise<CreatedHierarchy> {
  const sourceSectionId = requiredString(body, "sourceSectionId");
  const targetIndex = optionalInteger(body, "targetIndex");
  const sourcePageId = action === "duplicate-page" ? requiredString(body, "sourcePageId") : "";
  const targetSectionId =
    action === "duplicate-page" ? requiredString(body, "targetSectionId") : "";
  const receipts = optionalReceipts(body);
  const duplicate = (content: ReadonlyMap<string, StoredPageContent>) =>
    action === "duplicate-page"
      ? hierarchy.duplicatePage(sourceSectionId, sourcePageId, targetSectionId, targetIndex, {
          content,
        })
      : hierarchy.duplicateSection(sourceSectionId, targetIndex, { content });
  if (synchronization === undefined) return duplicate(new Map());
  return synchronization.runPageDuplication(
    async () =>
      action === "duplicate-page" ? [sourcePageId] : hierarchy.loadSectionPageIds(sourceSectionId),
    receipts,
    duplicate,
  );
}

/** The viewer's local date for template `{{date}}` values, since the host may be elsewhere. */
function requiredDate(body: JsonBody): string {
  const date = requiredString(body, "date");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("date must be YYYY-MM-DD");
  return date;
}

function optionalReceipts(body: JsonBody): ReadonlyMap<string, number> {
  const value = body.receipts;
  if (value === undefined) return new Map();
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("receipts must map page IDs to revisions");
  }
  const receipts = new Map<string, number>();
  for (const [pageId, revision] of Object.entries(value)) {
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
      throw new Error("receipts must map page IDs to revisions");
    }
    receipts.set(pageId, revision);
  }
  return receipts;
}

/** Reads a PDF upload: the body is the file and the query describes the page to make from it. */
async function readPdfPageRequest(
  request: IncomingMessage,
  hierarchy: ProjectHierarchyService,
): Promise<() => Promise<CreatedHierarchy>> {
  const query = new URL(request.url ?? "", "http://localhost").searchParams;
  const body: JsonBody = Object.fromEntries(query);
  const sectionId = requiredString(body, "sectionId");
  const colorMode = body.colorMode;
  if (!isPdfColorMode(colorMode)) throw new Error("Unknown PDF color mode");
  const number = (key: string) => Number(requiredString(body, key));
  const input = {
    pages: parsePdfPageRange(requiredString(body, "pages"), Number.MAX_SAFE_INTEGER),
    colorMode,
    contentWidth: number("contentWidth"),
    contentHeight: number("contentHeight"),
    marginPercent: number("marginPercent"),
  };
  const title = optionalString(body, "title") ?? "";
  const bytes = await readRequestBytes(request, MAX_PDF_BYTES, "PDF");
  return () => hierarchy.createPdfPage(sectionId, title, { ...input, bytes });
}

/** Reports whether a request may permanently delete recycle bin items. */
function hostPurgeAuthorized(
  authentication: AuthenticationService | undefined,
  request: IncomingMessage,
): boolean {
  try {
    requireProjectSettingsHostAuthorization(authentication, request);
    return true;
  } catch {
    return false;
  }
}

async function executeHierarchyCommand(
  hierarchy: ProjectHierarchyService,
  action: string,
  body: JsonBody,
  deletedBy: string | null,
  synchronization: HostSynchronizationService | undefined,
) {
  switch (action) {
    case "create-section":
      return hierarchy.createSection(
        optionalString(body, "title") ?? "Untitled Section",
        optionalInteger(body, "targetIndex"),
      );
    case "rename-section":
      return hierarchy.renameSection(
        requiredString(body, "sectionId"),
        requiredString(body, "title"),
      );
    case "update-section-color":
      return hierarchy.updateSectionColor(
        requiredString(body, "sectionId"),
        optionalSectionColor(body),
      );
    case "set-icon": {
      const sectionId = requiredString(body, "sectionId");
      const pageId = optionalString(body, "pageId");
      const icon = optionalIcon(body);
      return pageId === undefined
        ? hierarchy.updateSectionIcon(sectionId, icon)
        : hierarchy.updatePageIcon(sectionId, pageId, icon);
    }
    case "set-pdf-color-mode": {
      if (!isPdfColorMode(body.colorMode)) throw new Error("Unknown PDF color mode");
      return hierarchy.updatePdfColorMode(
        requiredString(body, "sectionId"),
        requiredString(body, "pageId"),
        body.colorMode,
      );
    }
    case "duplicate-pdf-sheet":
      return hierarchy.duplicatePdfSheet(
        requiredString(body, "sectionId"),
        requiredString(body, "pageId"),
        requiredString(body, "slotId"),
        requiredString(body, "newSlotId"),
      );
    case "set-page-key": {
      const sectionId = requiredString(body, "sectionId");
      const pageId = requiredString(body, "pageId");
      const pageKey = optionalString(body, "pageKey");
      if (pageKey !== undefined && !isPageKey(pageKey)) {
        throw new Error(
          "Page ID must use lowercase letters, digits and single hyphens, at most 64 characters",
        );
      }
      return hierarchy.updatePageKey(
        sectionId,
        pageId,
        pageKey,
        synchronization === undefined
          ? {}
          : { hasSourceTags: () => synchronization.pageHasSourceTags(sectionId, pageId) },
      );
    }
    case "set-archived": {
      const sectionId = requiredString(body, "sectionId");
      const pageId = optionalString(body, "pageId");
      const archived = requiredBoolean(body, "archived");
      return pageId === undefined
        ? hierarchy.updateSectionArchived(sectionId, archived)
        : hierarchy.updatePageArchived(sectionId, pageId, archived);
    }
    case "rename-project":
      return hierarchy.renameProject(requiredString(body, "title"));
    case "reorder-sections":
      return hierarchy.reorderSections(requiredStringArray(body, "sectionIds"));
    case "delete-section":
      return hierarchy.deleteSection(
        requiredString(body, "sectionId"),
        body.confirmed === true,
        deletedBy,
      );
    case "create-page": {
      const templateId = optionalString(body, "templateId");
      const presetId = optionalString(body, "canvasPreset");
      const canvasFlow = optionalString(body, "canvasFlow");
      const preset = CANVAS_PAGE_PRESETS.find(({ id }) => id === presetId);
      if (presetId !== undefined && (preset === undefined || templateId !== undefined)) {
        throw new Error("Choose a valid size for a blank bounded page");
      }
      if (
        canvasFlow !== undefined &&
        (preset === undefined || (canvasFlow !== "scroll" && canvasFlow !== "pages"))
      )
        throw new Error("Choose a valid flow mode for a bounded page");
      return hierarchy.createPage(
        requiredString(body, "sectionId"),
        optionalString(body, "title") ?? (templateId === undefined ? "Untitled Page" : ""),
        optionalInteger(body, "targetIndex"),
        templateId === undefined ? undefined : { templateId, date: requiredDate(body) },
        preset === undefined ? undefined : { width: preset.width, height: preset.height },
        canvasFlow,
      );
    }
    case "rename-page":
      return hierarchy.renamePage(
        requiredString(body, "sectionId"),
        requiredString(body, "pageId"),
        requiredString(body, "title"),
      );
    case "reorder-pages":
      return hierarchy.reorderPages(
        requiredString(body, "sectionId"),
        requiredStringArray(body, "pageIds"),
      );
    case "move-page":
      return hierarchy.movePage(
        requiredString(body, "sourceSectionId"),
        requiredString(body, "targetSectionId"),
        requiredString(body, "pageId"),
        optionalInteger(body, "targetIndex"),
      );
    case "delete-page":
      return hierarchy.deletePage(
        requiredString(body, "sectionId"),
        requiredString(body, "pageId"),
        body.confirmed === true,
        deletedBy,
      );
    case "restore-trash-item":
      return hierarchy.restoreTrashItem(requiredString(body, "itemId"));
    case "purge-trash-item":
      return hierarchy.purgeTrashItem(requiredString(body, "itemId"));
    case "empty-trash":
      return hierarchy.emptyTrash();
    case "update-ink-colors":
      return hierarchy.updateSynchronizedInkColors(requiredInkColors(body));
    case "update-markdown-box-appearance":
      return hierarchy.updateMarkdownBoxAppearance(requiredMarkdownBoxAppearance(body));
    case "update-markdown-color-styles":
      return hierarchy.updateMarkdownColorStyles(requiredMarkdownColorStyles(body));
    case "save-canvas-stamp": {
      if (!isCanvasStamp(body.stamp)) throw new Error("Invalid canvas stamp");
      return hierarchy.saveCanvasStamp(body.stamp);
    }
    case "delete-canvas-stamp": {
      const id = requiredString(body, "stampId");
      assertId(id);
      return hierarchy.deleteCanvasStamp(id);
    }
    case "save-card-template":
      return hierarchy.saveCardTemplate(requiredCardTemplate(body));
    case "delete-card-template": {
      const templateId = requiredString(body, "templateId");
      assertId(templateId);
      return hierarchy.deleteCardTemplate(templateId);
    }
    case "save-markdown-template":
      return hierarchy.saveMarkdownTemplate(requiredMarkdownTemplate(body));
    case "delete-markdown-template": {
      const templateId = requiredString(body, "templateId");
      assertId(templateId);
      return hierarchy.deleteMarkdownTemplate(templateId);
    }
    case "update-laser-pointer-settings":
      return hierarchy.updateLaserPointerSettings(requiredLaserPointerSettings(body));
    case "update-lan-sharing-default":
      return hierarchy.updateLanSharingDefault(requiredBoolean(body, "enabled"));
    case "update-lan-hosting":
      return hierarchy.updateLanHostingEnabled(requiredBoolean(body, "enabled"));
    case "update-autosave-frequency":
      return hierarchy.updateAutosaveIntervalSeconds(requiredAutosaveIntervalSeconds(body));
    case "update-efficiency-mode":
      return hierarchy.updateEfficiencyMode(requiredBoolean(body, "enabled"));
    default:
      throw new Error(`Unknown hierarchy action: ${action}`);
  }
}

function requiredInkColors(body: JsonBody): SynchronizedInkColors {
  const colors = { pen: body.pen, highlighter: body.highlighter };
  if (!isSynchronizedInkColors(colors)) {
    throw new Error("pen and highlighter must be six-digit hexadecimal colors");
  }
  return colors;
}

function optionalSectionColor(body: JsonBody): string | undefined {
  const color = body.color;
  if (color === undefined) return undefined;
  if (!isSectionColor(color)) {
    throw new Error("color must be a six-digit hexadecimal color");
  }
  return color;
}

function optionalIcon(body: JsonBody): string | undefined {
  const icon = body.icon;
  if (icon === undefined) return undefined;
  if (!isNotebookIconValue(icon)) {
    throw new Error("icon must be a single emoji or a built-in icon name");
  }
  return icon;
}

function requiredProjectSettingsExport(body: JsonBody): ProjectSettingsExport {
  if (!isProjectSettingsExport(body.export)) {
    throw new Error("export is not a valid SquillPad project-settings file");
  }
  return body.export;
}

function requiredMarkdownBoxAppearance(body: JsonBody): MarkdownBoxAppearance {
  const appearance = {
    opacity: body.opacity,
    fontSize: body.fontSize,
  };
  if (!isMarkdownBoxAppearance(appearance)) {
    throw new Error(
      `opacity must be between zero and one and fontSize must be between ${MARKDOWN_FONT_SIZE_MIN} and ${MARKDOWN_FONT_SIZE_MAX}`,
    );
  }
  return appearance;
}

function requiredMarkdownColorStyles(body: JsonBody): MarkdownColorStyleLibrary {
  if (!isMarkdownColorStyleLibrary(body.library)) {
    throw new Error("library has an invalid Markdown color-style shape");
  }
  return body.library;
}

function requiredCardTemplate(body: JsonBody): CardTemplate {
  if (!isCardTemplate(body.template)) {
    throw new Error("template is not a valid card template");
  }
  return body.template;
}

function requiredMarkdownTemplate(body: JsonBody): MarkdownTemplate {
  if (!isMarkdownTemplate(body.template)) {
    throw new Error("template is not a valid Markdown template");
  }
  return body.template;
}

function requiredLaserPointerSettings(body: JsonBody): LaserPointerSettings {
  const settings = { decaySeconds: body.decaySeconds };
  if (!isLaserPointerSettings(settings)) {
    throw new Error("decaySeconds must be between 0.5 and 5 seconds");
  }
  return settings;
}

function requiredAutosaveIntervalSeconds(body: JsonBody): AutosaveIntervalSeconds {
  const value = body.intervalSeconds;
  if (!isAutosaveIntervalSeconds(value)) {
    throw new Error("intervalSeconds must be one of the supported project intervals");
  }
  return value;
}
