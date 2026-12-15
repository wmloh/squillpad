import { createContext, useContext } from "react";
import {
  DEFAULT_SHORTCUT_BINDINGS,
  ariaKeyShortcuts,
  formatShortcutChord,
  type ShortcutBindings,
  type ShortcutCommandId,
} from "@squillpad/core-model";

/** The keyboard shortcuts in effect; canvases and toolbars read them for matching and hints. */
export const KeyboardShortcutsContext = createContext<ShortcutBindings>(DEFAULT_SHORTCUT_BINDINGS);

export function useShortcutBindings(): ShortcutBindings {
  return useContext(KeyboardShortcutsContext);
}

/** Whether chords should be shown with Apple modifier names. */
export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}

/** A command's chords for display, such as `Ctrl+Shift+Z or Ctrl+Y`. */
export function shortcutHint(
  bindings: ShortcutBindings,
  id: ShortcutCommandId,
): string | undefined {
  const chords = bindings[id];
  if (chords.length === 0) return undefined;
  const apple = isApplePlatform();
  return chords.map((chord) => formatShortcutChord(chord, apple)).join(" or ");
}

/** A control title followed by its shortcut hint, when the command has one. */
export function titleWithShortcut(
  title: string,
  bindings: ShortcutBindings,
  id: ShortcutCommandId,
): string {
  const hint = shortcutHint(bindings, id);
  return hint === undefined ? title : `${title} (${hint})`;
}

export function shortcutAria(bindings: ShortcutBindings, id: ShortcutCommandId) {
  return ariaKeyShortcuts(bindings[id]);
}

/** The shortcut command for a palette position; only the first colors have one. */
export function paletteShortcutCommand(index: number): ShortcutCommandId | undefined {
  const id = `palette.${index + 1}`;
  return Object.hasOwn(DEFAULT_SHORTCUT_BINDINGS, id) ? (id as ShortcutCommandId) : undefined;
}

/** A palette swatch's title and `aria-keyshortcuts`, with a shortcut hint when it has one. */
export function paletteSwatchShortcutProps(
  title: string,
  bindings: ShortcutBindings,
  index: number,
): { readonly title: string; readonly "aria-keyshortcuts"?: string | undefined } {
  const id = paletteShortcutCommand(index);
  return id === undefined
    ? { title }
    : {
        title: titleWithShortcut(title, bindings, id),
        "aria-keyshortcuts": shortcutAria(bindings, id),
      };
}
