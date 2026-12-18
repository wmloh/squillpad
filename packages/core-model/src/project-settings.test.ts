import { describe, expect, it } from "vitest";

import type { NotebookSettings } from "./canonical-format.js";
import type { CardTemplate } from "./card-template-format.js";
import { readCardTemplates, withCardTemplates } from "./card-templates.js";
import {
  AUTOSAVE_INTERVAL_SECONDS_METADATA_KEY,
  LASER_POINTER_SETTINGS_METADATA_KEY,
  MARKDOWN_BOX_APPEARANCE_METADATA_KEY,
  MARKDOWN_COLOR_KEYS,
  MARKDOWN_COLOR_STYLES_METADATA_KEY,
  readPasswordsRequired,
  withMarkdownColorStyles,
  type MarkdownColorStyle,
} from "./project-preferences.js";
import {
  createProjectSettingsExport,
  isPortableProjectSettings,
  isProjectSettingsExport,
  mergeCardTemplates,
  mergeMarkdownColorStyleLibraries,
  mergePortableProjectSettings,
  serializeProjectSettingsExport,
} from "./project-settings.js";

const FIRST_ID = "123e4567-e89b-42d3-a456-426614174000";
const SECOND_ID = "223e4567-e89b-42d3-a456-426614174001";
const IMPORTED_ID = "323e4567-e89b-42d3-a456-426614174002";

function style(id: string, name: string, color: string): MarkdownColorStyle {
  return {
    id,
    name,
    colors: Object.fromEntries(
      MARKDOWN_COLOR_KEYS.map((key) => [key, { light: color, dark: color }]),
    ) as MarkdownColorStyle["colors"],
  };
}

describe("project settings export", () => {
  it("exports known notebook preferences without arbitrary metadata or hierarchy data", () => {
    const settings: NotebookSettings = {
      defaultZoom: 1.25,
      metadata: {
        future: { privateToThisProject: true },
        [MARKDOWN_BOX_APPEARANCE_METADATA_KEY]: { opacity: 0.6, fontSize: 19 },
        [LASER_POINTER_SETTINGS_METADATA_KEY]: { decaySeconds: 2.5 },
        [AUTOSAVE_INTERVAL_SECONDS_METADATA_KEY]: 120,
      },
    };

    const exported = createProjectSettingsExport(settings);

    expect(isProjectSettingsExport(exported)).toBe(true);
    expect(exported.settings).toMatchObject({
      defaultZoom: 1.25,
      markdownBoxAppearance: { opacity: 0.6, fontSize: 19 },
      laserPointerSettings: { decaySeconds: 2.5 },
      autosaveIntervalSeconds: 120,
      efficiencyMode: false,
      passwordsRequired: true,
    });
    expect(exported).not.toHaveProperty("title");
    expect(JSON.stringify(exported)).not.toContain("privateToThisProject");
    expect(JSON.parse(serializeProjectSettingsExport(settings))).toEqual(exported);
  });

  it.each([
    { name: "a hierarchy field", change: { title: "Project A" } },
    {
      name: "an unlisted autosave interval",
      change: { settings: { autosaveIntervalSeconds: 17 } },
    },
    {
      name: "a non-boolean password setting",
      change: { settings: { passwordsRequired: "false" } },
    },
  ])("rejects an export with $name", ({ change }) => {
    const base = createProjectSettingsExport({ defaultZoom: 1, metadata: {} });
    const settings =
      "settings" in change ? { ...base.settings, ...change.settings } : base.settings;

    expect(isProjectSettingsExport({ ...base, ...change, settings })).toBe(false);
  });

  it("applies included scalar settings while preserving omitted and unknown metadata", () => {
    const current: NotebookSettings = {
      defaultZoom: 1,
      metadata: {
        retained: "yes",
        [MARKDOWN_BOX_APPEARANCE_METADATA_KEY]: { opacity: 0.3, fontSize: 16 },
        [LASER_POINTER_SETTINGS_METADATA_KEY]: { decaySeconds: 1.4 },
      },
    };

    const merged = mergePortableProjectSettings(current, {
      defaultZoom: 1.5,
      laserPointerSettings: { decaySeconds: 3.2 },
    });

    expect(merged.defaultZoom).toBe(1.5);
    expect(merged.metadata.retained).toBe("yes");
    expect(merged.metadata[MARKDOWN_BOX_APPEARANCE_METADATA_KEY]).toEqual({
      opacity: 0.3,
      fontSize: 16,
    });
    expect(merged.metadata[LASER_POINTER_SETTINGS_METADATA_KEY]).toEqual({ decaySeconds: 3.2 });
  });

  it("defaults to requiring passwords and preserves an explicit opt-out through older imports", () => {
    const original = { defaultZoom: 1, metadata: {} };
    expect(readPasswordsRequired(original.metadata)).toBe(true);
    const passwordless = mergePortableProjectSettings(original, { passwordsRequired: false });
    const updated = mergePortableProjectSettings(passwordless, { defaultZoom: 2 });
    expect(createProjectSettingsExport(updated).settings.passwordsRequired).toBe(false);
  });

  it("defaults to normal mode and keeps Efficiency mode through older imports", () => {
    const original = { defaultZoom: 1, metadata: {} };
    expect(createProjectSettingsExport(original).settings.efficiencyMode).toBe(false);
    const efficient = mergePortableProjectSettings(original, { efficiencyMode: true });
    const updated = mergePortableProjectSettings(efficient, { defaultZoom: 2 });
    expect(createProjectSettingsExport(updated).settings.efficiencyMode).toBe(true);
    expect(isPortableProjectSettings({ efficiencyMode: "on" })).toBe(false);
  });

  it("merges styles by name then ID, with imported colors and default winning", () => {
    const current = {
      defaultStyleId: SECOND_ID,
      styles: [style(FIRST_ID, "Shared", "#111111"), style(SECOND_ID, "Local", "#222222")],
    };
    const imported = {
      defaultStyleId: IMPORTED_ID,
      styles: [
        style(IMPORTED_ID, "Shared", "#abcdef"),
        style(SECOND_ID, "Renamed local", "#fedcba"),
      ],
    };

    const merged = mergeMarkdownColorStyleLibraries(current, imported);

    expect(merged.defaultStyleId).toBe(FIRST_ID);
    expect(merged.styles).toEqual([
      style(FIRST_ID, "Shared", "#abcdef"),
      style(SECOND_ID, "Renamed local", "#fedcba"),
    ]);
  });

  it("rejects an ambiguous style collision instead of silently losing an imported style", () => {
    const current = { styles: [style(FIRST_ID, "Shared", "#111111")] };
    const imported = {
      styles: [style(IMPORTED_ID, "Shared", "#abcdef"), style(FIRST_ID, "Different", "#fedcba")],
    };

    expect(() => mergeMarkdownColorStyleLibraries(current, imported)).toThrow(
      "ambiguous name and ID collision",
    );
  });

  it("stores a merged style library without disturbing other project metadata", () => {
    const current: NotebookSettings = {
      defaultZoom: 1,
      metadata: withMarkdownColorStyles(
        { retained: true },
        {
          styles: [style(FIRST_ID, "Shared", "#111111")],
        },
      ),
    };

    const merged = mergePortableProjectSettings(current, {
      markdownColorStyles: {
        styles: [style(IMPORTED_ID, "Shared", "#abcdef")],
      },
    });

    expect(merged.metadata.retained).toBe(true);
    expect(merged.metadata[MARKDOWN_COLOR_STYLES_METADATA_KEY]).toEqual({
      styles: [style(FIRST_ID, "Shared", "#abcdef")],
    });
  });
});

describe("project settings card templates", () => {
  const templateId = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const template = (n: number, name: string, description?: string): CardTemplate => ({
    id: templateId(n),
    name,
    ...(description === undefined ? {} : { description }),
    builtins: { priority: { requirement: "required" } },
    fields: [],
    rules: [],
  });
  const withTemplates = (templates: readonly CardTemplate[]): NotebookSettings => ({
    defaultZoom: 1,
    metadata: withCardTemplates({}, templates),
  });

  it("exports templates only when the project has some and imports them into another project", () => {
    expect(createProjectSettingsExport(withTemplates([])).settings).not.toHaveProperty(
      "cardTemplates",
    );
    const exported = createProjectSettingsExport(withTemplates([template(1, "Bug")]));
    expect(isProjectSettingsExport(exported)).toBe(true);
    expect(exported.settings.cardTemplates).toEqual([template(1, "Bug")]);

    const merged = mergePortableProjectSettings(
      { defaultZoom: 1, metadata: {} },
      exported.settings,
    );
    expect(readCardTemplates(merged.metadata)).toEqual([template(1, "Bug")]);
  });

  it("matches by name then ID, keeping destination IDs so existing cards stay linked", () => {
    const current = withTemplates([template(1, "Bug"), template(2, "Chore")]);
    const merged = mergePortableProjectSettings(current, {
      cardTemplates: [
        template(9, "bug", "From the other project"),
        template(2, "Errand"),
        template(3, "Spike"),
      ],
    });
    expect(readCardTemplates(merged.metadata)).toEqual([
      template(1, "bug", "From the other project"),
      template(2, "Errand"),
      template(3, "Spike"),
    ]);
  });

  it("rejects an ambiguous collision and invalid template lists", () => {
    // "Bug" names the first template while its ID claims the same one a second time.
    expect(() =>
      mergeCardTemplates([template(1, "Bug")], [template(5, "Bug"), template(1, "Other")]),
    ).toThrow(/ambiguous/);
    const exported = createProjectSettingsExport(withTemplates([template(1, "Bug")]));
    const duplicate = {
      ...exported,
      settings: { ...exported.settings, cardTemplates: [template(1, "Bug"), template(2, "BUG")] },
    };
    expect(isProjectSettingsExport(duplicate)).toBe(false);
    const broken = {
      ...exported,
      settings: { ...exported.settings, cardTemplates: [{ ...template(1, "Bug"), fields: "x" }] },
    };
    expect(isProjectSettingsExport(broken)).toBe(false);
  });
});
