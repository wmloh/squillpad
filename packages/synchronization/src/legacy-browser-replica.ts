import * as Y from "yjs";

/** IndexedDB database name of a browser replica with ink replay support. */
export function browserReplicaName(roomId: string): string {
  return `squillpad.3:${roomId}`;
}

/** IndexedDB database name of a version 1 browser page replica. */
export function legacyBrowserReplicaName(roomId: string): string {
  return `squillpad:${roomId}`;
}

/** Origin of updates imported from an older replica. */
export const LEGACY_REPLICA_ORIGIN = Symbol("legacy-browser-replica");

const UPDATES_STORE = "updates";

/** Key/value access to the current replica, where the last imported update key is kept. */
export interface ReplicaMarkerStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: number): Promise<unknown>;
}

const IMPORTED_KEY_MARKER = "legacyReplicaImportedKey";

/**
 * Imports updates added to either older replica since the last import. The older databases
 * stay read-only so an older tab can keep writing offline edits until it reloads.
 */
export async function importLegacyBrowserReplica(
  roomId: string,
  document: Y.Doc,
  markers: ReplicaMarkerStore,
  factory: IDBFactory | undefined = globalThis.indexedDB,
): Promise<number> {
  if (factory === undefined) return 0;
  const legacy = await importReplica(
    factory,
    legacyBrowserReplicaName(roomId),
    IMPORTED_KEY_MARKER,
    document,
    markers,
  );
  const packedInk = await importReplica(
    factory,
    `squillpad.2:${roomId}`,
    "packedInkReplicaImportedKey",
    document,
    markers,
  );
  return legacy + packedInk;
}

async function importReplica(
  factory: IDBFactory,
  name: string,
  marker: string,
  document: Y.Doc,
  markers: ReplicaMarkerStore,
): Promise<number> {
  const database = await openExisting(factory, name);
  if (database === undefined) return 0;
  try {
    if (!database.objectStoreNames.contains(UPDATES_STORE)) return 0;
    const stored = await markers.get(marker);
    const after = typeof stored === "number" ? stored : undefined;
    const { keys, updates } = await readUpdates(database, after);
    if (updates.length === 0) return 0;
    document.transact(() => {
      for (const update of updates) Y.applyUpdate(document, update, LEGACY_REPLICA_ORIGIN);
    }, LEGACY_REPLICA_ORIGIN);
    const last = keys.at(-1);
    if (typeof last === "number") await markers.set(marker, last);
    return updates.length;
  } finally {
    database.close();
  }
}

function openExisting(factory: IDBFactory, name: string): Promise<IDBDatabase | undefined> {
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(name);
    } catch {
      resolve(undefined);
      return;
    }
    // A missing database would be created at version 1; aborting the upgrade discards it.
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onsuccess = () => resolve(request.result);
    request.onerror = (event) => {
      event.preventDefault();
      resolve(undefined);
    };
    request.onblocked = () => resolve(undefined);
  });
}

// y-indexeddb trims a replica to one merged update after 500 writes, so reading every key
// stays bounded.
function readUpdates(
  database: IDBDatabase,
  after: number | undefined,
): Promise<{ keys: IDBValidKey[]; updates: Uint8Array[] }> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(UPDATES_STORE, "readonly");
    const store = transaction.objectStore(UPDATES_STORE);
    const keys = store.getAllKeys();
    const values = store.getAll();
    transaction.oncomplete = () => {
      const result = { keys: [] as IDBValidKey[], updates: [] as Uint8Array[] };
      keys.result.forEach((key, index) => {
        const value: unknown = values.result[index];
        if (typeof key !== "number" || (after !== undefined && key <= after)) return;
        if (!(value instanceof Uint8Array)) return;
        result.keys.push(key);
        result.updates.push(value);
      });
      resolve(result);
    };
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB aborted"));
  });
}
