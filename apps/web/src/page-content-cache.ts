import type { PageData } from "./app-types";

/**
 * Read-only copies of opened pages and their image bytes in browser disk storage, so a page this
 * browser opened before can be viewed while the host is unreachable without keeping it in memory.
 * This is separate from the Yjs replicas that hold unsent edits; nothing here is ever replayed.
 */
const DATABASE_NAME = "squillpad-page-content";
const DATABASE_VERSION = 1;
const PAGES = "pages";
const ASSETS = "assets";
const SEPARATOR = "\n";

export interface PageContentScope {
  readonly projectId: string;
  /** The host's synchronization generation, which changes when the notebook is replaced. */
  readonly generation: string;
  /** The profile or access role the copies were read with. */
  readonly principal: string;
}

interface StoredPage {
  readonly key: string;
  readonly projectId: string;
  readonly scope: string;
  readonly pageId: string;
  readonly page: PageData;
}

interface StoredAsset {
  readonly key: string;
  readonly projectId: string;
  /** Scope and page, for removing a page's images together. */
  readonly pageKey: string;
  readonly asset: string;
  readonly blob: Blob;
}

let databasePromise: Promise<IDBDatabase | undefined> | undefined;
let warned = false;

function warnOnce(reason: unknown): void {
  if (warned) return;
  warned = true;
  console.warn("Browser page storage is unavailable; offline page copies are disabled", reason);
}

function openDatabase(): Promise<IDBDatabase | undefined> {
  databasePromise ??= new Promise<IDBDatabase | undefined>((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(undefined);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    } catch (reason) {
      warnOnce(reason);
      resolve(undefined);
      return;
    }
    request.onupgradeneeded = () => {
      const database = request.result;
      const pages = database.createObjectStore(PAGES, { keyPath: "key" });
      pages.createIndex("projectId", "projectId");
      const assets = database.createObjectStore(ASSETS, { keyPath: "key" });
      assets.createIndex("projectId", "projectId");
      assets.createIndex("pageKey", "pageKey");
    };
    request.onsuccess = () => {
      const database = request.result;
      // Let a newer tab upgrade the schema instead of blocking it.
      database.onversionchange = () => {
        database.close();
        databasePromise = undefined;
      };
      resolve(database);
    };
    request.onerror = () => {
      warnOnce(request.error);
      resolve(undefined);
    };
    request.onblocked = () => resolve(undefined);
  });
  return databasePromise;
}

function completion(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("Storage transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Storage transaction aborted"));
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Storage request failed"));
  });
}

/** Runs one transaction, treating unavailable or failing storage as an empty cache. */
async function withStores<T>(
  mode: IDBTransactionMode,
  run: (pages: IDBObjectStore, assets: IDBObjectStore) => Promise<T> | T,
  fallback: T,
): Promise<T> {
  const database = await openDatabase();
  if (database === undefined) return fallback;
  try {
    const transaction = database.transaction([PAGES, ASSETS], mode);
    const done = completion(transaction);
    const value = await run(transaction.objectStore(PAGES), transaction.objectStore(ASSETS));
    await done;
    return value;
  } catch (reason) {
    warnOnce(reason);
    return fallback;
  }
}

function deleteByIndex(
  store: IDBObjectStore,
  index: string,
  value: IDBValidKey,
  keep?: (record: { readonly key: string }) => boolean,
): void {
  const cursorRequest = store.index(index).openCursor(IDBKeyRange.only(value));
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result;
    if (cursor === null) return;
    if (keep === undefined || !keep(cursor.value as { readonly key: string })) cursor.delete();
    cursor.continue();
  };
}

function pageAssets(page: PageData): ReadonlySet<string> {
  const assets = new Set<string>();
  if (page.manifest.pdf !== undefined) assets.add(page.manifest.pdf.asset);
  for (const element of page.canvas) if (element.kind === "image") assets.add(element.asset);
  return assets;
}

function scopeKey({ projectId, generation, principal }: PageContentScope): string {
  return [projectId, generation, principal].join(SEPARATOR);
}

/** Opened-page copies for one notebook, host generation and profile. */
export class PageContentCache {
  readonly #projectId: string;
  readonly #scope: string;

  constructor(scope: PageContentScope) {
    this.#projectId = scope.projectId;
    this.#scope = scopeKey(scope);
  }

  #pageKey(pageId: string): string {
    return `${this.#scope}${SEPARATOR}${pageId}`;
  }

  #assetKey(pageId: string, asset: string): string {
    return `${this.#pageKey(pageId)}${SEPARATOR}${asset}`;
  }

  readPage(pageId: string): Promise<PageData | undefined> {
    return withStores(
      "readonly",
      async (pages) =>
        ((await result(pages.get(this.#pageKey(pageId)))) as StoredPage | undefined)?.page,
      undefined,
    );
  }

  /** Stores a page copy and drops stored files it no longer references. */
  writePage(pageId: string, page: PageData): Promise<void> {
    const pageKey = this.#pageKey(pageId);
    const referenced = pageAssets(page);
    return withStores(
      "readwrite",
      (pages, assets) => {
        const record: StoredPage = {
          key: pageKey,
          projectId: this.#projectId,
          scope: this.#scope,
          pageId,
          page,
        };
        pages.put(record);
        deleteByIndex(assets, "pageKey", pageKey, (stored) =>
          referenced.has((stored as StoredAsset).asset),
        );
      },
      undefined,
    );
  }

  readAsset(pageId: string, asset: string): Promise<Blob | undefined> {
    return withStores(
      "readonly",
      async (_pages, assets) =>
        ((await result(assets.get(this.#assetKey(pageId, asset)))) as StoredAsset | undefined)
          ?.blob,
      undefined,
    );
  }

  /** Stores image bytes once; asset names are content hashes, so a stored copy never changes. */
  writeAsset(pageId: string, asset: string, blob: Blob): Promise<void> {
    const key = this.#assetKey(pageId, asset);
    return withStores(
      "readwrite",
      async (_pages, assets) => {
        if ((await result(assets.count(key))) > 0) return;
        const record: StoredAsset = {
          key,
          projectId: this.#projectId,
          pageKey: this.#pageKey(pageId),
          asset,
          blob,
        };
        assets.put(record);
      },
      undefined,
    );
  }

  /** Removes copies of deleted pages and their images. */
  forgetPages(pageIds: Iterable<string>): Promise<void> {
    const keys = [...pageIds].map((pageId) => this.#pageKey(pageId));
    if (keys.length === 0) return Promise.resolve();
    return withStores(
      "readwrite",
      (pages, assets) => {
        for (const key of keys) {
          pages.delete(key);
          deleteByIndex(assets, "pageKey", key);
        }
      },
      undefined,
    );
  }

  /**
   * Removes this notebook's copies from other host generations or profiles, and copies of pages
   * that are no longer in the notebook.
   */
  retainOnly(pageIds: ReadonlySet<string>): Promise<void> {
    const keep = (key: string, pageId: string) =>
      key.startsWith(`${this.#scope}${SEPARATOR}`) && pageIds.has(pageId);
    return withStores(
      "readwrite",
      (pages, assets) => {
        const pageCursor = pages.index("projectId").openCursor(IDBKeyRange.only(this.#projectId));
        pageCursor.onsuccess = () => {
          const cursor = pageCursor.result;
          if (cursor === null) return;
          const stored = cursor.value as StoredPage;
          if (!keep(stored.key, stored.pageId)) cursor.delete();
          cursor.continue();
        };
        const assetCursor = assets.index("projectId").openCursor(IDBKeyRange.only(this.#projectId));
        assetCursor.onsuccess = () => {
          const cursor = assetCursor.result;
          if (cursor === null) return;
          const stored = cursor.value as StoredAsset;
          const pageId = stored.pageKey.slice(stored.pageKey.lastIndexOf(SEPARATOR) + 1);
          if (!keep(stored.pageKey, pageId)) cursor.delete();
          cursor.continue();
        };
      },
      undefined,
    );
  }
}

let activeCache: PageContentCache | undefined;

/** The cache for the notebook this browser tab has open, used by image loading. */
export function activePageContentCache(): PageContentCache | undefined {
  return activeCache;
}

export function setActivePageContentCache(cache: PageContentCache | undefined): void {
  activeCache = cache;
}

/** Removes every stored page copy and image of a notebook, for sign-out and revoked access. */
export function clearNotebookPageContent(projectId: string): Promise<void> {
  activeCache = undefined;
  return withStores(
    "readwrite",
    (pages, assets) => {
      deleteByIndex(pages, "projectId", projectId);
      deleteByIndex(assets, "projectId", projectId);
    },
    undefined,
  );
}
