/**
 * Inactive live pages kept connected so returning to the previous page stays immediate. Each live
 * page holds one of the host's client slots, so this stays small.
 */
export const WARM_LIVE_PAGE_LIMIT = 1;

/**
 * Tracks when each live page was last in use and chooses which inactive pages to release. Pinned
 * pages, such as the selected page, reference views and pages with unconfirmed edits, are never
 * chosen; the most recently used unpinned pages stay warm up to the limit.
 */
export class LivePageRetention {
  readonly #lastUse = new Map<string, number>();
  #clock = 0;

  /** Marks a page as just used, making it the last to be released. */
  touch(pageId: string): void {
    this.#lastUse.set(pageId, ++this.#clock);
  }

  forget(pageId: string): void {
    this.#lastUse.delete(pageId);
  }

  /** Returns releasable pages, least recently used first. */
  releasable(
    livePageIds: Iterable<string>,
    pinned: ReadonlySet<string>,
    warmLimit = WARM_LIVE_PAGE_LIMIT,
  ): string[] {
    const candidates = [...livePageIds]
      .filter((pageId) => !pinned.has(pageId))
      .sort((left, right) => (this.#lastUse.get(left) ?? 0) - (this.#lastUse.get(right) ?? 0));
    return candidates.slice(0, Math.max(0, candidates.length - warmLimit));
  }
}
