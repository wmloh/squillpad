import type { CanvasRecord, NotebookHierarchy, PageManifest } from "@squillpad/core-model";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TagRegistry, type TagRegistryPageContent } from "./tag-registry.js";

const SECTION = "00000000-0000-4000-8000-000000000001";
const PAGE_A = "00000000-0000-4000-8000-00000000000a";
const PAGE_B = "00000000-0000-4000-8000-00000000000b";

function page(id: string, pageKey?: string): PageManifest {
  return {
    schemaVersion: 2,
    id,
    title: id,
    metadata: pageKey === undefined ? {} : { "squillpad:page-key": pageKey },
  };
}

function tag(id: string, tagId: string): CanvasRecord {
  return { id, kind: "source-tag", tagId, position: [0, 0], z: 0 };
}

function fixture() {
  let pages = [page(PAGE_A, "intro"), page(PAGE_B)];
  const canonical = new Map<string, TagRegistryPageContent>([
    [PAGE_A, { canvas: [tag("t1", "start")], markdown: {} }],
    [PAGE_B, { canvas: [], markdown: { note: "{{tag:intro/start}}" } }],
  ]);
  const live = new Map<string, TagRegistryPageContent>();
  const reads: string[] = [];
  const changes = vi.fn();
  const registry = new TagRegistry(
    {
      loadHierarchy: async () =>
        ({
          notebook: {} as NotebookHierarchy["notebook"],
          sections: [{ manifest: { id: SECTION } as never, pages }],
        }) satisfies NotebookHierarchy,
      loadCanonicalPage: async (_sectionId, pageId) => {
        reads.push(pageId);
        return canonical.get(pageId) ?? { canvas: [], markdown: {} };
      },
      loadLivePages: async (pageIds) =>
        new Map([...live].filter(([pageId]) => pageIds.has(pageId))),
    },
    { onChange: changes, refreshDelayMs: 10, liveDelayMs: 50 },
  );
  return {
    registry,
    canonical,
    live,
    reads,
    changes,
    setPages: (next: PageManifest[]) => {
      pages = next;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("host tag registry", () => {
  it("builds lazily and re-reads only invalidated pages", async () => {
    vi.useFakeTimers();
    const { registry, canonical, reads, changes } = fixture();
    registry.invalidate({ pageIds: [PAGE_A] });
    await vi.advanceTimersByTimeAsync(50);
    expect(reads).toEqual([]);

    const first = await registry.snapshot();
    expect(first.references).toEqual({ [PAGE_A]: { start: 1 } });
    expect(reads.sort()).toEqual([PAGE_A, PAGE_B].sort());
    expect(await registry.snapshot()).toBe(first);

    reads.length = 0;
    canonical.set(PAGE_B, { canvas: [], markdown: { note: "no references" } });
    registry.invalidate({ pageIds: [PAGE_B] });
    await vi.advanceTimersByTimeAsync(10);
    expect(reads).toEqual([PAGE_B]);
    expect(changes).toHaveBeenCalledTimes(1);
    const second = await registry.snapshot();
    expect(second.revision).toBe(first.revision + 1);
    expect(second.references).toEqual({});

    // A change that leaves the registry as it was publishes nothing.
    registry.invalidate({ pageIds: [PAGE_B] });
    await vi.advanceTimersByTimeAsync(10);
    expect(changes).toHaveBeenCalledTimes(1);
    expect((await registry.snapshot()).revision).toBe(second.revision);
    registry.close();
  });

  it("prefers live room content and throttles live edits", async () => {
    vi.useFakeTimers();
    const { registry, live, changes } = fixture();
    await registry.snapshot();
    live.set(PAGE_A, { canvas: [tag("t1", "start"), tag("t2", "next")], markdown: {} });
    for (let edit = 0; edit < 5; edit += 1) {
      registry.livePageChanged(PAGE_A);
      await vi.advanceTimersByTimeAsync(5);
    }
    expect(changes).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    expect(changes).toHaveBeenCalledTimes(1);
    const snapshot = await registry.snapshot();
    expect(snapshot.pages[0]?.tags.map(({ tagId }) => tagId)).toEqual(["next", "start"]);
    registry.close();
  });

  it("follows page ID and page list changes from the hierarchy", async () => {
    vi.useFakeTimers();
    const { registry, setPages, changes } = fixture();
    await registry.snapshot();
    setPages([page(PAGE_A, "renamed"), page(PAGE_B)]);
    registry.invalidate({ hierarchy: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(changes).toHaveBeenCalledTimes(1);
    const renamed = await registry.snapshot();
    expect(renamed.pages[0]?.pageKey).toBe("renamed");
    // Page B still writes "intro/start", which no longer resolves.
    expect(renamed.references).toEqual({});

    setPages([page(PAGE_B)]);
    registry.invalidate({ hierarchy: true });
    await vi.advanceTimersByTimeAsync(10);
    expect((await registry.snapshot()).pages).toEqual([]);
    registry.close();
  });
});
