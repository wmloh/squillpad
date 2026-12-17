import { countCanvasWork } from "./canvas-measurement.js";
import {
  boundsOverlap,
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
  readonly element: CanvasElement;
  readonly bounds: CanvasBounds;
  readonly order: number;
}

/**
 * A disposable broad-phase index for viewport and pointer queries.
 *
 * The index never changes canonical records and callers can rebuild it when the
 * immutable element collection changes.
 */
export class CanvasSpatialIndex {
  readonly #entries: readonly IndexedElement[];
  readonly #cellSize: number;
  readonly #cells = new Map<string, IndexedElement[]>();
  readonly #largeElements: IndexedElement[] = [];

  constructor(elements: readonly CanvasElement[], options: CanvasSpatialIndexOptions = {}) {
    this.#cellSize = validCellSize(options.cellSize ?? DEFAULT_CELL_SIZE);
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
    for (const entry of this.#entries) this.#index(entry);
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
    return [...this.queryPoint(point, padding)].sort(
      (left, right) => right.z - left.z || compareIds(right.id, left.id),
    );
  }

  #index(entry: IndexedElement): void {
    const range = cellRange(entry.bounds, this.#cellSize);
    const cellCount = (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1);
    if (
      !Object.values(range).every(Number.isSafeInteger) ||
      cellCount > MAX_INDEX_CELLS_PER_ELEMENT
    ) {
      this.#largeElements.push(entry);
      return;
    }
    for (let x = range.minX; x <= range.maxX; x += 1) {
      for (let y = range.minY; y <= range.maxY; y += 1) {
        const key = cellKey(x, y);
        const cell = this.#cells.get(key);
        if (cell === undefined) this.#cells.set(key, [entry]);
        else cell.push(entry);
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
    if (this.#largeElements.length >= scanThreshold) return undefined;
    const candidates = new Set(this.#largeElements);
    for (let x = range.minX; x <= range.maxX; x += 1) {
      for (let y = range.minY; y <= range.maxY; y += 1) {
        const cell = this.#cells.get(cellKey(x, y));
        if (cell === undefined) continue;
        if (cell.length >= scanThreshold) return undefined;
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

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
