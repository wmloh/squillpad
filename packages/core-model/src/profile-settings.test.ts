import { describe, expect, it } from "vitest";

import {
  createProfileSettingsExport,
  DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER,
  DEFAULT_PROFILE_SETTINGS,
  FAVORITE_PAGES_MAX,
  isProfileSettings,
  isProfileSettingsExport,
  readFavoritePageIds,
  readKeyboardPanSpeedMultiplier,
  validateProfileSettingsExport,
} from "./profile-settings.js";

const PAGE_A = "7d9b3c2e-4f1a-4b6c-8d2e-1a2b3c4d5e6f";
const PAGE_B = "0f1e2d3c-4b5a-4968-8776-655443322110";

function pageId(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
}

type EditableSettings = Record<string, unknown> & {
  application: Record<string, unknown>;
  drawing: Record<string, unknown> & { table?: Record<string, unknown> };
  drawingPalettes: Record<string, Record<string, unknown>>;
};

/** Returns a deep copy of the defaults after applying a mutation to it. */
function settingsWith(mutate: (settings: EditableSettings) => void): unknown {
  const settings = structuredClone(DEFAULT_PROFILE_SETTINGS) as unknown as EditableSettings;
  mutate(settings);
  return settings;
}

describe("profile settings format", () => {
  it("accepts the complete default settings and wraps them as a portable export", () => {
    expect(isProfileSettings(DEFAULT_PROFILE_SETTINGS)).toBe(true);
    const exported = createProfileSettingsExport(DEFAULT_PROFILE_SETTINGS);
    expect(isProfileSettingsExport(exported)).toBe(true);
    expect(exported).not.toHaveProperty("username");
    expect(exported).not.toHaveProperty("markdownColorStyles");
  });

  it("rejects credential-like fields in an export document", () => {
    const exported = createProfileSettingsExport(DEFAULT_PROFILE_SETTINGS);
    const validation = validateProfileSettingsExport({ ...exported, password: "secret" });
    expect(validation.success).toBe(false);
    if (!validation.success) {
      expect(validation.issues).toContainEqual({
        path: "$.password",
        message: "is not a recognized field",
      });
    }
  });

  it("validates and exports a nonempty connector cycle with an enabled active type", () => {
    const settings = {
      ...DEFAULT_PROFILE_SETTINGS,
      diagramConnectorPreferences: {
        enabled: ["connector-elbow", "connector-line"] as const,
        active: "connector-line" as const,
      },
    };
    expect(isProfileSettings(settings)).toBe(true);
    expect(createProfileSettingsExport(settings).settings.diagramConnectorPreferences).toEqual(
      settings.diagramConnectorPreferences,
    );
    for (const preferences of [
      { enabled: [], active: "connector-line" },
      { enabled: ["connector-elbow"], active: "connector-line" },
      { enabled: ["connector-line", "connector-line"], active: "connector-line" },
      { enabled: ["connector-unknown"], active: "connector-unknown" },
    ]) {
      expect(isProfileSettings({ ...settings, diagramConnectorPreferences: preferences })).toBe(
        false,
      );
    }
  });

  it.each([
    {
      name: "an unknown field nested inside a palette",
      settings: settingsWith((settings) => {
        settings.drawingPalettes.pen!.password = "secret";
      }),
    },
    {
      name: "an arrow-key pan speed below the profile bounds",
      settings: { ...DEFAULT_PROFILE_SETTINGS, keyboardPanSpeedMultiplier: 0.1 },
    },
    {
      name: "a table with more rows than the limit",
      settings: settingsWith((settings) => {
        settings.drawing.table = { ...settings.drawing.table, rows: 21 };
      }),
    },
    {
      name: "a repeated favorite page",
      settings: { ...DEFAULT_PROFILE_SETTINGS, favoritePageIds: [PAGE_A, PAGE_A] },
    },
    {
      name: "a favorite that is not a page ID",
      settings: { ...DEFAULT_PROFILE_SETTINGS, favoritePageIds: ["../notebook.json"] },
    },
    {
      name: "more favorites than the limit",
      settings: {
        ...DEFAULT_PROFILE_SETTINGS,
        favoritePageIds: Array.from({ length: FAVORITE_PAGES_MAX + 1 }, (_, index) =>
          pageId(index),
        ),
      },
    },
    {
      name: "an unknown table border",
      settings: settingsWith((settings) => {
        settings.drawing.table = { ...settings.drawing.table, border: "dashed" };
      }),
    },
    {
      name: "a non-boolean minimap switch",
      settings: settingsWith((settings) => {
        settings.drawing.minimapEnabled = "yes";
      }),
    },
    {
      name: "a non-boolean left-handed mode",
      settings: settingsWith((settings) => {
        settings.drawing.leftHandedMode = 1;
      }),
    },
  ])("rejects $name", ({ settings }) => {
    expect(isProfileSettings(settings)).toBe(false);
  });

  it("accepts saved minimap and left-handed mode switches", () => {
    expect(
      isProfileSettings(
        settingsWith((settings) => {
          settings.drawing.minimapEnabled = true;
          settings.drawing.leftHandedMode = true;
        }),
      ),
    ).toBe(true);
  });

  it("reads missing or out-of-range optional values as their defaults", () => {
    expect(readKeyboardPanSpeedMultiplier(undefined)).toBe(DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER);
    expect(readKeyboardPanSpeedMultiplier(4.5)).toBe(DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER);
  });

  it("keeps favorite pages in the profile but leaves them out of portable exports", () => {
    const settings = {
      ...DEFAULT_PROFILE_SETTINGS,
      favoritePageIds: [PAGE_A, PAGE_B],
      homeBoardPins: [
        {
          pageId: PAGE_A,
          boardId: PAGE_B,
          filter: { text: "", due: "overdue" as const, columnIds: [PAGE_A] },
        },
      ],
    };
    expect(isProfileSettings(settings)).toBe(true);
    const exported = createProfileSettingsExport(settings);
    expect(exported.settings).not.toHaveProperty("favoritePageIds");
    expect(exported.settings).not.toHaveProperty("homeBoardPins");
    expect(
      isProfileSettings({
        ...settings,
        homeBoardPins: [settings.homeBoardPins[0], settings.homeBoardPins[0]],
      }),
    ).toBe(false);
    expect(
      isProfileSettings({
        ...settings,
        homeBoardPins: [
          { ...settings.homeBoardPins[0], filter: { text: "", priority: "invalid" } },
        ],
      }),
    ).toBe(false);
    expect(isProfileSettingsExport(exported)).toBe(true);
  });

  it("reads loose favorite lists as distinct page IDs", () => {
    expect(readFavoritePageIds(undefined)).toEqual([]);
    expect(readFavoritePageIds([PAGE_A, 3, "x", PAGE_A, PAGE_B])).toEqual([PAGE_A, PAGE_B]);
  });
});
