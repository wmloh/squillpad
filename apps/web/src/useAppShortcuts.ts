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
 * same bindings the canvas uses. Text fields, editors and modal dialogs keep their keys. The
 * handlers are read from a ref at key time, so they may be refreshed on every render.
 */
export function useAppShortcuts(
  bindings: ShortcutBindings,
  handlersRef: RefObject<AppShortcutHandlers>,
): void {
  const commandsByChord = useMemo(() => shortcutCommandsByChord(bindings), [bindings]);

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (isTextEntryTarget(event.target) || modalDialogOpen()) return;
      const chord = chordFromKeyEvent(event);
      const command = chord === undefined ? undefined : commandsByChord.get(chord);
      if (command === undefined || shortcutCommand(command).scope !== "app") return;
      const handler = handlersRef.current[command];
      if (handler === undefined || handler() === false) return;
      event.preventDefault();
    };
    window.addEventListener("keydown", keyDown);
    return () => window.removeEventListener("keydown", keyDown);
  }, [commandsByChord, handlersRef]);
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(
      "input, textarea, select, [contenteditable='true'], [data-canvas-editor='active']",
    ) !== null
  );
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
