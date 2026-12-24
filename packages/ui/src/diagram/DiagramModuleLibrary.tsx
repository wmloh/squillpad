import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DOMAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  captureDiagramModule,
  DEFAULT_DIAGRAM_LIBRARY_STATE,
  DIAGRAM_AUTHORING_SCALE,
  DIAGRAM_CATALOG,
  DIAGRAM_CATALOG_CATEGORIES,
  diagramCatalogEntry,
  diagramModuleCatalogEntry,
  emptyDiagram,
  instantiateDiagramPreset,
  searchDiagramCatalog,
  type DiagramCatalogCategory,
  type DiagramCatalogEntry,
  type DiagramDocument,
  type DiagramLibraryState,
  type DiagramModuleDefinition,
} from "@squillpad/core-model";
import { ScrollFrame } from "../ScrollFrame";
import { randomId } from "../random-id";
import type { DiagramLibraryPreferences, DiagramModuleLibrary } from "./diagram-editor-services";
import { DiagramPreview } from "./DiagramDrawing";
import { IconButton } from "./DiagramFields";
import {
  readRecentModules,
  withRecentModule,
  writeRecentModules,
  type RecentModules,
} from "./diagram-recent-modules";
import { DiagramToolIcon } from "./diagram-tool-icons";

function useCustomModules(service: DiagramModuleLibrary | undefined, open: boolean) {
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
function DiagramModuleActions({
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

function DiagramModuleManager({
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

const previewCache = new WeakMap<DiagramCatalogEntry, DiagramDocument>();
export function presetPreview(entry: DiagramCatalogEntry): DiagramDocument {
  let preview = previewCache.get(entry);
  if (preview === undefined) {
    const { items } = instantiateDiagramPreset(entry, { scale: DIAGRAM_AUTHORING_SCALE });
    preview = { ...emptyDiagram(), items };
    previewCache.set(entry, preview);
  }
  return preview;
}

export function pointerWithin(event: MouseEvent, element: Element): boolean {
  const rect = element.getBoundingClientRect();
  return (
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom
  );
}

/** Library state that outlives the panel, so closing it keeps the search and loaded modules. */
export function useDiagramLibrary(
  service: DiagramModuleLibrary | undefined,
  preferences: DiagramLibraryPreferences | undefined,
  targetId: string | null,
) {
  const [state, setState] = useState(
    () => preferences?.read(targetId) ?? DEFAULT_DIAGRAM_LIBRARY_STATE,
  );
  const stateRef = useRef(state);
  useEffect(() => {
    if (!preferences) return;
    let active = true;
    const before = stateRef.current;
    void preferences.load(targetId).then((loaded) => {
      if (active && stateRef.current === before) {
        stateRef.current = loaded;
        setState(loaded);
      }
    });
    return () => {
      active = false;
    };
  }, [preferences, targetId]);

  function changeState(next: DiagramLibraryState) {
    stateRef.current = next;
    setState(next);
    preferences?.save(targetId, next);
  }

  function setOpen(open: boolean) {
    if (stateRef.current.open !== open) changeState({ ...stateRef.current, open });
  }

  function toggleCategory(id: DiagramCatalogCategory) {
    const expanded = stateRef.current.expandedCategories;
    changeState({
      ...stateRef.current,
      expandedCategories: expanded.includes(id)
        ? expanded.filter((category) => category !== id)
        : [...expanded, id],
    });
  }

  const [recent, setRecent] = useState(readRecentModules);
  function changeRecent(next: RecentModules) {
    setRecent(next);
    writeRecentModules(next);
  }
  function remember(entry: DiagramCatalogEntry) {
    changeRecent(withRecentModule(recent, entry.id));
  }

  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  function focusSearch() {
    setOpen(true);
    requestAnimationFrame(() => {
      searchRef.current?.focus();
      searchRef.current?.select();
    });
  }

  const custom = useCustomModules(service, state.open);
  const [managing, setManaging] = useState<DiagramModuleDefinition | "new">();
  const entries = useMemo(
    () => searchDiagramCatalog(query, [...custom.entries, ...DIAGRAM_CATALOG]),
    [query, custom.entries],
  );
  // Deleted or not yet loaded custom modules are skipped.
  const recentEntries = recent.ids.flatMap(
    (id) => custom.entries.find((entry) => entry.id === id) ?? diagramCatalogEntry(id) ?? [],
  );
  return {
    open: state.open,
    setOpen,
    expandedCategories: state.expandedCategories,
    toggleCategory,
    query,
    setQuery,
    searchRef,
    focusSearch,
    entries,
    custom,
    managing,
    setManaging,
    recentEntries,
    recentExpanded: recent.expanded,
    toggleRecent: () => changeRecent({ ...recent, expanded: !recent.expanded }),
    remember,
  };
}

export type ModuleTileDrag = Pick<
  DOMAttributes<HTMLButtonElement>,
  "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel"
>;

export function DiagramLibraryPanel({
  service,
  library,
  disabled,
  document,
  selection,
  activeId,
  choose,
  tileDrag,
  leaveSearch,
}: {
  service: DiagramModuleLibrary | undefined;
  library: ReturnType<typeof useDiagramLibrary>;
  disabled: boolean;
  document: DiagramDocument;
  selection: readonly string[];
  /** The module or connector being placed. */
  activeId: string | undefined;
  choose: (entry: DiagramCatalogEntry) => void;
  tileDrag: (entry: DiagramCatalogEntry) => ModuleTileDrag;
  leaveSearch: () => void;
}) {
  const { query, setQuery, entries, custom, managing, setManaging, recentEntries } = library;
  const searching = query.trim().length > 0;

  function tile(entry: DiagramCatalogEntry, manageable = true) {
    return (
      <div className="diagram-preset-tile" key={entry.id}>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={activeId === entry.id}
          aria-label={entry.name}
          title={entry.description}
          onClick={(event) => {
            // Pointer capture also sends the synthetic click after a drop to this button.
            if (event.detail === 0 || pointerWithin(event, event.currentTarget)) choose(entry);
          }}
          {...tileDrag(entry)}
        >
          <DiagramPreview document={presetPreview(entry)} />
          <span>{entry.name}</span>
        </button>
        {manageable && entry.category === "custom" && service && (
          <button
            type="button"
            disabled={disabled}
            aria-label={`Manage ${entry.name}`}
            onClick={() => setManaging(custom.definitions.find((def) => def.id === entry.id))}
          >
            Manage
          </button>
        )}
      </div>
    );
  }

  return (
    <aside className="diagram-library" aria-label="Module library">
      <header>
        <div className="diagram-library-heading">
          <h3>Module library</h3>
          {service && !managing && (
            <DiagramModuleActions
              disabled={disabled}
              document={document}
              selection={selection}
              loading={custom.loading}
              refresh={custom.refresh}
              manageNew={() => setManaging("new")}
            />
          )}
        </div>
        <input
          ref={library.searchRef}
          type="search"
          aria-label="Search modules"
          placeholder="Search modules…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" && searching && entries[0] && !disabled) {
              event.preventDefault();
              event.stopPropagation();
              choose(entries[0]);
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              if (query) setQuery("");
              else leaveSearch();
            }
          }}
          title="Enter selects the first result. Escape clears search or returns to the drawing"
        />
      </header>
      {service && (
        <DiagramModuleManager
          service={service}
          disabled={disabled}
          document={document}
          selection={selection}
          definitions={custom.definitions}
          loading={custom.loading}
          error={custom.error}
          refresh={custom.refresh}
          managing={managing}
          setManaging={setManaging}
        />
      )}
      <ScrollFrame className="diagram-library-frame" scrollbar>
        <div className="diagram-library-results">
          {!searching && recentEntries.length > 0 && (
            <LibrarySection
              id="recent"
              name="Recently used"
              expanded={library.recentExpanded}
              toggle={library.toggleRecent}
              tiles={() => recentEntries.map((entry) => tile(entry, false))}
            />
          )}
          {DIAGRAM_CATALOG_CATEGORIES.map((category) => {
            const matching = entries.filter((entry) => entry.category === category.id);
            return (
              matching.length > 0 && (
                <LibrarySection
                  key={category.id}
                  id={category.id}
                  name={category.name}
                  expanded={searching || library.expandedCategories.includes(category.id)}
                  disabled={searching}
                  toggle={() => library.toggleCategory(category.id)}
                  tiles={() => matching.map((entry) => tile(entry))}
                />
              )
            );
          })}
          {entries.length === 0 && <p>No matching modules.</p>}
        </div>
      </ScrollFrame>
    </aside>
  );
}

function LibrarySection({
  id,
  name,
  expanded,
  disabled = false,
  toggle,
  tiles,
}: {
  id: string;
  name: string;
  expanded: boolean;
  disabled?: boolean;
  toggle: () => void;
  /** Called only while expanded, so collapsed previews are not built. */
  tiles: () => ReactNode;
}) {
  return (
    <section>
      <h4>
        <button
          type="button"
          className="diagram-library-category"
          aria-expanded={expanded}
          aria-controls={`diagram-category-${id}`}
          disabled={disabled}
          onClick={toggle}
        >
          {name}
          <DiagramToolIcon name="chevron" />
        </button>
      </h4>
      <div id={`diagram-category-${id}`} className="diagram-preset-grid" hidden={!expanded}>
        {expanded && tiles()}
      </div>
    </section>
  );
}
