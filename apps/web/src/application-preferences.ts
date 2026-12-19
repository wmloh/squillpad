import type {
  ProfileApplicationPreferences,
  ProfileApplicationTheme,
  ProfilePageBackground,
} from "@squillpad/core-model";

export const APPLICATION_PREFERENCES_KEY = "squillpad:application-preferences:v1";

export type ApplicationTheme = ProfileApplicationTheme;
export type PageBackground = ProfilePageBackground;

export type ApplicationPreferences = ProfileApplicationPreferences;

export const DEFAULT_APPLICATION_PREFERENCES: ApplicationPreferences = {
  theme: "dark",
  pageBackground: "grid",
};

/** Reads validated browser-local application preferences. */
export function loadApplicationPreferences(
  storage?: Pick<Storage, "getItem">,
  profileUsername?: string,
): ApplicationPreferences {
  return loadStoredApplicationPreferences(storage, applicationPreferencesKey(profileUsername));
}

/** Loads one account's browser cache. */
export function loadProfileApplicationPreferences(
  storage: Pick<Storage, "getItem"> | undefined,
  profileUsername: string,
): ApplicationPreferences {
  return loadApplicationPreferences(storage, profileUsername);
}

/** Stores application preferences in the optional account-specific browser cache. */
export function saveApplicationPreferences(
  preferences: ApplicationPreferences,
  storage?: Pick<Storage, "setItem">,
  profileUsername?: string,
): void {
  try {
    storage?.setItem(applicationPreferencesKey(profileUsername), JSON.stringify(preferences));
  } catch {
    // Private browsing and restricted storage must not prevent notebook editing.
  }
}

export function applicationPreferencesKey(profileUsername?: string): string {
  return profileUsername === undefined
    ? APPLICATION_PREFERENCES_KEY
    : `${APPLICATION_PREFERENCES_KEY}:profile:${encodeURIComponent(profileUsername)}`;
}

function loadStoredApplicationPreferences(
  storage: Pick<Storage, "getItem"> | undefined,
  key: string,
): ApplicationPreferences {
  if (storage === undefined) return DEFAULT_APPLICATION_PREFERENCES;
  try {
    const value: unknown = JSON.parse(storage.getItem(key) ?? "null");
    if (!isRecord(value)) return DEFAULT_APPLICATION_PREFERENCES;
    return {
      // Only an explicit light choice is kept; anything else uses the dark default.
      theme: value.theme === "light" ? "light" : "dark",
      pageBackground: pageBackground(value.pageBackground),
    };
  } catch {
    return DEFAULT_APPLICATION_PREFERENCES;
  }
}

function pageBackground(value: unknown): PageBackground {
  return value === "blank" || value === "ruled" || value === "grid" ? value : "grid";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
