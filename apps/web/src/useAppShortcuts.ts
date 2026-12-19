import { useEffect, useMemo, type RefObject } from "react";
import {
  chordFromKeyEvent,
  shortcutCommand,
  shortcutCommandsByChord,
  type ShortcutBindings,
  type ShortcutCommandId,
} from "@squillpad/core-model";

/** Runs an app command; returning false leaves the key to the browser. */
export type AppShortcutHandlers = Partial<Record<ShortcutCommandId, () => boolean | void>>;

/**
 * Handles the notebook-wide shortcuts (save, fullscreen, sidebar and page navigation) from the
 * same bindings the canvas uses. Text fields, editors and modal dialogs keep their keys, except
 * a Ctrl/Cmd save chord, which never edits text and would otherwise open the browser's own Save
 * page dialog. Controls that take no typing (toggles, sliders, lists, buttons), such as those in
 * the floating menus, leave every shortcut to the app. The handlers are read from a ref at key
 * time, so they may be refreshed on every render.
 */
export function useAppShortcuts(
  bindings: ShortcutBindings,
  handlersRef: RefObject<AppShortcutHandlers>,
): void {
  const commandsByChord = useMemo(() => shortcutCommandsByChord(bindings), [bindings]);

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (modalDialogOpen()) return;
      const chord = chordFromKeyEvent(event);
      const command = chord === undefined ? undefined : commandsByChord.get(chord);
      if (command === undefined || shortcutCommand(command).scope !== "app") return;
      if (isTextEntryTarget(event.target) && !fieldSafeCommand(command, chord)) return;
      const handler = handlersRef.current[command];
      if (handler === undefined || handler() === false) return;
      event.preventDefault();
    };
    window.addEventListener("keydown", keyDown);
    return () => window.removeEventListener("keydown", keyDown);
  }, [commandsByChord, handlersRef]);
}

/** Input types that take no typed text, so plain and modified keys mean nothing to them. */
const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type);
  // A list (<select> or themed dropdown) consumes letters for type-ahead but no Ctrl/Cmd chords.
  if (target instanceof HTMLSelectElement || target.closest(".dropdown") !== null) return true;
  return (
    target.closest("textarea, [contenteditable='true'], [data-canvas-editor='active']") !== null
  );
}

/** Saving never edits text, so its Ctrl/Cmd chord applies in text fields and editors too. */
function fieldSafeCommand(command: ShortcutCommandId, chord: string | undefined): boolean {
  return command === "page.save" && chord !== undefined && chord.startsWith("Mod+");
}

function modalDialogOpen(): boolean {
  return [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].some((dialog) => {
    try {
      return dialog.matches(":modal");
    } catch {
      return true;
    }
  });
}
