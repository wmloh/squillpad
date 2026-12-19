import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { DEFAULT_LAYER, type CanvasElement, type CanvasLayer } from "@squillpad/core-model";
import {
  applyPageMutation,
  createPageDocument,
  materializePageDocument,
  recordOperations,
} from "@squillpad/synchronization";
import {
  createInkRecord,
  DEFAULT_DRAWING_PREFERENCES,
  SpatialCanvas,
  type CanvasElementsChange,
  type SpatialCanvasProps,
} from "@squillpad/ui";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const HIDDEN_LAYER = "a23e4567-e89b-42d3-a456-426614174010";
const layers: CanvasLayer[] = [
  DEFAULT_LAYER,
  { id: HIDDEN_LAYER, name: "Hidden", order: 1, visible: false, locked: false },
];
const shape = (id: string, z: number, extra: Partial<CanvasElement> = {}) =>
  ({
    id,
    kind: "shape",
    position: [400 + z * 20, 400],
    z,
    geometry: { kind: "rectangle", width: 10, height: 10 },
    style: { strokeColor: "#000000", strokeWidth: 1, fillColor: null, opacity: 1 },
    ...extra,
  }) as CanvasElement;
const locked = shape("b23e4567-e89b-42d3-a456-426614174011", 0, { locked: true });
const hidden = shape("c23e4567-e89b-42d3-a456-426614174012", 1, { layerId: HIDDEN_LAYER });

let root: Root;
let container: HTMLDivElement;
let canvas: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function render(props: Partial<SpatialCanvasProps>) {
  act(() =>
    root.render(
      <SpatialCanvas
        pageId="page-a"
        camera={{ x: 0, y: 0, zoom: 1 }}
        drawingPreferences={{ ...DEFAULT_DRAWING_PREFERENCES, lastTool: "pen" }}
        {...props}
      />,
    ),
  );
  canvas = container.querySelector<HTMLDivElement>(".spatial-canvas")!;
  canvas.setPointerCapture = vi.fn();
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  Object.defineProperty(canvas, "clientWidth", { configurable: true, value: 800 });
  Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 600 });
}

function stroke(y: number) {
  for (const [type, x] of [
    ["pointerdown", 100],
    ["pointermove", 140],
    ["pointermove", 180],
    ["pointerup", 180],
  ] as const) {
    const event = new MouseEvent(type, {
      bubbles: true,
      clientX: x,
      clientY: y,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
    });
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      pointerType: { value: "pen" },
      isPrimary: { value: true },
    });
    act(() => {
      canvas.dispatchEvent(event);
    });
  }
}

function mount(document: ReturnType<typeof createPageDocument>, projectBack: boolean) {
  const changes: CanvasElementsChange[] = [];
  const onElementsChange = (
    _elements: readonly CanvasElement[],
    nextLayers?: readonly CanvasLayer[],
    change?: CanvasElementsChange,
  ) => {
    expect(nextLayers).toBeUndefined();
    changes.push(change!);
    applyPageMutation(document, { kind: "batch", operations: recordOperations(change!, () => "") });
    // The web client projects the page back as new props after each edit.
    if (projectBack) show();
  };
  const show = () =>
    render({ elements: materializePageDocument(document).canvas, layers, onElementsChange });
  show();
  return { changes, show };
}

it("describes each canvas edit by ID and leaves hidden and locked records untouched", () => {
  const document = createPageDocument({ layers, canvas: [locked, hidden], markdown: {} });
  const { changes } = mount(document, true);
  for (const y of [100, 200, 300]) stroke(y);

  expect(changes).toHaveLength(3);
  for (const change of changes) {
    expect(change.inserted.map((record) => record.kind)).toEqual(["ink"]);
    expect(change.updated).toEqual([]);
    expect(change.removed).toEqual([]);
  }
  const page = materializePageDocument(document);
  expect(page.canvas).toHaveLength(5);
  expect(page.canvas.find((record) => record.id === hidden.id)).toEqual(hidden);
  expect(page.canvas.find((record) => record.id === locked.id)).toEqual(locked);
});

it("keeps an earlier stroke when a second one is drawn before the page projection returns", () => {
  const document = createPageDocument({ layers, canvas: [locked, hidden], markdown: {} });
  const { changes } = mount(document, false);
  stroke(100);
  stroke(200);

  expect(changes.map((change) => change.removed)).toEqual([[], []]);
  expect(changes.map((change) => change.inserted.length)).toEqual([1, 1]);
  const inserted = changes.map((change) => change.inserted[0]!.id);
  expect(new Set(inserted).size).toBe(2);
  const ids = materializePageDocument(document).canvas.map((record) => record.id);
  expect(ids).toEqual(expect.arrayContaining([locked.id, hidden.id, ...inserted]));
});

it("undoes and redoes a stroke across remote edits without serializing background ink", () => {
  const background = createInkRecord(
    "d23e4567-e89b-42d3-a456-426614174013",
    1,
    Array.from({ length: 1000 }, (_, index) => [400 + index, 300 + (index % 10)] as const),
  );
  const document = createPageDocument({
    layers,
    canvas: [locked, hidden, background],
    markdown: {},
  });
  const { changes, show } = mount(document, true);
  const work: Record<string, number> = {};
  vi.stubGlobal("__squillpadCanvasMeasurement", { work });

  stroke(100);
  const added = changes[0]!.inserted[0]!;
  expect(added.kind).toBe("ink");
  expect(changes[0]!.updated).toEqual([]);
  expect(work["history.pointsSerialized"] ?? 0).toBe(0);

  const remoteMove = (x: number) => {
    applyPageMutation(
      document,
      {
        kind: "batch",
        operations: [{ type: "patch", id: background.id, set: { position: [x, 300] } }],
      },
      "remote",
    );
    show();
  };
  const clickHistory = (label: string) => {
    const button = [
      ...container.querySelectorAll<HTMLButtonElement>(".canvas-history-group button"),
    ].find((button) => button.querySelector(".canvas-toolbar-label")?.textContent === label)!;
    expect(button.disabled).toBe(false);
    act(() => button.click());
  };
  const records = () => materializePageDocument(document).canvas;

  remoteMove(500);
  clickHistory("Undo");
  expect(changes[1]).toEqual({ inserted: [], updated: [], removed: [added] });
  expect(records().find((record) => record.id === added.id)).toBeUndefined();
  expect(records().find((record) => record.id === background.id)?.position).toEqual([500, 300]);

  remoteMove(600);
  clickHistory("Redo");
  expect(changes[2]).toEqual({ inserted: [added], updated: [], removed: [] });
  expect(records().find((record) => record.id === added.id)).toEqual(added);
  expect(records().find((record) => record.id === background.id)).toEqual({
    ...background,
    position: [600, 300],
  });
  // Preview and undo may compare the inserted record with its synchronized copy.
  expect(work["history.pointsSerialized"] ?? 0).toBeLessThanOrEqual(
    added.kind === "ink" ? 4 * added.points.length : 0,
  );
});
