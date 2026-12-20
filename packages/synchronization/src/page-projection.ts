import {
  boardNoteIds,
  compareElementStacking,
  countCanvasWork,
  DEFAULT_LAYER,
  elementsByZ,
  layerIdOf,
  validateCanvasContent,
  validateCanvasRecord,
  type CanvasLayer,
  type CanvasRecord,
  type JsonValue,
} from "@squillpad/core-model";
import * as Y from "yjs";
import type { SynchronizedPageContent } from "./index.js";
import {
  assembleLayers,
  formatValidationIssues,
  fromShared,
  layerMap,
  pageSlotArray,
  readPageSlots,
  equalJson,
  layerTakeKey,
  markdown,
  objects,
  recordFromShared,
  sharedPointCount,
} from "./shared-page.js";

export interface PageDocumentChanges {
  readonly recordIds: ReadonlySet<string>;
  readonly layerIds: ReadonlySet<string>;
  readonly sourceIds: ReadonlySet<string>;
}

type PendingChanges = Record<keyof PageDocumentChanges, Set<string>>;

/** Collects root map keys and nested edits by owning ID, then notifies once per transaction. */
export function observePageChanges(
  document: Y.Doc,
  listener: (changes: PageDocumentChanges) => void,
): () => void {
  const pending = new WeakMap<Y.Transaction, PendingChanges>();
  const observers = [
    [objects(document), "recordIds"],
    [layerMap(document), "layerIds"],
    [markdown(document), "sourceIds"],
  ] as const;
  const dispose = observers.map(([map, field]) => {
    const collect = (events: Y.YEvent<Y.AbstractType<unknown>>[], transaction: Y.Transaction) => {
      let changes = pending.get(transaction);
      if (changes === undefined) {
        changes = { recordIds: new Set(), layerIds: new Set(), sourceIds: new Set() };
        pending.set(transaction, changes);
      }
      for (const event of events) {
        if (event.target === map && event instanceof Y.YMapEvent) {
          for (const key of event.keysChanged) {
            if (typeof key === "string") changes[field].add(key);
          }
        } else {
          const id = event.path[0];
          if (typeof id === "string") changes[field].add(id);
        }
      }
    };
    map.observeDeep(collect);
    return () => map.unobserveDeep(collect);
  });
  const slots = pageSlotArray(document);
  const collectSlots = (_event: Y.YArrayEvent<string>, transaction: Y.Transaction) => {
    if (!pending.has(transaction))
      pending.set(transaction, { recordIds: new Set(), layerIds: new Set(), sourceIds: new Set() });
  };
  slots.observe(collectSlots);
  const flush = (transaction: Y.Transaction) => {
    const changes = pending.get(transaction);
    if (changes !== undefined) listener(changes);
  };
  document.on("afterTransaction", flush);
  return () => {
    document.off("afterTransaction", flush);
    slots.unobserve(collectSlots);
    for (const stop of dispose) stop();
  };
}

interface ProjectedRecord {
  readonly record: CanvasRecord;
  readonly notes: readonly string[];
  fallback?: CanvasRecord;
}

interface PageProjection {
  readonly records: ReadonlyMap<string, ProjectedRecord>;
  readonly layers: ReadonlyMap<string, JsonValue>;
  readonly sourceKinds: ReadonlyMap<string, "note" | "block">;
  readonly content: SynchronizedPageContent;
}

/** Creates a projection scoped to one document and publishes only complete, valid views. */
export function observePageProjection(
  document: Y.Doc,
  publish: (content: SynchronizedPageContent) => void,
): { read: () => SynchronizedPageContent | undefined; refresh: () => void; dispose: () => void } {
  let state: PageProjection | undefined;
  let incomplete: PendingChanges | undefined;
  let disposed = false;
  const project = (changes?: PageDocumentChanges) => {
    if (disposed) return;
    if (changes !== undefined && incomplete !== undefined) {
      for (const key of ["recordIds", "layerIds", "sourceIds"] as const) {
        for (const id of changes[key]) incomplete[key].add(id);
      }
    }
    const previous = state?.content;
    try {
      state = projectPage(
        document,
        changes === undefined ? undefined : state,
        changes === undefined ? undefined : (incomplete ?? changes),
      );
    } catch {
      // Retry all unprojected IDs together after the missing pieces arrive.
      if (changes !== undefined) {
        incomplete ??= {
          recordIds: new Set(changes.recordIds),
          layerIds: new Set(changes.layerIds),
          sourceIds: new Set(changes.sourceIds),
        };
      }
      return;
    }
    incomplete = undefined;
    if (state.content !== previous) publish(state.content);
  };
  const disposeObserver = observePageChanges(document, project);
  return {
    read: () => (incomplete === undefined ? state?.content : undefined),
    refresh: () => {
      // A healthy projection already includes every observed reconnect update.
      if (state === undefined || incomplete !== undefined) project();
    },
    dispose: () => {
      disposed = true;
      state = undefined;
      incomplete = undefined;
      disposeObserver();
    },
  };
}

function projectPage(
  document: Y.Doc,
  previous: PageProjection | undefined,
  changes: PageDocumentChanges | undefined,
): PageProjection {
  const objectMap = objects(document);
  const layerRecords = layerMap(document);
  const recordIds = previous === undefined ? objectMap.keys() : (changes?.recordIds ?? []);
  const layerIds = previous === undefined ? layerRecords.keys() : (changes?.layerIds ?? []);
  const work = globalThis.__squillpadCanvasMeasurement?.work;
  if (work !== undefined) countCanvasWork(work, "projection.materializations", 1);
  const records = projectEntries(previous?.records, recordIds, objectMap, (shared) => {
    if (work !== undefined) {
      countCanvasWork(work, "projection.recordsDecoded", 1);
      countCanvasWork(work, "projection.pointsDecoded", sharedPointCount(shared.get("points")));
    }
    const valid = validateCanvasRecord(recordFromShared(shared));
    if (!valid.success) throw new Error(formatValidationIssues(valid.issues));
    const record = valid.data;
    return { record, notes: record.kind === "board" ? boardNoteIds(record) : [] };
  });
  const layers = projectEntries(previous?.layers, layerIds, layerRecords, (shared) => {
    if (work !== undefined) countCanvasWork(work, "projection.layersDecoded", 1);
    return fromShared(shared);
  });
  const canvasLayers =
    layers === previous?.layers
      ? previous.content.layers
      : validateLayers(layers, previous?.content.layers, changes?.layerIds);
  const sourceKinds =
    records === previous?.records ? previous.sourceKinds : collectSourceKinds(records);

  const affectedSources = new Set(changes?.sourceIds);
  if (previous === undefined) {
    for (const id of sourceKinds.keys()) affectedSources.add(id);
  } else if (sourceKinds !== previous.sourceKinds) {
    for (const id of changes?.recordIds ?? []) {
      for (const entry of [previous.records.get(id), records.get(id)]) {
        if (entry?.record.kind === "markdown") affectedSources.add(entry.record.id);
        for (const note of entry?.notes ?? []) affectedSources.add(note);
      }
    }
  }
  const sources = projectSources(document, previous, sourceKinds, affectedSources, changes);
  const stableLayers =
    previous !== undefined && sameLayerIds(previous.content.layers, canvasLayers);
  const appendedId =
    changes?.recordIds.size === 1 ? changes.recordIds.values().next().value : undefined;
  const canvas =
    records === previous?.records && stableLayers
      ? previous.content.canvas
      : ((stableLayers && appendedId !== undefined
          ? appendProjectedRecord(previous, records, canvasLayers, appendedId)
          : undefined) ?? projectCanvas(records, canvasLayers, previous?.content.canvas));

  const slots = readPageSlots(document);
  const pageSlots = equalJson(slots, previous?.content.pageSlots)
    ? previous?.content.pageSlots
    : slots;
  if (pageSlots !== previous?.content.pageSlots) {
    const valid = validateCanvasContent([], undefined, pageSlots);
    if (!valid.success) throw new Error(formatValidationIssues(valid.issues));
  }
  if (
    canvas === previous?.content.canvas &&
    canvasLayers === previous.content.layers &&
    sources === previous.content.markdown &&
    pageSlots === previous.content.pageSlots
  ) {
    return { records, layers, sourceKinds, content: previous.content };
  }
  return {
    records,
    layers,
    sourceKinds,
    content: {
      canvas,
      markdown: sources,
      ...(canvasLayers === undefined ? {} : { layers: canvasLayers }),
      ...(pageSlots === undefined ? {} : { pageSlots }),
    },
  };
}

function projectEntries<Value>(
  previous: ReadonlyMap<string, Value> | undefined,
  ids: Iterable<string>,
  shared: Y.Map<Y.Map<unknown>>,
  decode: (value: Y.Map<unknown>) => Value,
): ReadonlyMap<string, Value> {
  let next: Map<string, Value> | undefined;
  for (const id of ids) {
    const value = shared.get(id);
    next ??= new Map(previous);
    if (value === undefined) next.delete(id);
    else next.set(id, decode(value));
  }
  return next ?? previous ?? new Map();
}

function validateLayers(
  layers: ReadonlyMap<string, JsonValue>,
  previous: readonly CanvasLayer[] | undefined,
  changed: ReadonlySet<string> | undefined,
): readonly CanvasLayer[] | undefined {
  const assembled = assembleLayers(layers);
  const valid = validateCanvasContent([], assembled.length === 0 ? undefined : assembled);
  if (!valid.success) throw new Error(formatValidationIssues(valid.issues));
  if (previous === undefined || changed === undefined) return valid.data.layers;
  const prior = new Map(previous.map((layer) => [layer.id, layer]));
  // Assembly copies every layer to attach separately stored ink replay takes.
  return valid.data.layers?.map((layer) => {
    const affected = [...changed].some(
      (key) => key === layer.id || key.startsWith(layerTakeKey(layer.id, "")),
    );
    return affected ? layer : (prior.get(layer.id) ?? layer);
  });
}

function sameLayerIds(
  before: readonly CanvasLayer[] | undefined,
  after: readonly CanvasLayer[] | undefined,
): boolean {
  if (before === after) return true;
  const ids = new Set(before?.map((layer) => layer.id) ?? [DEFAULT_LAYER.id]);
  return ids.size === (after?.length ?? 1) && (after?.every((layer) => ids.has(layer.id)) ?? true);
}

function collectSourceKinds(
  records: ReadonlyMap<string, ProjectedRecord>,
): ReadonlyMap<string, "note" | "block"> {
  const claimed = new Set<string>();
  const sources = new Map<string, "note" | "block">();
  const claim = (id: string) => {
    if (claimed.has(id)) throw new Error(`Duplicate synchronized canvas ID ${id}`);
    claimed.add(id);
  };
  for (const { record, notes } of records.values()) {
    claim(record.id);
    if (record.kind === "markdown") sources.set(record.id, "block");
    for (const id of notes) {
      claim(id);
      sources.set(id, "note");
    }
  }
  return sources;
}

function projectSources(
  document: Y.Doc,
  previous: PageProjection | undefined,
  kinds: PageProjection["sourceKinds"],
  ids: ReadonlySet<string>,
  changes: PageDocumentChanges | undefined,
): SynchronizedPageContent["markdown"] {
  const textMap = markdown(document);
  const work = globalThis.__squillpadCanvasMeasurement?.work;
  const old = previous?.content.markdown ?? {};
  let next: Record<string, string> | undefined;
  for (const id of ids) {
    const kind = kinds.get(id);
    if (
      previous !== undefined &&
      kind === previous.sourceKinds.get(id) &&
      !changes?.sourceIds.has(id)
    )
      continue;
    let source: string | undefined;
    if (kind !== undefined) {
      const text = textMap.get(id);
      if (text === undefined && kind === "block")
        throw new Error(`Missing synchronized Markdown source ${id}`);
      if (text !== undefined && work !== undefined)
        countCanvasWork(work, "projection.sourcesDecoded", 1);
      source = text?.toJSON() ?? "";
    }
    if (source === old[id]) continue;
    next ??= { ...old };
    if (source === undefined) delete next[id];
    else next[id] = source;
  }
  return next ?? old;
}

function projectCanvas(
  records: ReadonlyMap<string, ProjectedRecord>,
  layers: readonly CanvasLayer[] | undefined,
  previous: readonly CanvasRecord[] | undefined,
): readonly CanvasRecord[] {
  const ids = new Set(layers?.map((layer) => layer.id) ?? [DEFAULT_LAYER.id]);
  const work = globalThis.__squillpadCanvasMeasurement?.work;
  if (work !== undefined) countCanvasWork(work, "projection.recordsOrdered", records.size);
  const canvas = elementsByZ(
    [...records.values()].map((entry) => recordInExistingLayer(entry, ids)),
  );
  return previous !== undefined &&
    canvas.length === previous.length &&
    canvas.every((record, index) => record === previous[index])
    ? previous
    : canvas;
}

function appendProjectedRecord(
  previous: PageProjection,
  records: ReadonlyMap<string, ProjectedRecord>,
  layers: readonly CanvasLayer[] | undefined,
  id: string,
): readonly CanvasRecord[] | undefined {
  if (records.size !== previous.records.size + 1) return undefined;
  const entry = records.get(id);
  if (entry === undefined) return undefined;
  const canvas = previous.content.canvas;
  const record = recordInExistingLayer(
    entry,
    new Set(layers?.map(({ id }) => id) ?? [DEFAULT_LAYER.id]),
  );
  const last = canvas.at(-1);
  if (last !== undefined && compareElementStacking(last, record) > 0) return undefined;
  const work = globalThis.__squillpadCanvasMeasurement?.work;
  if (work !== undefined) countCanvasWork(work, "projection.recordsOrdered", 1);
  return [...canvas, record];
}

function recordInExistingLayer(entry: ProjectedRecord, ids: ReadonlySet<string>): CanvasRecord {
  if (ids.has(layerIdOf(entry.record))) return entry.record;
  // Concurrent insertion into a deleted layer survives on the default layer.
  if (entry.fallback === undefined) {
    const { layerId: _removed, ...rest } = entry.record;
    entry.fallback = rest;
  }
  return entry.fallback;
}
