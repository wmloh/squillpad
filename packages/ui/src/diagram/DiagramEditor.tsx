import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  commitDiagramCommands,
  createDiagramHistory,
  emptyDiagram,
  redoDiagram,
  undoDiagram,
  type DiagramCommand,
  type DiagramHistory,
} from "@squillpad/core-model";
import { ConfirmationDialog } from "../ConfirmationDialog";
import { useModalDialog } from "../useModalDialog";
import { DiagramWorkspace } from "./DiagramWorkspace";
import type {
  DiagramDraft,
  DiagramEditorServices,
  DiagramEditTarget,
} from "./diagram-editor-services";

interface Props {
  readonly open: boolean;
  readonly services: DiagramEditorServices;
  readonly target: DiagramEditTarget | undefined;
  readonly readOnly: boolean;
  readonly trigger: () => HTMLElement | null;
  readonly onClose: () => void;
  readonly onClosed: () => void;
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
    if (!loaded || readOnly || operationInProgress.current || committed) return false;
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
    if (!loaded || readOnly || operationInProgress.current || committed) return;
    update(redo ? redoDiagram(historyRef.current) : undoDiagram(historyRef.current));
  }

  async function finish(action: "keep" | "discard" | "commit" | "clear-committed") {
    if (operationInProgress.current) return;
    if (
      action === "commit" &&
      (readOnly || !services.commit || !loaded || !historyRef.current.document.items.length)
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
        await services.commit!(currentDraft(), targetId);
        accepted = true;
        setCommitted(true);
      }
      if (action !== "keep") await services.drafts.discard(targetId);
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

  function dismiss() {
    if (operationInProgress.current) return;
    if (committed) {
      void finish("clear-committed");
      return;
    }
    if (dirty) setConfirmClose(true);
    else onClose();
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
  const blocked = !loaded || busy || readOnly || committed || !open;
  if (!modal.visible) return null;

  const action = target === undefined ? "Insert" : "Apply";
  const stale = target !== undefined && baseRevision.current !== target.revision;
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
          {services.commit === undefined && (
            <span className="diagram-commit-note">
              Draft authoring · Notebook placement unavailable
            </span>
          )}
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
              disabled={blocked || !services.commit || !history.document.items.length}
              onClick={() => void finish("commit")}
              title={
                services.commit === undefined ? "Notebook placement is unavailable" : undefined
              }
            >
              {busy ? "Working…" : action}
            </button>
          )}
        </div>
      </header>
      {stale && (
        <div className="diagram-editor-notice" role="status">
          This draft was based on an earlier diagram revision. Apply requires a revision check.
        </div>
      )}
      {readOnly && (
        <div className="diagram-editor-notice" role="status">
          Read-only access. You can keep your local draft.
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
