import {
  cloneElement,
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ClipboardEvent,
  type PointerEvent,
} from "react";
import {
  applyDiagramCommand,
  DIAGRAM_AUTHORING_SCALE,
  DIAGRAM_CATALOG,
  DEFAULT_DIAGRAM_LIBRARY_STATE,
  DEFAULT_DIAGRAM_CONNECTOR_PREFERENCES,
  DIAGRAM_CONNECTOR_TYPES,
  type DiagramConnectorPreferences,
  type DiagramConnectorType,
  chordFromKeyEvent,
  ariaKeyShortcuts,
  formatShortcutChord,
  type ShortcutCommandId,
  shortcutCommandsByChord,
  type DiagramLibraryState,
  type DiagramCatalogCategory,
  DIAGRAM_CATALOG_CATEGORIES,
  type DiagramModuleDefinition,
  DIAGRAM_LIGHT_PALETTE,
  emptyDiagram,
  instantiateDiagramPreset,
  searchDiagramCatalog,
  type CanonicalPoint,
  type DiagramCatalogEntry,
  diagramCatalogEntry,
  diagramTranslation,
  diagramShapeStyle,
  authoredDiagramStyle,
  DIAGRAM_IDENTITY,
  invertDiagramTransform,
  composeDiagramTransforms,
  transformDiagramPoint,
  diagramChildren,
  type DiagramBounds,
  type DiagramItem,
  type DiagramDocument,
  type DiagramCommand,
} from "@squillpad/core-model";
import {
  DiagramModuleActions,
  DiagramModuleManager,
  useDiagramModuleLibrary,
} from "./DiagramModuleLibrary";
import type { DiagramModuleLibrary, DiagramLibraryPreferences } from "./diagram-editor-services";
import { randomId } from "../random-id";
import { diagramDrawing, DiagramPreview } from "./DiagramDrawing";

import { ScrollFrame } from "../ScrollFrame";
import { Dropdown } from "../Dropdown";
import {
  SelectToolIcon,
  HandToolIcon,
  UndoIcon,
  RedoIcon,
  DeleteIcon,
  TextToolIcon,
} from "../canvas-tool-icons";
import { connectorIcon, DiagramToolIcon } from "./diagram-tool-icons";
import {
  isApplePlatform,
  shortcutAria,
  titleWithShortcut,
  useShortcutBindings,
} from "../keyboard-shortcut-context";
import { copyDiagramSelection, pasteDiagramSelection } from "./diagram-clipboard";
import { DiagramInspector } from "./DiagramInspector";
import { DiagramColorsMenu } from "./DiagramColors";
import { InspectorSection } from "./DiagramFields";
import { useConnections, Trace } from "./DiagramConnections";
import { insertion } from "./diagram-connections";
import { center, DIAGRAM_GRID_SIZE, snap, union, type Commit, type Guide } from "./diagram-layout";
import {
  Handles,
  previewDrag,
  polyGeometry,
  vertices,
  type Drag,
  type Preview,
} from "./DiagramGestures";
const sharedDiagramCommands = new Set<ShortcutCommandId>([
  "tool.select",
  "tool.pan",
  "tool.text",
  "edit.undo",
  "edit.redo",
  "edit.selectAll",
  "edit.duplicate",
  "edit.delete",
  "view.search",
]);

type Tool = "pan" | "select" | "polygon" | "polyline";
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

const previewCache = new WeakMap<DiagramCatalogEntry, DiagramDocument>();
function presetPreview(entry: DiagramCatalogEntry): DiagramDocument {
  let preview = previewCache.get(entry);
  if (preview === undefined) {
    const { items } = instantiateDiagramPreset(entry, { scale: DIAGRAM_AUTHORING_SCALE });
    preview = { ...emptyDiagram(), items };
    previewCache.set(entry, preview);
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

function itemKind(item: DiagramItem): string {
  return item.kind === "node" ? item.geometry.kind : item.kind;
}

interface Props {
  readonly document: DiagramDocument;
  readonly library?: DiagramModuleLibrary | undefined;
  readonly libraryPreferences?: DiagramLibraryPreferences | undefined;
  readonly connectorPreferences?: DiagramConnectorPreferences | undefined;
  readonly onConnectorPreferencesChange?:
    | ((preferences: DiagramConnectorPreferences) => void)
    | undefined;
  readonly targetId: string | null;
  readonly disabled: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly commit: Commit;
  readonly travel: (redo: boolean) => void;
}

export function DiagramWorkspace({
  document,
  library,
  libraryPreferences,
  connectorPreferences,
  onConnectorPreferencesChange,
  targetId,
  disabled,
  canUndo,
  canRedo,
  commit,
  travel,
}: Props) {
  const [query, setQuery] = useState("");
  const [localConnectorPreferences, setLocalConnectorPreferences] = useState(
    DEFAULT_DIAGRAM_CONNECTOR_PREFERENCES,
  );
  const connectorTypes = connectorPreferences ?? localConnectorPreferences;
  function changeConnectorTypes(next: DiagramConnectorPreferences) {
    setLocalConnectorPreferences(next);
    onConnectorPreferencesChange?.(next);
  }
  const [libraryState, setLibraryState] = useState(
    () => libraryPreferences?.read(targetId) ?? DEFAULT_DIAGRAM_LIBRARY_STATE,
  );
  const libraryStateRef = useRef(libraryState);
  const libraryOpen = libraryState.open;
  useEffect(() => {
    if (!libraryPreferences) return;
    let active = true;
    const before = libraryStateRef.current;
    void libraryPreferences.load(targetId).then((state) => {
      if (active && libraryStateRef.current === before) {
        libraryStateRef.current = state;
        setLibraryState(state);
      }
    });
    return () => {
      active = false;
    };
  }, [libraryPreferences, targetId]);

  function changeLibraryState(state: DiagramLibraryState) {
    libraryStateRef.current = state;
    setLibraryState(state);
    libraryPreferences?.save(targetId, state);
  }

  function setLibraryOpen(open: boolean) {
    if (libraryStateRef.current.open !== open)
      changeLibraryState({ ...libraryStateRef.current, open });
  }

  function toggleCategory(id: DiagramCatalogCategory) {
    const expanded = libraryStateRef.current.expandedCategories;
    changeLibraryState({
      ...libraryStateRef.current,
      expandedCategories: expanded.includes(id)
        ? expanded.filter((category) => category !== id)
        : [...expanded, id],
    });
  }

  const bindings = useShortcutBindings();
  const commandsByChord = useMemo(
    () =>
      new Map(
        [...shortcutCommandsByChord(bindings)].filter(([, command]) =>
          sharedDiagramCommands.has(command),
        ),
      ),
    [bindings],
  );
  function fixedShortcut(title: string, chord: string) {
    return commandsByChord.has(chord)
      ? { title }
      : {
          title: `${title} (${formatShortcutChord(chord, isApplePlatform())})`,
          "aria-keyshortcuts": ariaKeyShortcuts([chord]),
        };
  }
  const [spaceHeld, setSpaceHeld] = useState(false);
  const spaceHeldRef = useRef(false);
  useEffect(() => {
    const release = (event: Event) => {
      if (event.type === "keyup" && (event as globalThis.KeyboardEvent).code !== "Space") return;
      spaceHeldRef.current = false;
      setSpaceHeld(false);
    };
    window.addEventListener("keyup", release);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", release);
    };
  }, []);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [tool, setTool] = useState<Tool>("select");
  const [pending, setPending] = useState<DiagramCatalogEntry>();
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [camera, setCamera] = useState(initialCamera);
  const [grid, setGrid] = useState(true);
  const [darkPreview, setDarkPreview] = useState(
    () => globalThis.document.documentElement.dataset.theme === "dark",
  );
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [panning, setPanning] = useState(false);
  const surfaceRef = useRef<SVGSVGElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const panRef = useRef<{ pointerId: number; x: number; y: number; camera: Camera } | undefined>(
    undefined,
  );
  const [groupId, setGroup] = useState<string | null>(null);
  const group = document.items.find((i) => i.id === groupId && i.kind === "group");
  const scope = group?.id ?? null;
  const [labelPreview, setLabelPreview] = useState<{
    base: DiagramDocument;
    selection: readonly string[];
    document: DiagramDocument;
  }>();
  const renderedDocument =
    !disabled &&
    inspectorOpen &&
    labelPreview?.base === document &&
    labelPreview.selection === selection
      ? labelPreview.document
      : document;
  const drawing = useMemo(() => diagramDrawing(renderedDocument, scope), [renderedDocument, scope]);

  function previewEdit(edit?: DiagramCommand | DiagramCommand[]) {
    if (edit === undefined || disabled) {
      setLabelPreview(undefined);
      return;
    }
    try {
      const next = (Array.isArray(edit) ? edit : [edit]).reduce(applyDiagramCommand, document);
      setLabelPreview({ base: document, selection, document: next });
    } catch {
      // Invalid intermediate text is still editable. The committed change is validated on blur.
      setLabelPreview(undefined);
    }
  }
  useLayoutEffect(
    () => setLabelPreview(undefined),
    [document, selection, scope, inspectorOpen, disabled],
  );
  const [snapping, setSnapping] = useState({ grid: false, align: true, ports: true });
  const [points, setPoints] = useState<CanonicalPoint[]>([]);
  const [hover, setHover] = useState<{
    point: CanonicalPoint;
    guide: Guide;
    split?: ReturnType<typeof insertion>;
  }>();
  const [preview, setPreview] = useState<Preview>();
  const dragRef = useRef<Drag | undefined>(undefined);
  const libraryDrag = useRef<DiagramCatalogEntry | undefined>(undefined);
  const pasteSequence = useRef({ text: "", count: 0 });
  const draft = useMemo(
    () => (pending ? diagramDrawing(presetPreview(pending)) : undefined),
    [pending],
  );
  const drawingPath = tool === "polygon" || tool === "polyline";
  const minimum = tool === "polygon" ? 3 : 2;
  useLayoutEffect(() => {
    if (groupId && !group) setGroup(null);
    dragRef.current = undefined;
    setPreview(undefined);
  }, [document, groupId, group]);

  const custom = useDiagramModuleLibrary(library, libraryOpen);
  const [managing, setManaging] = useState<DiagramModuleDefinition | "new">();
  const entries = useMemo(
    () => searchDiagramCatalog(query, [...custom.entries, ...DIAGRAM_CATALOG]),
    [query, custom.entries],
  );
  const roots = useMemo(() => diagramChildren(document, scope), [document, scope]);
  const selected = useMemo(() => {
    const ids = new Set(selection);
    return roots.filter((item) => ids.has(item.id));
  }, [roots, selection]);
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
    surface.focus({ preventScroll: true });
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
      if (!spaceHeldRef.current) {
        setCamera((current) =>
          zoomCamera(
            current,
            Math.exp(-event.deltaY * unit * 0.0015),
            event.clientX - rect.left,
            event.clientY - rect.top,
          ),
        );
      } else {
        setCamera((current) => ({
          ...current,
          x:
            current.x +
            ((event.shiftKey ? event.deltaX || event.deltaY : event.deltaX) * unit) / current.zoom,
          y: current.y + ((event.shiftKey ? 0 : event.deltaY) * unit) / current.zoom,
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

  const box = selected.length
    ? union(selectedIds.map((id) => drawing.boundsByRoot.get(id)!))
    : undefined;
  const selectionBox = box
    ? union(
        selectedIds.map((id) => drawing.selectionBounds.get(id) ?? drawing.boundsByRoot.get(id)!),
      )
    : undefined;
  const single = selected.length === 1 ? selected[0] : undefined;
  const node = single?.kind === "node" ? single : undefined;
  const world = drawing.resolver.transforms;
  const inverse = scope ? invertDiagramTransform(world.get(scope)!) : DIAGRAM_IDENTITY;
  const connections = useConnections(
    document,
    roots,
    drawing,
    scope,
    single,
    camera.zoom,
    snapping.ports,
    snapping.align,
    disabled,
    diagramCatalogEntry(connectorTypes.active)!,
    commit,
    (id) => setSelection([id]),
  );
  const split = preview?.split ?? hover?.split;
  const guide = preview?.guide ?? hover?.guide;
  const portsOf = (items: readonly DiagramItem[], source = drawing) =>
    items.flatMap((i) =>
      i.kind === "connector"
        ? []
        : i.ports.map((port) => source.resolver.resolvePort(i.id, port.id).point),
    );
  const activePorts = portsOf(selected);
  function snapped(
    point: CanonicalPoint,
    bypass: boolean,
    exclude: string[] = [],
    bounds?: DiagramBounds,
    ports: CanonicalPoint[] = [],
  ) {
    if (bypass) {
      const free = { grid: false, align: false, ports: false };
      return snap(point, free, camera.zoom, [], [], bounds);
    }
    const excluded = new Set(exclude);
    const targets = roots.filter((i) => !excluded.has(i.id));
    return snap(
      point,
      snapping,
      camera.zoom,
      targets.map((i) => drawing.boundsByRoot.get(i.id)!),
      snapping.ports ? portsOf(targets) : [],
      bounds,
      ports,
    );
  }
  function fragmentAt(entry: DiagramCatalogEntry, at: CanonicalPoint) {
    return instantiateDiagramPreset(entry, {
      newId: randomId,
      scale: DIAGRAM_AUTHORING_SCALE,
      parentId: scope,
      transform: composeDiagramTransforms(inverse, diagramTranslation(...at)),
    });
  }
  function placement(entry: DiagramCatalogEntry, point: CanonicalPoint, bypass: boolean) {
    const source = entry === pending && draft ? draft : diagramDrawing(presetPreview(entry));
    const items = diagramChildren(presetPreview(entry), null);
    const hit = !bypass && !entry.connector && connections.targets.hitPath(point, camera.zoom);
    if (hit) {
      const [x, y] = center(source.boundsByRoot.get(items[0]!.id)!);
      // Half units keep an odd-sized module centered on the path.
      const at: CanonicalPoint = [
        Math.round((hit.point[0] - x) * 2) / 2,
        Math.round((hit.point[1] - y) * 2) / 2,
      ];
      const fragment = fragmentAt(entry, at);
      const split = insertion(document, hit, fragment.rootId, {
        kind: "insert",
        items: fragment.items,
      });
      if (split) return { point: at, guide: {}, split, fragment };
    }
    return {
      ...snapped(point, bypass, [], source.boundsByRoot.get(items[0]!.id), portsOf(items, source)),
      split: undefined,
      fragment: undefined,
    };
  }
  function reset(next: Tool = "select") {
    connections.cancel();
    setTool(next);
    setPending(undefined);
    setHover(undefined);
    setPoints([]);
    dragRef.current = undefined;
    setPreview(undefined);
    libraryDrag.current = undefined;
  }
  function enter(id: string | null) {
    reset();
    setGroup(id);
    setSelection([]);
    surfaceRef.current?.focus();
  }
  function exit() {
    if (group) {
      enter(group.parentId);
      setSelection([group.id]);
    }
  }
  function choose(entry: DiagramCatalogEntry) {
    reset();
    if (entry.connector) {
      connections.setPreset(entry);
      const type = connectorTypes.enabled.find((id) => id === entry.id);
      if (type && type !== connectorTypes.active)
        changeConnectorTypes({ ...connectorTypes, active: type });
    } else setPending(entry);
    surfaceRef.current?.focus();
  }
  function cycleConnector() {
    if (disabled) return;
    if (!connections.creating) {
      choose(diagramCatalogEntry(connectorTypes.active)!);
      return;
    }
    const enabled = DIAGRAM_CONNECTOR_TYPES.filter((type) => connectorTypes.enabled.includes(type));
    const current = enabled.findIndex(
      (type) => type === (connections.preset?.id ?? connectorTypes.active),
    );
    const active = enabled[(current + 1) % enabled.length]!;
    if (active !== connectorTypes.active) changeConnectorTypes({ ...connectorTypes, active });
    connections.setPreset(diagramCatalogEntry(active));
    surfaceRef.current?.focus();
  }
  function toggleConnectorType(type: DiagramConnectorType) {
    const enabled = DIAGRAM_CONNECTOR_TYPES.filter((id) =>
      id === type ? !connectorTypes.enabled.includes(id) : connectorTypes.enabled.includes(id),
    );
    if (!enabled.length) return;
    const active = enabled.includes(connectorTypes.active) ? connectorTypes.active : enabled[0]!;
    changeConnectorTypes({ enabled, active });
    if (connections.active && connections.preset?.id === type && !enabled.includes(type))
      connections.setPreset(diagramCatalogEntry(active));
  }
  function place(point: CanonicalPoint, bypass = false, entry = pending) {
    if (disabled || !entry) return;
    const result = placement(entry, point, bypass);
    const fragment = result.fragment ?? fragmentAt(entry, result.point);
    if (commit(result.split?.commands ?? { kind: "insert", items: fragment.items })) {
      setSelection([fragment.rootId]);
      setPending(entry);
      setHover(undefined);
      surfaceRef.current?.focus();
    }
  }
  function finishPath() {
    if (disabled || points.length < minimum) return;
    const id = randomId(),
      closed = tool === "polygon";
    const origin = points[0]!;
    const local = points.map(([x, y]): CanonicalPoint => [x - origin[0], y - origin[1]]);
    if (
      commit({
        kind: "insert",
        items: [
          {
            kind: "node",
            id,
            parentId: scope,
            transform: composeDiagramTransforms(inverse, diagramTranslation(...origin)),
            ports: [],
            labels: {},
            geometry: polyGeometry(local, closed),
            style: authoredDiagramStyle(
              diagramShapeStyle(DIAGRAM_LIGHT_PALETTE, closed ? DIAGRAM_LIGHT_PALETTE.fill : null),
              DIAGRAM_AUTHORING_SCALE,
            ),
          },
        ],
      })
    ) {
      setSelection([id]);
      setPoints([]);
      setHover(undefined);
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
    if (!event.isPrimary || (event.button !== 0 && event.button !== 1)) return;
    event.preventDefault();
    event.currentTarget.focus();
    const target = event.target as Element;
    const id = target.closest<SVGGElement>("[data-diagram-item]")?.dataset.diagramItem;
    const handle = target.getAttribute("data-handle");
    const point = worldAt(event.clientX, event.clientY);
    if (
      tool === "pan" ||
      event.button === 1 ||
      spaceHeldRef.current ||
      (event.pointerType === "touch" &&
        !pending &&
        !drawingPath &&
        !connections.active &&
        !target.matches("[data-port],[data-route]") &&
        !id &&
        !handle)
    ) {
      panRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, camera };
      event.currentTarget.setPointerCapture(event.pointerId);
      setPanning(true);
      return;
    }
    if (pending) {
      place(point, event.altKey);
      return;
    }
    if (drawingPath && !disabled) {
      const next = snapped(point, event.altKey);
      const last = points.at(-1);
      if (last && Math.hypot(next.point[0] - last[0], next.point[1] - last[1]) * camera.zoom < 3) {
        finishPath();
        return;
      }
      if (
        tool === "polygon" &&
        points.length >= 3 &&
        Math.hypot(next.point[0] - points[0]![0], next.point[1] - points[0]![1]) * camera.zoom < 7
      ) {
        finishPath();
        return;
      }
      setPoints([...points, next.point]);
      setHover(next);
      return;
    }
    if (connections.down(event, point)) return;
    const extend = event.shiftKey || event.ctrlKey || event.metaKey;
    if (id && extend) {
      select(id, true);
      return;
    }
    const ids = handle || (id && selectedIds.includes(id)) ? selectedIds : id ? [id] : [];
    setSelection(ids);
    if (disabled) return;
    dragRef.current = {
      pointerId: event.pointerId,
      start: point,
      ids,
      handle: handle ?? (id ? "move" : "marquee"),
      box: union(ids.map((id) => drawing.boundsByRoot.get(id)!)),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function motion(event: PointerEvent<SVGSVGElement>, drag: Drag) {
    const point = worldAt(event.clientX, event.clientY);
    if (Math.hypot(point[0] - drag.start[0], point[1] - drag.start[1]) * camera.zoom < 2) return;
    const result = previewDrag(
      drag,
      point,
      event.shiftKey,
      (p, b) => snapped(p, event.altKey, drag.ids, b, b ? activePorts : []),
      node,
      node ? world.get(node.id) : undefined,
    );
    if (
      !event.altKey &&
      drag.handle === "move" &&
      drag.ids.length === 1 &&
      result.delta &&
      result.command
    ) {
      const item = roots.find((i) => i.id === drag.ids[0]);
      if (
        item &&
        item.kind !== "connector" &&
        !(item.kind === "node" && item.geometry.kind === "junction")
      ) {
        const hit = connections.targets.hitPath(
          transformDiagramPoint(result.delta, center(drag.box)),
          camera.zoom,
        );
        if (hit) result.split = insertion(document, hit, item.id, result.command);
      }
    }
    return result;
  }
  function pointerMove(event: PointerEvent<SVGSVGElement>) {
    const pan = panRef.current;
    if (pan?.pointerId === event.pointerId) {
      setCamera({
        ...pan.camera,
        x: pan.camera.x - (event.clientX - pan.x) / pan.camera.zoom,
        y: pan.camera.y - (event.clientY - pan.y) / pan.camera.zoom,
      });
      return;
    }
    if (connections.active) {
      connections.move(event, worldAt(event.clientX, event.clientY));
      return;
    }
    const drag = dragRef.current;
    if (drag?.pointerId === event.pointerId) setPreview(motion(event, drag));
    else if (pending || drawingPath) {
      const point = worldAt(event.clientX, event.clientY);
      setHover(pending ? placement(pending, point, event.altKey) : snapped(point, event.altKey));
    }
  }
  function endPan(event: PointerEvent<SVGSVGElement>) {
    if (panRef.current?.pointerId === event.pointerId) {
      panRef.current = undefined;
      setPanning(false);
      return;
    }
    connections.up(event, worldAt(event.clientX, event.clientY));
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    dragRef.current = undefined;
    setPreview(undefined);
    if (event.type !== "pointerup" || disabled) return;
    const result = motion(event, drag);
    if (result?.command) commit(result.split?.commands ?? result.command);
    const m = result?.marquee;
    if (m)
      setSelection(
        roots
          .filter((i) => {
            const b = drawing.boundsByRoot.get(i.id)!;
            return b.left >= m.left && b.right <= m.right && b.top >= m.top && b.bottom <= m.bottom;
          })
          .map((i) => i.id),
      );
  }
  function duplicate() {
    if (disabled || !selectedIds.length) return;
    const copies = new Map<string, string>();
    if (
      commit({
        kind: "duplicate",
        ids: selectedIds,
        newId: (id) => {
          const copy = randomId();
          copies.set(id, copy);
          return copy;
        },
        delta: diagramTranslation(20, 20),
      })
    )
      setSelection(selectedIds.flatMap((id) => copies.get(id) ?? []));
  }

  function groupSelection() {
    if (disabled || selectedIds.length < 2) return;
    const id = randomId();
    if (
      commit({
        kind: "group",
        ids: selectedIds,
        group: {
          kind: "group",
          id,
          parentId: scope,
          transform: DIAGRAM_IDENTITY,
          ports: [],
          labels: {},
        },
      })
    )
      setSelection([id]);
  }

  function ungroupSelection() {
    if (disabled || single?.kind !== "group") return;
    if (commit({ kind: "ungroup", id: single.id }))
      setSelection(diagramChildren(document, single.id).map((item) => item.id));
  }

  function stackSelection(front: boolean) {
    if (disabled || !selectedIds.length) return;
    const others = roots.filter((item) => !selectedIds.includes(item.id)).map((item) => item.id);
    commit({
      kind: "reorder",
      parentId: scope,
      ids: front ? [...others, ...selectedIds] : [...selectedIds, ...others],
    });
  }

  function clipboard(event: ClipboardEvent<HTMLDivElement>) {
    const target = event.target as Element;
    if (target.closest("input, textarea, select, [contenteditable]") || event.defaultPrevented)
      return;
    if (event.type === "paste") {
      if (disabled) return;
      const text = event.clipboardData.getData("text/plain");
      const count = pasteSequence.current.text === text ? pasteSequence.current.count + 1 : 0;
      const offset = count * 20;
      const items = pasteDiagramSelection(
        text,
        [
          camera.x + size.width / (2 * camera.zoom) + offset,
          camera.y + size.height / (2 * camera.zoom) + offset,
        ],
        scope,
        inverse,
      );
      if (!items) return;
      event.preventDefault();
      event.stopPropagation();
      if (commit({ kind: "insert", items })) {
        pasteSequence.current = { text, count };
        reset();
        setSelection(items.filter((item) => item.parentId === scope).map((item) => item.id));
        surfaceRef.current?.focus();
      }
      return;
    }
    if (!selectedIds.length || (event.type === "cut" && disabled)) return;
    event.clipboardData.setData("text/plain", copyDiagramSelection(document, selectedIds));
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "cut") remove();
  }

  function focusSearch() {
    setLibraryOpen(true);
    requestAnimationFrame(() => {
      searchRef.current?.focus();
      searchRef.current?.select();
    });
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as Element;
    if (
      event.nativeEvent.isComposing ||
      target.closest(
        "input, textarea, select, [contenteditable], [role='combobox'], [role='listbox']",
      )
    )
      return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const chord = chordFromKeyEvent(event.nativeEvent);
    const command = chord === undefined ? undefined : commandsByChord.get(chord);
    const plain = !mod && !event.altKey && !event.shiftKey;
    if (event.defaultPrevented) return;
    if (event.code === "Space" && !mod && !event.altKey && target === surfaceRef.current) {
      event.preventDefault();
      event.stopPropagation();
      spaceHeldRef.current = true;
      setSpaceHeld(true);
      return;
    }
    if (
      key === "escape" &&
      (connections.active ||
        connections.suggestion ||
        pending ||
        drawingPath ||
        dragRef.current ||
        group)
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (connections.active || connections.suggestion || pending || drawingPath || dragRef.current)
        reset();
      else exit();
      return;
    }
    if (drawingPath && key === "enter" && target === surfaceRef.current) {
      event.preventDefault();
      finishPath();
      return;
    }
    if (drawingPath && (key === "backspace" || key === "delete" || command === "edit.undo")) {
      event.preventDefault();
      setPoints(points.slice(0, -1));
      return;
    }
    if (
      !connections.active &&
      key === "enter" &&
      target === surfaceRef.current &&
      single?.kind === "group" &&
      !pending
    ) {
      enter(single.id);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (command === "edit.undo" || command === "edit.redo") {
      if (!disabled) travel(command === "edit.redo");
    } else if (command === "edit.selectAll") setSelection(roots.map((item) => item.id));
    else if (command === "edit.duplicate") duplicate();
    else if (command === "edit.delete") remove();
    else if (command === "view.search" || (plain && key === "/")) focusSearch();
    else if (command === "tool.select") {
      reset();
      surfaceRef.current?.focus();
    } else if (command === "tool.pan") {
      reset("pan");
      surfaceRef.current?.focus();
    } else if (command === "tool.text") {
      if (!disabled) choose(diagramCatalogEntry("text")!);
    } else if (mod && !event.altKey && key === "g") {
      if (event.shiftKey) ungroupSelection();
      else groupSelection();
    } else if (plain && key === "c") {
      if (!event.repeat) cycleConnector();
    } else if (plain && key === "p") {
      if (!disabled) reset("polygon");
    } else if (plain && key === "l") {
      if (!disabled) reset("polyline");
    } else if (chord === "Shift+L") setLibraryOpen(!libraryOpen);
    else if (chord === "Shift+I") setInspectorOpen(!inspectorOpen);
    else if (plain && key === "[") stackSelection(false);
    else if (plain && key === "]") stackSelection(true);
    else if (!mod && !event.altKey && (key === "+" || key === "=")) zoomBy(1.2);
    else if (plain && key === "-") zoomBy(1 / 1.2);
    else if (plain && key === "0") fit();
    else if (plain && key === "1") zoomBy(1 / camera.zoom);
    else if (key === "enter" && target === surfaceRef.current && pending)
      place(
        [camera.x + size.width / (2 * camera.zoom), camera.y + size.height / (2 * camera.zoom)],
        event.altKey,
      );
    else if (
      !mod &&
      !event.altKey &&
      target === surfaceRef.current &&
      ["arrowleft", "arrowright", "arrowup", "arrowdown"].includes(key)
    ) {
      const step = event.shiftKey ? 10 : 1;
      const dx = key === "arrowleft" ? -step : key === "arrowright" ? step : 0;
      const dy = key === "arrowup" ? -step : key === "arrowdown" ? step : 0;
      if (
        selectedIds.length &&
        !disabled &&
        tool === "select" &&
        !spaceHeldRef.current &&
        !pending &&
        !connections.active
      )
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
    <div
      className="diagram-workspace"
      data-preview-theme={darkPreview ? "dark" : "light"}
      onKeyDown={keyDown}
      onCopy={clipboard}
      onCut={clipboard}
      onPaste={clipboard}
    >
      <div className="diagram-toolbar" role="toolbar" aria-label="Diagram tools">
        <div className="tool-group diagram-tool-group">
          <button
            type="button"
            aria-pressed={libraryOpen}
            {...fixedShortcut("Toggle module library", "Shift+L")}
            onClick={() => setLibraryOpen(!libraryOpen)}
            aria-label="Library"
          >
            <DiagramToolIcon name="library" />
          </button>
          <button
            type="button"
            aria-pressed={inspectorOpen}
            {...fixedShortcut("Toggle inspector", "Shift+I")}
            onClick={() => setInspectorOpen(!inspectorOpen)}
            aria-label="Inspector"
          >
            <DiagramToolIcon name="inspector" />
          </button>
        </div>
        <div className="tool-group diagram-tool-group">
          <button
            type="button"
            aria-pressed={tool === "select" && !connections.active && !pending}
            title={titleWithShortcut("Select", bindings, "tool.select")}
            aria-keyshortcuts={shortcutAria(bindings, "tool.select")}
            onClick={() => {
              reset();
              surfaceRef.current?.focus();
            }}
            aria-label="Select"
          >
            <SelectToolIcon />
          </button>
          <button
            type="button"
            aria-pressed={tool === "pan"}
            title={titleWithShortcut("Pan", bindings, "tool.pan")}
            aria-keyshortcuts={shortcutAria(bindings, "tool.pan")}
            onClick={() => {
              reset("pan");
              surfaceRef.current?.focus();
            }}
            aria-label="Pan"
          >
            <HandToolIcon />
          </button>
          <button
            disabled={disabled}
            aria-pressed={connections.active}
            {...fixedShortcut(
              `Connect: ${(connections.preset ?? diagramCatalogEntry(connectorTypes.active)!).name} · ${connections.creating ? "Click to cycle" : "Click to activate"}`,
              "C",
            )}
            onClick={cycleConnector}
            aria-label="Connect"
          >
            <DiagramToolIcon
              name={connectorIcon(connections.preset?.id ?? connectorTypes.active)}
            />
          </button>
          <Dropdown<DiagramConnectorType>
            className="diagram-connector-types"
            ariaLabel="Connector types"
            title="Choose which connector types to cycle through"
            value={undefined}
            placeholder="Types"
            selectedValues={connectorTypes.enabled}
            options={DIAGRAM_CONNECTOR_TYPES.map((id) => ({
              value: id,
              label: diagramCatalogEntry(id)!.name,
              disabled: connectorTypes.enabled.length === 1 && connectorTypes.enabled.includes(id),
            }))}
            onChange={toggleConnectorType}
            disabled={disabled}
          />
          {(["polygon", "polyline"] as const).map((t) => (
            <button
              key={t}
              disabled={disabled}
              aria-pressed={tool === t}
              aria-label={t === "polygon" ? "Polygon" : "Polyline"}
              {...fixedShortcut(
                t === "polygon" ? "Polygon" : "Polyline",
                t === "polygon" ? "P" : "L",
              )}
              onClick={() => {
                reset(t);
                surfaceRef.current?.focus();
              }}
            >
              <DiagramToolIcon name={t} />
            </button>
          ))}
          <button
            disabled={disabled}
            aria-pressed={pending?.id === "text"}
            title={titleWithShortcut("Add text", bindings, "tool.text")}
            aria-keyshortcuts={shortcutAria(bindings, "tool.text")}
            onClick={() => choose(diagramCatalogEntry("text")!)}
            aria-label="Add text"
          >
            <TextToolIcon />
          </button>
          {drawingPath && (
            <button
              className="diagram-text-action"
              disabled={disabled || points.length < minimum}
              onClick={finishPath}
            >
              Finish
            </button>
          )}
          {group && (
            <button className="diagram-text-action" onClick={exit}>
              Exit group
            </button>
          )}
          <button
            type="button"
            disabled={disabled || !selectedIds.length}
            title={titleWithShortcut("Delete", bindings, "edit.delete")}
            aria-keyshortcuts={shortcutAria(bindings, "edit.delete")}
            onClick={remove}
            aria-label="Delete"
          >
            <DeleteIcon />
          </button>
        </div>
        <div className="tool-group diagram-tool-group">
          <button
            type="button"
            title={titleWithShortcut("Undo", bindings, "edit.undo")}
            aria-keyshortcuts={shortcutAria(bindings, "edit.undo")}
            disabled={disabled || !canUndo}
            onClick={() => travel(false)}
            aria-label="Undo"
          >
            <UndoIcon />
          </button>
          <button
            type="button"
            title={titleWithShortcut("Redo", bindings, "edit.redo")}
            aria-keyshortcuts={shortcutAria(bindings, "edit.redo")}
            disabled={disabled || !canRedo}
            onClick={() => travel(true)}
            aria-label="Redo"
          >
            <RedoIcon />
          </button>
        </div>
        <div className="tool-group diagram-tool-group">
          {(["grid", "align", "ports"] as const).map((key) => (
            <button
              key={key}
              aria-pressed={snapping[key]}
              aria-label={
                key === "grid" ? "Snap grid" : key === "align" ? "Snap edges" : "Snap ports"
              }
              title={`Snap ${key === "align" ? "edges" : key} (hold Alt to bypass)`}
              onClick={() => setSnapping({ ...snapping, [key]: !snapping[key] })}
            >
              <DiagramToolIcon
                name={key === "grid" ? "snap-grid" : key === "align" ? "snap-align" : "snap-ports"}
              />
            </button>
          ))}
        </div>
        <div className="tool-group diagram-tool-group">
          <DiagramColorsMenu document={document} commit={commit} disabled={disabled} />
        </div>
        <div className="tool-group diagram-tool-group diagram-zoom-tools">
          <button
            type="button"
            aria-pressed={darkPreview}
            onClick={() => setDarkPreview(!darkPreview)}
            title="Switch the diagram and module previews between light and dark backgrounds"
            aria-label="Dark view"
          >
            <DiagramToolIcon name="dark" />
          </button>
          <button
            type="button"
            aria-pressed={grid}
            title="Show grid"
            onClick={() => setGrid(!grid)}
            aria-label="Grid"
          >
            <DiagramToolIcon name="grid" />
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            title="Zoom out (-)"
            onClick={() => zoomBy(1 / 1.2)}
          >
            <DiagramToolIcon name="zoom-out" />
          </button>
          <output aria-label="Zoom">{Math.round(camera.zoom * 100)}%</output>
          <button
            type="button"
            aria-label="Zoom in"
            title="Zoom in (+)"
            onClick={() => zoomBy(1.2)}
          >
            <DiagramToolIcon name="zoom-in" />
          </button>
          <button
            type="button"
            {...fixedShortcut("Fit diagram", "0")}
            onClick={fit}
            aria-label="Fit"
          >
            <DiagramToolIcon name="fit" />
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
              <div className="diagram-library-heading">
                <h3>Module library</h3>
                {library && !managing && (
                  <DiagramModuleActions
                    disabled={disabled}
                    document={document}
                    selection={selectedIds}
                    loading={custom.loading}
                    refresh={custom.refresh}
                    manageNew={() => setManaging("new")}
                  />
                )}
              </div>
              <input
                ref={searchRef}
                type="search"
                aria-label="Search modules"
                placeholder="Search modules…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter" && query.trim() && entries[0] && !disabled) {
                    event.preventDefault();
                    event.stopPropagation();
                    choose(entries[0]);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    if (query) setQuery("");
                    else surfaceRef.current?.focus();
                  }
                }}
                title="Enter selects the first result. Escape clears search or returns to the drawing"
              />
            </header>
            {library && (
              <DiagramModuleManager
                service={library}
                disabled={disabled}
                document={document}
                selection={selectedIds}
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
                {DIAGRAM_CATALOG_CATEGORIES.map((category) => {
                  const matching = entries.filter((entry) => entry.category === category.id);
                  const searching = query.trim().length > 0;
                  const expanded =
                    searching || libraryState.expandedCategories.includes(category.id);
                  return (
                    matching.length > 0 && (
                      <section key={category.id}>
                        <h4>
                          <button
                            type="button"
                            className="diagram-library-category"
                            aria-expanded={expanded}
                            aria-controls={`diagram-category-${category.id}`}
                            disabled={searching}
                            onClick={() => toggleCategory(category.id)}
                          >
                            {category.name}
                            <DiagramToolIcon name="chevron" />
                          </button>
                        </h4>
                        <div
                          id={`diagram-category-${category.id}`}
                          className="diagram-preset-grid"
                          hidden={!expanded}
                        >
                          {expanded &&
                            matching.map((entry) => (
                              <div className="diagram-preset-tile" key={entry.id}>
                                <button
                                  key={entry.id}
                                  type="button"
                                  disabled={disabled}
                                  aria-pressed={(pending ?? connections.preset)?.id === entry.id}
                                  aria-label={entry.name}
                                  title={entry.description}
                                  onClick={(event) => {
                                    // Pointer capture also sends the synthetic click after a drop to this button.
                                    const rect = event.currentTarget.getBoundingClientRect();
                                    if (
                                      event.detail === 0 ||
                                      (event.clientX >= rect.left &&
                                        event.clientX <= rect.right &&
                                        event.clientY >= rect.top &&
                                        event.clientY <= rect.bottom)
                                    )
                                      choose(entry);
                                  }}
                                  onPointerDown={(event) => {
                                    if (event.button === 0 && event.isPrimary) {
                                      connections.cancel();
                                      libraryDrag.current = entry;
                                      event.currentTarget.setPointerCapture(event.pointerId);
                                    }
                                  }}
                                  onPointerMove={(event) => {
                                    if (libraryDrag.current !== entry) return;
                                    const rect = surfaceRef.current!.getBoundingClientRect();
                                    if (
                                      event.clientX < rect.left ||
                                      event.clientX > rect.right ||
                                      event.clientY < rect.top ||
                                      event.clientY > rect.bottom
                                    ) {
                                      setHover(undefined);
                                      return;
                                    }
                                    setPending(entry);
                                    setTool("select");
                                    setPoints([]);
                                    setHover(
                                      placement(
                                        entry,
                                        worldAt(event.clientX, event.clientY),
                                        event.altKey,
                                      ),
                                    );
                                  }}
                                  onPointerUp={(event) => {
                                    if (libraryDrag.current !== entry) return;
                                    libraryDrag.current = undefined;
                                    const rect = surfaceRef.current!.getBoundingClientRect();
                                    if (
                                      event.clientX >= rect.left &&
                                      event.clientX <= rect.right &&
                                      event.clientY >= rect.top &&
                                      event.clientY <= rect.bottom
                                    ) {
                                      event.currentTarget.releasePointerCapture(event.pointerId);
                                      place(
                                        worldAt(event.clientX, event.clientY),
                                        event.altKey,
                                        entry,
                                      );
                                    } else if (pending === entry) reset();
                                  }}
                                  onPointerCancel={() => reset()}
                                >
                                  <DiagramPreview document={presetPreview(entry)} />
                                  <span>{entry.name}</span>
                                </button>
                                {entry.category === "custom" && library && (
                                  <button
                                    type="button"
                                    disabled={disabled}
                                    aria-label={`Manage ${entry.name}`}
                                    onClick={() =>
                                      setManaging(
                                        custom.definitions.find((def) => def.id === entry.id),
                                      )
                                    }
                                  >
                                    Manage
                                  </button>
                                )}
                              </div>
                            ))}
                        </div>
                      </section>
                    )
                  );
                })}
                {entries.length === 0 && <p>No matching modules.</p>}
              </div>
            </ScrollFrame>
          </aside>
        )}
        <div className="diagram-stage">
          <svg
            ref={surfaceRef}
            className="diagram-editor-surface"
            tabIndex={0}
            role="region"
            aria-label="Diagram drawing surface"
            data-tool={connections.active ? "connect" : pending ? "place" : tool}
            data-panning={panning}
            data-space-pan={spaceHeld}
            viewBox={`${camera.x} ${camera.y} ${size.width / camera.zoom} ${size.height / camera.zoom}`}
            onPointerLeave={() => {
              setHover(undefined);
              connections.leave();
            }}
            onDoubleClick={(event) => {
              const id = event.currentTarget.ownerDocument
                .elementFromPoint(event.clientX, event.clientY)
                ?.closest<SVGGElement>("[data-diagram-item]")?.dataset.diagramItem;
              if (
                tool === "select" &&
                !connections.active &&
                !pending &&
                roots.some((i) => i.id === id && i.kind === "group")
              )
                enter(id!);
            }}
            onPointerDown={pointerDown}
            onContextMenu={(event) => {
              if (
                !connections.active &&
                !pending &&
                !drawingPath &&
                tool === "select" &&
                !dragRef.current
              )
                return;
              event.preventDefault();
              if (connections.drawing) connections.cancelGesture();
              else if (drawingPath && points.length) {
                setPoints([]);
                setHover(undefined);
              } else reset();
              surfaceRef.current?.focus();
            }}
            onPointerMove={pointerMove}
            onPointerUp={endPan}
            onPointerCancel={endPan}
            onLostPointerCapture={endPan}
          >
            <defs>
              <pattern
                id="diagram-editor-grid"
                width={DIAGRAM_GRID_SIZE}
                height={DIAGRAM_GRID_SIZE}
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
            {preview?.delta
              ? drawing.parts.map((part, index) =>
                  selectedIds.includes(drawing.partRoots[index]!)
                    ? cloneElement(part, { transform: `matrix(${preview.delta!.join(" ")})` })
                    : part,
                )
              : drawing.parts}
            {hover && draft && (
              <g
                pointerEvents="none"
                opacity="0.55"
                transform={`translate(${hover.point.join(" ")})`}
              >
                {draft.parts}
              </g>
            )}
            {drawingPath && (
              <polyline
                className="diagram-sketch"
                points={[...points, ...(hover ? [hover.point] : [])]
                  .map((p) => p.join(","))
                  .join(" ")}
              />
            )}
            {preview?.vertices && (
              <polyline
                className="diagram-sketch"
                points={preview.vertices.map((p) => p.join(",")).join(" ")}
              />
            )}
            {preview?.marquee && (
              <rect
                className="diagram-sketch"
                x={preview.marquee.left}
                y={preview.marquee.top}
                width={preview.marquee.right - preview.marquee.left}
                height={preview.marquee.bottom - preview.marquee.top}
              />
            )}
            {guide?.x !== undefined && (
              <line
                className="diagram-guide"
                x1={guide.x}
                x2={guide.x}
                y1={camera.y}
                y2={camera.y + size.height / camera.zoom}
              />
            )}
            {guide?.y !== undefined && (
              <line
                className="diagram-guide"
                y1={guide.y}
                y2={guide.y}
                x1={camera.x}
                x2={camera.x + size.width / camera.zoom}
              />
            )}
            {split && (
              <g data-split={split.id} pointerEvents="none">
                {split.paths.map((path, i) => (
                  <Trace key={i} path={path} />
                ))}
              </g>
            )}
            {!preview &&
              !pending &&
              !drawingPath &&
              tool === "select" &&
              connections.overlay(selectedIds)}
            {tool === "select" &&
              !connections.active &&
              single?.kind !== "connector" &&
              !pending &&
              !disabled &&
              box &&
              !preview && (
                <>
                  <Handles
                    box={box}
                    outline={selectionBox!}
                    zoom={camera.zoom}
                    points={
                      node
                        ? vertices(node).map((p) => transformDiagramPoint(world.get(node.id)!, p))
                        : []
                    }
                  />
                </>
              )}
            <g transform={preview?.delta ? `matrix(${preview.delta.join(" ")})` : undefined}>
              {selectedIds.map((id) => {
                const bounds = drawing.selectionBounds.get(id) ?? drawing.boundsByRoot.get(id);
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
            </g>
          </svg>
          <div className="diagram-stage-status" role="status">
            {split
              ? "Drop to split connector · Alt keeps it separate · Escape cancels"
              : (connections.status ??
                (drawingPath
                  ? "Click vertices · Enter or double-click to finish · Backspace removes a point · Right-click cancels"
                  : pending
                    ? `Place ${pending.name} — click the canvas or press Enter. Right-click exits.`
                    : `${selected.length ? `${selected.length} selected · ` : ""}${roots.length} ${roots.length === 1 ? "object" : "objects"} · ${tool === "pan" ? "Drag to pan" : "Wheel zoom · Middle drag or Space+drag pan · Alt bypasses snaps"}`))}
          </div>
        </div>
        {inspectorOpen && (
          <ScrollFrame className="diagram-inspector-frame" scrollbar>
            <aside className="diagram-inspector" aria-label="Diagram inspector">
              <header>
                <h3>
                  {single
                    ? itemName(single)
                    : selected.length
                      ? `${selected.length} objects`
                      : "Diagram"}
                </h3>
                {single && <small>{itemKind(single)}</small>}
              </header>
              {selected.length === 0 ? (
                <p>Select an object to edit its properties.</p>
              ) : (
                <div className="diagram-properties">
                  <DiagramInspector
                    key={selectedIds.join(",")}
                    document={document}
                    selected={selected}
                    bounds={drawing.boundsByRoot}
                    zoom={camera.zoom}
                    world={world}
                    suggest={connections.suggest}
                    suggestion={connections.suggestion}
                    commit={commit}
                    previewEdit={previewEdit}
                    enter={enter}
                    duplicate={duplicate}
                    groupSelection={groupSelection}
                    ungroupSelection={ungroupSelection}
                    stackSelection={stackSelection}
                    disabled={disabled}
                  />
                </div>
              )}
              <InspectorSection
                title="Objects"
                hint="Everything at this level of the diagram. Click to select, or Shift-click for several"
              >
                <div className="diagram-object-list">
                  {roots.map((item, index) => (
                    <button
                      type="button"
                      key={item.id}
                      aria-pressed={selectedIds.includes(item.id)}
                      onClick={(event) => {
                        reset();
                        select(item.id, event.shiftKey || event.ctrlKey || event.metaKey);
                      }}
                    >
                      {itemName(item)} <small>#{index + 1}</small>
                    </button>
                  ))}
                </div>
              </InspectorSection>
            </aside>
          </ScrollFrame>
        )}
      </div>
    </div>
  );
}
