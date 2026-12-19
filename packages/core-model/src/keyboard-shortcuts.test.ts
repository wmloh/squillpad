import { describe, expect, it } from "vitest";

import {
  DEFAULT_SHORTCUT_BINDINGS,
  SHORTCUT_PRESETS,
  assignShortcut,
  chordFromKeyEvent,
  findShortcutConflicts,
  fixedShortcutReason,
  isBrowserReservedChord,
  isShortcutChord,
  matchingShortcutPreset,
  resolveShortcutBindings,
  serializeKeyboardShortcutsExport,
  shortcutConflict,
  shortcutOverridesFromBindings,
  validateKeyboardShortcutsExport,
} from "./keyboard-shortcuts.js";
import { DEFAULT_PROFILE_SETTINGS, validateProfileSettings } from "./profile-settings.js";

const key = (key: string, code: string, modifiers: Partial<Record<string, boolean>> = {}) => ({
  key,
  code,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...modifiers,
});

describe("chord normalization", () => {
  it("treats Ctrl and Cmd alike and orders modifiers", () => {
    expect(chordFromKeyEvent(key("z", "KeyZ", { ctrlKey: true, shiftKey: true }))).toBe(
      "Mod+Shift+Z",
    );
    expect(chordFromKeyEvent(key("Z", "KeyZ", { metaKey: true, shiftKey: true }))).toBe(
      "Mod+Shift+Z",
    );
    expect(chordFromKeyEvent(key("p", "KeyP"))).toBe("P");
  });

  it("names keys whose character changes with Shift or Option by position", () => {
    expect(chordFromKeyEvent(key("!", "Digit1", { shiftKey: true, altKey: true }))).toBe(
      "Alt+Shift+1",
    );
    expect(chordFromKeyEvent(key("π", "KeyP", { altKey: true }))).toBe("Alt+P");
    expect(chordFromKeyEvent(key("3", "Numpad3"))).toBe("3");
    expect(chordFromKeyEvent(key("|", "Backslash", { ctrlKey: true, shiftKey: true }))).toBe(
      "Mod+Shift+\\",
    );
    expect(chordFromKeyEvent(key(" ", "Space"))).toBe("Space");
    expect(chordFromKeyEvent(key("ArrowUp", "ArrowUp", { altKey: true, shiftKey: true }))).toBe(
      "Alt+Shift+ArrowUp",
    );
  });

  it("waits for more than a lone modifier and keeps the keyboard layout for letters", () => {
    expect(chordFromKeyEvent(key("Control", "ControlLeft", { ctrlKey: true }))).toBeUndefined();
    expect(chordFromKeyEvent(key("Shift", "ShiftLeft", { shiftKey: true }))).toBeUndefined();
    // An AZERTY "a" sits where QWERTY has "q".
    expect(chordFromKeyEvent(key("a", "KeyQ"))).toBe("A");
  });

  it("accepts only canonical chord strings", () => {
    for (const chord of ["Mod+Shift+Z", "F5", "Alt+Shift+ArrowDown", "Mod+\\", "Delete"]) {
      expect(isShortcutChord(chord)).toBe(true);
    }
    for (const chord of ["Shift+Mod+Z", "Mod+Mod+Z", "Ctrl+Z", "Mod+", "z", "Mod+F13", ""]) {
      expect(isShortcutChord(chord)).toBe(false);
    }
  });
});

describe("bindings", () => {
  it("keeps the established defaults and has no conflicts", () => {
    expect(DEFAULT_SHORTCUT_BINDINGS["tool.pen"]).toEqual(["P"]);
    expect(DEFAULT_SHORTCUT_BINDINGS["edit.redo"]).toEqual(["Mod+Shift+Z", "Mod+Y"]);
    expect(DEFAULT_SHORTCUT_BINDINGS["palette.6"]).toEqual(["6"]);
    expect(findShortcutConflicts(DEFAULT_SHORTCUT_BINDINGS)).toEqual([]);
    for (const preset of SHORTCUT_PRESETS) {
      expect(findShortcutConflicts(resolveShortcutBindings(preset.overrides))).toEqual([]);
    }
  });

  it("reassigns a chord by removing it from its previous command", () => {
    expect(shortcutConflict(DEFAULT_SHORTCUT_BINDINGS, "Mod+D", "tool.pen")).toBe("edit.duplicate");
    const next = assignShortcut(DEFAULT_SHORTCUT_BINDINGS, "tool.pen", "Mod+D", 0);
    expect(next["tool.pen"]).toEqual(["Mod+D"]);
    expect(next["edit.duplicate"]).toEqual([]);
    expect(findShortcutConflicts(next)).toEqual([]);
    expect(shortcutOverridesFromBindings(next)).toEqual({
      "tool.pen": ["Mod+D"],
      "edit.duplicate": [],
    });
    expect(assignShortcut(next, "tool.pen", "Alt+P")["tool.pen"]).toEqual(["Mod+D", "Alt+P"]);
  });

  it("recognizes presets regardless of chord order", () => {
    expect(matchingShortcutPreset(DEFAULT_SHORTCUT_BINDINGS)?.id).toBe("default");
    const reordered = resolveShortcutBindings({ "edit.redo": ["Mod+Y", "Mod+Shift+Z"] });
    expect(matchingShortcutPreset(reordered)?.id).toBe("default");
    const safe = SHORTCUT_PRESETS.find((preset) => preset.id === "modifier-safe")!;
    expect(matchingShortcutPreset(resolveShortcutBindings(safe.overrides))?.id).toBe(
      "modifier-safe",
    );
    expect(matchingShortcutPreset(resolveShortcutBindings({ "tool.pen": [] }))).toBeUndefined();
  });

  it("flags fixed and browser-reserved chords", () => {
    expect(fixedShortcutReason("Escape")).toBeDefined();
    expect(fixedShortcutReason("ArrowLeft")).toBeDefined();
    expect(fixedShortcutReason("Mod+C")).toBeDefined();
    expect(fixedShortcutReason("Alt+Shift+ArrowUp")).toBeUndefined();
    expect(isBrowserReservedChord("Mod+W")).toBe(true);
    expect(isBrowserReservedChord("Mod+3")).toBe(true);
    expect(isBrowserReservedChord("Mod+S")).toBe(false);
  });
});

describe("validation", () => {
  it("accepts overrides in profile settings and rejects unknown, fixed or clashing ones", () => {
    const valid = { ...DEFAULT_PROFILE_SETTINGS, keyboardShortcuts: { "tool.pen": ["Alt+P"] } };
    expect(validateProfileSettings(valid).success).toBe(true);

    const invalid = [
      { "tool.unknown": ["Q"] },
      { "tool.pen": ["Escape"] },
      { "tool.pen": ["P", "P"] },
      { "tool.pen": "P" },
      { "tool.pen": ["shift+p"] },
      // Pen would take S while Select keeps it.
      { "tool.pen": ["S"] },
    ];
    for (const keyboardShortcuts of invalid) {
      const result = validateProfileSettings({ ...DEFAULT_PROFILE_SETTINGS, keyboardShortcuts });
      expect(result.success).toBe(false);
    }
  });

  it("round-trips a shortcut profile file", () => {
    const bindings = assignShortcut(DEFAULT_SHORTCUT_BINDINGS, "navigation.home", "Alt+Shift+H");
    const parsed: unknown = JSON.parse(serializeKeyboardShortcutsExport(bindings));
    const result = validateKeyboardShortcutsExport(parsed);
    expect(result.success).toBe(true);
    if (result.success) expect(resolveShortcutBindings(result.data.bindings)).toEqual(bindings);
    expect(
      validateKeyboardShortcutsExport({ format: "other", schemaVersion: 1, bindings: {} }).success,
    ).toBe(false);
  });
});
