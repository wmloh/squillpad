import {
  countCanvasWork,
  isNativeDiagramMember,
  serializeCanonicalJson,
  layerIdOf,
  DEFAULT_LAYERS,
  orderedLayers,
  type CanvasLayer,
  type NativeDiagramMember,
} from "@squillpad/core-model";
import type { CanvasElementsChange } from "./canvas-element-changes";
import type {
  CanvasElement,
  MarkdownColorStyleLibrary,
  ProfileDrawingPalettes,
} from "@squillpad/core-model";

export interface PageSnapshot {
  readonly layers?: readonly CanvasLayer[];
  /** Discrete page slot IDs; inserting or removing a page is one undoable change. */
  readonly pageSlots?: readonly string[];
  readonly elements: readonly CanvasElement[];
  readonly sources: Readonly<Record<string, string>>;
  readonly imageData?: Readonly<Record<string, string>>;
}
interface Change {
  path: string[];
  before: unknown;
  after: unknown;
}
interface CanvasChange extends Change {
  /** Undefined applies to shared project/profile state; otherwise this is a page-local change. */
  pageId?: string;
}
interface CanvasEntry {
  changes: CanvasChange[];
  group?: string | undefined;
  time: number;
}
function omitDerivedHeight(this: Record<string, unknown>, key: string, item: unknown): unknown {
  // Markdown height is derived from rendered content.
  return key === "height" && this.kind === "markdown" ? undefined : item;
}

const serialize = (value: unknown) => {
  const work = globalThis.__squillpadCanvasMeasurement?.work;
  if (work === undefined) return JSON.stringify(value, omitDerivedHeight);
  let records = 0;
  let points = 0;
  const json = JSON.stringify(value, function (this: Record<string, unknown>, key, item: unknown) {
    if (item && typeof item === "object" && "kind" in item && "id" in item) records += 1;
    if (key === "points" && this.kind === "ink" && Array.isArray(item)) points += item.length;
    return omitDerivedHeight.call(this, key, item);
  });
  countCanvasWork(work, "history.recordsSerialized", records);
  countCanvasWork(work, "history.pointsSerialized", points);
  return json;
};
function attached(value: unknown): value is NativeDiagramMember {
  return (
    value !== null &&
    typeof value === "object" &&
    "kind" in value &&
    value.kind === "shape" &&
    "diagram" in value &&
    "groupId" in value &&
    isNativeDiagramMember(value as CanvasElement)
  );
}

function historyDiagramRecord(value: NativeDiagramMember) {
  const { revision: _revision, ...diagram } = value.diagram;
  return { ...value, diagram };
}

const equal = (a: unknown, b: unknown) => {
  if (a === b) return true;
  if (attached(a) && attached(b))
    return (
      serializeCanonicalJson(historyDiagramRecord(a)) ===
      serializeCanonicalJson(historyDiagramRecord(b))
    );
  return serialize(a) === serialize(b);
};
type MutableContainer = Record<string, unknown> | unknown[];
const container = (value: unknown): value is MutableContainer =>
  value !== null && typeof value === "object";
const valueAt = (value: MutableContainer, key: string): unknown =>
  Array.isArray(value) ? value[Number(key)] : value[key];
const setValueAt = (value: MutableContainer, key: string, item: unknown): void => {
  if (Array.isArray(value)) value[Number(key)] = item;
  else value[key] = item;
};
const deleteValueAt = (value: MutableContainer, key: string): void => {
  if (Array.isArray(value)) value[Number(key)] = undefined;
  else delete value[key];
};

function diff(before: unknown, after: unknown, path: string[] = []): Change[] {
  if (before === after) return [];
  if (attached(before) || attached(after))
    return equal(before, after) ? [] : [{ path, before, after }];
  if (container(before) && container(after)) {
    if (Array.isArray(before) !== Array.isArray(after)) return [{ path, before, after }];
    if (Array.isArray(before) && before.length !== (after as unknown[]).length) {
      return [{ path, before, after }];
    }
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) => {
      if (
        key === "height" &&
        valueAt(before, "kind") === "markdown" &&
        valueAt(after, "kind") === "markdown"
      )
        return [];
      return diff(valueAt(before, key), valueAt(after, key), [...path, key]);
    });
  }
  return [{ path, before, after }];
}
function state(snapshot: PageSnapshot) {
  return {
    layers: Object.fromEntries(
      (snapshot.layers ?? DEFAULT_LAYERS).map((layer) => [layer.id, layer]),
    ),
    elements: Object.fromEntries(snapshot.elements.map((element) => [element.id, element])),
    sources: snapshot.sources,
    pageSlots: snapshot.pageSlots ?? [],
  };
}

interface SharedHistoryValues {
  readonly markdownColorStyles: MarkdownColorStyleLibrary;
  readonly profileDrawingPalettes: ProfileDrawingPalettes;
}

type CanvasHistoryValues = SharedHistoryValues & Pick<PageSnapshot, "sources">;

export interface CanvasHistorySnapshot extends PageSnapshot, SharedHistoryValues {}

function mutationChanges(
  pageId: string,
  mutation: CanvasElementsChange,
  before: CanvasHistoryValues,
  after: CanvasHistoryValues,
): CanvasChange[] {
  const elements = ["page", "elements"];
  return [
    ...mutation.inserted.map((record) => ({
      pageId,
      path: [...elements, record.id],
      before: undefined,
      after: record,
    })),
    ...mutation.updated.flatMap(({ before, after }) =>
      diff(before, after, [...elements, after.id]).map((change) => ({ ...change, pageId })),
    ),
    ...mutation.removed.map((record) => ({
      pageId,
      path: [...elements, record.id],
      before: record,
      after: undefined,
    })),
    ...diff(before.sources, after.sources, ["page", "sources"]).map((change) => ({
      ...change,
      pageId,
    })),
    ...diff(before.markdownColorStyles, after.markdownColorStyles, ["markdownColorStyles"]),
    ...diff(before.profileDrawingPalettes, after.profileDrawingPalettes, [
      "profileDrawingPalettes",
    ]),
  ];
}

function canvasState(snapshot: CanvasHistorySnapshot) {
  return {
    page: state(snapshot),
    markdownColorStyles: snapshot.markdownColorStyles,
    profileDrawingPalettes: snapshot.profileDrawingPalettes,
  };
}

function canvasSnapshot(value: ReturnType<typeof canvasState>): CanvasHistorySnapshot {
  return {
    ...(equal(value.page.layers, { default: DEFAULT_LAYERS[0] })
      ? {}
      : { layers: orderedLayers(Object.values(value.page.layers)) }),
    elements: Object.values(value.page.elements),
    sources: value.page.sources,
    ...(value.page.pageSlots.length === 0 ? {} : { pageSlots: value.page.pageSlots }),
    markdownColorStyles: value.markdownColorStyles,
    profileDrawingPalettes: value.profileDrawingPalettes,
  };
}

function isGlobalCanvasPath(path: readonly string[]): boolean {
  return path[0] === "markdownColorStyles" || path[0] === "profileDrawingPalettes";
}

function canvasChanges(
  pageId: string,
  before: CanvasHistorySnapshot,
  after: CanvasHistorySnapshot,
): CanvasChange[] {
  return diff(canvasState(before), canvasState(after)).map((change) => ({
    ...change,
    ...(isGlobalCanvasPath(change.path) ? {} : { pageId }),
  }));
}

function entryAppliesToPage(entry: CanvasEntry, pageId: string): boolean {
  const pageIds = new Set(
    entry.changes
      .map((change) => change.pageId)
      .filter((value): value is string => value !== undefined),
  );
  return pageIds.size === 0 || (pageIds.size === 1 && pageIds.has(pageId));
}

function mergeCanvasChanges(target: CanvasChange[], changes: readonly CanvasChange[]): void {
  for (const change of changes) {
    const existing = target.find(
      (item) => item.pageId === change.pageId && equal(item.path, change.path),
    );
    if (existing) {
      if (!equal(existing.after, change.before)) existing.before = change.before;
      existing.after = change.after;
    } else target.push(change);
  }
}

/**
 * Session history combines the active page with shared project/profile settings.
 * Page changes remain scoped to their page, while style and palette changes are
 * available from every page in the same CanvasSession.
 */
export class CanvasHistory {
  private past: CanvasEntry[] = [];
  private future: CanvasEntry[] = [];

  canUndo(pageId: string): boolean {
    return this.findApplicableIndex(this.past, pageId) >= 0;
  }

  canRedo(pageId: string): boolean {
    return this.findApplicableIndex(this.future, pageId) >= 0;
  }

  record(
    pageId: string,
    before: CanvasHistorySnapshot,
    after: CanvasHistorySnapshot,
    group?: string,
    time = Date.now(),
  ): void {
    this.recordChanges(pageId, canvasChanges(pageId, before, after), group, time);
  }

  /** Records an element mutation with any accompanying source or shared-setting changes. */
  recordMutation(
    pageId: string,
    mutation: CanvasElementsChange,
    before: CanvasHistoryValues,
    after: CanvasHistoryValues,
    group?: string,
    time = Date.now(),
  ): void {
    this.recordChanges(pageId, mutationChanges(pageId, mutation, before, after), group, time);
  }

  recordMarkdownSource(
    pageId: string,
    id: string,
    before: string | undefined,
    after: string,
    time = Date.now(),
  ): void {
    if (before === after) return;
    this.recordChanges(
      pageId,
      [{ pageId, path: ["page", "sources", id], before, after }],
      `typing:${pageId}:${id}`,
      time,
    );
  }

  private recordChanges(
    pageId: string,
    changes: CanvasChange[],
    group: string | undefined,
    time: number,
  ): void {
    if (changes.length === 0) return;
    const previous = this.past.at(-1);
    if (group !== undefined && previous?.group === group && time - previous.time < 750) {
      mergeCanvasChanges(previous.changes, changes);
      previous.time = time;
    } else {
      this.past.push({ changes, group, time });
    }
    if (changes.some((change) => change.pageId === undefined)) {
      this.future = [];
    } else {
      this.future = this.future.filter(
        (entry) =>
          !entry.changes.some((change) => change.pageId === undefined || change.pageId === pageId),
      );
    }
  }

  undo(pageId: string, current: CanvasHistorySnapshot): CanvasHistorySnapshot {
    return this.apply(pageId, current, this.past, this.future);
  }

  redo(pageId: string, current: CanvasHistorySnapshot): CanvasHistorySnapshot {
    return this.apply(pageId, current, this.future, this.past);
  }

  /** Returns the snapshot an undo or redo would produce now, without changing history. */
  preview(pageId: string, current: CanvasHistorySnapshot, redo: boolean): CanvasHistorySnapshot {
    const entries = redo ? this.future : this.past;
    const entry = entries[this.findApplicableIndex(entries, pageId)];
    return entry === undefined ? current : applyEntry(entry, current).snapshot;
  }

  /** Prepare a guarded history step and advance that exact entry after host acknowledgement. */
  prepareTravel(pageId: string, current: CanvasHistorySnapshot, redo: boolean) {
    const from = redo ? this.future : this.past;
    const entry = from[this.findApplicableIndex(from, pageId)];
    if (!entry) return { snapshot: current, accept: () => undefined };
    const { snapshot, applied } = applyEntry(entry, current);
    return {
      snapshot,
      accept: () => {
        const entries = redo ? this.future : this.past;
        const index = entries.indexOf(entry);
        if (index < 0) return;
        entries.splice(index, 1);
        if (applied.length)
          (redo ? this.past : this.future).push({ changes: applied, time: Date.now() });
      },
    };
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }

  /** Image assets that an undo or redo on any page could bring back. */
  imageAssets(): Set<string> {
    const assets = new Set<string>();
    for (const entry of [...this.past, ...this.future]) {
      for (const change of entry.changes) {
        if (change.path.at(-1) === "asset") {
          for (const value of [change.before, change.after]) {
            if (typeof value === "string") assets.add(value);
          }
        }
        collectImageAssets(change.before, assets);
        collectImageAssets(change.after, assets);
      }
    }
    return assets;
  }

  private findApplicableIndex(entries: readonly CanvasEntry[], pageId: string): number {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (entryAppliesToPage(entries[index]!, pageId)) return index;
    }
    return -1;
  }

  private apply(
    pageId: string,
    current: CanvasHistorySnapshot,
    from: CanvasEntry[],
    to: CanvasEntry[],
  ): CanvasHistorySnapshot {
    const index = this.findApplicableIndex(from, pageId);
    if (index < 0) return current;
    const [entry] = from.splice(index, 1);
    if (entry === undefined) return current;
    const { snapshot, applied } = applyEntry(entry, current);
    if (applied.length > 0) to.push({ changes: applied, time: Date.now() });
    return snapshot;
  }
}

function collectImageAssets(value: unknown, assets: Set<string>): void {
  if (!container(value)) return;
  if (!Array.isArray(value) && value.kind === "image" && typeof value.asset === "string") {
    assets.add(value.asset);
  }
  for (const item of Object.values(value)) collectImageAssets(item, assets);
}

/** Reverts each change of an entry that still matches the current state. */
function applyEntry(
  entry: CanvasEntry,
  current: CanvasHistorySnapshot,
): { readonly snapshot: CanvasHistorySnapshot; readonly applied: CanvasChange[] } {
  const next = canvasState(current);
  // A history step involving a diagram must never revert only some of its native parts.
  for (const change of entry.changes) {
    if (!(attached(change.before) || attached(change.after))) continue;
    if (!equal(next.page.elements[change.path.at(-1)!], change.after))
      return { snapshot: current, applied: [] };
  }
  const applied: CanvasChange[] = [];
  const owned = new WeakSet<MutableContainer>([
    next,
    next.page,
    next.page.elements,
    next.page.layers,
  ]);
  for (const change of entry.changes) {
    let target: MutableContainer = next;
    const ancestors: [string, MutableContainer][] = [];
    for (const key of change.path.slice(0, -1)) {
      const child = valueAt(target, key);
      if (!container(child)) break;
      ancestors.push([key, child]);
      target = child;
    }
    if (ancestors.length !== change.path.length - 1) continue;
    const key = change.path.at(-1)!;
    if (!equal(valueAt(target, key), change.after)) continue;
    // Copy only the shared containers along the path of a change that passed its conflict check.
    target = next;
    for (const [parentKey, child] of ancestors) {
      let writable = child;
      if (!owned.has(child)) {
        writable = Array.isArray(child) ? [...child] : { ...child };
        setValueAt(target, parentKey, writable);
        owned.add(writable);
      }
      target = writable;
    }
    if (change.before === undefined) deleteValueAt(target, key);
    else setValueAt(target, key, change.before);
    applied.push({ ...change, before: change.after, after: change.before });
  }
  // A remote edit may have created a new dependency on a layer or removed its target.
  if (Object.values(next.page.elements).some((element) => !next.page.layers[layerIdOf(element)])) {
    return { snapshot: current, applied: [] };
  }
  return { snapshot: canvasSnapshot(next), applied };
}

/** Transient project session state survives page component unmounts. */
export class CanvasSession {
  readonly history = new CanvasHistory();
  clipboard: PageSnapshot | undefined;
}
