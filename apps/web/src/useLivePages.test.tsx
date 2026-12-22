import { act, StrictMode, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  CANONICAL_SCHEMA_VERSION,
  type CanvasElement,
  type NotebookHierarchy,
} from "@squillpad/core-model";
import { materializePageDocument, type SynchronizationStatus } from "@squillpad/synchronization";
import type * as Synchronization from "@squillpad/synchronization";
import type { LivePage, PageData } from "./app-types";
import { pageStatusKey, useLivePages } from "./useLivePages";

const { clients, TestClient } = vi.hoisted(() => {
  const clients = new Map<string, TestClient[]>();
  class TestClient {
    readonly statuses = new Set<(status: SynchronizationStatus) => void>();
    readonly presence = new Set<(entries: []) => void>();
    readonly reservations = new Set<(notice?: string) => void>();
    readonly snapshot = {
      status: "saved",
      dirty: false,
      revision: 1,
      persistedRevision: 1,
    } as const;
    readonly readPersistence = vi.fn(() => Promise.resolve(this.snapshot));
    readonly save = vi.fn(() => Promise.resolve(this.snapshot));
    readonly destroy = vi.fn();
    status: SynchronizationStatus = "connecting";

    constructor(readonly options: { pageId: string; document: LivePage["document"] }) {
      const instances = clients.get(options.pageId) ?? [];
      instances.push(this);
      clients.set(options.pageId, instances);
    }

    subscribe(listener: (status: SynchronizationStatus) => void) {
      this.statuses.add(listener);
      listener(this.status);
      return () => this.statuses.delete(listener);
    }

    subscribePresence(listener: (entries: []) => void) {
      this.presence.add(listener);
      listener([]);
      return () => this.presence.delete(listener);
    }

    subscribeSaveProgress() {
      return () => undefined;
    }

    subscribeDiagramReservations(listener: (notice?: string) => void) {
      this.reservations.add(listener);
      return () => this.reservations.delete(listener);
    }

    transition(status: SynchronizationStatus) {
      this.status = status;
      for (const listener of this.statuses) listener(status);
    }
  }

  return { clients, TestClient };
});

vi.mock("@squillpad/synchronization", async (importOriginal) => ({
  ...(await importOriginal<typeof Synchronization>()),
  PageSyncClient: TestClient,
}));

const { storedPages, forgottenPages } = vi.hoisted(() => ({
  storedPages: new Map<string, unknown>(),
  forgottenPages: [] as string[],
}));

// Browser disk storage, kept in memory for these tests.
vi.mock("./page-content-cache", () => ({
  PageContentCache: class {
    readPage(pageId: string) {
      return Promise.resolve(storedPages.get(pageId));
    }
    writePage(pageId: string, page: unknown) {
      storedPages.set(pageId, page);
      return Promise.resolve();
    }
    forgetPages(pageIds: Iterable<string>) {
      for (const pageId of pageIds) {
        storedPages.delete(pageId);
        forgottenPages.push(pageId);
      }
      return Promise.resolve();
    }
    retainOnly() {
      return Promise.resolve();
    }
  },
  setActivePageContentCache: () => undefined,
  clearNotebookPageContent: () => Promise.resolve(),
}));

const sectionId = "123e4567-e89b-42d3-a456-426614174000";
const firstId = "223e4567-e89b-42d3-a456-426614174001";
const secondId = "323e4567-e89b-42d3-a456-426614174002";
const objectId = "423e4567-e89b-42d3-a456-426614174003";
const projectId = "523e4567-e89b-42d3-a456-426614174004";
const manifests = [firstId, secondId].map((id) => ({
  id,
  schemaVersion: CANONICAL_SCHEMA_VERSION,
  title: id,
  metadata: {},
}));
const hierarchy: NotebookHierarchy = {
  notebook: {
    schemaVersion: CANONICAL_SCHEMA_VERSION,
    projectId,
    title: "Fixture",
    sectionIds: [sectionId],
    settings: { defaultZoom: 1, metadata: {} },
  },
  sections: [
    {
      manifest: {
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        id: sectionId,
        title: "Section",
        pageIds: [firstId, secondId],
        metadata: {},
      },
      pages: manifests,
    },
  ],
};
const block: CanvasElement = {
  id: objectId,
  kind: "markdown",
  position: [0, 0],
  z: 0,
  width: 200,
  height: 100,
  source: `markdown/${objectId}.md`,
};
const noop = () => undefined;
const update = (callback: () => void) => act(() => Promise.resolve().then(callback));

it("keeps the selected page subscription unique and a newer edit dirty across delayed saves and navigation", async () => {
  vi.useFakeTimers();
  clients.clear();
  let releasePage!: () => void;
  const pendingPage = new Promise<void>((resolve) => {
    releasePage = resolve;
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    if (typeof input !== "string") throw new Error("Expected a page URL");
    const manifest = manifests.find(({ id }) => input.endsWith(id));
    if (manifest === undefined) throw new Error(`Unexpected request: ${input}`);
    if (manifest.id === firstId) await pendingPage;
    return Response.json({ manifest, canvas: [], markdown: {} } satisfies PageData);
  });

  let live!: ReturnType<typeof useLivePages>;
  function Harness({ pageId }: { pageId: string }) {
    live = useLivePages({
      hierarchy,
      selection: { sectionId, pageId },
      synchronizationGeneration: "fixture",
      pictureInPictures: [],
      clientReadOnly: false,
      clientReadOnlyRef: useRef(false),
      clientHostingStoppedRef: useRef(false),
      hostSessionRef: useRef(true),
      handleRemoteHostStopped: noop,
      handleRemoteHostDisconnected: noop,
      handleRemoteHostReconnected: noop,
      setError: noop,
    });
    return null;
  }

  const root = createRoot(document.createElement("div"));
  const navigate = (pageId: string) =>
    update(() => {
      root.render(
        <StrictMode>
          <Harness pageId={pageId} />
        </StrictMode>,
      );
    });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await navigate(firstId);
    await navigate(secondId);
    await update(() => {
      releasePage();
    });
    expect(clients.get(firstId)).toBeUndefined();
    expect(clients.get(secondId)).toHaveLength(1);

    await navigate(firstId);
    const first = clients.get(firstId)![0]!;
    await update(() => {
      first.transition("synchronized");
      live.updatePage(firstId, (page) => ({
        ...page,
        canvas: [block],
        markdown: { [objectId]: "original" },
      }));
      live.updateMarkdown(firstId, objectId, "typing");
      live.updateMarkdown(firstId, objectId, "submitted");
    });
    let acknowledge!: (snapshot: typeof first.snapshot) => void;
    first.save.mockImplementationOnce(() => {
      expect(materializePageDocument(first.options.document).markdown[objectId]).toBe("submitted");
      return new Promise((resolve) => {
        acknowledge = resolve;
      });
    });
    let save!: Promise<void>;
    await update(() => {
      save = live.saveCurrentPage(firstId);
    });
    await update(() => {
      first.transition("offline");
      live.updateMarkdown(firstId, objectId, "newer offline edit");
    });
    await navigate(secondId);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(first.destroy).not.toHaveBeenCalled();
    await act(async () => {
      acknowledge(first.snapshot);
      await save;
    });
    expect(live.saveStatuses[pageStatusKey(projectId, firstId)]?.dirty).toBe(true);

    await navigate(firstId);
    await update(() => {
      first.transition("synchronized");
    });
    expect(live.pages[firstId]?.markdown[objectId]).toBe("newer offline edit");
    expect(clients.get(firstId)).toHaveLength(1);
    expect(first.statuses.size).toBe(1);
    expect(first.presence.size).toBe(1);
  } finally {
    await update(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
  for (const [client] of clients.values()) {
    expect(client?.destroy).toHaveBeenCalledTimes(1);
    expect(client?.statuses.size).toBe(0);
    expect(client?.presence.size).toBe(0);
    expect(client?.reservations.size).toBe(0);
  }
});

it("writes described canvas changes by ID and replaces the page when the document rejects them", async () => {
  clients.clear();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const manifest = manifests.find(({ id }) => typeof input === "string" && input.endsWith(id))!;
    return Response.json({ manifest, canvas: [], markdown: {} } satisfies PageData);
  });
  let live!: ReturnType<typeof useLivePages>;
  function Harness() {
    live = useLivePages({
      hierarchy,
      selection: { sectionId, pageId: firstId },
      synchronizationGeneration: "fixture",
      pictureInPictures: [],
      clientReadOnly: false,
      clientReadOnlyRef: useRef(false),
      clientHostingStoppedRef: useRef(false),
      hostSessionRef: useRef(true),
      handleRemoteHostStopped: noop,
      handleRemoteHostDisconnected: noop,
      handleRemoteHostReconnected: noop,
      setError: noop,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await update(() => root.render(<Harness />));
    const client = clients.get(firstId)![0]!;
    const shared = client.options.document;
    const replace = vi.fn((page: PageData) => page);
    await update(() => {
      client.transition("synchronized");
      // Text typed into a new block before the block itself reaches the shared page.
      live.updateMarkdown(firstId, objectId, "typed first");
      live.updatePage(firstId, replace, { inserted: [block], updated: [], removed: [] });
    });
    expect(replace).not.toHaveBeenCalled();
    expect(materializePageDocument(shared)).toEqual({
      canvas: [block],
      markdown: { [objectId]: "typed first" },
    });

    // A collaborator removed the block, so a patch to it falls back to the complete local page.
    shared.getMap("objects").delete(objectId);
    const moved = { ...block, position: [5, 5] } as CanvasElement;
    const fallback = vi.fn((page: PageData) => ({
      ...page,
      canvas: [moved],
      markdown: { [objectId]: "typed first" },
    }));
    await update(() => {
      live.updatePage(firstId, fallback, {
        inserted: [],
        updated: [{ before: block, after: moved }],
        removed: [],
      });
    });
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(materializePageDocument(shared).canvas).toEqual([moved]);
  } finally {
    await update(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("reads only viewed pages, uses stored copies without the host and releases unviewed pages", async () => {
  clients.clear();
  storedPages.clear();
  forgottenPages.length = 0;
  const thirdId = "623e4567-e89b-42d3-a456-426614174005";
  const pages = [...manifests, { ...manifests[0]!, id: thirdId, title: thirdId }];
  const threePages: NotebookHierarchy = {
    ...hierarchy,
    sections: [
      {
        manifest: { ...hierarchy.sections[0]!.manifest, pageIds: pages.map(({ id }) => id) },
        pages,
      },
    ],
  };
  const requested: string[] = [];
  let online = true;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const manifest = pages.find(({ id }) => typeof input === "string" && input.endsWith(id))!;
    requested.push(manifest.id);
    if (!online) throw new TypeError("Failed to fetch");
    return Response.json({ manifest, canvas: [block], markdown: {} } satisfies PageData);
  });
  let live!: ReturnType<typeof useLivePages>;
  function Harness({ pageId, notebook }: { pageId: string; notebook: NotebookHierarchy }) {
    live = useLivePages({
      hierarchy: notebook,
      selection: { sectionId, pageId },
      synchronizationGeneration: "fixture",
      cachePrincipal: "guest",
      pictureInPictures: [],
      clientReadOnly: true,
      clientReadOnlyRef: useRef(true),
      clientHostingStoppedRef: useRef(false),
      hostSessionRef: useRef(false),
      handleRemoteHostStopped: noop,
      handleRemoteHostDisconnected: noop,
      handleRemoteHostReconnected: noop,
      setError: noop,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (pageId: string, notebook = threePages) =>
    update(() => root.render(<Harness pageId={pageId} notebook={notebook} />));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await show(firstId);
    expect(requested).toEqual([firstId]);
    expect(Object.keys(live.pages)).toEqual([firstId]);
    expect(live.readyPageIds.has(firstId)).toBe(true);

    await show(secondId);
    expect(requested).toEqual([firstId, secondId]);
    expect(Object.keys(live.pages)).toEqual([secondId]);
    expect([...storedPages.keys()]).toEqual([firstId, secondId]);

    online = false;
    await show(firstId);
    expect(Object.keys(live.pages)).toEqual([firstId]);
    expect(live.pages[firstId]?.canvas).toEqual([block]);
    expect(live.readyPageIds.has(firstId)).toBe(true);

    // Never opened in this browser, so it waits for the host.
    await show(thirdId);
    expect(live.unavailablePageIds.has(thirdId)).toBe(true);
    expect(live.pages[thirdId]).toBeUndefined();
    online = true;
    await update(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(live.unavailablePageIds.has(thirdId)).toBe(false);
    expect(live.readyPageIds.has(thirdId)).toBe(true);

    await show(thirdId, {
      ...threePages,
      sections: [
        {
          manifest: { ...threePages.sections[0]!.manifest, pageIds: [firstId, thirdId] },
          pages: pages.filter(({ id }) => id !== secondId),
        },
      ],
    });
    expect(forgottenPages).toEqual([secondId]);
    expect([...storedPages.keys()]).toEqual([firstId, thirdId]);
    expect(clients.size).toBe(0);
  } finally {
    await update(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("frees warm pages by mode and suspends only a clean selected page until it is shown", async () => {
  vi.useFakeTimers();
  clients.clear();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const manifest = manifests.find(({ id }) => typeof input === "string" && input.endsWith(id))!;
    return Response.json({ manifest, canvas: [block], markdown: {} } satisfies PageData);
  });
  const suspended: string[] = [];
  let live!: ReturnType<typeof useLivePages>;
  function Harness({ pageId, warm, suspend }: { pageId: string; warm: number; suspend: boolean }) {
    live = useLivePages({
      hierarchy,
      selection: { sectionId, pageId },
      synchronizationGeneration: "fixture",
      pictureInPictures: [],
      warmLivePageLimit: warm,
      suspendSelectedPage: suspend,
      onSuspendSelectedPage: (id) => suspended.push(id),
      clientReadOnly: false,
      clientReadOnlyRef: useRef(false),
      clientHostingStoppedRef: useRef(false),
      hostSessionRef: useRef(true),
      handleRemoteHostStopped: noop,
      handleRemoteHostDisconnected: noop,
      handleRemoteHostReconnected: noop,
      setError: noop,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (pageId: string, warm: number, suspend = false) =>
    update(() => root.render(<Harness pageId={pageId} warm={warm} suspend={suspend} />));
  // Effects flush when each act ends, so a status read and the release it allows take two rounds.
  const settle = async () => {
    for (let round = 0; round < 2; round += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
    }
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await show(firstId, 1);
    await update(() => clients.get(firstId)![0]!.transition("synchronized"));
    await show(secondId, 1);
    const second = clients.get(secondId)![0]!;
    await update(() => second.transition("synchronized"));
    await settle();
    // Normal mode while active keeps the previous page warm.
    expect(clients.get(firstId)![0]!.destroy).not.toHaveBeenCalled();

    // Idle or Efficiency mode keeps no warm page, while the selected page stays live.
    await show(secondId, 0);
    await settle();
    expect(clients.get(firstId)![0]!.destroy).toHaveBeenCalledTimes(1);
    expect(second.destroy).not.toHaveBeenCalled();

    // Unsaved canonical changes keep a hidden page live rather than forcing a save.
    second.readPersistence.mockResolvedValue({
      ...second.snapshot,
      dirty: true,
    } as unknown as typeof second.snapshot);
    const edit = (source: string) =>
      update(() =>
        live.updatePage(secondId, (page) => ({
          ...page,
          canvas: [block],
          markdown: { [objectId]: source },
        })),
      );
    await edit("unsaved");
    await show(secondId, 0, true);
    await settle();
    expect(second.destroy).not.toHaveBeenCalled();
    expect(suspended).toEqual([]);

    second.readPersistence.mockResolvedValue(second.snapshot);
    await edit("saved");
    await settle();
    expect(second.destroy).toHaveBeenCalledTimes(1);
    expect(suspended).toEqual([secondId]);
    expect(live.pages[secondId]).toBeUndefined();
    expect(live.readyPageIds.has(secondId)).toBe(false);
    expect(clients.get(secondId)).toHaveLength(1);

    // Shown again: the page reconnects and becomes editable after synchronizing.
    await show(secondId, 0);
    await settle();
    const restored = clients.get(secondId)![1]!;
    expect(restored).toBeDefined();
    await update(() => restored.transition("synchronized"));
    expect(live.pages[secondId]).toBeDefined();
    expect(live.readyPageIds.has(secondId)).toBe(true);
  } finally {
    await update(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
