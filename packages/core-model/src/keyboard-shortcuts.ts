import {
  serializeCanonicalJson,
  type ValidationIssue,
  type ValidationResult,
} from "./canonical-format.js";

/**
 * A normalized key chord such as `Mod+Shift+Z`. Modifiers come first in the order Mod, Alt,
 * Shift; `Mod` matches Ctrl or Cmd. The key is an uppercase letter, a digit, a named key such
 * as `Delete` or `ArrowUp`, a function key or one punctuation character.
 */
export type ShortcutChord = string;

export type ShortcutCommandGroup = "Tools" | "Colors" | "Edit" | "View" | "Navigation" | "Page";

/** Where a command runs: on the page canvas, or anywhere in the notebook app. */
export type ShortcutCommandScope = "canvas" | "app";

export interface ShortcutCommand {
  readonly id: string;
  readonly label: string;
  readonly group: ShortcutCommandGroup;
  readonly scope: ShortcutCommandScope;
  readonly defaults: readonly ShortcutChord[];
}

/** Every customizable command, in the order the shortcut dialog lists them. */
export const SHORTCUT_COMMANDS = [
  { id: "tool.select", label: "Select or lasso", group: "Tools", scope: "canvas", defaults: ["S"] },
  { id: "tool.pan", label: "Move canvas", group: "Tools", scope: "canvas", defaults: ["M"] },
  { id: "tool.text", label: "Text", group: "Tools", scope: "canvas", defaults: ["T"] },
  { id: "tool.pen", label: "Pen", group: "Tools", scope: "canvas", defaults: ["P"] },
  {
    id: "tool.highlighter",
    label: "Highlighter",
    group: "Tools",
    scope: "canvas",
    defaults: ["H"],
  },
  { id: "tool.eraser", label: "Eraser", group: "Tools", scope: "canvas", defaults: ["E"] },
  { id: "tool.laser", label: "Laser pointer", group: "Tools", scope: "canvas", defaults: ["L"] },
  {
    id: "tool.curvedArrow",
    label: "Curved arrow",
    group: "Tools",
    scope: "canvas",
    defaults: [],
  },
  { id: "palette.1", label: "Palette color 1", group: "Colors", scope: "canvas", defaults: ["1"] },
  { id: "palette.2", label: "Palette color 2", group: "Colors", scope: "canvas", defaults: ["2"] },
  { id: "palette.3", label: "Palette color 3", group: "Colors", scope: "canvas", defaults: ["3"] },
  { id: "palette.4", label: "Palette color 4", group: "Colors", scope: "canvas", defaults: ["4"] },
  { id: "palette.5", label: "Palette color 5", group: "Colors", scope: "canvas", defaults: ["5"] },
  { id: "palette.6", label: "Palette color 6", group: "Colors", scope: "canvas", defaults: ["6"] },
  { id: "edit.undo", label: "Undo", group: "Edit", scope: "canvas", defaults: ["Mod+Z"] },
  {
    id: "edit.redo",
    label: "Redo",
    group: "Edit",
    scope: "canvas",
    defaults: ["Mod+Shift+Z", "Mod+Y"],
  },
  {
    id: "edit.selectAll",
    label: "Select all",
    group: "Edit",
    scope: "canvas",
    defaults: ["Mod+A"],
  },
  {
    id: "edit.duplicate",
    label: "Duplicate selection",
    group: "Edit",
    scope: "canvas",
    defaults: ["Mod+D"],
  },
  {
    id: "edit.delete",
    label: "Delete selection",
    group: "Edit",
    scope: "canvas",
    defaults: ["Delete", "Backspace"],
  },
  {
    id: "edit.editText",
    label: "Edit selected text box",
    group: "Edit",
    scope: "canvas",
    defaults: ["Enter"],
  },
  {
    id: "edit.tableEditor",
    label: "Open the table editor in a text box",
    group: "Edit",
    scope: "canvas",
    defaults: ["Mod+Alt+T"],
  },
  {
    id: "view.search",
    label: "Search the page",
    group: "View",
    scope: "canvas",
    defaults: ["Mod+F"],
  },
  {
    id: "view.fullscreen",
    label: "Toggle fullscreen",
    group: "View",
    scope: "app",
    defaults: ["F"],
  },
  {
    id: "view.sidebar",
    label: "Show or hide the sidebar",
    group: "View",
    scope: "app",
    defaults: ["Mod+\\"],
  },
  {
    id: "navigation.previousPage",
    label: "Previous page",
    group: "Navigation",
    scope: "app",
    defaults: ["Alt+Shift+ArrowUp"],
  },
  {
    id: "navigation.nextPage",
    label: "Next page",
    group: "Navigation",
    scope: "app",
    defaults: ["Alt+Shift+ArrowDown"],
  },
  { id: "navigation.home", label: "Open Home", group: "Navigation", scope: "app", defaults: [] },
  {
    id: "navigation.tagBack",
    label: "Back after a tag jump",
    group: "Navigation",
    scope: "app",
    defaults: ["Alt+ArrowLeft"],
  },
  { id: "page.save", label: "Save page now", group: "Page", scope: "app", defaults: ["Mod+S"] },
] as const satisfies readonly ShortcutCommand[];

export type ShortcutCommandId = (typeof SHORTCUT_COMMANDS)[number]["id"];

/** Complete chords for every command. */
export type ShortcutBindings = Readonly<Record<ShortcutCommandId, readonly ShortcutChord[]>>;

/** Per-command changes from the defaults; an empty list leaves the command unbound. */
export type ShortcutOverrides = Readonly<
  Partial<Record<ShortcutCommandId, readonly ShortcutChord[]>>
>;

/** Most chords one command may carry. */
export const SHORTCUT_CHORDS_PER_COMMAND_MAX = 4;

export const KEYBOARD_SHORTCUTS_EXPORT_FORMAT = "squillpad-keyboard-shortcuts" as const;
export const KEYBOARD_SHORTCUTS_SCHEMA_VERSION = 1 as const;

/** A portable shortcut profile; it lists the chords of every command. */
export interface KeyboardShortcutsExport {
  readonly format: typeof KEYBOARD_SHORTCUTS_EXPORT_FORMAT;
  readonly schemaVersion: typeof KEYBOARD_SHORTCUTS_SCHEMA_VERSION;
  readonly bindings: ShortcutOverrides;
}

export interface ShortcutPreset {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly overrides: ShortcutOverrides;
}

const COMMAND_IDS: ReadonlySet<string> = new Set(SHORTCUT_COMMANDS.map((command) => command.id));

const NAMED_KEYS = new Set([
  "Enter",
  "Delete",
  "Backspace",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Escape",
  "Tab",
  "Space",
]);
const PUNCTUATION_BY_CODE: Readonly<Record<string, string>> = {
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
};
const PUNCTUATION = new Set(Object.values(PUNCTUATION_BY_CODE));
const MODIFIER_ORDER = ["Mod", "Alt", "Shift"] as const;

/** The parts of a keyboard event that chord normalization reads. */
export interface ShortcutKeyEvent {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/** Whether a string is a key name that a chord may end with. */
function isShortcutKey(key: string): boolean {
  return (
    /^[A-Z0-9]$/.test(key) ||
    /^F([1-9]|1[0-2])$/.test(key) ||
    NAMED_KEYS.has(key) ||
    PUNCTUATION.has(key)
  );
}

/** Whether a value is a normalized chord: known key, modifiers once each in canonical order. */
export function isShortcutChord(value: unknown): value is ShortcutChord {
  if (typeof value !== "string" || value.length === 0 || value.length > 32) return false;
  // The backslash key itself contains no "+", so splitting is safe.
  const parts = value.split("+");
  const key = parts.pop();
  if (key === undefined || !isShortcutKey(key)) return false;
  let order = -1;
  for (const part of parts) {
    const index = MODIFIER_ORDER.indexOf(part as (typeof MODIFIER_ORDER)[number]);
    if (index <= order) return false;
    order = index;
  }
  return true;
}

/** Normalizes a keyboard event to a chord, or undefined for a lone modifier or unknown key. */
export function chordFromKeyEvent(event: ShortcutKeyEvent): ShortcutChord | undefined {
  const key = shortcutKeyName(event);
  if (key === undefined) return undefined;
  const modifiers: string[] = [];
  if (event.ctrlKey || event.metaKey) modifiers.push("Mod");
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");
  return [...modifiers, key].join("+");
}

function shortcutKeyName(event: ShortcutKeyEvent): string | undefined {
  // Letters follow the keyboard layout; other keys fall back to their physical position so
  // Shift and Option, which change the produced character, still give a stable name.
  if (/^[a-z]$/i.test(event.key)) return event.key.toUpperCase();
  const code = event.code ?? "";
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter !== null) return letter[1];
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (digit !== null) return digit[1];
  if (/^[0-9]$/.test(event.key)) return event.key;
  if (event.key === " " || code === "Space") return "Space";
  if (/^F([1-9]|1[0-2])$/.test(event.key)) return event.key;
  if (NAMED_KEYS.has(event.key)) return event.key;
  const punctuation = PUNCTUATION_BY_CODE[code];
  if (punctuation !== undefined) return punctuation;
  return PUNCTUATION.has(event.key) ? event.key : undefined;
}

/** The default chords of every command. */
export const DEFAULT_SHORTCUT_BINDINGS: ShortcutBindings = Object.fromEntries(
  SHORTCUT_COMMANDS.map((command): [string, readonly ShortcutChord[]] => [
    command.id,
    command.defaults,
  ]),
) as ShortcutBindings;

export function shortcutCommand(id: ShortcutCommandId): ShortcutCommand {
  return SHORTCUT_COMMANDS.find((command) => command.id === id)!;
}

export function isShortcutCommandId(value: unknown): value is ShortcutCommandId {
  return typeof value === "string" && COMMAND_IDS.has(value);
}

/** Applies overrides to the defaults. */
export function resolveShortcutBindings(
  overrides: ShortcutOverrides | undefined,
): ShortcutBindings {
  if (overrides === undefined) return DEFAULT_SHORTCUT_BINDINGS;
  const bindings: Record<string, readonly ShortcutChord[]> = { ...DEFAULT_SHORTCUT_BINDINGS };
  for (const [id, chords] of Object.entries(overrides)) {
    if (isShortcutCommandId(id) && chords !== undefined) bindings[id] = [...chords];
  }
  return bindings as ShortcutBindings;
}

/** Keeps only the commands whose chords differ from their defaults. */
export function shortcutOverridesFromBindings(bindings: ShortcutBindings): ShortcutOverrides {
  const overrides: Partial<Record<ShortcutCommandId, readonly ShortcutChord[]>> = {};
  for (const command of SHORTCUT_COMMANDS) {
    const chords = bindings[command.id];
    if (!sameChords(chords, command.defaults)) overrides[command.id] = [...chords];
  }
  return overrides;
}

function sameChords(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((chord) => right.includes(chord));
}

/** Maps each bound chord to its command, for matching key presses. */
export function shortcutCommandsByChord(
  bindings: ShortcutBindings,
): ReadonlyMap<ShortcutChord, ShortcutCommandId> {
  const map = new Map<ShortcutChord, ShortcutCommandId>();
  for (const command of SHORTCUT_COMMANDS) {
    for (const chord of bindings[command.id]) if (!map.has(chord)) map.set(chord, command.id);
  }
  return map;
}

/** The command other than `except` that already uses a chord. */
export function shortcutConflict(
  bindings: ShortcutBindings,
  chord: ShortcutChord,
  except?: ShortcutCommandId,
): ShortcutCommandId | undefined {
  return SHORTCUT_COMMANDS.find(
    (command) => command.id !== except && bindings[command.id].includes(chord),
  )?.id;
}

/** Every chord bound to more than one command. */
export function findShortcutConflicts(
  bindings: ShortcutBindings,
): readonly { readonly chord: ShortcutChord; readonly commands: readonly ShortcutCommandId[] }[] {
  const byChord = new Map<ShortcutChord, ShortcutCommandId[]>();
  for (const command of SHORTCUT_COMMANDS) {
    for (const chord of bindings[command.id]) {
      byChord.set(chord, [...(byChord.get(chord) ?? []), command.id]);
    }
  }
  return [...byChord]
    .filter(([, commands]) => commands.length > 1)
    .map(([chord, commands]) => ({ chord, commands }));
}

/**
 * Binds a chord to a command, replacing the chord at `replaceIndex` or adding it. Any other
 * command using the chord loses it, so callers confirm a reassignment first.
 */
export function assignShortcut(
  bindings: ShortcutBindings,
  id: ShortcutCommandId,
  chord: ShortcutChord,
  replaceIndex?: number,
): ShortcutBindings {
  const next: Record<string, readonly ShortcutChord[]> = {};
  for (const command of SHORTCUT_COMMANDS) {
    next[command.id] = bindings[command.id].filter((existing) => existing !== chord);
  }
  const own = [...bindings[id]];
  if (replaceIndex !== undefined && replaceIndex >= 0 && replaceIndex < own.length) {
    own[replaceIndex] = chord;
  } else {
    own.push(chord);
  }
  next[id] = own.filter((existing, index) => own.indexOf(existing) === index);
  return next as ShortcutBindings;
}

/** Removes one chord from a command. */
export function removeShortcut(
  bindings: ShortcutBindings,
  id: ShortcutCommandId,
  chord: ShortcutChord,
): ShortcutBindings {
  return { ...bindings, [id]: bindings[id].filter((existing) => existing !== chord) };
}

/**
 * Why a chord cannot be bound: Escape, Tab, Space and the arrow keys keep their fixed roles in
 * menus, panning and focus, and the clipboard chords stay with the browser's copy and paste.
 */
export function fixedShortcutReason(chord: ShortcutChord): string | undefined {
  const parts = chord.split("+");
  const key = parts[parts.length - 1]!;
  const mod = parts.includes("Mod");
  const alt = parts.includes("Alt");
  if (key === "Escape") return "Escape always closes menus and dialogs.";
  if (key === "Tab" && !mod && !alt) return "Tab always moves keyboard focus.";
  if (key === "Space" && !mod && !alt) return "Space is held to pan the canvas.";
  if (key.startsWith("Arrow") && !mod && !alt) return "Arrow keys pan the canvas.";
  if (mod && !alt && ["C", "V", "X"].includes(key) && !parts.includes("Shift")) {
    return "Copy, cut and paste always use the clipboard shortcuts.";
  }
  return undefined;
}

const BROWSER_RESERVED = new Set([
  "Mod+W",
  "Mod+Shift+W",
  "Mod+T",
  "Mod+Shift+T",
  "Mod+N",
  "Mod+Shift+N",
  "Mod+Q",
  "Mod+L",
  "Mod+R",
  "Mod+Shift+R",
  "Mod+P",
  "Mod+H",
  "Mod+J",
  "Mod+O",
  "Mod+U",
  "Mod+Tab",
  "Mod+Shift+Tab",
  "Mod+PageUp",
  "Mod+PageDown",
  "Mod+Shift+Delete",
  "Mod+Shift+I",
  "Mod+Shift+J",
  "Mod+Shift+C",
  "Mod+=",
  "Mod+-",
  "Mod+0",
  "Alt+F4",
  "Alt+ArrowLeft",
  "Alt+ArrowRight",
  "Alt+Home",
  "Alt+D",
  "Alt+E",
  "Alt+F",
  "F1",
  "F3",
  "F5",
  "F6",
  "F7",
  "F11",
  "F12",
]);

/** Whether the browser or operating system usually keeps a chord before the page sees it. */
export function isBrowserReservedChord(chord: ShortcutChord): boolean {
  return BROWSER_RESERVED.has(chord) || /^Mod\+[1-9]$/.test(chord);
}

const EDITOR_CHORDS = new Set(["Mod+B", "Mod+I", "Mod+K", "Mod+`", "Mod+Shift+X", "Mod+Enter"]);

/** Whether the Markdown editor uses a chord while a text box is being edited. */
export function isMarkdownEditorChord(chord: ShortcutChord): boolean {
  return EDITOR_CHORDS.has(chord);
}

/** A readable chord such as `Ctrl+Shift+Z`, or `Cmd+Shift+Z` on Apple keyboards. */
export function formatShortcutChord(chord: ShortcutChord, apple = false): string {
  return chord
    .split("+")
    .map((part) => {
      if (part === "Mod") return apple ? "Cmd" : "Ctrl";
      if (part === "Alt") return apple ? "Option" : "Alt";
      return KEY_LABELS[part] ?? part;
    })
    .join("+");
}

const KEY_LABELS: Readonly<Record<string, string>> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  PageUp: "Page Up",
  PageDown: "Page Down",
};

/** The `aria-keyshortcuts` value for a command's chords. */
export function ariaKeyShortcuts(chords: readonly ShortcutChord[]): string | undefined {
  const values = chords.flatMap((chord) => {
    const parts = chord.split("+").map((part) => (part === "Space" ? "Space" : part));
    if (!parts.includes("Mod")) return [parts.join("+")];
    return ["Control", "Meta"].map((modifier) =>
      parts.map((part) => (part === "Mod" ? modifier : part)).join("+"),
    );
  });
  return values.length === 0 ? undefined : values.join(" ");
}

/** Validates stored overrides, including that no chord ends up on two commands. */
export function validateShortcutOverrides(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  let valid = true;
  for (const [id, chords] of Object.entries(value)) {
    const chordPath = `${path}.${id}`;
    if (!isShortcutCommandId(id)) {
      issues.push({ path: chordPath, message: "is not a recognized command" });
      valid = false;
      continue;
    }
    if (
      !Array.isArray(chords) ||
      chords.length > SHORTCUT_CHORDS_PER_COMMAND_MAX ||
      new Set(chords).size !== chords.length
    ) {
      issues.push({
        path: chordPath,
        message: `must list at most ${SHORTCUT_CHORDS_PER_COMMAND_MAX} distinct key chords`,
      });
      valid = false;
      continue;
    }
    chords.forEach((chord: unknown, index) => {
      if (!isShortcutChord(chord) || fixedShortcutReason(chord) !== undefined) {
        issues.push({ path: `${chordPath}[${index}]`, message: "must be a bindable key chord" });
        valid = false;
      }
    });
  }
  if (!valid) return;
  for (const conflict of findShortcutConflicts(
    resolveShortcutBindings(value as ShortcutOverrides),
  )) {
    issues.push({
      path,
      message: `binds ${conflict.chord} to more than one command (${conflict.commands.join(", ")})`,
    });
  }
}

/** Validates a shortcut profile file. */
export function validateKeyboardShortcutsExport(
  value: unknown,
): ValidationResult<KeyboardShortcutsExport> {
  const issues: ValidationIssue[] = [];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { success: false, issues: [{ path: "$", message: "must be an object" }] };
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!["format", "schemaVersion", "bindings"].includes(key)) {
      issues.push({ path: `$.${key}`, message: "is not a recognized field" });
    }
  }
  if (record.format !== KEYBOARD_SHORTCUTS_EXPORT_FORMAT) {
    issues.push({ path: "$.format", message: `must equal ${KEYBOARD_SHORTCUTS_EXPORT_FORMAT}` });
  }
  if (record.schemaVersion !== KEYBOARD_SHORTCUTS_SCHEMA_VERSION) {
    issues.push({
      path: "$.schemaVersion",
      message: `must equal ${KEYBOARD_SHORTCUTS_SCHEMA_VERSION}`,
    });
  }
  validateShortcutOverrides(record.bindings, "$.bindings", issues);
  return issues.length === 0
    ? { success: true, data: value as KeyboardShortcutsExport }
    : { success: false, issues };
}

/** Serializes every command's chords as a shortcut profile for download. */
export function serializeKeyboardShortcutsExport(bindings: ShortcutBindings): string {
  const exported: KeyboardShortcutsExport = {
    format: KEYBOARD_SHORTCUTS_EXPORT_FORMAT,
    schemaVersion: KEYBOARD_SHORTCUTS_SCHEMA_VERSION,
    bindings: Object.fromEntries(
      SHORTCUT_COMMANDS.map((command) => [command.id, [...bindings[command.id]]]),
    ),
  };
  return serializeCanonicalJson(exported);
}

const TOOL_LETTERS = {
  "tool.select": "S",
  "tool.pan": "M",
  "tool.text": "T",
  "tool.pen": "P",
  "tool.highlighter": "H",
  "tool.eraser": "E",
  "tool.laser": "L",
} as const;

/** Built-in shortcut sets the dialog can apply. */
export const SHORTCUT_PRESETS: readonly ShortcutPreset[] = [
  {
    id: "default",
    label: "Default",
    description: "Single letters pick tools and digits pick palette colors.",
    overrides: {},
  },
  {
    id: "modifier-safe",
    label: "Modifier-safe",
    description: "Tools, colors and fullscreen need Alt+Shift, so stray typing changes nothing.",
    overrides: {
      ...Object.fromEntries(
        Object.entries(TOOL_LETTERS).map(([id, letter]) => [id, [`Alt+Shift+${letter}`]]),
      ),
      ...Object.fromEntries(
        [1, 2, 3, 4, 5, 6].map((slot) => [`palette.${slot}`, [`Alt+Shift+${slot}`]]),
      ),
      "view.fullscreen": ["Alt+Shift+F"],
    },
  },
];

/** The preset whose bindings equal these, if any. */
export function matchingShortcutPreset(bindings: ShortcutBindings): ShortcutPreset | undefined {
  return SHORTCUT_PRESETS.find((preset) => {
    const presetBindings = resolveShortcutBindings(preset.overrides);
    return SHORTCUT_COMMANDS.every((command) =>
      sameChords(bindings[command.id], presetBindings[command.id]),
    );
  });
}
