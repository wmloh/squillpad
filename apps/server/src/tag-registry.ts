import {
  buildTagRegistry,
  readPageKey,
  summarizePageTags,
  type CanvasRecord,
  type NotebookHierarchy,
  type PageTagSummary,
  type TagRegistrySnapshot,
} from "@squillpad/core-model";

/** Page content the registry reads: canvas records and Markdown sources. */
export interface TagRegistryPageContent {
  readonly canvas: readonly CanvasRecord[];
  readonly markdown: Readonly<Record<string, string>>;
}

export interface TagRegistrySource {
  readonly loadHierarchy: () => Promise<NotebookHierarchy>;
  readonly loadCanonicalPage: (
    sectionId: string,
    pageId: string,
  ) => Promise<TagRegistryPageContent>;
  /** Current content of loaded live rooms among `pageIds`, which may not be saved yet. */
  readonly loadLivePages: (
    pageIds: ReadonlySet<string>,
  ) => Promise<ReadonlyMap<string, TagRegistryPageContent>>;
}

export interface TagRegistryChange {
  /** Forget every page summary, for example after a snapshot replaced the canonical files. */
  readonly all?: boolean;
  /** Pages whose canonical files changed. */
  readonly pageIds?: Iterable<string>;
  /** Page IDs, titles or the page list may have changed. */
  readonly hierarchy?: boolean;
}

export interface TagRegistryOptions {
  /** Called after a refresh changes the published registry. */
  readonly onChange: () => void;
  /** Delay before canonical and hierarchy changes are measured again. */
  readonly refreshDelayMs?: number;
  /** Longest wait before live edits are measured again; edits within it share one refresh. */
  readonly liveDelayMs?: number;
}

const EMPTY_SUMMARY: PageTagSummary = { sourceTags: [], references: {} };

/**
 * Host index of page IDs, source tags with positions, and per-source reference counts. It is
 * built on the first request from canonical pages and live rooms, then kept current
 * incrementally: only invalidated pages are read again, and a revision is published only when
 * the result changes. Until something asks for it, changes are recorded without reading pages.
 */
export class TagRegistry {
  readonly #source: TagRegistrySource;
  readonly #options: TagRegistryOptions;
  readonly #summaries = new Map<string, PageTagSummary>();
  readonly #stale = new Set<string>();
  #snapshot: TagRegistrySnapshot | undefined;
  #signature: string | undefined;
  #revision = 0;
  #refreshes: Promise<unknown> = Promise.resolve();
  #queuedRefresh: Promise<TagRegistrySnapshot> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #timerDue = Infinity;
  #closed = false;

  constructor(source: TagRegistrySource, options: TagRegistryOptions) {
    this.#source = source;
    this.#options = options;
  }

  get revision(): number {
    return this.#revision;
  }

  invalidate(change: TagRegistryChange): void {
    if (change.all === true) this.#summaries.clear();
    for (const pageId of change.pageIds ?? []) this.#stale.add(pageId);
    this.#schedule(this.#options.refreshDelayMs ?? 100);
  }

  /** Records a live room edit; refreshes are throttled while editing continues. */
  livePageChanged(pageId: string): void {
    this.#stale.add(pageId);
    this.#schedule(this.#options.liveDelayMs ?? 1000);
  }

  /** The current registry, measuring pending changes first. */
  snapshot(): Promise<TagRegistrySnapshot> {
    if (
      this.#snapshot !== undefined &&
      this.#stale.size === 0 &&
      this.#timer === undefined &&
      this.#queuedRefresh === undefined
    ) {
      // A running refresh may still publish a newer result.
      return this.#refreshes.then(
        () => this.#snapshot as TagRegistrySnapshot,
        () => this.#snapshot as TagRegistrySnapshot,
      );
    }
    return this.#run();
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #schedule(delayMs: number): void {
    // Nothing has been published, so there is nothing to keep current yet.
    if (this.#snapshot === undefined || this.#closed) return;
    const due = Date.now() + delayMs;
    if (this.#timer !== undefined && this.#timerDue <= due) return;
    clearTimeout(this.#timer);
    this.#timerDue = due;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#timerDue = Infinity;
      void this.#run().catch(() => undefined);
    }, delayMs);
    this.#timer.unref?.();
  }

  /** Runs one refresh at a time; requests during a refresh share one queued refresh. */
  #run(): Promise<TagRegistrySnapshot> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#timerDue = Infinity;
    if (this.#queuedRefresh !== undefined) return this.#queuedRefresh;
    const next = this.#refreshes
      .catch(() => undefined)
      .then(() => {
        this.#queuedRefresh = undefined;
        return this.#measure();
      });
    this.#queuedRefresh = next;
    this.#refreshes = next;
    return next;
  }

  async #measure(): Promise<TagRegistrySnapshot> {
    const stale = new Set(this.#stale);
    this.#stale.clear();
    try {
      const hierarchy = await this.#source.loadHierarchy();
      const pages = hierarchy.sections.flatMap((section) =>
        section.pages.map((page) => ({ sectionId: section.manifest.id, page })),
      );
      const present = new Set(pages.map(({ page }) => page.id));
      for (const pageId of this.#summaries.keys()) {
        if (!present.has(pageId)) this.#summaries.delete(pageId);
      }
      const needed = pages.filter(
        ({ page }) => stale.has(page.id) || !this.#summaries.has(page.id),
      );
      if (needed.length > 0) {
        const live = await this.#source.loadLivePages(new Set(needed.map(({ page }) => page.id)));
        for (const { sectionId, page } of needed) {
          let content = live.get(page.id);
          try {
            content ??= await this.#source.loadCanonicalPage(sectionId, page.id);
            this.#summaries.set(page.id, summarizePageTags(content.canvas, content.markdown));
          } catch {
            // An unreadable page contributes nothing until its files change again.
            this.#summaries.set(page.id, EMPTY_SUMMARY);
          }
        }
      }
      const built = buildTagRegistry(
        pages.map(({ page }) => ({
          pageId: page.id,
          pageKey: readPageKey(page.metadata),
          summary: this.#summaries.get(page.id) ?? EMPTY_SUMMARY,
        })),
        0,
      );
      const signature = JSON.stringify([built.pages, built.references]);
      if (signature !== this.#signature) {
        const published = this.#snapshot !== undefined;
        this.#signature = signature;
        this.#revision += 1;
        this.#snapshot = { ...built, revision: this.#revision };
        if (published && !this.#closed) this.#options.onChange();
      }
      return this.#snapshot as TagRegistrySnapshot;
    } catch (error) {
      // Measure these pages again on the next request.
      for (const pageId of stale) this.#stale.add(pageId);
      throw error;
    }
  }
}

/** Reports whether page content holds a source tag. */
export function hasSourceTags(content: TagRegistryPageContent): boolean {
  return content.canvas.some((record) => record.kind === "source-tag");
}
