import { describe, expect, it } from "vitest";

import {
  APPLICATION_PREFERENCES_KEY,
  DEFAULT_APPLICATION_PREFERENCES,
  loadApplicationPreferences,
  loadProfileApplicationPreferences,
  saveApplicationPreferences,
} from "./application-preferences";

describe("application preferences", () => {
  it("round-trips theme and page background without project persistence", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    const preferences = { theme: "light" as const, pageBackground: "ruled" as const };

    saveApplicationPreferences(preferences, storage);

    expect(values.has(APPLICATION_PREFERENCES_KEY)).toBe(true);
    expect(loadApplicationPreferences(storage)).toEqual(preferences);
  });

  it.each([
    {
      name: "unknown theme and background values",
      stored: JSON.stringify({ theme: "neon", pageBackground: "dots" }),
    },
    { name: "malformed JSON", stored: "not json" },
  ])("falls back to the defaults for $name", ({ stored }) => {
    expect(loadApplicationPreferences({ getItem: () => stored })).toEqual(
      DEFAULT_APPLICATION_PREFERENCES,
    );
  });

  it("defaults to dark but keeps a saved light theme and drops the retired text scale", () => {
    expect(DEFAULT_APPLICATION_PREFERENCES.theme).toBe("dark");
    expect(loadApplicationPreferences({ getItem: () => null }).theme).toBe("dark");
    const stored = JSON.stringify({ theme: "light", pageBackground: "grid", textScalePercent: 120 });
    expect(loadApplicationPreferences({ getItem: () => stored })).toEqual({
      theme: "light",
      pageBackground: "grid",
    });
  });

  it("survives storage write failures", () => {
    expect(() =>
      saveApplicationPreferences(DEFAULT_APPLICATION_PREFERENCES, {
        setItem: () => {
          throw new Error("storage unavailable");
        },
      }),
    ).not.toThrow();
  });

  it("keeps account caches isolated while migrating the old cache once", () => {
    const values = new Map<string, string>([
      [APPLICATION_PREFERENCES_KEY, JSON.stringify({ theme: "dark", pageBackground: "ruled" })],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };

    expect(loadProfileApplicationPreferences(storage, "alice")).toEqual({
      theme: "dark",
      pageBackground: "ruled",
    });
    expect(loadProfileApplicationPreferences(storage, "bob")).toBe(DEFAULT_APPLICATION_PREFERENCES);
  });
});
