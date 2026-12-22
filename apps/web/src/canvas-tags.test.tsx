import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildTagRegistry,
  CANONICAL_SCHEMA_VERSION,
  createTagLookup,
  PAGE_KEY_METADATA_KEY,
  summarizePageTags,
  tagElementSize,
  type SourceTagCanvasRecord,
  type CanvasElement,
  type NotebookHierarchy,
  type TagLookup,
} from "@squillpad/core-model";
import {
  CanvasTagContext,
  DEFAULT_DRAWING_PREFERENCES,
  SpatialCanvas,
  TagRegistryContext,
  type CanvasTagServices,
  type SpatialCanvasProps,
  type TagJumpOrigin,
} from "@squillpad/ui";

import { TAG_BACK_LIMIT, useCanvasTagServices } from "./CanvasTags";
import { navigateToPage } from "./page-routing";
import type * as PageRouting from "./page-routing";

vi.mock("./page-routing", async (original) => ({
  ...(await original<typeof PageRouting>()),
  navigateToPage: vi.fn(),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const PAGE_A = "a0000000-0000-4000-8000-000000000001";
const PAGE_B = "b0000000-0000-4000-8000-000000000002";
const SECTION = "c0000000-0000-4000-8000-000000000003";
const SOURCE_ID = "d0000000-0000-4000-8000-000000000004";
const REFERENCE_ID = "e0000000-0000-4000-8000-000000000005";

const sourceTag = {
  id: SOURCE_ID,
  kind: "source-tag",
  position: [1000, 400],
  z: 0,
  tagId: "intro",
  header: "Introduction",
} as CanvasElement;
const reference = (target: string) =>
  ({
    id: REFERENCE_ID,
    kind: "tag-reference",
    position: [100, 100],
    z: 1,
    target,
  }) as CanvasElement;

/** A registry where page A (`guide`) holds `intro` and page B refers to it twice. */
function lookupWith(references = 2): TagLookup {
  return createTagLookup(
    buildTagRegistry(
      [
        { pageId: PAGE_A, pageKey: "guide", summary: summarizePageTags([sourceTag], {}) },
        {
          pageId: PAGE_B,
          pageKey: undefined,
          summary: { sourceTags: [], references: { "guide/intro": references } },
        },
      ],
      1,
    ),
  );
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function renderCanvas(
  props: Partial<SpatialCanvasProps>,
  tags: CanvasTagServices,
  lookup: TagLookup | undefined = lookupWith(),
) {
  act(() =>
    root.render(
      <TagRegistryContext.Provider value={{ lookup, retain: () => () => undefined }}>
        <CanvasTagContext.Provider value={tags}>
          <SpatialCanvas
            pageId={PAGE_A}
            drawingPreferences={{ ...DEFAULT_DRAWING_PREFERENCES, lastTool: "select" }}
            {...props}
          />
        </CanvasTagContext.Provider>
      </TagRegistryContext.Provider>,
    ),
  );
  const canvas = container.querySelector<HTMLDivElement>(".spatial-canvas")!;
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  Object.defineProperty(canvas, "clientWidth", { configurable: true, value: 800 });
  Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 600 });
  return canvas;
}

describe("canvas tags", () => {
  it("inserts source and reference tags from the right-click menu", async () => {
    const onElementsChange = vi.fn();
    const tags: CanvasTagServices = {
      follow: vi.fn(),
      createSourceTag: vi.fn(async () => ({
        tagId: "intro",
        header: "Introduction",
        color: "teal" as const,
      })),
      createReference: vi.fn(async () => "guide/intro"),
    };
    const canvas = renderCanvas({ elements: [sourceTag], onElementsChange }, tags);
    const pick = async (label: string) => {
      act(() => {
        canvas.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, clientX: 200, clientY: 150 }),
        );
      });
      const item = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (button) => button.textContent === label,
      );
      expect(item).toBeDefined();
      await act(async () => item!.click());
    };

    await pick("Source tag…");
    expect(tags.createSourceTag).toHaveBeenCalledWith(PAGE_A);
    const inserted = onElementsChange.mock.lastCall![0] as CanvasElement[];
    // The page already has `intro`, so the new tag gets the next free ID.
    expect(inserted.at(-1)).toMatchObject({
      kind: "source-tag",
      tagId: "intro-2",
      header: "Introduction",
      color: "teal",
    });

    await pick("Reference tag…");
    expect((onElementsChange.mock.lastCall![0] as CanvasElement[]).at(-1)).toMatchObject({
      kind: "tag-reference",
      target: "guide/intro",
    });
  });

  it("hides tag insertion when tags cannot be created", () => {
    const canvas = renderCanvas({ elements: [] }, { follow: vi.fn() });
    act(() => {
      canvas.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 200, clientY: 150 }),
      );
    });
    const labels = [...container.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent,
    );
    expect(labels).not.toContain("Source tag…");
    expect(labels).not.toContain("Reference tag…");
  });

  it("follows resolved references from the go button only, including read-only", () => {
    const follow = vi.fn();
    renderCanvas(
      { pageId: PAGE_B, elements: [reference("guide/intro")], readOnly: true },
      { follow },
    );
    const pill = container.querySelector(".canvas-tag-reference")!;
    expect(pill.querySelector(".canvas-tag-reference__label")?.textContent).toBe("Introduction");
    act(() => (pill as HTMLElement).click());
    expect(follow).not.toHaveBeenCalled();
    act(() => pill.querySelector<HTMLButtonElement>(".canvas-tag-reference__go")!.click());
    expect(follow).toHaveBeenCalledTimes(1);
    const [target, origin] = follow.mock.lastCall as [string, TagJumpOrigin];
    expect(target).toBe("guide/intro");
    expect(origin.pageId).toBe(PAGE_B);
    expect(Number.isFinite(origin.camera.zoom)).toBe(true);

    renderCanvas({ pageId: PAGE_B, elements: [reference("guide/missing")] }, { follow });
    expect(container.querySelector(".canvas-tag-reference")?.classList).toContain("is-broken");
    expect(container.querySelector<HTMLButtonElement>(".canvas-tag-reference__go")?.disabled).toBe(
      true,
    );
  });

  it("follows tag chips in Markdown from the page that holds them", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const follow = vi.fn();
    const markdownId = "f0000000-0000-4000-8000-000000000006";
    renderCanvas(
      {
        pageId: PAGE_B,
        readOnly: true,
        elements: [
          {
            id: markdownId,
            kind: "markdown",
            position: [40, 40],
            z: 0,
            width: 400,
            height: 120,
            source: `markdown/${markdownId}.md`,
          } as CanvasElement,
        ],
        markdownSources: { [markdownId]: "See {{tag:guide/intro}} or {{tag:intro}}" },
      },
      { follow },
    );
    const [resolved, broken] = container.querySelectorAll<HTMLElement>(".tag-reference-chip");
    expect(resolved?.dataset.tagStatus).toBe("resolved");
    expect(resolved?.textContent).toBe("Introduction");
    // A bare tag ID resolves on the page that holds the text, which has no `intro`.
    expect(broken?.dataset.tagStatus).toBe("missing-tag");
    act(() => broken!.click());
    expect(follow).not.toHaveBeenCalled();
    act(() => resolved!.click());
    const [target, origin] = follow.mock.lastCall as [string, TagJumpOrigin];
    expect(target).toBe("guide/intro");
    expect(origin.pageId).toBe(PAGE_B);
  });

  it("confirms before deleting a source tag that still has references", async () => {
    const onElementsChange = vi.fn();
    let answer = false;
    const confirmSourceTagRemoval = vi.fn(async () => answer);
    const tags: CanvasTagServices = { follow: vi.fn(), confirmSourceTagRemoval };
    const deleteSelected = async () => {
      const canvas = renderCanvas(
        {
          elements: [sourceTag],
          onElementsChange,
          initialView: { camera: { x: 0, y: 0, zoom: 1 }, selectedIds: [SOURCE_ID] },
        },
        tags,
      );
      await act(async () => {
        canvas.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Delete" }));
      });
    };

    await deleteSelected();
    expect(confirmSourceTagRemoval).toHaveBeenCalledWith(1, 2);
    expect(onElementsChange).not.toHaveBeenCalled();

    answer = true;
    act(() => root.unmount());
    root = createRoot(container);
    await deleteSelected();
    expect(onElementsChange.mock.lastCall![0]).toEqual([]);

    // Without references, deletion needs no confirmation.
    confirmSourceTagRemoval.mockClear();
    act(() => root.unmount());
    root = createRoot(container);
    const canvas = renderCanvas(
      {
        elements: [sourceTag],
        onElementsChange,
        initialView: { camera: { x: 0, y: 0, zoom: 1 }, selectedIds: [SOURCE_ID] },
      },
      tags,
      lookupWith(0),
    );
    await act(async () => {
      canvas.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Delete" }));
    });
    expect(confirmSourceTagRemoval).not.toHaveBeenCalled();
  });

  it("centres an arriving source tag at the requested zoom and pulses it", () => {
    vi.useFakeTimers();
    try {
      const onCameraChange = vi.fn();
      const onArrivalShown = vi.fn();
      const base = { follow: vi.fn(), onArrivalShown };
      renderCanvas({ elements: [sourceTag], onCameraChange }, base);
      renderCanvas(
        { elements: [sourceTag], onCameraChange },
        {
          ...base,
          arrival: { key: 1, pageId: PAGE_A, elementId: SOURCE_ID, zoom: 2, animate: true },
        },
      );
      expect(onArrivalShown).toHaveBeenCalledWith(1);
      // Reduced motion (no media query in tests) arrives at once.
      const { width, height } = tagElementSize(sourceTag as SourceTagCanvasRecord);
      expect(onCameraChange.mock.lastCall![0]).toEqual({
        x: 400 - (1000 + width / 2) * 2,
        y: 300 - (400 + height / 2) * 2,
        zoom: 2,
      });
      expect(container.querySelector(".canvas-source-tag")?.classList).toContain("is-arriving");
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(container.querySelector(".canvas-source-tag")?.classList).not.toContain("is-arriving");
    } finally {
      vi.useRealTimers();
    }
  });
});

const page = (id: string, title: string, metadata: Record<string, unknown> = {}) => ({
  schemaVersion: CANONICAL_SCHEMA_VERSION,
  id,
  title,
  metadata,
});
const hierarchy = {
  notebook: { projectId: "project", sectionIds: [SECTION] },
  sections: [
    {
      manifest: { id: SECTION, title: "Work", pageIds: [PAGE_A, PAGE_B], metadata: {} },
      pages: [page(PAGE_A, "Guide", { [PAGE_KEY_METADATA_KEY]: "guide" }), page(PAGE_B, "Notes")],
    },
  ],
} as unknown as NotebookHierarchy;

function mountServices(
  selectedPageId: string,
  overrides: Partial<Parameters<typeof useCanvasTagServices>[0]> = {},
) {
  const result: { current?: ReturnType<typeof useCanvasTagServices> } = {};
  const lookup = lookupWith();
  function Harness({ pageId }: { readonly pageId: string }) {
    const value = useCanvasTagServices({
      hierarchy,
      selectedPageId: pageId,
      lookup,
      readOnly: false,
      mutationDisabled: false,
      navigationBlocked: () => false,
      setPageKey: vi.fn(),
      renameSourceTag: vi.fn(async () => undefined),
      onTagRewriteFailures: vi.fn(),
      ...overrides,
    });
    useEffect(() => {
      result.current = value;
    });
    return (
      <TagRegistryContext.Provider value={{ lookup, retain: () => () => undefined }}>
        {value.dialogs}
      </TagRegistryContext.Provider>
    );
  }
  const show = (pageId: string) => act(() => root.render(<Harness pageId={pageId} />));
  show(selectedPageId);
  return { result, show };
}

describe("tag navigation history", () => {
  it("opens other pages on the tag, records origins and returns with Back", () => {
    const { result, show } = mountServices(PAGE_B);
    const origin = { pageId: PAGE_B, camera: { x: 5, y: 6, zoom: 1.5 } };
    act(() => result.current!.services!.follow("guide/intro", origin));
    expect(navigateToPage).toHaveBeenCalledWith("project", SECTION, PAGE_A);
    expect(result.current!.services!.arrival).toMatchObject({
      pageId: PAGE_A,
      elementId: SOURCE_ID,
      zoom: 1.5,
      animate: false,
    });
    expect(result.current!.services!.back?.title).toBe("Back to Notes");

    show(PAGE_A);
    act(() => result.current!.services!.onArrivalShown!(result.current!.services!.arrival!.key));
    expect(result.current!.services!.arrival).toBeUndefined();

    // A same-page jump travels instead of opening the page.
    act(() =>
      result.current!.services!.follow("intro", {
        pageId: PAGE_A,
        camera: { x: 0, y: 0, zoom: 1 },
      }),
    );
    expect(result.current!.services!.arrival).toMatchObject({ pageId: PAGE_A, animate: true });

    let handled = false;
    act(() => {
      handled = result.current!.goBack();
    });
    expect(handled).toBe(true);
    expect(result.current!.services!.arrival).toMatchObject({
      pageId: PAGE_A,
      camera: { x: 0, y: 0, zoom: 1 },
      animate: true,
    });
    act(() => {
      handled = result.current!.goBack();
    });
    expect(result.current!.services!.arrival).toMatchObject({
      pageId: PAGE_B,
      camera: origin.camera,
      animate: false,
    });
    expect(result.current!.services!.back).toBeUndefined();
    act(() => {
      handled = result.current!.goBack();
    });
    // With nothing left, the key goes back to the browser.
    expect(handled).toBe(false);
  });

  it("follows targets that name their page without an origin and keeps no Back", () => {
    const { result } = mountServices(PAGE_B);
    act(() => result.current!.services!.follow("intro"));
    expect(result.current!.services!.arrival).toBeUndefined();
    act(() => result.current!.services!.follow("guide/intro"));
    expect(navigateToPage).toHaveBeenCalledWith("project", SECTION, PAGE_A);
    expect(result.current!.services!.arrival).toMatchObject({
      pageId: PAGE_A,
      elementId: SOURCE_ID,
    });
    expect(result.current!.services!.arrival).not.toHaveProperty("zoom");
    expect(result.current!.services!.back).toBeUndefined();
    expect(result.current!.goBack()).toBe(false);
  });

  it("ignores unresolved targets and keeps a bounded history", () => {
    const { result } = mountServices(PAGE_B);
    act(() =>
      result.current!.services!.follow("guide/missing", {
        pageId: PAGE_B,
        camera: { x: 0, y: 0, zoom: 1 },
      }),
    );
    expect(result.current!.services!.arrival).toBeUndefined();
    expect(result.current!.services!.back).toBeUndefined();

    for (let jump = 0; jump < TAG_BACK_LIMIT + 3; jump += 1) {
      act(() =>
        result.current!.services!.follow("guide/intro", {
          pageId: PAGE_B,
          camera: { x: jump, y: 0, zoom: 1 },
        }),
      );
    }
    let backs = 0;
    while (result.current!.goBack()) {
      backs += 1;
      act(() => undefined);
    }
    expect(backs).toBe(TAG_BACK_LIMIT);
  });
});

/** Presses an object twice with a mouse, as a double-click does. */
function pressTwice(target: Element, box = { x: 1000, y: 400 }) {
  // At the default camera the tag's top-left corner is at its world position.
  const surface = target.closest<HTMLElement>(".spatial-canvas")!;
  // jsdom has no pointer capture.
  Object.assign(surface, {
    setPointerCapture: () => undefined,
    releasePointerCapture: () => undefined,
    hasPointerCapture: () => false,
  });
  for (const type of ["pointerdown", "pointerup", "pointerdown", "pointerup"] as const) {
    const event = new MouseEvent(type, {
      bubbles: true,
      clientX: box.x + 2,
      clientY: box.y + 2,
      button: 0,
      buttons: type === "pointerdown" ? 1 : 0,
    });
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      pointerType: { value: "mouse" },
      isPrimary: { value: true },
    });
    target.dispatchEvent(event);
  }
}

/** Types into a React-controlled input. */
function typeInto(input: HTMLInputElement, value: string) {
  // React tracks the value it last set, so set it through the native setter.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("source tag editing", () => {
  it("opens the editor on double-click and applies a header-only change on the canvas", async () => {
    const onElementsChange = vi.fn();
    const editSourceTag = vi.fn(async () => ({ tagId: "intro", header: "Start here" }));
    const tags: CanvasTagServices = { follow: vi.fn(), editSourceTag };
    // jsdom measures an empty viewport, which puts a right-click at the canvas origin.
    const tag = { ...sourceTag, position: [-10, -10] } as CanvasElement;
    const canvas = renderCanvas({ elements: [tag], onElementsChange }, tags);
    await act(async () => {
      pressTwice(container.querySelector(".canvas-source-tag")!, { x: -10, y: -10 });
    });
    expect(editSourceTag).toHaveBeenCalledWith(PAGE_A, {
      elementId: SOURCE_ID,
      tagId: "intro",
      header: "Introduction",
    });
    const latest = onElementsChange.mock.calls.at(-1)?.[0] as readonly CanvasElement[];
    expect(latest.find((element) => element.id === SOURCE_ID)).toMatchObject({
      tagId: "intro",
      header: "Start here",
    });

    // Right-clicking the tag offers only its own command.
    act(() => {
      canvas.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 200, clientY: 150 }),
      );
    });
    expect(
      [...container.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
    ).toEqual(["Edit source tag…"]);
  });

  it("does not offer editing to read-only canvases", () => {
    const editSourceTag = vi.fn(async () => undefined);
    renderCanvas({ elements: [sourceTag], readOnly: true }, { follow: vi.fn(), editSourceTag });
    act(() => pressTwice(container.querySelector(".canvas-source-tag")!));
    expect(editSourceTag).not.toHaveBeenCalled();
  });

  it("sends a changed tag ID to the host, shows its refusal and reports failed rewrites", async () => {
    const renameSourceTag = vi
      .fn()
      .mockRejectedValueOnce(new Error("Another source tag on this page already uses this tag ID"))
      .mockResolvedValueOnce({ pages: ["Notes"], profiles: 1 });
    const onTagRewriteFailures = vi.fn();
    const { result } = mountServices(PAGE_A, { renameSourceTag, onTagRewriteFailures });
    let resolved: unknown = "pending";
    act(() => {
      void result.current!.services!.editSourceTag!(PAGE_A, {
        elementId: SOURCE_ID,
        tagId: "intro",
        header: "Introduction",
      }).then((draft) => {
        resolved = draft;
      });
    });
    const inputs = container.querySelectorAll<HTMLInputElement>(".tag-dialog input");
    expect(container.querySelector(".tag-dialog h2")?.textContent).toBe("Edit source tag");
    expect(inputs[0]!.value).toBe("Introduction");
    expect(inputs[1]!.value).toBe("intro");
    typeInto(inputs[1]!, "overview");
    act(() =>
      container
        .querySelector<HTMLButtonElement>('.tag-dialog__swatch[aria-label="Purple"]')!
        .click(),
    );
    // Page B's two references move with the tag.
    expect(container.querySelector(".tag-dialog")?.textContent).toContain(
      "2 references will be updated",
    );
    const submit = () =>
      act(async () => {
        container
          .querySelector<HTMLFormElement>(".tag-dialog form")!
          .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
    await submit();
    expect(container.querySelector(".template-dialog__error")?.textContent).toContain(
      "already uses this tag ID",
    );
    expect(resolved).toBe("pending");
    await submit();
    expect(renameSourceTag).toHaveBeenLastCalledWith(
      SECTION,
      PAGE_A,
      SOURCE_ID,
      "overview",
      "Introduction",
      "purple",
    );
    // The host applied the change, so the canvas has nothing to do.
    expect(resolved).toBeUndefined();
    expect(onTagRewriteFailures).toHaveBeenCalledWith({ pages: ["Notes"], profiles: 1 });
  });
});
