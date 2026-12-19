import { countCanvasWork } from "./canvas-measurement.js";
import {
  boundsOverlap,
  canvasGeometrySource,
  compareElementStacking,
  elementBounds,
  measuredIndexBounds,
  type CanvasBounds,
  type CanvasElement,
  type CanvasDelta,
} from "./canvas-elements.js";

const DEFAULT_CELL_SIZE = 512;
const MAX_QUERY_CELLS = 4096;
const MAX_INDEX_CELLS_PER_ELEMENT = 256;

/** Options for the page-level uniform-grid spatial prefilter. */
export interface CanvasSpatialIndexOptions {
  readonly cellSize?: number;
}

interface IndexedElement {
  element: CanvasElement;
  readonly bounds: CanvasBounds;
  order: number;
}

/**
 * A disposable broad-phase index for viewport and pointer queries.
 *
 * Reconciles immutable element collections without rewriting unaffected buckets.
 */
export class CanvasSpatialIndex {
  #elements: readonly CanvasElement[] = [];
  #entries: IndexedElement[] = [];
  #byId = new Map<string, IndexedElement>();
  readonly #cellSize: number;
  readonly #cells = new Map<string, Set<IndexedElement>>();
  readonly #largeElements = new Set<IndexedElement>();

  constructor(elements: readonly CanvasElement[], options: CanvasSpatialIndexOptions = {}) {
    this.#cellSize = validCellSize(options.cellSize ?? DEFAULT_CELL_SIZE);
    this.#rebuild(elements);
  }

  /** Updates moved, added and removed entries while preserving query order. */
  update(elements: readonly CanvasElement[]): void {
    if (elements === this.#elements) return;
    const work = globalThis.__squillpadCanvasMeasurement?.work;
    const last = elements.at(-1);
    if (
      last !== undefined &&
      elements.length === this.#elements.length + 1 &&
      !this.#byId.has(last.id) &&
      this.#elements.every((element, index) => element === elements[index])
    ) {
      const bounds = work === undefined ? elementBounds(last) : measuredIndexBounds(last, work);
      const entry = { element: last, bounds, order: this.#entries.length };
      this.#entries.push(entry);
      this.#byId.set(last.id, entry);
      this.#updateCells(entry, true);
      this.#elements = elements;
      if (work !== undefined) countCanvasWork(work, "indexing.recordsIndexed", 1);
      return;
    }
    const byId = new Map<string, IndexedElement>();
    const added: IndexedElement[] = [];
    const entries = elements.map((element, order) => {
      const previous = this.#byId.get(element.id);
      const bounds =
        previous !== undefined &&
        canvasGeometrySource(previous.element) === canvasGeometrySource(element)
          ? previous.bounds
          : work === undefined
            ? elementBounds(element)
            : measuredIndexBounds(element, work);
      const entry =
        previous !== undefined && sameBounds(previous.bounds, bounds)
          ? previous
          : { element, bounds, order };
      if (entry !== previous) added.push(entry);
      byId.set(element.id, entry);
      return entry;
    });
    // Duplicate IDs are supported by full queries, but cannot identify individual updates.
    if (this.#byId.size !== this.#entries.length || byId.size !== elements.length) {
      this.#rebuild(elements);
      return;
    }
    const removed = this.#entries.filter((entry) => byId.get(entry.element.id) !== entry);
    if (Math.max(added.length, removed.length) > Math.max(32, this.#entries.length / 2)) {
      this.#rebuild(elements);
      return;
    }
    for (const entry of removed) this.#updateCells(entry, false);
    for (const entry of added) this.#updateCells(entry, true);
    entries.forEach((entry, order) => {
      entry.element = elements[order]!;
      entry.order = order;
    });
    this.#elements = elements;
    this.#entries = entries;
    this.#byId = byId;
    if (work !== undefined) countCanvasWork(work, "indexing.recordsIndexed", added.length);
  }

  #rebuild(elements: readonly CanvasElement[]): void {
    this.#cells.clear();
    this.#largeElements.clear();
    this.#byId.clear();
    this.#elements = elements;
    const work = globalThis.__squillpadCanvasMeasurement?.work;
    if (work !== undefined) {
      countCanvasWork(work, "indexing.rebuilds", 1);
      countCanvasWork(work, "indexing.recordsIndexed", elements.length);
    }
    this.#entries = elements.map((element, order) => ({
      element,
      bounds: work === undefined ? elementBounds(element) : measuredIndexBounds(element, work),
      order,
    }));
    for (const entry of this.#entries) {
      this.#byId.set(entry.element.id, entry);
      this.#updateCells(entry, true);
    }
  }

  /** Returns all objects whose cached bounds overlap the query rectangle. */
  query(bounds: CanvasBounds): readonly CanvasElement[] {
    const candidates = this.#candidateSet(bounds);
    const work = globalThis.__squillpadCanvasMeasurement?.work;
    if (work !== undefined) {
      countCanvasWork(work, "indexing.recordsQueried", candidates?.size ?? this.#entries.length);
    }
    const matches: IndexedElement[] = [];
    for (const entry of candidates ?? this.#entries) {
      if (boundsOverlap(entry.bounds, bounds)) matches.push(entry);
    }
    if (candidates !== undefined) matches.sort((left, right) => left.order - right.order);
    return matches.map((entry) => entry.element);
  }

  /** Returns all objects whose cached bounds contain a world-space point. */
  queryPoint(point: CanvasDelta, padding = 0): readonly CanvasElement[] {
    return this.query({
      x: point.x - padding,
      y: point.y - padding,
      width: padding * 2,
      height: padding * 2,
    });
  }

  /** Returns the broad-phase candidates in front-to-back z order. */
  hitCandidates(point: CanvasDelta, padding = 0): readonly CanvasElement[] {
    return [...this.queryPoint(point, padding)].sort((left, right) =>
      compareElementStacking(right, left),
    );
  }

  #updateCells(entry: IndexedElement, add: boolean): void {
    const range = cellRange(entry.bounds, this.#cellSize);
    const cellCount = (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1);
    if (
      !Object.values(range).every(Number.isSafeInteger) ||
      cellCount > MAX_INDEX_CELLS_PER_ELEMENT
    ) {
      if (add) this.#largeElements.add(entry);
      else this.#largeElements.delete(entry);
      return;
    }
    for (let x = range.minX; x <= range.maxX; x += 1) {
      for (let y = range.minY; y <= range.maxY; y += 1) {
        const key = cellKey(x, y);
        const cell = this.#cells.get(key);
        if (add) {
          if (cell === undefined) this.#cells.set(key, new Set([entry]));
          else cell.add(entry);
        } else if (cell?.delete(entry) && cell.size === 0) {
          this.#cells.delete(key);
        }
      }
    }
  }

  #candidateSet(bounds: CanvasBounds): Set<IndexedElement> | undefined {
    const range = cellRange(bounds, this.#cellSize);
    const cellCount = (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1);
    if (!Object.values(range).every(Number.isSafeInteger) || cellCount > MAX_QUERY_CELLS)
      return undefined;

    // For dense queries a scan also avoids building and sorting a large candidate list.
    const scanThreshold = Math.ceil(this.#entries.length / 2);
    if (this.#largeElements.size >= scanThreshold) return undefined;
    const candidates = new Set(this.#largeElements);
    for (let x = range.minX; x <= range.maxX; x += 1) {
      for (let y = range.minY; y <= range.maxY; y += 1) {
        const cell = this.#cells.get(cellKey(x, y));
        if (cell === undefined) continue;
        if (cell.size >= scanThreshold) return undefined;
        for (const entry of cell) candidates.add(entry);
        if (candidates.size >= scanThreshold) return undefined;
      }
    }
    return candidates;
  }
}

function validCellSize(value: number): number {
  if (!Number.isFinite(value) || value <= 0)
    throw new Error("Canvas spatial index cell size is invalid");
  return value;
}

function cellRange(bounds: CanvasBounds, cellSize: number) {
  return {
    minX: Math.floor(bounds.x / cellSize),
    maxX: Math.floor((bounds.x + Math.max(0, bounds.width)) / cellSize),
    minY: Math.floor(bounds.y / cellSize),
    maxY: Math.floor((bounds.y + Math.max(0, bounds.height)) / cellSize),
  };
}

function cellKey(x: number, y: number): string {
  return `${x}:${y}`;
}

function sameBounds(left: CanvasBounds, right: CanvasBounds): boolean {
  return (
    left === right ||
    (left.x === right.x &&
      left.y === right.y &&
      left.width === right.width &&
      left.height === right.height)
  );
}
