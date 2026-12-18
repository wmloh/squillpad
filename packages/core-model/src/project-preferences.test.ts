import { describe, expect, it } from "vitest";

import type { CanonicalMetadata } from "./canonical-format.js";

import {
  AUTOSAVE_INTERVAL_SECONDS,
  DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
  DEFAULT_MARKDOWN_CODE_BACKGROUND_COLORS,
  DEFAULT_LASER_POINTER_SETTINGS,
  DEFAULT_MARKDOWN_BOX_APPEARANCE,
  DEFAULT_MARKDOWN_FONT_SIZE,
  MARKDOWN_COLOR_KEYS,
  type MarkdownColors,
  LASER_POINTER_DECAY_MAX_SECONDS,
  LASER_POINTER_DECAY_MIN_SECONDS,
  isLaserPointerSettings,
  isMarkdownBoxAppearance,
  isMarkdownColorStyleLibrary,
  isSynchronizedInkColors,
  MARKDOWN_BOX_APPEARANCE_METADATA_KEY,
  SECTION_COLOR_METADATA_KEY,
  isAutosaveIntervalSeconds,
  isSectionColor,
  readAutosaveIntervalSeconds,
  readEfficiencyMode,
  readLanSharingDefault,
  readLaserPointerSettings,
  readMarkdownBoxAppearance,
  readMarkdownColorStyles,
  readSectionColor,
  readSynchronizedInkColors,
  withLaserPointerSettings,
  withAutosaveIntervalSeconds,
  withEfficiencyMode,
  withLanSharingDefault,
  withMarkdownBoxAppearance,
  withMarkdownColorStyles,
  withSectionColor,
  withSynchronizedInkColors,
} from "./project-preferences";

type Metadata = CanonicalMetadata;

const STYLE_ID = "323e4567-e89b-42d3-a456-426614174002";
const colors = Object.fromEntries(
  MARKDOWN_COLOR_KEYS.map((key) => [key, { light: "#123456", dark: "#654321" }]),
) as MarkdownColors;
const library = { defaultStyleId: STYLE_ID, styles: [{ id: STYLE_ID, name: "Lecture", colors }] };

/** Each project preference writer must round-trip its value and keep unrelated metadata. */
const roundTrips: readonly {
  readonly name: string;
  readonly write: (metadata: Metadata) => Metadata;
  readonly read: (metadata: Metadata) => unknown;
  readonly value: unknown;
}[] = [
  {
    name: "LAN sharing default",
    write: (metadata) => withLanSharingDefault(metadata, false),
    read: readLanSharingDefault,
    value: false,
  },
  {
    name: "Efficiency mode",
    write: (metadata) => withEfficiencyMode(metadata, true),
    read: readEfficiencyMode,
    value: true,
  },
  {
    name: "autosave interval",
    write: (metadata) => withAutosaveIntervalSeconds(metadata, 300),
    read: readAutosaveIntervalSeconds,
    value: 300,
  },
  {
    name: "synchronized ink colors",
    write: (metadata) =>
      withSynchronizedInkColors(metadata, { pen: "#60a5fa", highlighter: "#c4b5fd" }),
    read: readSynchronizedInkColors,
    value: { pen: "#60a5fa", highlighter: "#c4b5fd" },
  },
  {
    name: "section color",
    write: (metadata) => withSectionColor(metadata, "#ef4444"),
    read: readSectionColor,
    value: "#ef4444",
  },
  {
    name: "Markdown appearance",
    write: (metadata) => withMarkdownBoxAppearance(metadata, { opacity: 0, fontSize: 22 }),
    read: readMarkdownBoxAppearance,
    value: { opacity: 0, fontSize: 22 },
  },
  {
    name: "Markdown color styles",
    write: (metadata) => withMarkdownColorStyles(metadata, library),
    read: readMarkdownColorStyles,
    value: library,
  },
  {
    name: "laser pointer decay",
    write: (metadata) => withLaserPointerSettings(metadata, { decaySeconds: 2.7 }),
    read: readLaserPointerSettings,
    value: { decaySeconds: 2.7 },
  },
];

/** Validators accept values inside the stored ranges and formats only. */
const validations: readonly {
  readonly name: string;
  readonly valid: boolean;
  readonly check: () => boolean;
}[] = [
  { name: "a disabled autosave interval", valid: true, check: () => isAutosaveIntervalSeconds(0) },
  {
    name: "an unlisted autosave interval",
    valid: false,
    check: () => isAutosaveIntervalSeconds(11),
  },
  { name: "a hex section color", valid: true, check: () => isSectionColor("#60a5fa") },
  { name: "a named section color", valid: false, check: () => isSectionColor("blue") },
  {
    name: "ink colors with a named color",
    valid: false,
    check: () => isSynchronizedInkColors({ pen: "blue", highlighter: "#60a5fa" }),
  },
  {
    name: "Markdown appearance without a font size",
    valid: true,
    check: () => isMarkdownBoxAppearance({ opacity: 0.5 }),
  },
  {
    name: "Markdown appearance above full opacity",
    valid: false,
    check: () => isMarkdownBoxAppearance({ opacity: 2 }),
  },
  {
    name: "a complete style library",
    valid: true,
    check: () => isMarkdownColorStyleLibrary(library),
  },
  {
    name: "a style library whose default is not one of its styles",
    valid: false,
    check: () =>
      isMarkdownColorStyleLibrary({
        ...library,
        defaultStyleId: "423e4567-e89b-42d3-a456-426614174003",
      }),
  },
  {
    name: "the default laser decay",
    valid: true,
    check: () => isLaserPointerSettings(DEFAULT_LASER_POINTER_SETTINGS),
  },
  {
    name: "the minimum laser decay",
    valid: true,
    check: () => isLaserPointerSettings({ decaySeconds: LASER_POINTER_DECAY_MIN_SECONDS }),
  },
  {
    name: "the maximum laser decay",
    valid: true,
    check: () => isLaserPointerSettings({ decaySeconds: LASER_POINTER_DECAY_MAX_SECONDS }),
  },
  {
    name: "a laser decay below the slider",
    valid: false,
    check: () => isLaserPointerSettings({ decaySeconds: 0 }),
  },
  {
    name: "a laser decay above the slider",
    valid: false,
    check: () => isLaserPointerSettings({ decaySeconds: 5.1 }),
  },
];

describe("project preferences", () => {
  it.each(roundTrips)("round-trips the $name without dropping metadata", (row) => {
    const metadata = row.write({ retained: { kept: true } });

    expect(row.read(metadata)).toEqual(row.value);
    expect(metadata.retained).toEqual({ kept: true });
  });

  it.each(validations)("treats $name as valid: $valid", ({ check, valid }) => {
    expect(check()).toBe(valid);
  });

  it("offers fixed autosave intervals with a 30-second default", () => {
    expect(DEFAULT_AUTOSAVE_INTERVAL_SECONDS).toBe(30);
    expect(AUTOSAVE_INTERVAL_SECONDS).toEqual([0, 10, 30, 60, 120, 300]);
  });

  it("reads missing or invalid stored preferences as absent", () => {
    expect(readSynchronizedInkColors({})).toBeUndefined();
    expect(readMarkdownBoxAppearance({})).toBeUndefined();
    expect(readLaserPointerSettings({})).toBeUndefined();
    expect(readSectionColor({ [SECTION_COLOR_METADATA_KEY]: "blue" })).toBeUndefined();
  });

  it("clears an optional section color", () => {
    const metadata = withSectionColor({ existing: "yes" }, "#ef4444");
    expect(metadata[SECTION_COLOR_METADATA_KEY]).toBe("#ef4444");
    expect(withSectionColor(metadata, undefined)).toEqual({ existing: "yes" });
  });

  it("fills the default font size into older Markdown appearance records", () => {
    expect(DEFAULT_MARKDOWN_BOX_APPEARANCE).toEqual({ opacity: 0.4, fontSize: 16 });
    expect(
      readMarkdownBoxAppearance({ [MARKDOWN_BOX_APPEARANCE_METADATA_KEY]: { opacity: 0.5 } }),
    ).toEqual({ opacity: 0.5, fontSize: DEFAULT_MARKDOWN_FONT_SIZE });
  });

  it("migrates legacy single-color Markdown styles and removes inherited elements", () => {
    const legacyKeys = [
      ...MARKDOWN_COLOR_KEYS,
      "strikethrough",
      "orderedList",
      "unorderedList",
      "table",
      "highlightText",
    ];
    const legacyColors = Object.fromEntries(legacyKeys.map((key) => [key, "#123456"]));
    const migrated = readMarkdownColorStyles({
      ["squillpad:markdown-color-styles"]: {
        styles: [{ id: STYLE_ID, name: "Legacy", colors: legacyColors }],
      },
    });

    expect(migrated).toEqual({
      styles: [
        {
          id: STYLE_ID,
          name: "Legacy",
          colors: Object.fromEntries(
            MARKDOWN_COLOR_KEYS.map((key) => [key, { light: "#123456", dark: "#123456" }]),
          ),
        },
      ],
    });
    expect(
      isMarkdownColorStyleLibrary({
        styles: [{ id: STYLE_ID, name: "Legacy", colors: legacyColors }],
      }),
    ).toBe(false);
  });

  it("adds the code background when migrating previous named Markdown styles", () => {
    const previousColors = Object.fromEntries(
      MARKDOWN_COLOR_KEYS.filter((key) => key !== "codeBackground").map((key) => [
        key,
        { light: "#123456", dark: "#654321" },
      ]),
    );

    expect(
      readMarkdownColorStyles({
        ["squillpad:markdown-color-styles"]: {
          styles: [{ id: STYLE_ID, name: "Previous", colors: previousColors }],
        },
      }),
    ).toEqual({
      styles: [
        {
          id: STYLE_ID,
          name: "Previous",
          colors: { ...previousColors, codeBackground: DEFAULT_MARKDOWN_CODE_BACKGROUND_COLORS },
        },
      ],
    });
  });
});
