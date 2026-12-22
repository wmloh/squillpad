import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  commitDiagramCommands,
  createDiagramHistory,
  emptyDiagram,
  redoDiagram,
  undoDiagram,
  chordFromKeyEvent,
  type DiagramCommand,
  type DiagramHistory,
} from "@squillpad/core-model";
import { ConfirmationDialog } from "../ConfirmationDialog";
import { useModalDialog } from "../useModalDialog";
import { useShortcutBindings } from "../keyboard-shortcut-context";
import { isFieldTarget } from "./DiagramFields";
import { DiagramWorkspace } from "./DiagramWorkspace";
import type {
  DiagramDraft,
  DiagramEditorServices,
  DiagramEditTarget,
  DiagramEditingReservation,
} from "./diagram-editor-services";
import { DiagramExportMenu } from "./DiagramExportMenu";

interface Props {
  readonly open: boolean;
  readonly services: DiagramEditorServices;
  readonly target: DiagramEditTarget | undefined;
  readonly readOnly: boolean;
  readonly trigger: () => HTMLElement | null;
  readonly onClose: () => void;
  readonly onClosed: () => void;
}

/** Blurs a field to commit it, then returns focus and the caret to it. */
function commitField(field: HTMLInputElement | HTMLTextAreaElement) {
  const fieldsIn = (scope: Element) => [...scope.querySelectorAll<typeof field>("input, textarea")];
  const places: { scope: Element; index: number }[] = [];
  for (let scope = field.parentElement; scope; scope = scope.parentElement)
    places.push({ scope, index: fieldsIn(scope).indexOf(field) });
  const { selectionStart, selectionEnd } = field;
  field.blur();
  field.focus();
  // A committed value can replace the field or its whole row, so focus the field that took its
  // place in the nearest surviving ancestor after React has rendered.
  requestAnimationFrame(() => {
    if (field.isConnected) return;
    const place = places.find(({ scope }) => scope.isConnected);
    const next = place && fieldsIn(place.scope)[place.index];
    next?.focus();
    if (selectionStart !== null) next?.setSelectionRange(selectionStart, selectionEnd);
  });
}

export function DiagramEditor({
  open,
  services,
  target,
  readOnly,
  trigger,
  onClose,
  onClosed,
}: Props) {
  const targetId = target?.id ?? null;
  const [history, setHistory] = useState(() =>
    createDiagramHistory(target?.document ?? emptyDiagram()),
  );
  const historyRef = useRef(history);
  const baseRevision = useRef(target?.revision ?? null);
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [busy, setBusy] = useState(false);
  const [committed, setCommitted] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [error, setError] = useState<string>();
  const queue = useRef<Promise<void>>(Promise.resolve());
  const saveVersion = useRef(0);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const operationInProgress = useRef(false);
  const reservation = useRef<DiagramEditingReservation | undefined>(undefined);
  const [reservationStatus, setReservationStatus] = useState<string>();
  const openReservation = services.openReservation;
  const draftBlocked = readOnly && !services.allowOfflineDrafts;
  const canApply =
    services.commit !== undefined ||
    (target === undefined && services.stageInsert !== undefined) ||
    (target !== undefined && services.openReservation !== undefined);

  useEffect(() => {
    if (
      !open ||
      !loaded ||
      target === undefined ||
      openReservation === undefined ||
      baseRevision.current !== target.revision
    )
      return;
    const editing = openReservation(target, setReservationStatus);
    reservation.current = editing;
    return () => {
      reservation.current = undefined;
      editing.close();
    };
  }, [open, loaded, target, openReservation]);

  useEffect(() => {
    let active = true;
    void services.drafts.load(targetId).then(
      (draft) => {
        if (!active) return;
        if (draft) {
          const restored = createDiagramHistory(draft.document);
          historyRef.current = restored;
          setHistory(restored);
          baseRevision.current = draft.baseRevision;
          setDirty(true);
          setRecovered(true);
          setSaveState("saved");
        }
        setLoaded(true);
      },
      () => {
        if (active) setError("Could not read the saved diagram draft. Retry to recover it.");
      },
    );
    return () => {
      active = false;
    };
  }, [services.drafts, targetId, loadAttempt]);

  function currentDraft(): DiagramDraft {
    return { document: historyRef.current.document, baseRevision: baseRevision.current };
  }

  // Queue immutable snapshots in command order. Completion means the IndexedDB transaction is durable.
  function save(): Promise<void> {
    const draft = currentDraft();
    const version = ++saveVersion.current;
    setSaveState("saving");
    const task = queue.current.then(() => services.drafts.save(targetId, draft));
    queue.current = task.catch(() => undefined);
    void task.then(
      () => {
        if (version === saveVersion.current) setSaveState("saved");
      },
      () => {
        if (version === saveVersion.current) setSaveState("failed");
      },
    );
    return task;
  }

  function update(next: DiagramHistory) {
    if (historyRef.current === next) return;
    historyRef.current = next;
    setHistory(next);
    setDirty(true);
    setError(undefined);
    void save().catch(() => undefined);
  }

  function command(command: DiagramCommand | DiagramCommand[]): boolean {
    if (!loaded || draftBlocked || operationInProgress.current || committed) return false;
    try {
      update(
        commitDiagramCommands(historyRef.current, Array.isArray(command) ? command : [command]),
      );
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Diagram change failed.");
      return false;
    }
  }

  function travel(redo: boolean) {
    if (!loaded || draftBlocked || operationInProgress.current || committed) return;
    update(redo ? redoDiagram(historyRef.current) : undoDiagram(historyRef.current));
  }

  async function finish(action: "keep" | "discard" | "commit" | "clear-committed") {
    if (operationInProgress.current) return;
    if (
      action === "commit" &&
      (readOnly || !canApply || !loaded || !historyRef.current.document.items.length)
    )
      return;
    operationInProgress.current = true;
    setBusy(true);
    setError(undefined);
    let accepted = committed;
    try {
      if (action === "keep" || action === "commit") await save();
      else await queue.current;
      if (action === "commit") {
        if (target === undefined && services.stageInsert) {
          services.stageInsert(currentDraft());
          setDirty(false);
          onClose();
          return;
        }
        if (reservation.current !== undefined) await reservation.current.apply(currentDraft());
        else if (services.commit !== undefined) await services.commit(currentDraft(), targetId);
        else throw new Error("The diagram reservation is unavailable. Keep the draft and retry.");
        accepted = true;
        setCommitted(true);
      }
      if (action !== "keep") {
        await services.drafts.discard(targetId);
        if (targetId === null) services.libraryPreferences?.clearDraft();
      }
      setConfirmClose(false);
      setDirty(false);
      onClose();
    } catch (reason) {
      setConfirmClose(false);
      setError(
        accepted
          ? "The diagram was accepted, but the saved draft could not be cleared. Retry clearing the draft."
          : reason instanceof Error
            ? reason.message
            : "Could not complete the diagram operation. Your work remains open.",
      );
    } finally {
      setBusy(false);
      operationInProgress.current = false;
    }
  }

  async function saveAsNew() {
    if (operationInProgress.current || services.drafts.saveAsNew === undefined) return;
    operationInProgress.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await save();
      await services.drafts.saveAsNew(currentDraft());
      setDirty(false);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not copy the diagram draft.");
    } finally {
      setBusy(false);
      operationInProgress.current = false;
    }
  }

  function dismiss() {
    if (operationInProgress.current) return;
    if (committed) {
      void finish("clear-committed");
      return;
    }
    if (dirty) setConfirmClose(true);
    else {
      if (targetId === null) services.libraryPreferences?.clearDraft();
      onClose();
    }
  }

  const modal = useModalDialog({
    open,
    busy,
    trigger,
    onDismiss: dismiss,
    initialFocusRef: cancelRef,
  });
  useEffect(() => {
    if (!open && !modal.visible) onClosed();
  }, [open, modal.visible, onClosed]);
  const blocked = !loaded || busy || draftBlocked || committed || !open;

  // App shortcuts skip modal dialogs, so the save chord would open the browser's Save page dialog.
  const bindings = useShortcutBindings();
  const saveDraftRef = useRef<() => void>(() => undefined);
  saveDraftRef.current = () => {
    if (!loaded || busy || committed) return;
    // Inspector fields commit on blur; include text that is still being typed.
    const field = globalThis.document.activeElement;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      commitField(field);
    }
    if (dirty) void save().catch(() => undefined);
  };
  useEffect(() => {
    if (!open) return;
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const chord = chordFromKeyEvent(event);
      if (chord === undefined || !bindings["page.save"].includes(chord)) return;
      // A save chord rebound without Ctrl/Cmd still types into fields.
      if (!chord.startsWith("Mod+") && isFieldTarget(event.target)) return;
      event.preventDefault();
      if (!event.repeat) saveDraftRef.current();
    };
    window.addEventListener("keydown", keyDown);
    return () => window.removeEventListener("keydown", keyDown);
  }, [open, bindings]);
  if (!modal.visible) return null;

  const action = target === undefined ? "Insert" : "Apply";
  const stale =
    target !== undefined &&
    (baseRevision.current !== target.revision ||
      (openReservation !== undefined &&
        (services.selectedDiagram?.id !== target.id ||
          services.selectedDiagram.revision !== target.revision)));
  const status = committed
    ? "Diagram accepted"
    : saveState === "failed"
      ? "Draft save failed"
      : saveState === "saving"
        ? "Saving draft…"
        : saveState === "saved"
          ? recovered
            ? "Recovered draft · Saved locally"
            : "Draft saved locally"
          : "No changes";

  return createPortal(
    <dialog
      ref={modal.dialogRef}
      className="diagram-editor-dialog"
      data-dialog-phase={modal.phase}
      aria-label="Diagram editor"
      aria-busy={busy}
      style={modal.originStyle}
      {...modal.dialogProps}
    >
      <header className="diagram-editor-heading">
        <div>
          <h2>{target === undefined ? "New diagram" : "Edit diagram"}</h2>
          <span role="status" className="diagram-draft-status">
            {loaded ? status : "Loading draft…"}
          </span>
        </div>
        <div className="diagram-editor-actions">
          {!canApply && (
            <span className="diagram-commit-note">
              Draft authoring · Notebook placement unavailable
            </span>
          )}
          <DiagramExportMenu document={history.document} disabled={!loaded || !open} />
          <button ref={cancelRef} type="button" disabled={busy || !open} onClick={dismiss}>
            {committed ? "Close" : "Cancel"}
          </button>
          {committed ? (
            <button type="button" disabled={busy} onClick={() => void finish("clear-committed")}>
              Clear saved draft
            </button>
          ) : (
            <button
              type="button"
              className="diagram-primary-action"
              disabled={
                blocked ||
                readOnly ||
                !canApply ||
                !history.document.items.length ||
                (target !== undefined &&
                  openReservation !== undefined &&
                  baseRevision.current !== target.revision)
              }
              onClick={() => void finish("commit")}
              title={!canApply ? "Notebook placement is unavailable" : undefined}
            >
              {busy ? "Working…" : action}
            </button>
          )}
        </div>
      </header>
      {stale && (
        <div className="diagram-editor-notice" role="status">
          This draft was based on an earlier diagram revision. To reload, cancel and discard the
          draft before reopening the diagram.
          {services.drafts.saveAsNew && (
            <button
              type="button"
              disabled={!loaded || busy || !open}
              onClick={() => void saveAsNew()}
            >
              Save as new draft
            </button>
          )}
        </div>
      )}
      {reservationStatus && (
        <div
          className={
            reservationStatus === "Diagram reserved for editing"
              ? "visually-hidden"
              : "diagram-editor-notice"
          }
          role="status"
        >
          {reservationStatus}
        </div>
      )}
      {readOnly && (
        <div className="diagram-editor-notice" role="status">
          {services.allowOfflineDrafts
            ? "Page offline. You can edit and keep your local draft."
            : "Read-only access. You can keep your local draft."}
        </div>
      )}
      {error && (
        <div className="diagram-editor-notice" role="alert">
          {error}
          {!loaded && (
            <button
              type="button"
              onClick={() => {
                setError(undefined);
                setLoadAttempt((attempt) => attempt + 1);
              }}
            >
              Retry recovery
            </button>
          )}
        </div>
      )}
      {loaded && saveState === "failed" && (
        <div className="diagram-editor-notice" role="alert">
          Local draft storage failed. Keep this editor open until saving succeeds.{" "}
          <button type="button" disabled={busy} onClick={() => void save().catch(() => undefined)}>
            Retry save
          </button>
        </div>
      )}
      {loaded ? (
        <DiagramWorkspace
          document={history.document}
          library={services.library}
          libraryPreferences={services.libraryPreferences}
          connectorPreferences={services.connectorPreferences}
          onConnectorPreferencesChange={services.onConnectorPreferencesChange}
          targetId={targetId}
          disabled={blocked}
          canUndo={history.past.length > 0}
          canRedo={history.future.length > 0}
          commit={command}
          travel={travel}
        />
      ) : (
        <div className="diagram-editor-loading">
          {error ? "Draft recovery is required." : "Opening diagram…"}
        </div>
      )}
      <ConfirmationDialog
        open={confirmClose && open}
        title="Close diagram?"
        description="Keep your changes as a local draft to resume later, or discard this draft."
        cancelLabel="Continue editing"
        confirmLabel="Discard draft"
        alternative={{ label: "Keep draft", onSelect: () => void finish("keep") }}
        busy={busy}
        onCancel={() => setConfirmClose(false)}
        onConfirm={() => void finish("discard")}
      />
    </dialog>,
    document.body,
  );
}
