import {
  DEFAULT_LAYER,
  packInkPoints,
  serializeCanvasJsonLines,
  validateCanvasLines,
  type InkCanvasRecord,
  type InkPoint,
} from "@squillpad/core-model";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import {
  applyPageMutation,
  createPageDocument,
  importLegacyBrowserReplica,
  legacyBrowserReplicaName,
  materializePageDocument,
  observePageProjection,
  replacePageContent,
  type SynchronizedPageContent,
} from "./index";
import { objects, sharedPoints } from "./shared-page";

const INK_ID = "423e4567-e89b-42d3-a456-426614174003";
const OTHER_ID = "723e4567-e89b-42d3-a456-426614174007";

function ink(id: string, points: readonly InkPoint[], z = 0): InkCanvasRecord {
  return {
    id,
    kind: "ink",
    position: [10, 20],
    z,
    points,
    style: { color: "#000000", width: 3, opacity: 1, highlighter: false },
  };
}

const stroke = (count: number, offset = 0): InkPoint[] =>
  Array.from({ length: count }, (_, index) => [
    index * 1.25 + offset,
    Math.round(Math.sin(index / 7) * 40_000) / 1000,
  ]);

const page = (...canvas: InkCanvasRecord[]): SynchronizedPageContent => ({ canvas, markdown: {} });

/** Writes a record the way version 1 clients did: points as nested Y.Arrays of pairs. */
function writeLegacyRecord(document: Y.Doc, record: InkCanvasRecord): void {
  const nested = (value: unknown): unknown => {
    if (Array.isArray(value)) return Y.Array.from(value.map(nested) as never[]);
    if (typeof value === "object" && value !== null) {
      const map = new Y.Map<unknown>();
      for (const [key, item] of Object.entries(value)) map.set(key, nested(item));
      return map;
    }
    return value;
  };
  objects(document).set(record.id, nested(record) as Y.Map<unknown>);
}

function sync(...documents: Y.Doc[]): void {
  for (const from of documents) {
    for (const to of documents) {
      if (from !== to) Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
    }
  }
}

function updatesOf(document: Y.Doc, edit: () => void): Uint8Array[] {
  const updates: Uint8Array[] = [];
  const record = (update: Uint8Array) => updates.push(update);
  document.on("update", record);
  edit();
  document.off("update", record);
  return updates;
}

describe("packed live ink", () => {
  it("keeps concurrent takes on a previously implicit Default layer", () => {
    const base = page(ink(INK_ID, stroke(10)));
    const host = createPageDocument(base);
    const left = new Y.Doc();
    const right = new Y.Doc();
    sync(host, left, right);
    const leftId = "123e4567-e89b-42d3-a456-426614174001";
    const rightId = "223e4567-e89b-42d3-a456-426614174002";
    const take = { createdAt: 1, steps: [{ elementId: INK_ID, durationMs: 200 }] };
    const observed = observePageProjection(host, () => {});

    replacePageContent(left, {
      ...base,
      layers: [{ ...DEFAULT_LAYER, inkReplayTakes: { [leftId]: take } }],
    });
    replacePageContent(right, {
      ...base,
      layers: [{ ...DEFAULT_LAYER, inkReplayTakes: { [rightId]: take } }],
    });
    sync(host, left, right);

    const content = materializePageDocument(host);
    expect(content.layers?.[0]?.inkReplayTakes).toEqual({ [leftId]: take, [rightId]: take });
    expect(observed.read()).toEqual(content);
    expect(materializePageDocument(left)).toEqual(content);
    expect(materializePageDocument(right)).toEqual(content);
    const lines = serializeCanvasJsonLines(content.canvas, content.layers, "compact")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(validateCanvasLines(lines)).toEqual({
      success: true,
      data: { canvas: content.canvas, layers: content.layers },
    });
    observed.dispose();
  });

  it("stores eligible points as one immutable value and keeps exact fallbacks", () => {
    const points = stroke(200);
    const document = createPageDocument(page(ink(INK_ID, points)));
    const stored = objects(document).get(INK_ID)!.get("points");
    expect(stored).toBeInstanceOf(Uint8Array);
    expect(stored).toEqual(packInkPoints(points));
    expect(materializePageDocument(document).canvas[0]).toEqual(ink(INK_ID, points));
    const legacy = new Y.Doc();
    writeLegacyRecord(legacy, ink(INK_ID, points));
    expect(Y.encodeStateAsUpdate(document).length).toBeLessThan(
      Y.encodeStateAsUpdate(legacy).length * 0.4,
    );

    // Coordinates the codec cannot represent exactly keep the nested form.
    const unsupported: InkPoint[] = [
      [0, 0],
      [2 ** 51, 0],
    ];
    expect(sharedPoints(unsupported)).toBeInstanceOf(Y.Array);
  });

  it("reads legacy arrays and replaces them only when points change", () => {
    const points = stroke(50);
    const document = new Y.Doc();
    writeLegacyRecord(document, ink(INK_ID, points));
    const content = materializePageDocument(document);
    expect(content.canvas[0]).toEqual(ink(INK_ID, points));

    expect(
      updatesOf(document, () => replacePageContent(document, structuredClone(content))),
    ).toEqual([]);
    expect(objects(document).get(INK_ID)!.get("points")).toBeInstanceOf(Y.Array);

    const moved = stroke(50, 3);
    replacePageContent(document, page(ink(INK_ID, moved)));
    expect(objects(document).get(INK_ID)!.get("points")).toBeInstanceOf(Uint8Array);
    expect(materializePageDocument(document).canvas[0]).toEqual(ink(INK_ID, moved));
  });

  it("keeps position and style edits independent of the point payload", () => {
    const document = createPageDocument(page(ink(INK_ID, stroke(1000))));
    const payload = objects(document).get(INK_ID)!.get("points");
    const record = materializePageDocument(document).canvas[0] as InkCanvasRecord;

    const patch = updatesOf(document, () =>
      applyPageMutation(document, {
        kind: "batch",
        operations: [
          {
            type: "patch",
            id: INK_ID,
            set: { position: [40, 50], style: { ...record.style, color: "#ff0000" } },
          },
        ],
      }),
    );
    const full = updatesOf(document, () =>
      replacePageContent(document, page({ ...record, position: [60, 70] })),
    );
    expect(objects(document).get(INK_ID)!.get("points")).toBe(payload);
    const patchBytes = patch.reduce((total, update) => total + update.length, 0);
    const fullBytes = full.reduce((total, update) => total + update.length, 0);
    expect(patchBytes).toBeLessThan(200);
    expect(fullBytes).toBeLessThan(200);
    expect((payload as Uint8Array).length).toBeGreaterThan(2000);
  });

  it("converges after offline and concurrent edits from current and legacy writers", () => {
    const base = ink(INK_ID, stroke(80));
    const current = createPageDocument(page(base));
    const offline = new Y.Doc();
    const legacy = new Y.Doc();
    sync(current, offline, legacy);

    // Concurrent: a move, a recolor, a new point sequence and a legacy-format insertion.
    applyPageMutation(current, {
      kind: "batch",
      operations: [{ type: "patch", id: INK_ID, set: { position: [99, 98] } }],
    });
    applyPageMutation(offline, {
      kind: "batch",
      operations: [
        { type: "patch", id: INK_ID, set: { style: { ...base.style, color: "#00ff00" } } },
      ],
    });
    applyPageMutation(offline, {
      kind: "batch",
      operations: [{ type: "patch", id: INK_ID, set: { points: stroke(90, 5) } }],
    });
    writeLegacyRecord(legacy, ink(OTHER_ID, stroke(30, 7), 1));
    sync(current, offline, legacy);

    const merged = materializePageDocument(current);
    expect(materializePageDocument(offline)).toEqual(merged);
    expect(materializePageDocument(legacy)).toEqual(merged);
    expect(merged.canvas).toEqual([
      {
        ...base,
        position: [99, 98],
        style: { ...base.style, color: "#00ff00" },
        points: stroke(90, 5),
      },
      ink(OTHER_ID, stroke(30, 7), 1),
    ]);

    // Concurrent point replacements resolve to one complete sequence, never a mixture.
    applyPageMutation(current, {
      kind: "batch",
      operations: [{ type: "patch", id: INK_ID, set: { points: stroke(10, 1) } }],
    });
    writeLegacyRecord(legacy, { ...(merged.canvas[0] as InkCanvasRecord), points: stroke(12, 2) });
    sync(current, offline, legacy);
    const resolved = materializePageDocument(current).canvas[0] as InkCanvasRecord;
    expect([stroke(10, 1), stroke(12, 2)]).toContainEqual(resolved.points);
    expect(materializePageDocument(legacy)).toEqual(materializePageDocument(current));
  });

  it("keeps the last valid view when a packed payload is malformed", () => {
    const document = createPageDocument(page(ink(INK_ID, stroke(5))));
    let latest: SynchronizedPageContent | undefined;
    const view = observePageProjection(document, (content) => (latest = content));
    view.refresh();
    const valid = latest;
    objects(document)
      .get(INK_ID)!
      .set("points", new Uint8Array([1, 3, 0]));
    expect(latest).toBe(valid);
    expect(() => materializePageDocument(document)).toThrow();
    objects(document)
      .get(INK_ID)!
      .set("points", packInkPoints(stroke(6))!);
    expect((latest!.canvas[0] as InkCanvasRecord).points).toEqual(stroke(6));
    view.dispose();
  });
});

describe("legacy browser replica import", () => {
  it("imports both older replica versions once without modifying them", async () => {
    const roomId = "a";
    const legacy = new Y.Doc();
    const stored: Uint8Array[] = [];
    legacy.on("update", (update: Uint8Array) => stored.push(update));
    writeLegacyRecord(legacy, ink(INK_ID, stroke(20)));
    const newerId = "123e4567-e89b-42d3-a456-426614174001";
    const packed = createPageDocument(page(ink(newerId, stroke(25), 2)));
    const storedPacked = [Y.encodeStateAsUpdate(packed)];
    const factory = fakeIndexedDb({
      [legacyBrowserReplicaName(roomId)]: stored,
      [`squillpad.2:${roomId}`]: storedPacked,
    });
    const markers = new Map<string, unknown>();
    const store = {
      get: async (key: string) => markers.get(key),
      set: async (key: string, value: number) => markers.set(key, value),
    };

    const document = createPageDocument();
    expect(await importLegacyBrowserReplica(roomId, document, store, factory)).toBe(2);
    expect(materializePageDocument(document).canvas).toEqual([
      ink(INK_ID, stroke(20)),
      ink(newerId, stroke(25), 2),
    ]);
    expect(await importLegacyBrowserReplica(roomId, document, store, factory)).toBe(0);

    writeLegacyRecord(legacy, ink(OTHER_ID, stroke(3), 1));
    expect(await importLegacyBrowserReplica(roomId, document, store, factory)).toBe(1);
    expect(materializePageDocument(document).canvas).toHaveLength(3);
    expect(stored).toHaveLength(2);
    expect(storedPacked).toHaveLength(1);

    expect(await importLegacyBrowserReplica("missing", document, store, factory)).toBe(0);
    expect(factory.created).toEqual([]);
  });
});

/** The subset of IndexedDB the import uses, over in-memory y-indexeddb update stores. */
function fakeIndexedDb(databases: Record<string, Uint8Array[]>) {
  const created: string[] = [];
  const later = (run: () => void) => setTimeout(run, 0);
  const factory = {
    created,
    open(name: string) {
      const request: Record<string, unknown> & { result?: unknown } = {};
      later(() => {
        const updates = databases[name];
        if (updates === undefined) {
          let aborted = false;
          request.transaction = { abort: () => (aborted = true) };
          (request.onupgradeneeded as () => void)();
          if (!aborted) created.push(name);
          (request.onerror as (event: { preventDefault(): void }) => void)({
            preventDefault: () => undefined,
          });
          return;
        }
        request.result = {
          objectStoreNames: { contains: (store: string) => store === "updates" },
          close: () => undefined,
          transaction: () => {
            const transaction: Record<string, unknown> = {};
            const keys = { result: updates.map((_, index) => index + 1) };
            const values = { result: [...updates] };
            transaction.objectStore = () => ({ getAllKeys: () => keys, getAll: () => values });
            later(() => (transaction.oncomplete as () => void)());
            return transaction;
          },
        };
        (request.onsuccess as () => void)();
      });
      return request;
    },
  };
  return factory as typeof factory & IDBFactory;
}
