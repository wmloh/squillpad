import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

import type { NotebookHierarchy } from "@squillpad/core-model";

import { readRuntimeFile, writeRuntimeFile } from "./live/runtime-page-store.js";

const INDEX_FILE = "page-activity.json";
const INDEX_VERSION = 1;

/** When a page's canonical content last changed, and the profile that changed it if known. */
export interface PageActivity {
  readonly pageId: string;
  readonly modifiedAt: string;
  /** The signed-in profile behind the save; null for the host or a file-time estimate. */
  readonly editor: string | null;
}

type ActivityEntry = Omit<PageActivity, "pageId">;

/**
 * Host runtime index of page modification times and last editors, kept under
 * `.squillpad-runtime`. Canonical saves update it; pages it does not know, or a missing or
 * unreadable index, fall back to canonical file times. It is never part of the canonical format.
 */
export class PageActivityIndex {
  readonly #projectRoot: string;
  #entries: Map<string, ActivityEntry> | undefined;
  #loading: Promise<Map<string, ActivityEntry>> | undefined;
  #writes: Promise<void> = Promise.resolve();
  #revision = 0;

  constructor(projectRoot: string) {
    this.#projectRoot = projectRoot;
  }

  /** Increases whenever a recorded entry changes, so clients can skip unchanged refreshes. */
  get revision(): number {
    return this.#revision;
  }

  /** Records a canonical save of `pageId` and persists the index in the background. */
  record(pageId: string, editor: string | null | undefined, at: Date = new Date()): void {
    this.#update((entries) => {
      entries.set(pageId, { modifiedAt: at.toISOString(), editor: editor ?? null });
      this.#revision += 1;
    });
  }

  /** Re-estimates activity for externally changed files without losing newer known editor activity. */
  recordExternalChanges(pages: ReadonlyMap<string, string>): void {
    if (pages.size === 0) return;
    this.#update(async (entries) => {
      for (const [pageId, sectionId] of pages) {
        const modified = await this.#fileTime(sectionId, pageId);
        if (modified === undefined) continue;
        const previous = entries.get(pageId);
        if (previous !== undefined && Date.parse(previous.modifiedAt) >= modified.getTime())
          continue;
        entries.set(pageId, { modifiedAt: modified.toISOString(), editor: null });
        this.#revision += 1;
      }
    });
  }

  /** Forgets recorded entries, for example after a snapshot replaced the canonical files. */
  reset(): void {
    this.#entries = new Map();
    this.#loading = undefined;
    this.#revision += 1;
    this.#update(() => undefined);
  }

  /** Returns activity for every page in `hierarchy`, newest first, estimating unknown pages. */
  async list(hierarchy: NotebookHierarchy): Promise<readonly PageActivity[]> {
    await this.settled();
    const entries = await this.#load();
    let estimated = false;
    const result: PageActivity[] = [];
    for (const section of hierarchy.sections) {
      for (const page of section.pages) {
        let entry = entries.get(page.id);
        if (entry === undefined) {
          const modified = await this.#fileTime(section.manifest.id, page.id);
          if (modified === undefined) continue;
          entry = { modifiedAt: modified.toISOString(), editor: null };
          entries.set(page.id, entry);
          estimated = true;
        }
        result.push({ pageId: page.id, ...entry });
      }
    }
    if (estimated) this.#update(() => undefined);
    return result.sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt));
  }

  /** Resolves after queued index writes finish. */
  async settled(): Promise<void> {
    await this.#writes;
  }

  #load(): Promise<Map<string, ActivityEntry>> {
    if (this.#entries !== undefined) return Promise.resolve(this.#entries);
    this.#loading ??= readRuntimeFile(this.#projectRoot, INDEX_FILE)
      .then((bytes) => (bytes === undefined ? new Map() : parseIndex(bytes)))
      .catch(() => new Map<string, ActivityEntry>())
      .then((entries) => {
        // A reset during the read wins over the stored entries.
        this.#entries ??= entries;
        return this.#entries;
      });
    return this.#loading;
  }

  /** Applies a change after earlier ones and stores the resulting index; writes are best effort. */
  #update(change: (entries: Map<string, ActivityEntry>) => void | Promise<void>): void {
    this.#writes = this.#writes
      .then(async () => {
        const entries = await this.#load();
        await change(entries);
        const document = { version: INDEX_VERSION, pages: Object.fromEntries(entries) };
        const bytes = new TextEncoder().encode(`${JSON.stringify(document)}\n`);
        await writeRuntimeFile(this.#projectRoot, INDEX_FILE, bytes);
      })
      .catch(() => undefined);
  }

  /** The newest modification time among a page's canonical files. */
  async #fileTime(sectionId: string, pageId: string): Promise<Date | undefined> {
    const directory = join(this.#projectRoot, "sections", sectionId, "pages", pageId);
    const paths = [
      join(directory, "page.json"),
      join(directory, "canvas.jsonl"),
      join(directory, "markdown"),
    ];
    try {
      const markdown = join(directory, "markdown");
      for (const name of await readdir(markdown)) paths.push(join(markdown, name));
    } catch {
      // A page without Markdown blocks may have no markdown directory.
    }
    let newest: number | undefined;
    for (const path of paths) {
      try {
        const status = await lstat(path);
        if (status.isFile() || (path === join(directory, "markdown") && status.isDirectory())) {
          newest = Math.max(newest ?? 0, status.mtimeMs);
        }
      } catch {
        // Missing files do not contribute a time.
      }
    }
    return newest === undefined ? undefined : new Date(newest);
  }
}

function parseIndex(bytes: Uint8Array): Map<string, ActivityEntry> {
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
  const entries = new Map<string, ActivityEntry>();
  if (typeof value !== "object" || value === null) return entries;
  const document = value as { version?: unknown; pages?: unknown };
  if (document.version !== INDEX_VERSION) return entries;
  if (typeof document.pages !== "object" || document.pages === null) return entries;
  for (const [pageId, entry] of Object.entries(document.pages)) {
    if (typeof entry !== "object" || entry === null) continue;
    const { modifiedAt, editor } = entry as { modifiedAt?: unknown; editor?: unknown };
    if (typeof modifiedAt !== "string" || Number.isNaN(Date.parse(modifiedAt))) continue;
    if (editor !== null && typeof editor !== "string") continue;
    entries.set(pageId, { modifiedAt, editor });
  }
  return entries;
}
