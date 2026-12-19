import { ConfirmationDialog } from "./ConfirmationDialog";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import {
  DEFAULT_SHORTCUT_BINDINGS,
  SHORTCUT_CHORDS_PER_COMMAND_MAX,
  SHORTCUT_COMMANDS,
  SHORTCUT_PRESETS,
  assignShortcut,
  chordFromKeyEvent,
  fixedShortcutReason,
  formatShortcutChord,
  isBrowserReservedChord,
  isMarkdownEditorChord,
  matchingShortcutPreset,
  removeShortcut,
  resolveShortcutBindings,
  serializeKeyboardShortcutsExport,
  shortcutCommand,
  shortcutConflict,
  validateKeyboardShortcutsExport,
  type ShortcutBindings,
  type ShortcutChord,
  type ShortcutCommandId,
} from "@squillpad/core-model";
import { downloadExport, isApplePlatform } from "@squillpad/ui";

import { Dropdown } from "./Dropdown";
import { useModalDialog } from "./useModalDialog";

const SHORTCUT_PROFILE_IMPORT_MAX_BYTES = 64 * 1024;

export interface KeyboardShortcutsDialogProps {
  readonly open: boolean;
  readonly bindings: ShortcutBindings;
  readonly readOnly: boolean;
  readonly onChange: (bindings: ShortcutBindings) => void;
  readonly onClose: () => void;
  readonly fallbackFocus?: () => HTMLElement | null | undefined;
}

interface Recording {
  readonly id: ShortcutCommandId;
  /** The chord being replaced; absent when adding one. */
  readonly index?: number;
}

interface PendingReassignment extends Recording {
  readonly chord: ShortcutChord;
  readonly owner: ShortcutCommandId;
}

interface Notice {
  readonly tone: "error" | "warning" | "info";
  readonly text: string;
}

/** Searchable, grouped list of commands with key recording, presets and profile transfer. */
export function KeyboardShortcutsDialog({
  open,
  bindings,
  readOnly,
  onChange,
  onClose,
  fallbackFocus,
}: KeyboardShortcutsDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<Recording>();
  const [pending, setPending] = useState<PendingReassignment>();
  const pendingCommand = useRef<ShortcutCommandId>(undefined);
  const [notice, setNotice] = useState<Notice>();
  const apple = useMemo(() => isApplePlatform(), []);
  const modal = useModalDialog({
    open,
    onDismiss: () => {
      setRecording(undefined);
      setPending(undefined);
      setNotice(undefined);
      onClose();
    },
    dismissOnBackdrop: true,
    initialFocusRef: searchRef,
    ...(fallbackFocus === undefined ? {} : { fallbackFocus }),
  });

  const format = (chord: ShortcutChord) => formatShortcutChord(chord, apple);
  const label = (id: ShortcutCommandId) => shortcutCommand(id).label;
  const preset = matchingShortcutPreset(bindings);
  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = SHORTCUT_COMMANDS.filter(
      (command) =>
        needle.length === 0 ||
        command.label.toLowerCase().includes(needle) ||
        command.group.toLowerCase().includes(needle) ||
        bindings[command.id].some((chord) =>
          formatShortcutChord(chord, apple).toLowerCase().includes(needle),
        ),
    );
    const byGroup = new Map<string, (typeof SHORTCUT_COMMANDS)[number][]>();
    for (const command of matches) {
      byGroup.set(command.group, [...(byGroup.get(command.group) ?? []), command]);
    }
    return [...byGroup];
  }, [apple, bindings, query]);

  const apply = (next: ShortcutBindings, message?: Notice) => {
    if (readOnly) return;
    onChange(next);
    setNotice(message);
  };

  const bind = (target: Recording, chord: ShortcutChord) => {
    const warnings: string[] = [];
    if (isBrowserReservedChord(chord)) {
      warnings.push(
        `${format(chord)} is usually kept by the browser and may never reach SquillPad.`,
      );
    }
    if (isMarkdownEditorChord(chord)) {
      warnings.push(`${format(chord)} still formats text while a text box is being edited.`);
    }
    apply(
      assignShortcut(bindings, target.id, chord, target.index),
      warnings.length === 0
        ? { tone: "info", text: `${label(target.id)} now uses ${format(chord)}.` }
        : { tone: "warning", text: warnings.join(" ") },
    );
  };

  const finishRecording = (id: ShortcutCommandId) => {
    setRecording(undefined);
    // The recorder unmounts, so return focus to the row instead of the page.
    window.requestAnimationFrame(() => {
      const row = modal.dialogRef.current?.querySelector(`[data-command="${id}"]`);
      if (document.querySelector("dialog[role=alertdialog][open]")) return;
      row?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({
        preventScroll: true,
      });
    });
  };

  const record = (event: ReactKeyboardEvent<HTMLButtonElement>, target: Recording) => {
    if (event.key === "Tab") {
      setRecording(undefined);
      return;
    }
    // Keep every key, including Escape, from reaching the dialog and the notebook.
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      finishRecording(target.id);
      return;
    }
    const chord = chordFromKeyEvent(event.nativeEvent);
    // A lone modifier keeps recording until the rest of the chord arrives.
    if (chord === undefined) return;
    finishRecording(target.id);
    if (target.index !== undefined && bindings[target.id][target.index] === chord) return;
    const fixed = fixedShortcutReason(chord);
    if (fixed !== undefined) {
      setNotice({ tone: "error", text: `${format(chord)} cannot be changed. ${fixed}` });
      return;
    }
    const owner = shortcutConflict(bindings, chord, target.id);
    if (owner !== undefined) {
      setNotice(undefined);
      pendingCommand.current = target.id;
      setPending({ ...target, chord, owner });
      return;
    }
    bind(target, chord);
  };

  const importProfile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file === undefined || readOnly) return;
    try {
      if (file.size > SHORTCUT_PROFILE_IMPORT_MAX_BYTES) {
        throw new Error("the file must be 64 KiB or smaller");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        throw new Error("the file is not JSON");
      }
      const result = validateKeyboardShortcutsExport(parsed);
      if (!result.success) {
        const issue = result.issues[0];
        throw new Error(
          issue === undefined ? "the file is invalid" : `${issue.path} ${issue.message}`,
        );
      }
      apply(resolveShortcutBindings(result.data.bindings), {
        tone: "info",
        text: `Imported shortcuts from ${file.name}.`,
      });
      setPending(undefined);
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason);
      setNotice({ tone: "error", text: `Could not import shortcuts: ${detail}.` });
    }
  };

  if (!modal.visible) return null;

  return (
    <dialog
      ref={modal.dialogRef}
      className="confirmation-dialog shortcuts-dialog"
      data-confirmation-phase={modal.phase}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      style={modal.originStyle}
      {...modal.dialogProps}
    >
      <div className="confirmation-dialog__icon shortcuts-dialog__icon" aria-hidden="true">
        <KeyboardGlyph />
      </div>
      <div className="confirmation-dialog__body">
        <p className="confirmation-dialog__eyebrow">Your preferences</p>
        <h2 id={titleId}>Keyboard shortcuts</h2>
        <p id={descriptionId} className="confirmation-dialog__description">
          Choose a shortcut to record a new key. Escape, Tab, Space, the arrow keys and the
          clipboard keys keep their fixed roles.
        </p>
      </div>
      <div className="shortcuts-dialog__toolbar">
        <input
          ref={searchRef}
          type="search"
          className="shortcuts-dialog__search"
          aria-label="Search shortcuts"
          placeholder="Search commands or keys"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Dropdown
          ariaLabel="Shortcut preset"
          value={preset?.id ?? "custom"}
          disabled={readOnly}
          options={[
            ...(preset === undefined ? [{ value: "custom", label: "Custom", disabled: true }] : []),
            ...SHORTCUT_PRESETS.map((item) => ({
              value: item.id,
              label: item.label,
              title: item.description,
            })),
          ]}
          onChange={(id) => {
            const chosen = SHORTCUT_PRESETS.find((item) => item.id === id);
            if (chosen === undefined) return;
            setPending(undefined);
            apply(resolveShortcutBindings(chosen.overrides), {
              tone: "info",
              text: `${chosen.label}: ${chosen.description}`,
            });
          }}
        />
        <button
          type="button"
          disabled={readOnly}
          title="Load a shortcut profile file"
          onClick={() => importRef.current?.click()}
        >
          Import
        </button>
        <button
          type="button"
          title="Download these shortcuts as a profile file"
          onClick={() =>
            downloadExport(
              "squillpad-shortcuts.json",
              serializeKeyboardShortcutsExport(bindings),
              "application/json;charset=utf-8",
            )
          }
        >
          Export
        </button>
        <button
          type="button"
          disabled={readOnly || preset?.id === "default"}
          onClick={() => {
            setPending(undefined);
            apply(DEFAULT_SHORTCUT_BINDINGS, { tone: "info", text: "All shortcuts reset." });
          }}
        >
          Reset all
        </button>
        <input
          ref={importRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(event) => void importProfile(event)}
        />
      </div>
      {notice !== undefined && (
        <p
          className={`shortcuts-dialog__notice is-${notice.tone}`}
          role={notice.tone === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      )}
      <div className="shortcuts-dialog__list">
        {groups.length === 0 && <p className="shortcuts-dialog__empty">No matching commands.</p>}
        {groups.map(([group, commands]) => (
          <section key={group} className="shortcuts-dialog__group" aria-label={group}>
            <h3>{group}</h3>
            <ul>
              {commands.map((command) => {
                const chords = bindings[command.id];
                const changed =
                  chords.length !== command.defaults.length ||
                  chords.some((chord) => !(command.defaults as readonly string[]).includes(chord));
                const recordingHere = recording?.id === command.id;
                return (
                  <li
                    key={command.id}
                    data-command={command.id}
                    className={changed ? "is-changed" : undefined}
                  >
                    <span className="shortcuts-dialog__label">{command.label}</span>
                    <span className="shortcuts-dialog__chords">
                      {chords.length === 0 && !recordingHere && (
                        <span className="shortcuts-dialog__unbound">Not set</span>
                      )}
                      {chords.map((chord, index) =>
                        recordingHere && recording.index === index ? (
                          <RecordButton
                            key={chord}
                            label={`Recording a replacement for ${format(chord)}, ${command.label}`}
                            onRecord={(event) => record(event, recording)}
                            onCancel={() => setRecording(undefined)}
                          />
                        ) : (
                          <span key={chord} className="shortcuts-dialog__chord">
                            <button
                              type="button"
                              className="shortcuts-dialog__key"
                              aria-label={`Change ${format(chord)} for ${command.label}`}
                              title={
                                isBrowserReservedChord(chord)
                                  ? "Usually kept by the browser"
                                  : "Record a new key"
                              }
                              disabled={readOnly}
                              onClick={() => {
                                setPending(undefined);
                                setRecording({ id: command.id, index });
                              }}
                            >
                              <kbd>{format(chord)}</kbd>
                              {isBrowserReservedChord(chord) && (
                                <span
                                  className="shortcuts-dialog__reserved"
                                  aria-label="browser reserved"
                                >
                                  !
                                </span>
                              )}
                            </button>
                            <button
                              type="button"
                              className="shortcuts-dialog__remove"
                              aria-label={`Remove ${format(chord)} from ${command.label}`}
                              title="Remove"
                              disabled={readOnly}
                              onClick={() =>
                                apply(removeShortcut(bindings, command.id, chord), {
                                  tone: "info",
                                  text: `${format(chord)} removed from ${command.label}.`,
                                })
                              }
                            >
                              ×
                            </button>
                          </span>
                        ),
                      )}
                      {recordingHere && recording.index === undefined && (
                        <RecordButton
                          label={`Recording a new shortcut for ${command.label}`}
                          onRecord={(event) => record(event, recording)}
                          onCancel={() => setRecording(undefined)}
                        />
                      )}
                    </span>
                    <span className="shortcuts-dialog__row-actions">
                      <button
                        type="button"
                        aria-label={`Add a shortcut for ${command.label}`}
                        title="Add a shortcut"
                        disabled={readOnly || chords.length >= SHORTCUT_CHORDS_PER_COMMAND_MAX}
                        onClick={() => {
                          setPending(undefined);
                          setRecording({ id: command.id });
                        }}
                      >
                        +
                      </button>
                      <button
                        type="button"
                        aria-label={`Reset ${command.label}`}
                        title="Reset to default"
                        disabled={readOnly || !changed}
                        onClick={() => {
                          // Taking back a default chord may need it removed from another command.
                          let next: ShortcutBindings = { ...bindings, [command.id]: [] };
                          for (const chord of command.defaults) {
                            next = assignShortcut(next, command.id, chord);
                          }
                          apply(next, {
                            tone: "info",
                            text: `${command.label} reset to its default.`,
                          });
                        }}
                      >
                        ↺
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      <div className="confirmation-dialog__actions">
        <button type="button" onClick={onClose}>
          Done
        </button>
      </div>
      <ConfirmationDialog
        open={pending !== undefined && !readOnly}
        title="Reassign keyboard shortcut?"
        description={
          pending === undefined
            ? ""
            : `${format(pending.chord)} is already used by ${label(pending.owner)}. Reassign it to ${label(pending.id)}?`
        }
        confirmLabel="Reassign"
        fallbackFocus={() =>
          modal.dialogRef.current?.querySelector<HTMLButtonElement>(
            `[data-command="${pendingCommand.current}"] button:not(:disabled)`,
          ) ?? searchRef.current
        }
        onCancel={() => setPending(undefined)}
        onConfirm={() => {
          if (pending === undefined) return;
          setPending(undefined);
          bind(pending, pending.chord);
        }}
      />
    </dialog>
  );
}

function RecordButton({
  label,
  onRecord,
  onCancel,
}: {
  readonly label: string;
  readonly onRecord: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  readonly onCancel: () => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Recording starts from a click, so focus moves here straight away.
  useEffect(() => buttonRef.current?.focus({ preventScroll: true }), []);
  return (
    <button
      ref={buttonRef}
      type="button"
      className="shortcuts-dialog__key is-recording"
      aria-label={label}
      onKeyDown={onRecord}
      onBlur={onCancel}
      onClick={onCancel}
    >
      <kbd>Press keys…</kbd>
    </button>
  );
}

function KeyboardGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6 10h1m3 0h1m3 0h1m3 0h1M6 14h1m3 0h4m3 0h1" strokeLinecap="round" />
    </svg>
  );
}
