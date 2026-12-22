import { useEffect, useMemo, useRef, useState } from "react";
import {
  captureDiagramModule,
  diagramModuleCatalogEntry,
  type DiagramDocument,
  type DiagramModuleDefinition,
} from "@squillpad/core-model";
import { randomId } from "../random-id";
import type { DiagramModuleLibrary } from "./diagram-editor-services";
import { IconButton } from "./DiagramFields";

export function useDiagramModuleLibrary(service: DiagramModuleLibrary | undefined, open: boolean) {
  const cached = useRef(new Map<string, DiagramModuleDefinition>());
  const [definitions, setDefinitions] = useState<readonly DiagramModuleDefinition[]>([]);
  const [error, setError] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!service || !open) return;
    let active = true;
    setLoading(true);
    void service
      .list()
      .then((summaries) =>
        Promise.all(
          summaries.map((summary) => {
            const existing = cached.current.get(summary.id);
            return existing?.revision === summary.revision ? existing : service.load(summary.id);
          }),
        ),
      )
      .then(
        (values) => {
          if (active) {
            cached.current = new Map(values.map((value) => [value.id, value]));
            setDefinitions(values);
            setLoading(false);
            setError(undefined);
          }
        },
        (reason) => {
          if (active) {
            setLoading(false);
            setError(reason instanceof Error ? reason.message : "Could not load custom modules");
          }
        },
      );
    return () => {
      active = false;
    };
  }, [service, open, refresh]);
  const entries = useMemo(() => definitions.map(diagramModuleCatalogEntry), [definitions]);
  return { definitions, entries, loading, error, refresh: () => setRefresh((value) => value + 1) };
}

const canSaveAsModule = (document: DiagramDocument, selection: readonly string[]) =>
  selection.some((id) =>
    document.items.some((item) => item.id === id && item.kind !== "connector"),
  );

/** Library heading actions: capture the selection as a custom module, or reload the catalog. */
export function DiagramModuleActions({
  disabled,
  document,
  selection,
  loading,
  refresh,
  manageNew,
}: {
  disabled: boolean;
  document: DiagramDocument;
  selection: readonly string[];
  loading: boolean;
  refresh: () => void;
  manageNew: () => void;
}) {
  const canCapture = canSaveAsModule(document, selection);
  return (
    <div className="diagram-icon-row">
      <IconButton
        icon="save-module"
        name="Save selection as module"
        title={
          canCapture
            ? "Save selection as module"
            : "Save selection as module. Select at least one shape or group first"
        }
        disabled={disabled || !canCapture}
        onClick={manageNew}
      />
      <IconButton icon="refresh" name="Refresh library" disabled={loading} onClick={refresh} />
    </div>
  );
}

export function DiagramModuleManager({
  service,
  disabled,
  document,
  selection,
  definitions,
  loading,
  error,
  refresh,
  managing,
  setManaging,
}: {
  service: DiagramModuleLibrary;
  disabled: boolean;
  document: DiagramDocument;
  selection: readonly string[];
  definitions: readonly DiagramModuleDefinition[];
  loading: boolean;
  error: string | undefined;
  refresh: () => void;
  managing: DiagramModuleDefinition | "new" | undefined;
  setManaging: (value: DiagramModuleDefinition | "new" | undefined) => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const canCapture = canSaveAsModule(document, selection);
  useEffect(() => {
    setName(managing && managing !== "new" ? managing.name : "");
    setConfirmDelete(false);
    setFailure(undefined);
  }, [managing]);
  const previous = managing && managing !== "new" ? managing : undefined;
  const stale =
    previous &&
    !definitions.some((value) => value.id === previous.id && value.revision === previous.revision);
  async function change(action: "save" | "rename" | "delete") {
    if (busy || disabled || stale) return;
    setBusy(true);
    setFailure(undefined);
    try {
      if (action === "save")
        await service.save(name, captureDiagramModule(document, selection, randomId), previous);
      else if (action === "rename" && previous) await service.rename(previous, name);
      else if (action === "delete" && previous) await service.delete(previous);
      setManaging(undefined);
      refresh();
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : "Module operation failed");
      refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="diagram-module-manager">
      {managing && (
        <section aria-label="Manage custom module">
          <label>
            Module name
            <input
              value={name}
              maxLength={128}
              disabled={disabled || busy || !!stale}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {previous && (
            <span>
              {stale
                ? "Module changed. Close and reopen management to use the current revision."
                : "Existing instances keep their own editable contents."}
            </span>
          )}
          {confirmDelete ? (
            <div className="diagram-actions">
              <button
                type="button"
                disabled={disabled || busy || !!stale}
                onClick={() => void change("delete")}
              >
                Confirm delete module
              </button>
              <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>
                Keep module
              </button>
            </div>
          ) : (
            <div className="diagram-actions">
              {previous && (
                <button
                  type="button"
                  disabled={disabled || busy || !!stale || !name.trim() || name === previous.name}
                  onClick={() => void change("rename")}
                >
                  Rename module
                </button>
              )}
              <button
                type="button"
                disabled={disabled || busy || !!stale || !canCapture || !name.trim()}
                onClick={() => void change("save")}
              >
                {previous ? "Replace with selection" : "Save module"}
              </button>
              {previous && (
                <button
                  type="button"
                  disabled={disabled || busy || !!stale}
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete module
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => setManaging(undefined)}>
                Cancel management
              </button>
            </div>
          )}
        </section>
      )}
      {loading && <span>Loading custom modules…</span>}
      {(failure || error) && <p role="alert">{failure || error}</p>}
    </div>
  );
}
