import { randomUUID } from "node:crypto";
import { lstat, readdir, rm } from "node:fs/promises";
import { join, sep } from "node:path";

import {
  CANONICAL_SCHEMA_VERSION,
  EMPTY_TRASH_MANIFEST,
  NOTEBOOK_ICON_METADATA_KEY,
  TRASH_MANIFEST_PATH,
  MARKDOWN_FONT_SIZE_MAX,
  MARKDOWN_FONT_SIZE_MIN,
  isAutosaveIntervalSeconds,
  isLaserPointerSettings,
  isMarkdownBoxAppearance,
  isMarkdownColorStyleLibrary,
  isNotebookIconValue,
  isPageKey,
  isSectionColor,
  isSynchronizedInkColors,
  readPageKey,
  mergePortableProjectSettings,
  MAX_PDF_SHEETS,
  pdfPageLayout,
  serializeCanonicalJson,
  starterTemplate,
  substituteTemplateMarkdown,
  type CanonicalMetadata,
  type CanvasRecord,
  type AutosaveIntervalSeconds,
  type LaserPointerSettings,
  type MarkdownBoxAppearance,
  type MarkdownColorStyleLibrary,
  type NotebookHierarchy,
  type NotebookManifest,
  type PageManifest,
  type PdfColorMode,
  type PdfPageLayoutInput,
  type PortableProjectSettings,
  type SectionManifest,
  type SynchronizedInkColors,
  type TrashItem,
  type TrashManifest,
  withMarkdownBoxAppearance,
  withMarkdownColorStyles,
  withCanvasStamp,
  withoutCanvasStamp,
  type CanvasStamp,
  withCardTemplate,
  withoutCardTemplate,
  withMarkdownTemplate,
  withoutMarkdownTemplate,
  type CardTemplate,
  type MarkdownTemplate,
  withArchived,
  withAutosaveIntervalSeconds,
  withEfficiencyMode,
  withLanHostingEnabled,
  withLanSharingDefault,
  withLaserPointerSettings,
  withNotebookIcon,
  withPageKey,
  withSectionColor,
  withSynchronizedInkColors,
} from "@squillpad/core-model";

import { HierarchyError } from "./hierarchy-error.js";
import type { CanonicalPageSaveOptions, StoredPage, StoredPageContent } from "./page-content.js";
import type { ProjectSession } from "./project-lifecycle.js";
import { ProjectDiagramModuleService } from "./diagram-modules.js";
import { ProjectTemplateService } from "./templates.js";

export { HierarchyError };

/** Optional inputs for a page or section duplication. */
export interface DuplicationOptions {
  /**
   * Content captured from live pages, by source page ID, to copy in place of canonical files.
   * Pages without an entry are copied from canonical storage.
   */
  readonly content?: ReadonlyMap<string, StoredPageContent>;
}

/** Optional inputs for assigning or clearing a page ID. */
export interface PageKeyOptions {
  /**
   * Reports whether the page currently holds source tags, including unsaved live content.
   * Defaults to reading the page's canonical canvas.
   */
  readonly hasSourceTags?: () => Promise<boolean>;
}

/** An uploaded PDF and how to lay it out as a new page. */
export interface PdfPageInput extends PdfPageLayoutInput {
  readonly bytes: Uint8Array;
  /** One-based PDF page numbers, one sheet each. */
  readonly pages: readonly number[];
  readonly colorMode: PdfColorMode;
}

/** A hierarchy returned by a create or duplicate command, with the ID of the item it added. */
export type CreatedHierarchy = NotebookHierarchy & { readonly createdId: string };

/** Canonical project/section/page commands for one locked project session. */
export class ProjectHierarchyService {
  readonly #session: ProjectSession;
  #pendingMutation: Promise<void> = Promise.resolve();
  #cachedHierarchy: Promise<NotebookHierarchy> | undefined;

  /** Shared templates, whose changes join this service's serialized mutations. */
  readonly templates: ProjectTemplateService;
  readonly diagramModules: ProjectDiagramModuleService;

  constructor(session: ProjectSession) {
    this.#session = session;
    this.diagramModules = new ProjectDiagramModuleService(session, (operation) =>
      this.#mutateContent(operation),
    );
    this.templates = new ProjectTemplateService(session, (operation) =>
      this.#mutateContent(operation),
    );
  }

  /**
   * Resolves after hierarchy and direct page-content mutations already in flight have settled and
   * any page operation left half-applied by a failed replacement has been completed.
   */
  async settled(): Promise<void> {
    await this.#pendingMutation;
    await this.#session.resolveInterruptedOperations();
  }

  /** Cached validated manifests for host reads; the canonical watcher invalidates external changes. */
  async loadCached(): Promise<NotebookHierarchy> {
    await this.settled();
    return this.#readCachedHierarchy();
  }

  #readCachedHierarchy(): Promise<NotebookHierarchy> {
    if (this.#cachedHierarchy === undefined) {
      const loading = this.load();
      this.#cachedHierarchy = loading;
      void loading.catch(() => {
        if (this.#cachedHierarchy === loading) this.invalidateCachedHierarchy();
      });
    }
    return this.#cachedHierarchy;
  }

  invalidateCachedHierarchy(): void {
    this.#cachedHierarchy = undefined;
  }

  async load(): Promise<NotebookHierarchy> {
    const notebook = await this.#session.loadNotebook();
    const sections = await Promise.all(
      notebook.sectionIds.map(async (sectionId) => {
        const manifest = await this.#session.loadSection(sectionId);
        const pages = await Promise.all(
          manifest.pageIds.map(async (pageId) => {
            return this.#session.loadPageManifest(sectionId, pageId);
          }),
        );
        return { manifest, pages };
      }),
    );
    return { notebook, sections };
  }

  async loadSectionPageIds(sectionId: string): Promise<readonly string[]> {
    await this.#assertSectionReferenced(sectionId);
    return (await this.#session.loadSection(sectionId)).pageIds;
  }

  /** Updates project-wide ink colors while preserving all other notebook settings. */
  updateSynchronizedInkColors(colors: SynchronizedInkColors): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      if (!isSynchronizedInkColors(colors)) {
        throw new Error("Synchronized ink colors must be six-digit hexadecimal colors");
      }
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withSynchronizedInkColors(notebook.settings.metadata, colors),
        },
      });
    });
  }

  /** Updates the project-wide Markdown box appearance. */
  updateMarkdownBoxAppearance(appearance: MarkdownBoxAppearance): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      if (!isMarkdownBoxAppearance(appearance)) {
        throw new Error(
          `Markdown box opacity must be between zero and one and font size must be between ${MARKDOWN_FONT_SIZE_MIN} and ${MARKDOWN_FONT_SIZE_MAX}`,
        );
      }
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withMarkdownBoxAppearance(notebook.settings.metadata, appearance),
        },
      });
    });
  }

  /** Updates the synchronized project-wide Markdown color-style library. */
  updateMarkdownColorStyles(library: MarkdownColorStyleLibrary): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      if (!isMarkdownColorStyleLibrary(library)) {
        throw new Error("Markdown color styles are invalid");
      }
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withMarkdownColorStyles(notebook.settings.metadata, library),
        },
      });
    });
  }

  /** Adds a project card template or replaces the one with its ID. */
  saveCardTemplate(template: CardTemplate): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withCardTemplate(notebook.settings.metadata, template),
        },
      });
    });
  }

  /** Deletes a project card template; cards made from it keep their values. */
  deleteCardTemplate(templateId: string): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withoutCardTemplate(notebook.settings.metadata, templateId),
        },
      });
    });
  }

  /** Adds a project Markdown template or replaces the one with its ID. */
  saveMarkdownTemplate(template: MarkdownTemplate): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withMarkdownTemplate(notebook.settings.metadata, template),
        },
      });
    });
  }

  /** Deletes a project Markdown template; text already inserted from it is unaffected. */
  deleteMarkdownTemplate(templateId: string): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withoutMarkdownTemplate(notebook.settings.metadata, templateId),
        },
      });
    });
  }

  saveCanvasStamp(stamp: CanvasStamp): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withCanvasStamp(notebook.settings.metadata, stamp),
        },
      });
    });
  }

  deleteCanvasStamp(id: string): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withoutCanvasStamp(notebook.settings.metadata, id),
        },
      });
    });
  }

  /** Updates the project-wide laser pointer decay duration. */
  updateLaserPointerSettings(settings: LaserPointerSettings): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      if (!isLaserPointerSettings(settings)) {
        throw new Error("Laser pointer decay must be between 0.5 and 5 seconds");
      }
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withLaserPointerSettings(notebook.settings.metadata, settings),
        },
      });
    });
  }

  /** Updates the project default for LAN sharing on the next host launch. */
  updateLanSharingDefault(enabled: boolean): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      if (typeof enabled !== "boolean") throw new Error("LAN sharing default must be a boolean");
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withLanSharingDefault(notebook.settings.metadata, enabled),
        },
      });
    });
  }

  /** Updates whether the next host launch accepts LAN connections. */
  updateLanHostingEnabled(enabled: boolean): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withLanHostingEnabled(notebook.settings.metadata, enabled),
        },
      });
    });
  }

  /** Updates whether every browser and the host use Efficiency mode for this project. */
  updateEfficiencyMode(enabled: boolean): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withEfficiencyMode(notebook.settings.metadata, enabled),
        },
      });
    });
  }

  /** Updates the disabled-sharing autosave interval for this project. */
  updateAutosaveIntervalSeconds(seconds: AutosaveIntervalSeconds): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      if (!isAutosaveIntervalSeconds(seconds)) {
        throw new Error("Autosave interval must be one of the supported project intervals");
      }
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withAutosaveIntervalSeconds(notebook.settings.metadata, seconds),
        },
      });
    });
  }

  /** Atomically imports the explicitly portable project-wide settings. */
  importProjectSettings(settings: PortableProjectSettings): Promise<NotebookHierarchy> {
    return this.#mutateContent(async () => {
      const current = await this.load();
      const notebook = {
        ...current.notebook,
        settings: mergePortableProjectSettings(current.notebook.settings, settings),
      };
      await this.#invalidating(() => this.#session.saveNotebook(notebook));
      return { ...current, notebook };
    });
  }

  /** Loads one referenced page including its canvas records and Markdown sources. */
  async loadPage(sectionId: string, pageId: string): Promise<StoredPage> {
    await this.#loadReferencedPage(sectionId, pageId);
    return this.#session.loadPage(sectionId, pageId);
  }

  async loadImageAsset(sectionId: string, pageId: string, asset: string): Promise<Uint8Array> {
    await this.#loadReferencedPage(sectionId, pageId);
    return this.#session.loadImageAsset(sectionId, pageId, asset);
  }

  async loadPdfAsset(sectionId: string, pageId: string, asset: string): Promise<Uint8Array> {
    await this.#loadReferencedPage(sectionId, pageId);
    return this.#session.loadPdfAsset(sectionId, pageId, asset);
  }

  async saveImageAsset(sectionId: string, pageId: string, bytes: Uint8Array): Promise<string> {
    await this.#loadReferencedPage(sectionId, pageId);
    return this.#session.saveImageAsset(sectionId, pageId, bytes);
  }

  /** Replaces editable page content while preserving its server-owned manifest. */
  savePageContent(
    sectionId: string,
    pageId: string,
    canvas: readonly CanvasRecord[],
    markdown: Readonly<Record<string, string>>,
    layers?: StoredPage["layers"],
    pageSlots?: StoredPage["pageSlots"],
  ): Promise<StoredPage> {
    return this.#mutateContent(async () => {
      const { page } = await this.#loadReferencedPage(sectionId, pageId);
      const slots =
        pageSlots !== undefined
          ? pageSlots
          : page.canvasFlow === "pages"
            ? (await this.#session.loadPage(sectionId, pageId)).pageSlots
            : undefined;
      await this.#session.savePageContent(sectionId, pageId, {
        canvas,
        markdown,
        ...(layers === undefined ? {} : { layers }),
        ...(slots === undefined ? {} : { pageSlots: slots }),
      });
      return this.#session.loadPage(sectionId, pageId);
    });
  }

  /** Persists live content for a room that already has the submitted snapshot. */
  saveLivePageContent(
    sectionId: string,
    pageId: string,
    content: StoredPageContent,
    options: CanonicalPageSaveOptions,
  ) {
    return this.#mutateContent(async () => {
      const { page } = await this.#loadReferencedPage(sectionId, pageId);
      return this.#session.saveLivePageContent(sectionId, page, content, options);
    });
  }

  createSection(title: string, targetIndex?: number): Promise<CreatedHierarchy> {
    return this.#mutateCreating(async () => {
      const notebook = await this.#session.loadNotebook();
      const insertionIndex = validInsertionIndex(targetIndex, notebook.sectionIds.length);
      const section: SectionManifest = {
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        id: randomUUID(),
        title: normalizedTitle(title, "Untitled Section"),
        pageIds: [],
        metadata: {},
      };
      await this.#session.saveSection(section);
      const sectionIds = [...notebook.sectionIds];
      sectionIds.splice(insertionIndex, 0, section.id);
      await this.#session.saveNotebook({
        ...notebook,
        sectionIds,
      });
      return section.id;
    });
  }

  duplicateSection(
    sectionId: string,
    targetIndex?: number,
    options: DuplicationOptions = {},
  ): Promise<CreatedHierarchy> {
    return this.#mutateCreating(async () => {
      const notebook = await this.#session.loadNotebook();
      assertIncludes(notebook.sectionIds, sectionId, "section");
      const insertionIndex = validInsertionIndex(targetIndex, notebook.sectionIds.length);
      const source = await this.#session.loadSection(sectionId);
      const sourcePages = await Promise.all(
        source.pageIds.map((pageId) => this.#loadDuplicationSource(sectionId, pageId, options)),
      );
      const duplicatedSection: SectionManifest = {
        ...source,
        id: randomUUID(),
        title: copiedTitle(source.title),
        pageIds: sourcePages.map(() => randomUUID()),
      };

      // Nothing references the new section until the notebook manifest is replaced last.
      await this.#withPartialCleanup(sectionDirectory(duplicatedSection.id), async () => {
        for (const [index, sourcePage] of sourcePages.entries()) {
          await this.#writeDuplicatePage(
            sectionId,
            sourcePage,
            duplicatedSection.id,
            duplicatedSection.pageIds[index] as string,
          );
        }
        await this.#session.saveSection(duplicatedSection);
        const sectionIds = [...notebook.sectionIds];
        sectionIds.splice(insertionIndex, 0, duplicatedSection.id);
        await this.#session.saveNotebook({ ...notebook, sectionIds });
      });
      return duplicatedSection.id;
    });
  }

  renameSection(sectionId: string, title: string): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      await this.#assertSectionReferenced(sectionId);
      const section = await this.#session.loadSection(sectionId);
      await this.#session.saveSection({ ...section, title: normalizedTitle(title, section.title) });
    });
  }

  updateSectionColor(sectionId: string, color: string | undefined): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      await this.#assertSectionReferenced(sectionId);
      if (color !== undefined && !isSectionColor(color)) {
        throw new Error("Section color must be a six-digit hexadecimal color");
      }
      const section = await this.#session.loadSection(sectionId);
      await this.#session.saveSection({
        ...section,
        metadata: withSectionColor(section.metadata, color),
      });
    });
  }

  /** Assigns a section icon (an emoji or built-in icon name), or clears it when undefined. */
  updateSectionIcon(sectionId: string, icon: string | undefined): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      assertIcon(icon);
      await this.#assertSectionReferenced(sectionId);
      const section = await this.#session.loadSection(sectionId);
      await this.#session.saveSection({
        ...section,
        metadata: withNotebookIcon(section.metadata, icon),
      });
    });
  }

  /** Archives or unarchives a section; its pages keep their own archived flags. */
  updateSectionArchived(sectionId: string, archived: boolean): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      await this.#assertSectionReferenced(sectionId);
      const section = await this.#session.loadSection(sectionId);
      await this.#session.saveSection({
        ...section,
        metadata: withArchived(section.metadata, archived),
      });
    });
  }

  renameProject(title: string): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const notebook = await this.#session.loadNotebook();
      await this.#session.saveNotebook({
        ...notebook,
        title: normalizedTitle(title, notebook.title),
      });
    });
  }

  reorderSections(sectionIds: readonly string[]): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const notebook = await this.#session.loadNotebook();
      assertPermutation(notebook.sectionIds, sectionIds, "section");
      await this.#session.saveNotebook({ ...notebook, sectionIds: [...sectionIds] });
    });
  }

  /** Moves a section with all its pages into the recycle bin. */
  deleteSection(
    sectionId: string,
    confirmed: boolean,
    deletedBy: string | null = null,
  ): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      requireConfirmation(confirmed, "section");
      const notebook = await this.#session.loadNotebook();
      assertIncludes(notebook.sectionIds, sectionId, "section");
      const section = await this.#session.loadSection(sectionId);
      const trash = await this.#loadTrashForDeletion(sectionId);
      const item: TrashItem = {
        kind: "section",
        id: sectionId,
        title: section.title,
        ...trashIcon(section.metadata),
        sectionId,
        sectionTitle: section.title,
        index: notebook.sectionIds.indexOf(sectionId),
        pageCount: section.pageIds.length,
        deletedAt: new Date().toISOString(),
        deletedBy,
      };
      await this.#session.moveTrashDirectory(
        "trash-move",
        { from: sectionPath(sectionId), to: trashedSectionPath(sectionId) },
        [
          notebookChange({
            ...notebook,
            sectionIds: notebook.sectionIds.filter((id) => id !== sectionId),
          }),
          trashChange({ ...trash, items: [...trash.items, item] }),
        ],
      );
    });
  }

  /**
   * Creates a page, empty or filled from a template at its original coordinates. Template Markdown
   * has `{{date}}` and `{{title}}` replaced, and its images are copied into the new page.
   */
  createPage(
    sectionId: string,
    title: string,
    targetIndex?: number,
    template?: { readonly templateId: string; readonly date: string },
    canvasSize?: PageManifest["canvasSize"],
    canvasFlow?: PageManifest["canvasFlow"],
  ): Promise<CreatedHierarchy> {
    return this.#mutateCreating(async () => {
      await this.#assertSectionReferenced(sectionId);
      const section = await this.#session.loadSection(sectionId);
      const insertionIndex = validInsertionIndex(targetIndex, section.pageIds.length);
      const source =
        template === undefined
          ? undefined
          : (starterTemplate(template.templateId) ??
            (await this.#session.loadTemplate(template.templateId).catch((error: unknown) => {
              throw isMissingPath(error)
                ? new HierarchyError("not-found", "The template no longer exists")
                : error;
            })));
      const manifest: PageManifest = {
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        id: randomUUID(),
        title: normalizedTitle(title, source?.manifest.name ?? "Untitled Page"),
        metadata: {},
        ...(canvasSize === undefined ? {} : { canvasSize }),
        ...(canvasFlow === undefined ? {} : { canvasFlow }),
      };
      const page: StoredPage =
        source === undefined || template === undefined
          ? {
              manifest,
              canvas: [],
              markdown: {},
              ...(canvasFlow === "pages" ? { pageSlots: [randomUUID()] } : {}),
            }
          : {
              manifest,
              ...(source.layers === undefined ? {} : { layers: source.layers }),
              canvas: source.canvas,
              markdown: substituteTemplateMarkdown(source.markdown, {
                date: template.date,
                title: manifest.title,
              }),
            };
      await this.#withPartialCleanup(pageDirectory(sectionId, manifest.id), async () => {
        if (source !== undefined) {
          const assets = new Set<string>();
          for (const record of source.canvas) if (record.kind === "image") assets.add(record.asset);
          for (const asset of assets) {
            const bytes = await this.#session.loadTemplateAsset(source.manifest.id, asset);
            await this.#session.saveImageAsset(sectionId, manifest.id, bytes);
          }
        }
        await this.#session.savePage(sectionId, page);
        const pageIds = [...section.pageIds];
        pageIds.splice(insertionIndex, 0, manifest.id);
        await this.#session.saveSection({ ...section, pageIds });
      });
      return manifest.id;
    });
  }

  /** Creates a page whose sheets show the given PDF pages behind an empty canvas. */
  createPdfPage(
    sectionId: string,
    title: string,
    input: PdfPageInput,
    targetIndex?: number,
  ): Promise<CreatedHierarchy> {
    return this.#mutateCreating(async () => {
      await this.#assertSectionReferenced(sectionId);
      const section = await this.#session.loadSection(sectionId);
      const insertionIndex = validInsertionIndex(targetIndex, section.pageIds.length);
      const { canvasSize, marginLeft, contentWidth } = pdfPageLayout(input);
      const pageId = randomUUID();
      const sheets = input.pages.map((page) => [randomUUID(), page] as const);
      await this.#withPartialCleanup(pageDirectory(sectionId, pageId), async () => {
        const asset = await this.#session.savePdfAsset(sectionId, pageId, input.bytes);
        await this.#session.savePage(sectionId, {
          manifest: {
            schemaVersion: CANONICAL_SCHEMA_VERSION,
            id: pageId,
            title: normalizedTitle(title, "Untitled PDF"),
            metadata: {},
            canvasSize,
            canvasFlow: "pages",
            pdf: {
              asset,
              colorMode: input.colorMode,
              marginLeft,
              contentWidth,
              sheets: Object.fromEntries(sheets),
            },
          },
          canvas: [],
          markdown: {},
          pageSlots: sheets.map(([slotId]) => slotId),
        });
        const pageIds = [...section.pageIds];
        pageIds.splice(insertionIndex, 0, pageId);
        await this.#session.saveSection({ ...section, pageIds });
      });
      return pageId;
    });
  }

  /** Changes how a PDF page's colors are shown to everyone. */
  updatePdfColorMode(
    sectionId: string,
    pageId: string,
    colorMode: PdfColorMode,
  ): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const { page } = await this.#loadReferencedPage(sectionId, pageId);
      if (page.pdf === undefined) throw new HierarchyError("conflict", "This page has no PDF");
      await this.#session.savePageManifest(sectionId, { ...page, pdf: { ...page.pdf, colorMode } });
    });
  }

  /**
   * Lets a new page slot show the same PDF page as an existing one. The slot itself is added to the
   * canvas separately, so an entry stays usable when that edit is undone and redone.
   */
  duplicatePdfSheet(
    sectionId: string,
    pageId: string,
    slotId: string,
    newSlotId: string,
  ): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const { page } = await this.#loadReferencedPage(sectionId, pageId);
      const sheets = page.pdf?.sheets ?? {};
      if (page.pdf === undefined || !Object.hasOwn(sheets, slotId)) {
        throw new HierarchyError("conflict", "This sheet has no PDF page");
      }
      if (Object.hasOwn(sheets, newSlotId)) {
        // A retried request finds its own entry.
        if (sheets[newSlotId] === sheets[slotId]) return;
        throw new HierarchyError("conflict", "The new sheet already shows another PDF page");
      }
      if (Object.keys(sheets).length >= MAX_PDF_SHEETS) {
        throw new HierarchyError(
          "conflict",
          `A page can have at most ${MAX_PDF_SHEETS} PDF sheets, including deleted ones`,
        );
      }
      await this.#session.savePageManifest(sectionId, {
        ...page,
        pdf: { ...page.pdf, sheets: { ...sheets, [newSlotId]: sheets[slotId]! } },
      });
    });
  }

  duplicatePage(
    sourceSectionId: string,
    sourcePageId: string,
    targetSectionId: string,
    targetIndex?: number,
    options: DuplicationOptions = {},
  ): Promise<CreatedHierarchy> {
    return this.#mutateCreating(async () => {
      await this.#loadReferencedPage(sourceSectionId, sourcePageId);
      await this.#assertSectionReferenced(targetSectionId);
      const targetSection = await this.#session.loadSection(targetSectionId);
      const insertionIndex = validInsertionIndex(targetIndex, targetSection.pageIds.length);
      const sourcePage = await this.#loadDuplicationSource(sourceSectionId, sourcePageId, options);
      const duplicatedPageId = randomUUID();

      // Nothing references the new page until the target section manifest is replaced last.
      await this.#withPartialCleanup(pageDirectory(targetSectionId, duplicatedPageId), async () => {
        await this.#writeDuplicatePage(
          sourceSectionId,
          sourcePage,
          targetSectionId,
          duplicatedPageId,
        );
        const pageIds = [...targetSection.pageIds];
        pageIds.splice(insertionIndex, 0, duplicatedPageId);
        await this.#session.saveSection({ ...targetSection, pageIds });
      });
      return duplicatedPageId;
    });
  }

  renamePage(sectionId: string, pageId: string, title: string): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const { page } = await this.#loadReferencedPage(sectionId, pageId);
      await this.#session.savePageManifest(sectionId, {
        ...page,
        title: normalizedTitle(title, page.title),
      });
    });
  }

  /** Assigns a page icon (an emoji or built-in icon name), or clears it when undefined. */
  updatePageIcon(
    sectionId: string,
    pageId: string,
    icon: string | undefined,
  ): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      assertIcon(icon);
      const { page } = await this.#loadReferencedPage(sectionId, pageId);
      await this.#session.savePageManifest(sectionId, {
        ...page,
        metadata: withNotebookIcon(page.metadata, icon),
      });
    });
  }

  /**
   * Assigns a page ID unique among the notebook's pages, or clears it when undefined. Clearing is
   * refused while the page holds source tags, since they would become unreachable.
   */
  updatePageKey(
    sectionId: string,
    pageId: string,
    pageKey: string | undefined,
    options: PageKeyOptions = {},
  ): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      if (pageKey !== undefined && !isPageKey(pageKey)) {
        throw new Error(
          "Page ID must use lowercase letters, digits and single hyphens, at most 64 characters",
        );
      }
      const { page } = await this.#loadReferencedPage(sectionId, pageId);
      if (readPageKey(page.metadata) === pageKey) return;
      if (pageKey === undefined) {
        const hasSourceTags =
          options.hasSourceTags ??
          (async () =>
            (await this.#session.loadPage(sectionId, pageId)).canvas.some(
              (record) => record.kind === "source-tag",
            ));
        if (await hasSourceTags()) {
          throw new HierarchyError(
            "conflict",
            "Remove this page's source tags before clearing its page ID",
          );
        }
      } else if ((await this.#pageKeyOwners(pageId)).has(pageKey)) {
        throw new HierarchyError("conflict", `Another page already uses the page ID ${pageKey}`);
      }
      await this.#session.savePageManifest(sectionId, {
        ...page,
        metadata: withPageKey(page.metadata, pageKey),
      });
    });
  }

  updatePageArchived(
    sectionId: string,
    pageId: string,
    archived: boolean,
  ): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const { page } = await this.#loadReferencedPage(sectionId, pageId);
      await this.#session.savePageManifest(sectionId, {
        ...page,
        metadata: withArchived(page.metadata, archived),
      });
    });
  }

  reorderPages(sectionId: string, pageIds: readonly string[]): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      await this.#assertSectionReferenced(sectionId);
      const section = await this.#session.loadSection(sectionId);
      assertPermutation(section.pageIds, pageIds, "page");
      await this.#session.saveSection({ ...section, pageIds: [...pageIds] });
    });
  }

  movePage(
    sourceSectionId: string,
    targetSectionId: string,
    pageId: string,
    targetIndex?: number,
  ): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      if (sourceSectionId === targetSectionId) {
        throw new HierarchyError("conflict", "Source and target sections must be different");
      }
      const notebook = await this.#session.loadNotebook();
      assertIncludes(notebook.sectionIds, sourceSectionId, "source section");
      assertIncludes(notebook.sectionIds, targetSectionId, "target section");
      const source = await this.#session.loadSection(sourceSectionId);
      const target = await this.#session.loadSection(targetSectionId);
      assertIncludes(source.pageIds, pageId, "page");
      if (target.pageIds.includes(pageId)) {
        throw new HierarchyError("conflict", `Page ${pageId} already exists in the target section`);
      }
      const insertionIndex = targetIndex ?? target.pageIds.length;
      if (
        !Number.isSafeInteger(insertionIndex) ||
        insertionIndex < 0 ||
        insertionIndex > target.pageIds.length
      ) {
        throw new HierarchyError("invalid-order", "Target page index is out of range");
      }

      await assertCanonicalPageMove(
        this.#session.projectRoot,
        sourceSectionId,
        targetSectionId,
        pageId,
      );
      const targetPageIds = [...target.pageIds];
      targetPageIds.splice(insertionIndex, 0, pageId);
      await this.#session.movePage(
        { ...source, pageIds: source.pageIds.filter((id) => id !== pageId) },
        { ...target, pageIds: targetPageIds },
        pageId,
      );
    });
  }

  /** Moves a page into the recycle bin, remembering its section and position. */
  deletePage(
    sectionId: string,
    pageId: string,
    confirmed: boolean,
    deletedBy: string | null = null,
  ): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      requireConfirmation(confirmed, "page");
      const { section, page } = await this.#loadReferencedPage(sectionId, pageId);
      const trash = await this.#loadTrashForDeletion(pageId);
      const item: TrashItem = {
        kind: "page",
        id: pageId,
        title: page.title,
        ...trashIcon(page.metadata),
        sectionId,
        sectionTitle: section.title,
        index: section.pageIds.indexOf(pageId),
        deletedAt: new Date().toISOString(),
        deletedBy,
      };
      await this.#session.moveTrashDirectory(
        "trash-move",
        { from: pagePath(sectionId, pageId), to: trashedPagePath(pageId) },
        [
          sectionChange({ ...section, pageIds: section.pageIds.filter((id) => id !== pageId) }),
          trashChange({ ...trash, items: [...trash.items, item] }),
        ],
      );
    });
  }

  /** Lists recycle bin items, most recently deleted last. */
  async loadTrash(): Promise<readonly TrashItem[]> {
    await this.#pendingMutation;
    return (await this.#session.loadTrashManifest()).items;
  }

  /**
   * Restores a recycle bin item to its original position, or the end of its section or notebook
   * when that position is gone. A page whose section is in the bin brings the section back first;
   * a page whose section was deleted forever gets a new section with the original ID and title.
   */
  restoreTrashItem(itemId: string): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const trash = await this.#session.loadTrashManifest();
      const item = findTrashItem(trash, itemId);
      if (item.kind === "section") {
        await this.#restoreTrashedSection(trash, item);
        return;
      }
      const notebook = await this.#session.loadNotebook();
      const trashedSection = trash.items.find(
        (candidate) => candidate.kind === "section" && candidate.id === item.sectionId,
      );
      if (!notebook.sectionIds.includes(item.sectionId) && trashedSection !== undefined) {
        await this.#restoreTrashedSection(trash, trashedSection);
      }
      await this.#restoreTrashedPage(item);
    });
  }

  /** Permanently deletes one recycle bin item. */
  purgeTrashItem(itemId: string): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      const trash = await this.#session.loadTrashManifest();
      const item = findTrashItem(trash, itemId);
      // Forget the item first: an interruption leaves only an unlisted directory for emptying.
      await this.#session.saveTrashManifest({
        ...trash,
        items: trash.items.filter((candidate) => candidate.id !== itemId),
      });
      await this.#session.removeTrashDirectory(
        item.kind === "page" ? trashedPagePath(item.id) : trashedSectionPath(item.id),
      );
    });
  }

  /** Permanently deletes everything in the recycle bin, including unlisted leftovers. */
  emptyTrash(): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      await this.#session.saveTrashManifest(EMPTY_TRASH_MANIFEST);
      for (const kind of ["pages", "sections"] as const) {
        const directory = join(this.#session.projectRoot, "trash", kind);
        let entries;
        try {
          entries = await readdir(directory, { withFileTypes: true });
        } catch (error) {
          if (isMissingPath(error)) continue;
          throw error;
        }
        for (const entry of entries) {
          if (!STABLE_ID.test(entry.name)) continue;
          await this.#session.removeTrashDirectory(`trash/${kind}/${entry.name}`);
        }
      }
    });
  }

  async #loadTrashForDeletion(itemId: string): Promise<TrashManifest> {
    const trash = await this.#session.loadTrashManifest();
    if (trash.items.some((item) => item.id === itemId)) {
      throw new HierarchyError(
        "conflict",
        "An older copy of this item is already in the recycle bin. Restore it or delete it forever first.",
      );
    }
    return trash;
  }

  async #restoreTrashedSection(trash: TrashManifest, item: TrashItem): Promise<void> {
    const notebook = await this.#session.loadNotebook();
    if (notebook.sectionIds.includes(item.id)) {
      throw new HierarchyError("conflict", "This section is already in the notebook");
    }
    const section = await this.#session.loadTrashedSection(item.id);
    await this.#assertPagesUnreferenced(notebook.sectionIds, section.pageIds);
    const sectionIds = [...notebook.sectionIds];
    sectionIds.splice(Math.min(item.index, sectionIds.length), 0, item.id);
    await this.#session.moveTrashDirectory(
      "trash-restore",
      { from: trashedSectionPath(item.id), to: sectionPath(item.id) },
      [notebookChange({ ...notebook, sectionIds }), trashChange(withoutTrashItem(trash, item.id))],
    );
    await this.#releaseTakenPageKeys(item.id, section.pageIds);
  }

  async #restoreTrashedPage(item: TrashItem): Promise<void> {
    // A section restored just before this changed the manifest, so read it again.
    const trash = await this.#session.loadTrashManifest();
    const notebook = await this.#session.loadNotebook();
    await this.#assertPagesUnreferenced(notebook.sectionIds, [item.id]);
    const move = { from: trashedPagePath(item.id), to: pagePath(item.sectionId, item.id) };
    const remaining = trashChange(withoutTrashItem(trash, item.id));
    if (notebook.sectionIds.includes(item.sectionId)) {
      const section = await this.#session.loadSection(item.sectionId);
      const pageIds = [...section.pageIds];
      pageIds.splice(Math.min(item.index, pageIds.length), 0, item.id);
      await this.#session.moveTrashDirectory("trash-restore", move, [
        sectionChange({ ...section, pageIds }),
        remaining,
      ]);
      await this.#releaseTakenPageKeys(item.sectionId, [item.id]);
      return;
    }
    // The original section is gone for good: recreate it at the end of the notebook.
    try {
      await lstat(join(this.#session.projectRoot, "sections", item.sectionId));
      throw new HierarchyError(
        "conflict",
        `Unreferenced files for section ${item.sectionId} are in the way of this restore`,
      );
    } catch (error) {
      if (!isMissingPath(error)) throw error;
    }
    await this.#session.moveTrashDirectory("trash-restore", move, [
      sectionChange({
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        id: item.sectionId,
        title: item.sectionTitle,
        pageIds: [item.id],
        metadata: {},
      }),
      notebookChange({ ...notebook, sectionIds: [...notebook.sectionIds, item.sectionId] }),
      remaining,
    ]);
    await this.#releaseTakenPageKeys(item.sectionId, [item.id]);
  }

  /** Page IDs used by notebook pages other than `exceptPageId`. */
  async #pageKeyOwners(exceptPageId?: string): Promise<ReadonlySet<string>> {
    const keys = new Set<string>();
    const notebook = await this.#session.loadNotebook();
    for (const sectionId of notebook.sectionIds) {
      const section = await this.#session.loadSection(sectionId);
      for (const pageId of section.pageIds) {
        if (pageId === exceptPageId) continue;
        const key = readPageKey((await this.#session.loadPageManifest(sectionId, pageId)).metadata);
        if (key !== undefined) keys.add(key);
      }
    }
    return keys;
  }

  /**
   * Drops the page IDs of restored pages that another page took while they were in the recycle
   * bin; their source tags stay but are unreachable until a new page ID is set.
   */
  async #releaseTakenPageKeys(sectionId: string, pageIds: readonly string[]): Promise<void> {
    const restored = new Set(pageIds);
    const notebook = await this.#session.loadNotebook();
    const owners = new Map<string, string>();
    for (const candidateSectionId of notebook.sectionIds) {
      const section = await this.#session.loadSection(candidateSectionId);
      for (const pageId of section.pageIds) {
        if (restored.has(pageId)) continue;
        const manifest = await this.#session.loadPageManifest(candidateSectionId, pageId);
        const key = readPageKey(manifest.metadata);
        if (key !== undefined) owners.set(key, pageId);
      }
    }
    for (const pageId of pageIds) {
      const manifest = await this.#session.loadPageManifest(sectionId, pageId);
      const key = readPageKey(manifest.metadata);
      if (key === undefined) continue;
      if (owners.has(key)) {
        await this.#session.savePageManifest(sectionId, {
          ...manifest,
          metadata: withPageKey(manifest.metadata, undefined),
        });
      } else owners.set(key, pageId);
    }
  }

  async #assertPagesUnreferenced(
    sectionIds: readonly string[],
    pageIds: readonly string[],
  ): Promise<void> {
    for (const sectionId of sectionIds) {
      const section = await this.#session.loadSection(sectionId);
      if (section.pageIds.some((pageId) => pageIds.includes(pageId))) {
        throw new HierarchyError(
          "conflict",
          "A page from this item is already in the notebook, for example after a snapshot restore",
        );
      }
    }
  }

  async #assertSectionReferenced(sectionId: string): Promise<NotebookManifest> {
    const notebook = await this.#session.loadNotebook();
    assertIncludes(notebook.sectionIds, sectionId, "section");
    return notebook;
  }

  async #loadReferencedPage(
    sectionId: string,
    pageId: string,
  ): Promise<{
    readonly section: SectionManifest;
    readonly page: PageManifest;
  }> {
    await this.#assertSectionReferenced(sectionId);
    const section = await this.#session.loadSection(sectionId);
    assertIncludes(section.pageIds, pageId, "page");
    const page = await this.#session.loadPageManifest(sectionId, pageId);
    return { section, page };
  }

  async #loadDuplicationSource(
    sectionId: string,
    pageId: string,
    options: DuplicationOptions,
  ): Promise<StoredPage> {
    const content = options.content?.get(pageId);
    if (content === undefined) return this.#session.loadPage(sectionId, pageId);
    const manifest = await this.#session.loadPageManifest(sectionId, pageId);
    return { manifest, ...content };
  }

  /** Copies referenced assets before the page files so a written page is always complete. */
  async #writeDuplicatePage(
    sourceSectionId: string,
    sourcePage: StoredPage,
    targetSectionId: string,
    targetPageId: string,
  ): Promise<void> {
    const assets = new Set<string>();
    for (const record of sourcePage.canvas) {
      if (record.kind === "image") assets.add(record.asset);
    }
    for (const asset of assets) {
      const bytes = await this.#session.loadImageAsset(
        sourceSectionId,
        sourcePage.manifest.id,
        asset,
      );
      const copied = await this.#session.saveImageAsset(targetSectionId, targetPageId, bytes);
      if (copied !== asset) {
        throw new HierarchyError("conflict", `Image asset ${asset} does not match its contents`);
      }
    }
    const pdf = sourcePage.manifest.pdf;
    if (pdf !== undefined) {
      const bytes = await this.#session.loadPdfAsset(
        sourceSectionId,
        sourcePage.manifest.id,
        pdf.asset,
      );
      await this.#session.savePdfAsset(targetSectionId, targetPageId, bytes);
    }
    await this.#session.savePage(targetSectionId, {
      ...sourcePage,
      manifest: {
        ...sourcePage.manifest,
        id: targetPageId,
        title: copiedTitle(sourcePage.manifest.title),
        // Page IDs are project-unique, so a copy starts without one.
        metadata: withPageKey(sourcePage.manifest.metadata, undefined),
      },
    });
  }

  /** Removes a new, still unreferenced directory when its duplication fails. */
  async #withPartialCleanup(relativePath: string, operation: () => Promise<void>): Promise<void> {
    try {
      await operation();
    } catch (error) {
      // A failure before the first write leaves nothing to remove.
      await removeCanonicalDirectory(this.#session.projectRoot, relativePath).catch(
        () => undefined,
      );
      throw error;
    }
  }

  #mutate(operation: () => Promise<void>): Promise<NotebookHierarchy> {
    return this.#mutateContent(async () => {
      await this.#invalidating(operation);
      return this.#readCachedHierarchy();
    });
  }

  /** Runs a mutation that allocates an item inside the serialized mutation and reports its ID. */
  #mutateCreating(operation: () => Promise<string>): Promise<CreatedHierarchy> {
    return this.#mutateContent(async () => {
      const createdId = await this.#invalidating(operation);
      return { ...(await this.#readCachedHierarchy()), createdId };
    });
  }

  /** Invalidates again afterwards, because a concurrent read may cache a half-applied change. */
  async #invalidating<T>(operation: () => Promise<T>): Promise<T> {
    this.invalidateCachedHierarchy();
    try {
      return await operation();
    } finally {
      this.invalidateCachedHierarchy();
    }
  }

  #mutateContent<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#pendingMutation.then(operation);
    this.#pendingMutation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function normalizedTitle(value: string, fallback: string): string {
  const title = value.trim();
  return title.length > 0 ? title : fallback;
}

function copiedTitle(title: string): string {
  return `Copy of ${title}`;
}

function validInsertionIndex(proposed: number | undefined, length: number): number {
  const index = proposed ?? length;
  if (!Number.isSafeInteger(index) || index < 0 || index > length) {
    throw new HierarchyError("invalid-order", "Target insertion index is out of range");
  }
  return index;
}

function assertPermutation(
  current: readonly string[],
  proposed: readonly string[],
  label: string,
): void {
  if (
    current.length !== proposed.length ||
    new Set(proposed).size !== proposed.length ||
    current.some((id) => !proposed.includes(id))
  ) {
    throw new HierarchyError(
      "invalid-order",
      `The proposed ${label} order must contain every existing ID exactly once`,
    );
  }
}

function assertIncludes(ids: readonly string[], id: string, label: string): void {
  if (!ids.includes(id)) {
    throw new HierarchyError("not-found", `Referenced ${label} ${id} was not found`);
  }
}

function assertIcon(icon: string | undefined): void {
  if (icon !== undefined && !isNotebookIconValue(icon)) {
    throw new Error("Icon must be a single emoji or a built-in icon name");
  }
}

function requireConfirmation(confirmed: boolean, label: string): void {
  if (!confirmed) {
    throw new HierarchyError(
      "confirmation-required",
      `Deleting a ${label} requires explicit confirmation`,
    );
  }
}

const STABLE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Journal paths always use forward slashes.
function sectionPath(sectionId: string): string {
  assertStableId(sectionId);
  return `sections/${sectionId}`;
}

function pagePath(sectionId: string, pageId: string): string {
  assertStableId(pageId);
  return `${sectionPath(sectionId)}/pages/${pageId}`;
}

function trashedSectionPath(sectionId: string): string {
  assertStableId(sectionId);
  return `trash/sections/${sectionId}`;
}

function trashedPagePath(pageId: string): string {
  assertStableId(pageId);
  return `trash/pages/${pageId}`;
}

function notebookChange(notebook: NotebookManifest) {
  return { path: "notebook.json", contents: serializeCanonicalJson(notebook) };
}

function sectionChange(section: SectionManifest) {
  return {
    path: `${sectionPath(section.id)}/section.json`,
    contents: serializeCanonicalJson(section),
  };
}

function trashChange(trash: TrashManifest) {
  return { path: TRASH_MANIFEST_PATH, contents: serializeCanonicalJson(trash) };
}

function withoutTrashItem(trash: TrashManifest, itemId: string): TrashManifest {
  return { ...trash, items: trash.items.filter((item) => item.id !== itemId) };
}

function findTrashItem(trash: TrashManifest, itemId: string): TrashItem {
  const item = trash.items.find((candidate) => candidate.id === itemId);
  if (item === undefined) {
    throw new HierarchyError("not-found", "That item is no longer in the recycle bin");
  }
  return item;
}

function trashIcon(metadata: CanonicalMetadata): { readonly icon?: string } {
  const icon = metadata[NOTEBOOK_ICON_METADATA_KEY];
  return typeof icon === "string" && isNotebookIconValue(icon) ? { icon } : {};
}

function sectionDirectory(sectionId: string): string {
  assertStableId(sectionId);
  return join("sections", sectionId);
}

function pageDirectory(sectionId: string, pageId: string): string {
  assertStableId(sectionId);
  assertStableId(pageId);
  return join(sectionDirectory(sectionId), "pages", pageId);
}

async function removeCanonicalDirectory(projectRoot: string, relativePath: string): Promise<void> {
  const directory = join(projectRoot, relativePath);
  await assertRealDirectoryPath(projectRoot, relativePath);
  await rm(directory, { recursive: true });
}

async function assertCanonicalPageMove(
  projectRoot: string,
  sourceSectionId: string,
  targetSectionId: string,
  pageId: string,
): Promise<void> {
  await assertRealDirectoryPath(projectRoot, pageDirectory(sourceSectionId, pageId));
  const targetSectionPath = sectionDirectory(targetSectionId);
  await assertRealDirectoryPath(projectRoot, targetSectionPath);
  const targetPages = join(projectRoot, targetSectionPath, "pages");
  try {
    const pagesStatus = await lstat(targetPages);
    if (pagesStatus.isSymbolicLink() || !pagesStatus.isDirectory()) {
      throw new HierarchyError("conflict", "Canonical pages path must be a real directory");
    }
  } catch (error) {
    if (!isMissingPath(error)) throw error;
  }
}

async function assertRealDirectoryPath(projectRoot: string, relativePath: string): Promise<void> {
  let current = projectRoot;
  for (const segment of relativePath.split(sep)) {
    current = join(current, segment);
    const status = await lstat(current);
    if (status.isSymbolicLink() || !status.isDirectory()) {
      throw new HierarchyError("conflict", "Canonical target must contain only real directories");
    }
  }
}

function isMissingPath(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function assertStableId(value: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) {
    throw new HierarchyError("not-found", "Hierarchy ID must be a lowercase RFC 4122 UUID");
  }
}
