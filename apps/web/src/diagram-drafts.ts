import { assertDiagramDocument } from "@squillpad/core-model";
import type { DiagramDraft, DiagramDraftStore } from "@squillpad/ui";

const DATABASE_NAME = "squillpad-diagram-drafts";
const STORE = "drafts";
let databasePromise: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  databasePromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open diagram draft storage."));
    request.onblocked = () => reject(new Error("Diagram draft storage is blocked by another tab."));
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = undefined;
      };
      resolve(database);
    };
  }).catch((error: unknown) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
}

async function transaction<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = database.transaction(STORE, mode);
    tx.onabort = () => reject(tx.error ?? new Error("Diagram draft storage was interrupted."));
    const request = operation(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request.result);
  });
}

export function diagramDraftStore(scope: string): DiagramDraftStore {
  const key = (targetId: string | null) => JSON.stringify([scope, targetId]);
  return {
    async load(targetId) {
      const draft = (await transaction("readonly", (store) => store.get(key(targetId)))) as
        | DiagramDraft
        | undefined;
      if (draft !== undefined) {
        assertDiagramDocument(draft.document);
        if (draft.baseRevision !== null && typeof draft.baseRevision !== "string") {
          throw new Error("Invalid diagram draft revision.");
        }
      }
      return draft;
    },
    async save(targetId, draft) {
      assertDiagramDocument(draft.document);
      await transaction("readwrite", (store) => store.put(draft, key(targetId)));
    },
    async discard(targetId) {
      await transaction("readwrite", (store) => store.delete(key(targetId)));
    },
    async saveAsNew(draft) {
      assertDiagramDocument(draft.document);
      try {
        await transaction("readwrite", (store) =>
          store.add({ document: draft.document, baseRevision: null }, key(null)),
        );
      } catch (error) {
        if (error instanceof DOMException && error.name === "ConstraintError")
          throw new Error(
            "A new diagram draft already exists. Finish or discard it before copying this draft.",
          );
        throw error;
      }
    },
  };
}
