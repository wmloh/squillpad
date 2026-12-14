import type { CanonicalMetadata } from "./canonical-format.js";

export const NOTEBOOK_ICON_METADATA_KEY = "squillpad:icon";
export const ARCHIVED_METADATA_KEY = "squillpad:archived";

/** Names of the built-in outline icons a section or page may use instead of an emoji. */
export const BUILT_IN_NOTEBOOK_ICONS = [
  "bookmark",
  "book",
  "file",
  "folder",
  "star",
  "heart",
  "flag",
  "pin",
  "lightbulb",
  "check",
  "calendar",
  "clock",
  "home",
  "briefcase",
  "graduation",
  "users",
  "code",
  "flask",
  "chart",
  "globe",
  "image",
  "music",
  "tag",
  "lock",
  "bell",
  "pencil",
] as const;

export type BuiltInNotebookIcon = (typeof BUILT_IN_NOTEBOOK_ICONS)[number];

/** A section or page icon: an emoji or one of the built-in outline icons. */
export type NotebookIcon =
  | { readonly kind: "built-in"; readonly name: BuiltInNotebookIcon }
  | { readonly kind: "emoji"; readonly emoji: string };

// Long enough for multi-person ZWJ sequences with skin tones; still a single grapheme.
const MAX_EMOJI_LENGTH = 32;
const EMOJI_CHARACTERS = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component})+$/u;
const EMOJI_BASE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;

/** Checks whether a value is one built-in icon name. */
export function isBuiltInNotebookIcon(value: unknown): value is BuiltInNotebookIcon {
  return (
    typeof value === "string" && (BUILT_IN_NOTEBOOK_ICONS as readonly string[]).includes(value)
  );
}

/** Checks whether a value is exactly one emoji, including flags, keycaps and ZWJ sequences. */
export function isEmojiIcon(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_EMOJI_LENGTH) {
    return false;
  }
  if (!EMOJI_CHARACTERS.test(value) || !EMOJI_BASE.test(value)) return false;
  if (typeof Intl.Segmenter !== "function") return true;
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value);
  let count = 0;
  for (const _grapheme of graphemes) {
    count += 1;
    if (count > 1) return false;
  }
  return count === 1;
}

/** Checks the stored icon value: a built-in icon name or a single emoji. */
export function isNotebookIconValue(value: unknown): value is string {
  return isBuiltInNotebookIcon(value) || isEmojiIcon(value);
}

/** Reads a validated icon from section or page metadata. */
export function readNotebookIcon(metadata: CanonicalMetadata): NotebookIcon | undefined {
  const value = metadata[NOTEBOOK_ICON_METADATA_KEY];
  if (isBuiltInNotebookIcon(value)) return { kind: "built-in", name: value };
  if (isEmojiIcon(value)) return { kind: "emoji", emoji: value };
  return undefined;
}

/** Returns section or page metadata with its icon assigned, or cleared when undefined. */
export function withNotebookIcon(
  metadata: CanonicalMetadata,
  icon: string | undefined,
): CanonicalMetadata {
  if (icon === undefined) {
    const { [NOTEBOOK_ICON_METADATA_KEY]: _removed, ...remaining } = metadata;
    return remaining;
  }
  if (!isNotebookIconValue(icon)) {
    throw new Error("Icon must be a single emoji or a built-in icon name");
  }
  return { ...metadata, [NOTEBOOK_ICON_METADATA_KEY]: icon };
}

/** Reads whether a section or page is archived; anything but `true` counts as active. */
export function readArchived(metadata: CanonicalMetadata): boolean {
  return metadata[ARCHIVED_METADATA_KEY] === true;
}

/** Returns section or page metadata archived, or with the flag removed when unarchived. */
export function withArchived(metadata: CanonicalMetadata, archived: boolean): CanonicalMetadata {
  if (archived) return { ...metadata, [ARCHIVED_METADATA_KEY]: true };
  const { [ARCHIVED_METADATA_KEY]: _removed, ...remaining } = metadata;
  return remaining;
}
