import {
  DEFAULT_DIAGRAM_LIBRARY_STATE,
  isDiagramLibraryState,
  type DiagramLibraryState,
} from "@squillpad/core-model";
import type { DiagramLibraryPreferences } from "@squillpad/ui";
import { requestJson, withRepositoryOperationRetry } from "./host-api";

interface CachedState {
  readonly state: DiagramLibraryState;
  readonly pending: boolean;
}

/** Draft preferences stay in this browser; committed diagram preferences follow the profile. */
export function diagramLibraryPreferences(
  scope: string,
  username: string | undefined,
): DiagramLibraryPreferences {
  const [projectId, , profileScope] = JSON.parse(scope) as [string, string | null, string];
  const key = (id: string | null) =>
    `squillpad:diagram-library:${JSON.stringify(id === null ? [scope, id] : [projectId, profileScope, id])}`;
  const cache = new Map<string | null, CachedState>();
  let queue = Promise.resolve();

  function cached(id: string | null): CachedState | undefined {
    if (cache.has(id)) return cache.get(id);
    try {
      const value = JSON.parse(localStorage.getItem(key(id)) ?? "null") as CachedState | null;
      if (value && isDiagramLibraryState(value.state) && typeof value.pending === "boolean") {
        cache.set(id, value);
        return value;
      }
    } catch {
      // Browser storage can be unavailable.
    }
    return undefined;
  }

  function remember(id: string | null, value: CachedState) {
    cache.set(id, value);
    try {
      localStorage.setItem(key(id), JSON.stringify(value));
    } catch {
      // The current editor can still use the in-memory preference.
    }
  }

  function synchronize(id: string, state?: DiagramLibraryState) {
    return withRepositoryOperationRetry(() =>
      requestJson<{ state: DiagramLibraryState }>("/api/profile/diagram-library", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedUsername: username,
          expectedProjectId: projectId,
          diagramId: id,
          state,
        }),
      }),
    );
  }

  function save(id: string | null, state: DiagramLibraryState) {
    const pending = id !== null && username !== undefined;
    const value = { state, pending };
    remember(id, value);
    if (id === null || !pending) return;
    queue = queue.then(async () => {
      try {
        await synchronize(id, state);
        if (cached(id) === value) remember(id, { state, pending: false });
      } catch {
        // Retain unsynchronized choices and retry on the next opening.
      }
    });
  }

  function clearDraft() {
    cache.delete(null);
    try {
      localStorage.removeItem(key(null));
    } catch {
      // Browser storage can be unavailable.
    }
  }

  return {
    read: (id) => cached(id)?.state ?? DEFAULT_DIAGRAM_LIBRARY_STATE,
    async load(id) {
      if (id === null || username === undefined)
        return cached(id)?.state ?? DEFAULT_DIAGRAM_LIBRARY_STATE;
      const loading = queue.then(async () => {
        const before = cached(id);
        try {
          const { state } = await synchronize(id, before?.pending ? before.state : undefined);
          const latest = cached(id);
          if (latest?.pending && latest !== before) return latest.state;
          if (isDiagramLibraryState(state)) {
            remember(id, { state, pending: false });
            return state;
          }
        } catch {
          // Use the browser's last known preference while offline.
        }
        return cached(id)?.state ?? DEFAULT_DIAGRAM_LIBRARY_STATE;
      });
      queue = loading.then(() => undefined);
      return loading;
    },
    save,
    clearDraft,
    promoteDraft(id) {
      const draft = cached(null);
      if (draft) save(id, draft.state);
      clearDraft();
    },
  };
}
