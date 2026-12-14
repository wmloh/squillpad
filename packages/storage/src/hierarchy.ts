import { randomUUID } from "node:crypto";
import { lstat, rm } from "node:fs/promises";
import { join, sep } from "node:path";

import {
  CANONICAL_SCHEMA_VERSION,
  MARKDOWN_FONT_SIZE_MAX,
  MARKDOWN_FONT_SIZE_MIN,
  isAutosaveIntervalSeconds,
  isLaserPointerSettings,
  isMarkdownBoxAppearance,
  isMarkdownColorStyleLibrary,
  isNotebookIconValue,
  isSectionColor,
  isSynchronizedInkColors,
  readMarkdownBoxAppearance,
  mergePortableProjectSettings,
  type CanvasRecord,
  type AutosaveIntervalSeconds,
  type LaserPointerSettings,
  type MarkdownBoxAppearanceInput,
  type MarkdownColorStyleLibrary,
  type NotebookHierarchy,
  type NotebookManifest,
  type PageManifest,
  type PortableProjectSettings,
  type SectionManifest,
  type SynchronizedInkColors,
  withMarkdownBoxAppearance,
  withMarkdownColorStyles,
  withArchived,
  withAutosaveIntervalSeconds,
  withLanHostingEnabled,
  withLanSharingDefault,
  withLaserPointerSettings,
  withNotebookIcon,
  withSectionColor,
  withSynchronizedInkColors,
} from "@squillpad/core-model";

import type { StoredPage, StoredPageContent } from "./page-content.js";
import type { ProjectSession } from "./project-lifecycle.js";

/** Error raised when a hierarchy command is invalid or unsafe. */
export class HierarchyError extends Error {
  readonly code: "confirmation-required" | "conflict" | "not-found" | "invalid-order";

  constructor(
    code: "confirmation-required" | "conflict" | "not-found" | "invalid-order",
    message: string,
  ) {
    super(message);
    this.name = "HierarchyError";
    this.code = code;
  }
}

/** Optional inputs for a page or section duplication. */
export interface DuplicationOptions {
  /**
   * Content captured from live pages, by source page ID, to copy in place of canonical files.
   * Pages without an entry are copied from canonical storage.
   */
  readonly content?: ReadonlyMap<string, StoredPageContent>;
}

/** A hierarchy returned by a create or duplicate command, with the ID of the item it added. */
export type CreatedHierarchy = NotebookHierarchy & { readonly createdId: string };

/** Canonical project/section/page commands for one locked project session. */
export class ProjectHierarchyService {
  readonly #session: ProjectSession;
  #pendingMutation: Promise<void> = Promise.resolve();

  constructor(session: ProjectSession) {
    this.#session = session;
  }

  /**
   * Resolves after hierarchy and direct page-content mutations already in flight have settled and
   * any page operation left half-applied by a failed replacement has been completed.
   */
  async settled(): Promise<void> {
    await this.#pendingMutation;
    await this.#session.resolveInterruptedOperations();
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
  updateMarkdownBoxAppearance(appearance: MarkdownBoxAppearanceInput): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      if (!isMarkdownBoxAppearance(appearance)) {
        throw new Error(
          `Markdown box opacity must be between zero and one and font size must be between ${MARKDOWN_FONT_SIZE_MIN} and ${MARKDOWN_FONT_SIZE_MAX}`,
        );
      }
      const notebook = await this.#session.loadNotebook();
      const current = readMarkdownBoxAppearance(notebook.settings.metadata);
      const fontSize = appearance.fontSize ?? current?.fontSize;
      const nextAppearance: MarkdownBoxAppearanceInput =
        fontSize === undefined ? { opacity: appearance.opacity } : { ...appearance, fontSize };
      await this.#session.saveNotebook({
        ...notebook,
        settings: {
          ...notebook.settings,
          metadata: withMarkdownBoxAppearance(notebook.settings.metadata, nextAppearance),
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
      await this.#session.saveNotebook(notebook);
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
  ): Promise<StoredPage> {
    return this.#mutateContent(async () => {
      await this.#loadReferencedPage(sectionId, pageId);
      await this.#session.savePageContent(sectionId, pageId, { canvas, markdown });
      return this.#session.loadPage(sectionId, pageId);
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

  deleteSection(sectionId: string, confirmed: boolean): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      requireConfirmation(confirmed, "section");
      const notebook = await this.#session.loadNotebook();
      assertIncludes(notebook.sectionIds, sectionId, "section");
      await this.#session.saveNotebook({
        ...notebook,
        sectionIds: notebook.sectionIds.filter((id) => id !== sectionId),
      });
      await removeCanonicalDirectory(this.#session.projectRoot, sectionDirectory(sectionId));
    });
  }

  createPage(sectionId: string, title: string, targetIndex?: number): Promise<CreatedHierarchy> {
    return this.#mutateCreating(async () => {
      await this.#assertSectionReferenced(sectionId);
      const section = await this.#session.loadSection(sectionId);
      const insertionIndex = validInsertionIndex(targetIndex, section.pageIds.length);
      const page: StoredPage = {
        manifest: {
          schemaVersion: CANONICAL_SCHEMA_VERSION,
          id: randomUUID(),
          title: normalizedTitle(title, "Untitled Page"),
          metadata: {},
        },
        canvas: [],
        markdown: {},
      };
      await this.#session.savePage(sectionId, page);
      const pageIds = [...section.pageIds];
      pageIds.splice(insertionIndex, 0, page.manifest.id);
      await this.#session.saveSection({
        ...section,
        pageIds,
      });
      return page.manifest.id;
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

  deletePage(sectionId: string, pageId: string, confirmed: boolean): Promise<NotebookHierarchy> {
    return this.#mutate(async () => {
      requireConfirmation(confirmed, "page");
      const { section } = await this.#loadReferencedPage(sectionId, pageId);
      await this.#session.saveSection({
        ...section,
        pageIds: section.pageIds.filter((id) => id !== pageId),
      });
      await removeCanonicalDirectory(this.#session.projectRoot, pageDirectory(sectionId, pageId));
    });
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
    return { manifest, canvas: content.canvas, markdown: content.markdown };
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
    await this.#session.savePage(targetSectionId, {
      ...sourcePage,
      manifest: {
        ...sourcePage.manifest,
        id: targetPageId,
        title: copiedTitle(sourcePage.manifest.title),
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
      await operation();
      return this.load();
    });
  }

  /** Runs a mutation that allocates an item inside the serialized mutation and reports its ID. */
  #mutateCreating(operation: () => Promise<string>): Promise<CreatedHierarchy> {
    return this.#mutateContent(async () => {
      const createdId = await operation();
      return { ...(await this.load()), createdId };
    });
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
