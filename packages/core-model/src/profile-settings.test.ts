import { describe, expect, it } from "vitest";

import {
  createProfileSettingsExport,
  DEFAULT_APPLICATION_TEXT_SCALE_PERCENT,
  DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER,
  DEFAULT_PROFILE_SETTINGS,
  isProfileSettings,
  isProfileSettingsExport,
  readKeyboardPanSpeedMultiplier,
  readApplicationTextScalePercent,
  validateProfileSettingsExport,
} from "./profile-settings.js";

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
      name: "an app text scale off the percentage steps",
      settings: settingsWith((settings) => {
        settings.application.textScalePercent = 82;
      }),
    },
    {
      name: "a table with more rows than the limit",
      settings: settingsWith((settings) => {
        settings.drawing.table = { ...settings.drawing.table, rows: 21 };
      }),
    },
    {
      name: "an unknown table border",
      settings: settingsWith((settings) => {
        settings.drawing.table = { ...settings.drawing.table, border: "dashed" };
      }),
    },
  ])("rejects $name", ({ settings }) => {
    expect(isProfileSettings(settings)).toBe(false);
  });

  it.each([
    {
      name: "arrow-key pan speed",
      settings: settingsWith((settings) => {
        delete settings.keyboardPanSpeedMultiplier;
      }),
    },
    {
      name: "app text scale",
      settings: settingsWith((settings) => {
        delete settings.application.textScalePercent;
      }),
    },
    {
      name: "table tool",
      settings: settingsWith((settings) => {
        delete settings.drawing.table;
      }),
    },
  ])("accepts profiles written before the $name setting existed", ({ settings }) => {
    expect(isProfileSettings(settings)).toBe(true);
  });

  it("reads missing or out-of-range optional values as their defaults", () => {
    expect(readKeyboardPanSpeedMultiplier(undefined)).toBe(DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER);
    expect(readKeyboardPanSpeedMultiplier(4.5)).toBe(DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER);
    expect(readApplicationTextScalePercent(undefined)).toBe(DEFAULT_APPLICATION_TEXT_SCALE_PERCENT);
    expect(readApplicationTextScalePercent(120)).toBe(120);
    expect(readApplicationTextScalePercent(125)).toBe(DEFAULT_APPLICATION_TEXT_SCALE_PERCENT);
  });
});
