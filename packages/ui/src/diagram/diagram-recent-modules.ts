const STORAGE_KEY = "squillpad:diagram-recent-modules";
export const RECENT_MODULE_LIMIT = 9;

/** Module library history for this browser, newest first. */
export interface RecentModules {
  readonly ids: readonly string[];
  readonly expanded: boolean;
}

export function withRecentModule(recent: RecentModules, id: string): RecentModules {
  return {
    ...recent,
    ids: [id, ...recent.ids.filter((other) => other !== id)].slice(0, RECENT_MODULE_LIMIT),
  };
}

export function readRecentModules(): RecentModules {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as RecentModules | null;
    if (value && Array.isArray(value.ids) && value.ids.every((id) => typeof id === "string"))
      return {
        ids: value.ids.slice(0, RECENT_MODULE_LIMIT),
        expanded: value.expanded !== false,
      };
  } catch {
    // Browser storage can be unavailable.
  }
  return { ids: [], expanded: true };
}

export function writeRecentModules(recent: RecentModules): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(recent));
  } catch {
    // The open editor keeps the list in memory.
  }
}
