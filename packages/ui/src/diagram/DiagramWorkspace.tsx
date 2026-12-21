import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import {
  DIAGRAM_CATALOG_CATEGORIES,
  DIAGRAM_LIGHT_PALETTE,
  emptyDiagram,
  instantiateDiagramPreset,
  searchDiagramCatalog,
  type CanonicalPoint,
  type DiagramCatalogEntry,
  type DiagramCommand,
  type DiagramDocument,
} from "@squillpad/core-model";
import { randomId } from "../random-id";
import { diagramDrawing, DiagramPreview } from "./DiagramDrawing";

interface Camera {
  x: number;
  y: number;
  zoom: number;
}
const initialCamera: Camera = { x: -100, y: -100, zoom: 1 };

function zoomCamera(current: Camera, factor: number, x: number, y: number): Camera {
  const zoom = Math.min(4, Math.max(0.1, current.zoom * factor));
  return {
    zoom,
    x: current.x + x / current.zoom - x / zoom,
    y: current.y + y / current.zoom - y / zoom,
  };
}

const previewCache = new Map<string, DiagramDocument>();
function presetPreview(entry: DiagramCatalogEntry): DiagramDocument {
  let preview = previewCache.get(entry.id);
  if (preview === undefined) {
    preview = { ...emptyDiagram(), items: instantiateDiagramPreset(entry).items };
    previewCache.set(entry.id, preview);
  }
  return preview;
}

function itemName(item: DiagramDocument["items"][number]): string {
  if (item.kind === "connector") return item.label?.text.source || "Connector";
  return (
    item.labels.inside?.source ||
    item.labels.above?.source ||
    item.labels.below?.source ||
    (item.kind === "group" ? "Module group" : item.geometry.kind)
  );
}

interface Props {
  readonly document: DiagramDocument;
  readonly disabled: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly commit: (command: DiagramCommand) => boolean;
  readonly travel: (redo: boolean) => void;
}

export function DiagramWorkspace({ document, disabled, canUndo, canRedo, commit, travel }: Props) {
  const [query, setQuery] = useState("");
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [tool, setTool] = useState<"select" | "pan">("select");
  const [pending, setPending] = useState<DiagramCatalogEntry>();
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [camera, setCamera] = useState(initialCamera);
  const [grid, setGrid] = useState(true);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [panning, setPanning] = useState(false);
  const surfaceRef = useRef<SVGSVGElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const panRef = useRef<{ pointerId: number; x: number; y: number; camera: Camera } | undefined>(
    undefined,
  );
  const drawing = useMemo(() => diagramDrawing(document), [document]);
  const entries = useMemo(() => searchDiagramCatalog(query), [query]);
  const roots = document.items.filter((item) => item.parentId === null);
  const selected = roots.filter((item) => selection.includes(item.id));
  const selectedIds = selected.map((item) => item.id);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (surface === null) return;
    const measure = () =>
      setSize({
        width: Math.max(1, surface.clientWidth),
        height: Math.max(1, surface.clientHeight),
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(surface);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = surface.getBoundingClientRect();
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? surface.clientHeight
            : 1;
      if (event.ctrlKey || event.metaKey) {
        setCamera((current) =>
          zoomCamera(
            current,
            Math.exp(-event.deltaY * unit * 0.002),
            event.clientX - rect.left,
            event.clientY - rect.top,
          ),
        );
      } else {
        setCamera((current) => ({
          ...current,
          x: current.x + (event.deltaX * unit) / current.zoom,
          y: current.y + (event.deltaY * unit) / current.zoom,
        }));
      }
    };
    surface.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      surface.removeEventListener("wheel", wheel);
    };
  }, []);

  function worldAt(clientX: number, clientY: number): CanonicalPoint {
    const rect = surfaceRef.current!.getBoundingClientRect();
    return [
      camera.x + (clientX - rect.left) / camera.zoom,
      camera.y + (clientY - rect.top) / camera.zoom,
    ];
  }

  function zoomBy(factor: number, x = size.width / 2, y = size.height / 2) {
    setCamera((current) => zoomCamera(current, factor, x, y));
  }

  function fit() {
    if (document.items.length === 0) {
      setCamera(initialCamera);
      return;
    }
    const { left, top, right, bottom } = drawing.bounds;
    const zoom = Math.min(
      2,
      Math.max(
        0.1,
        Math.min(size.width / (right - left + 100), size.height / (bottom - top + 100)),
      ),
    );
    setCamera({
      zoom,
      x: (left + right) / 2 - size.width / (2 * zoom),
      y: (top + bottom) / 2 - size.height / (2 * zoom),
    });
  }

  function choose(entry: DiagramCatalogEntry) {
    setTool("select");
    setPending(entry);
    surfaceRef.current?.focus();
  }

  function place(point: CanonicalPoint) {
    if (disabled || !pending) return;
    const fragment = instantiateDiagramPreset(pending, {
      newId: () => randomId(),
      palette: DIAGRAM_LIGHT_PALETTE,
      transform: [1, 0, 0, 1, point[0], point[1]],
    });
    if (commit({ kind: "insert", items: fragment.items })) {
      setSelection([fragment.rootId]);
      setPending(undefined);
    }
  }

  function select(id: string, extend: boolean) {
    setSelection((current) =>
      extend
        ? current.includes(id)
          ? current.filter((item) => item !== id)
          : [...current, id]
        : [id],
    );
  }

  function remove() {
    if (!disabled && selectedIds.length && commit({ kind: "delete", ids: selectedIds }))
      setSelection([]);
  }

  function pointerDown(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    event.currentTarget.focus();
    if (
      tool === "pan" ||
      event.button === 1 ||
      (event.pointerType === "touch" &&
        !pending &&
        !(event.target as Element).closest("[data-diagram-item]"))
    ) {
      panRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, camera };
      event.currentTarget.setPointerCapture(event.pointerId);
      setPanning(true);
      return;
    }
    if (pending && !disabled) {
      place(worldAt(event.clientX, event.clientY));
      return;
    }
    const id = (event.target as Element).closest<SVGGElement>("[data-diagram-item]")?.dataset
      .diagramItem;
    if (id) select(id, event.shiftKey || event.ctrlKey || event.metaKey);
    else setSelection([]);
  }

  function pointerMove(event: PointerEvent<SVGSVGElement>) {
    const pan = panRef.current;
    if (pan?.pointerId !== event.pointerId) return;
    setCamera({
      ...pan.camera,
      x: pan.camera.x - (event.clientX - pan.x) / pan.camera.zoom,
      y: pan.camera.y - (event.clientY - pan.y) / pan.camera.zoom,
    });
  }

  function endPan(event: PointerEvent<SVGSVGElement>) {
    if (panRef.current?.pointerId !== event.pointerId) return;
    panRef.current = undefined;
    setPanning(false);
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as Element;
    if (
      event.nativeEvent.isComposing ||
      target.closest("input, textarea, [contenteditable='true']")
    )
      return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (key === "escape" && pending) {
      event.preventDefault();
      event.stopPropagation();
      setPending(undefined);
      return;
    }
    if (mod && key === "z") {
      if (!disabled) travel(event.shiftKey);
    } else if (mod && key === "y") {
      if (!disabled) travel(true);
    } else if (mod && key === "a") setSelection(roots.map((item) => item.id));
    else if (key === "/" && !mod) {
      setLibraryOpen(true);
      requestAnimationFrame(() => searchRef.current?.focus());
    } else if (key === "v" && !mod) {
      setTool("select");
      setPending(undefined);
    } else if (key === "h" && !mod) {
      setTool("pan");
      setPending(undefined);
    } else if (key === "+" || key === "=") zoomBy(1.2);
    else if (key === "-") zoomBy(1 / 1.2);
    else if (key === "0") fit();
    else if (key === "enter" && target === surfaceRef.current && pending)
      place([
        camera.x + size.width / (2 * camera.zoom),
        camera.y + size.height / (2 * camera.zoom),
      ]);
    else if (key === "delete" || key === "backspace") remove();
    else if (
      target === surfaceRef.current &&
      ["arrowleft", "arrowright", "arrowup", "arrowdown"].includes(key)
    ) {
      const step = event.shiftKey ? 10 : 1;
      const dx = key === "arrowleft" ? -step : key === "arrowright" ? step : 0;
      const dy = key === "arrowup" ? -step : key === "arrowdown" ? step : 0;
      if (selectedIds.length && !disabled && tool === "select")
        commit({ kind: "transform", ids: selectedIds, delta: [1, 0, 0, 1, dx, dy] });
      else
        setCamera((current) => ({
          ...current,
          x: current.x + (dx * 20) / current.zoom,
          y: current.y + (dy * 20) / current.zoom,
        }));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div className="diagram-workspace" onKeyDown={keyDown}>
      <div className="diagram-toolbar" role="toolbar" aria-label="Diagram tools">
        <div className="diagram-tool-group">
          <button
            type="button"
            aria-pressed={libraryOpen}
            onClick={() => setLibraryOpen(!libraryOpen)}
          >
            Library
          </button>
          <button
            type="button"
            aria-pressed={inspectorOpen}
            onClick={() => setInspectorOpen(!inspectorOpen)}
          >
            Inspector
          </button>
        </div>
        <div className="diagram-tool-group">
          <button
            type="button"
            aria-pressed={tool === "select"}
            title="Select (V)"
            onClick={() => {
              setTool("select");
              setPending(undefined);
            }}
          >
            Select
          </button>
          <button
            type="button"
            aria-pressed={tool === "pan"}
            title="Pan (H)"
            onClick={() => {
              setTool("pan");
              setPending(undefined);
            }}
          >
            Pan
          </button>
          <button type="button" disabled={disabled || !selectedIds.length} onClick={remove}>
            Delete
          </button>
        </div>
        <div className="diagram-tool-group">
          <button
            type="button"
            title="Undo (Ctrl/Cmd+Z)"
            disabled={disabled || !canUndo}
            onClick={() => travel(false)}
          >
            Undo
          </button>
          <button
            type="button"
            title="Redo (Ctrl/Cmd+Shift+Z)"
            disabled={disabled || !canRedo}
            onClick={() => travel(true)}
          >
            Redo
          </button>
        </div>
        <div className="diagram-tool-group diagram-zoom-tools">
          <button type="button" aria-pressed={grid} onClick={() => setGrid(!grid)}>
            Grid
          </button>
          <button type="button" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.2)}>
            −
          </button>
          <output aria-label="Zoom">{Math.round(camera.zoom * 100)}%</output>
          <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.2)}>
            +
          </button>
          <button type="button" title="Fit diagram (0)" onClick={fit}>
            Fit
          </button>
        </div>
      </div>
      <div
        className="diagram-editor-body"
        data-library={libraryOpen}
        data-inspector={inspectorOpen}
      >
        {libraryOpen && (
          <aside className="diagram-library" aria-label="Module library">
            <header>
              <h3>Module library</h3>
              <input
                ref={searchRef}
                type="search"
                aria-label="Search modules"
                placeholder="Search modules…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </header>
            <div className="diagram-library-results">
              {DIAGRAM_CATALOG_CATEGORIES.map((category) => {
                const matching = entries.filter((entry) => entry.category === category.id);
                return (
                  matching.length > 0 && (
                    <section key={category.id}>
                      <h4>{category.name}</h4>
                      <div className="diagram-preset-grid">
                        {matching.map((entry) => (
                          <button
                            key={entry.id}
                            type="button"
                            disabled={disabled}
                            aria-pressed={pending?.id === entry.id}
                            aria-label={entry.name}
                            title={entry.description}
                            onClick={() => choose(entry)}
                          >
                            <DiagramPreview document={presetPreview(entry)} />
                            <span>{entry.name}</span>
                          </button>
                        ))}
                      </div>
                    </section>
                  )
                );
              })}
              {entries.length === 0 && <p>No matching modules.</p>}
            </div>
          </aside>
        )}
        <div className="diagram-stage">
          <svg
            ref={surfaceRef}
            className="diagram-editor-surface"
            tabIndex={0}
            role="region"
            aria-label="Diagram drawing surface"
            data-tool={pending ? "place" : tool}
            data-panning={panning}
            viewBox={`${camera.x} ${camera.y} ${size.width / camera.zoom} ${size.height / camera.zoom}`}
            onPointerDown={pointerDown}
            onPointerMove={pointerMove}
            onPointerUp={endPan}
            onPointerCancel={endPan}
            onLostPointerCapture={endPan}
          >
            <defs>
              <pattern
                id="diagram-editor-grid"
                width="20"
                height="20"
                patternUnits="userSpaceOnUse"
              >
                <circle r="0.9" cx="0" cy="0" className="diagram-grid-dot" />
              </pattern>
            </defs>
            {grid && (
              <rect
                x={camera.x}
                y={camera.y}
                width={size.width / camera.zoom}
                height={size.height / camera.zoom}
                fill="url(#diagram-editor-grid)"
              />
            )}
            {drawing.parts}
            {selectedIds.map((id) => {
              const bounds = drawing.boundsByRoot.get(id);
              return (
                bounds && (
                  <rect
                    key={id}
                    className="diagram-selection-outline"
                    x={bounds.left - 4}
                    y={bounds.top - 4}
                    width={bounds.right - bounds.left + 8}
                    height={bounds.bottom - bounds.top + 8}
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="none"
                  />
                )
              );
            })}
          </svg>
          <div className="diagram-stage-status" role="status">
            {pending
              ? `Place ${pending.name} — click the canvas or press Enter. Escape cancels.`
              : `${selected.length ? `${selected.length} selected · ` : ""}${roots.length} ${roots.length === 1 ? "object" : "objects"} · ${tool === "pan" ? "Drag to pan" : "Select an object or choose a module"}`}
          </div>
        </div>
        {inspectorOpen && (
          <aside className="diagram-inspector" aria-label="Diagram inspector">
            <h3>Inspector</h3>
            {selected.length === 0 ? (
              <p>Select an object to inspect its properties.</p>
            ) : (
              <div className="diagram-properties">
                <h4>
                  {selected.length === 1
                    ? itemName(selected[0]!)
                    : `${selected.length} objects selected`}
                </h4>
                {selected.length === 1 &&
                  (() => {
                    const bounds = drawing.boundsByRoot.get(selected[0]!.id);
                    return (
                      bounds && (
                        <dl>
                          <dt>X</dt>
                          <dd>{Math.round(bounds.left)}</dd>
                          <dt>Y</dt>
                          <dd>{Math.round(bounds.top)}</dd>
                          <dt>Width</dt>
                          <dd>{Math.round(bounds.right - bounds.left)}</dd>
                          <dt>Height</dt>
                          <dd>{Math.round(bounds.bottom - bounds.top)}</dd>
                        </dl>
                      )
                    );
                  })()}
              </div>
            )}
            <h4>Objects</h4>
            <div className="diagram-object-list">
              {roots.map((item, index) => (
                <button
                  type="button"
                  key={item.id}
                  aria-pressed={selectedIds.includes(item.id)}
                  onClick={(event) =>
                    select(item.id, event.shiftKey || event.ctrlKey || event.metaKey)
                  }
                >
                  {itemName(item)} <small>#{index + 1}</small>
                </button>
              ))}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
