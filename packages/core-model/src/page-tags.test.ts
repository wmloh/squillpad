import { describe, expect, it } from "vitest";

import {
  validateCanvasRecord,
  type BoardCanvasRecord,
  type CanvasRecord,
  type SourceTagCanvasRecord,
} from "./canonical-format.js";
import {
  buildTagRegistry,
  createTagLookup,
  findTagTokens,
  formatTagToken,
  isTagId,
  parseTagTarget,
  readPageKey,
  summarizePageTags,
  suggestTagId,
  uniqueTagId,
  withPageKey,
  withUniqueSourceTagIds,
  type TagRegistryInput,
  pageKeyWinner,
  rewriteCanvasTagTargets,
  rewriteTagTokens,
  sourceTagWinner,
  tagTargetRewriter,
} from "./page-tags.js";
import { substituteTemplateText } from "./templates.js";

const PAGE_A = "00000000-0000-4000-8000-00000000000a";
const PAGE_B = "00000000-0000-4000-8000-00000000000b";
const PAGE_C = "00000000-0000-4000-8000-00000000000c";

function sourceTag(id: string, tagId: string, header?: string): SourceTagCanvasRecord {
  return {
    id: `00000000-0000-4000-8000-${id.padStart(12, "0")}`,
    kind: "source-tag",
    tagId,
    ...(header === undefined ? {} : { header }),
    position: [10, 20],
    z: 0,
  };
}

describe("page and tag IDs", () => {
  it("accepts only bounded kebab-case IDs", () => {
    for (const valid of ["a", "intro", "step-2", "a1-b2-c3", "x".repeat(64)]) {
      expect(isTagId(valid)).toBe(true);
    }
    for (const invalid of ["", "Intro", "-a", "a-", "a--b", "a_b", "a b", "é", "x".repeat(65), 7]) {
      expect(isTagId(invalid)).toBe(false);
    }
  });

  it("suggests IDs from titles and suffixes taken ones within the length limit", () => {
    expect(suggestTagId("  Café Notes: Week 3! ")).toBe("cafe-notes-week-3");
    expect(suggestTagId("日本語")).toBeUndefined();
    expect(uniqueTagId("intro", (id) => ["intro", "intro-2"].includes(id))).toBe("intro-3");
    const long = "a".repeat(64);
    expect(uniqueTagId(long, (id) => id === long)).toBe(`${"a".repeat(62)}-2`);
  });

  it("stores page IDs in metadata and rejects invalid ones", () => {
    const keyed = withPageKey({ other: 1 }, "intro");
    expect(readPageKey(keyed)).toBe("intro");
    expect(withPageKey(keyed, undefined)).toEqual({ other: 1 });
    expect(readPageKey({ "squillpad:page-key": "Bad Key" })).toBeUndefined();
    expect(() => withPageKey({}, "Bad Key")).toThrow(/Page ID must/u);
  });
});

describe("tag tokens", () => {
  it("parses qualified and bare targets", () => {
    expect(parseTagTarget("intro/start")).toEqual({ pageKey: "intro", tagId: "start" });
    expect(parseTagTarget("start")).toEqual({ tagId: "start" });
    for (const invalid of ["", "a/b/c", "/start", "intro/", "Intro/start"]) {
      expect(parseTagTarget(invalid)).toBeUndefined();
    }
    expect(formatTagToken({ pageKey: "intro", tagId: "start" })).toBe("{{tag:intro/start}}");
  });

  it("finds tokens outside code and escapes, ignoring invalid targets", () => {
    const source = [
      "See {{tag:intro/start}} and {{tag:local}}.",
      "Inline `{{tag:in-code}}` and escaped \\{{tag:escaped}} and {{tag:Bad}}.",
      "```",
      "{{tag:fenced}}",
      "```",
      "{{ tag:spaced }} {{tag:after-fence}}",
    ].join("\n");
    expect(findTagTokens(source).map(({ target }) => target)).toEqual([
      { pageKey: "intro", tagId: "start" },
      { tagId: "local" },
      { tagId: "after-fence" },
    ]);
    const first = findTagTokens(source)[0];
    expect(source.slice(first?.start, first?.end)).toBe("{{tag:intro/start}}");
  });

  it("is left untouched by template placeholder substitution", () => {
    expect(
      substituteTemplateText("{{title}} {{tag:intro/start}} {{date}}", {
        title: "T",
        date: "2026-12-18",
      }),
    ).toBe("T {{tag:intro/start}} 2026-12-18");
  });
});

describe("canonical tag records", () => {
  it("validates source tags and references", () => {
    expect(validateCanvasRecord(sourceTag("1", "start", "Start here")).success).toBe(true);
    expect(validateCanvasRecord({ ...sourceTag("1", "start"), width: 240 }).success).toBe(true);
    expect(validateCanvasRecord({ ...sourceTag("1", "start"), width: 24 }).success).toBe(false);
    expect(validateCanvasRecord({ ...sourceTag("1", "start"), color: "purple" }).success).toBe(
      true,
    );
    expect(validateCanvasRecord({ ...sourceTag("1", "start"), color: "black" }).success).toBe(
      false,
    );
    expect(
      summarizePageTags([{ ...sourceTag("1", "start"), color: "purple" }], {}).sourceTags[0],
    ).toMatchObject({ color: "purple" });
    expect(validateCanvasRecord({ ...sourceTag("1", "Bad ID") }).success).toBe(false);
    expect(validateCanvasRecord({ ...sourceTag("1", "start"), header: " padded " }).success).toBe(
      false,
    );
    expect(validateCanvasRecord({ ...sourceTag("1", "start"), extra: true }).success).toBe(false);
    const reference = {
      id: "00000000-0000-4000-8000-000000000002",
      kind: "tag-reference",
      target: "intro/start",
      position: [0, 0],
      z: 1,
    };
    expect(validateCanvasRecord(reference).success).toBe(true);
    expect(validateCanvasRecord({ ...reference, width: 240 }).success).toBe(false);
    expect(validateCanvasRecord({ ...reference, target: "a/b/c" }).success).toBe(false);
  });

  it("suffixes pasted source tag IDs that collide on the target page", () => {
    const existing: CanvasRecord[] = [sourceTag("1", "start")];
    const additions = [sourceTag("2", "start"), sourceTag("3", "start"), sourceTag("4", "fresh")];
    expect(withUniqueSourceTagIds(existing, additions).map((record) => record.tagId)).toEqual([
      "start-2",
      "start-3",
      "fresh",
    ]);
    const untouched = [sourceTag("5", "other")];
    expect(withUniqueSourceTagIds(existing, untouched)).toBe(untouched);
  });
});

describe("tag registry", () => {
  const board: BoardCanvasRecord = {
    id: "00000000-0000-4000-8000-0000000000b0",
    kind: "board",
    title: "Board",
    position: [0, 0],
    z: 3,
    columns: { c: { name: "To do", order: "a" } },
    cards: {
      card: {
        columnId: "c",
        order: "a",
        title: "Card",
        comments: {
          one: {
            author: "a",
            authorId: "a",
            createdAt: "2026-12-18T00:00:00.000Z",
            source: "Check {{tag:intro/start}}",
          },
        },
      },
    },
  };

  const inputs = (): TagRegistryInput[] => [
    {
      pageId: PAGE_B,
      pageKey: "intro",
      summary: summarizePageTags(
        [sourceTag("9", "start", "Later duplicate"), sourceTag("1", "start", "Start"), board],
        { note: "{{tag:start}} {{tag:intro/start}} {{tag:missing/x}} `{{tag:start}}`" },
      ),
    },
    // Loses the "intro" page ID to the lower page ID below.
    { pageId: PAGE_C, pageKey: "intro", summary: summarizePageTags([sourceTag("5", "c")], {}) },
    {
      pageId: PAGE_A,
      pageKey: "intro",
      summary: summarizePageTags(
        [
          sourceTag("2", "start"),
          {
            id: "00000000-0000-4000-8000-0000000000r1",
            kind: "tag-reference",
            target: "start",
            position: [0, 0],
            z: 2,
          },
        ],
        {},
      ),
    },
  ];

  it("resolves duplicate page and tag IDs deterministically and counts references", () => {
    const registry = buildTagRegistry(inputs(), 4);
    expect(registry.revision).toBe(4);
    const [pageA, pageB, pageC] = registry.pages;
    expect(pageA).toMatchObject({ pageId: PAGE_A, pageKey: "intro" });
    expect(pageA?.duplicateKey).toBeUndefined();
    expect(pageB?.duplicateKey).toBe(true);
    expect(pageC?.duplicateKey).toBe(true);
    expect(pageB?.tags.map((tag) => [tag.header, tag.duplicate])).toEqual([
      ["Start", undefined],
      ["Later duplicate", true],
    ]);
    // Page B's qualified references reach page A, which won "intro"; its bare ones stay local.
    expect(registry.references).toEqual({
      [PAGE_A]: { start: 3 },
      [PAGE_B]: { start: 1 },
    });
    expect(buildTagRegistry([...inputs()].reverse(), 4)).toEqual(registry);
  });

  it("looks up targets and offers page and tag completions", () => {
    const lookup = createTagLookup(
      buildTagRegistry(
        [
          ...inputs(),
          {
            pageId: "00000000-0000-4000-8000-0000000000d0",
            pageKey: "introduction",
            summary: { sourceTags: [], references: {} },
          },
        ],
        1,
      ),
    );
    expect(lookup.pageIdForKey("intro")).toBe(PAGE_A);
    expect(lookup.resolve("intro/start")).toMatchObject({
      status: "resolved",
      pageId: PAGE_A,
      pageKey: "intro",
    });
    expect(lookup.resolve("start", PAGE_B)).toMatchObject({
      status: "resolved",
      tag: { header: "Start" },
    });
    expect(lookup.resolve("start")).toEqual({ status: "missing-page" });
    expect(lookup.resolve("nowhere/start")).toEqual({ status: "missing-page" });
    expect(lookup.resolve("intro/gone")).toEqual({ status: "missing-tag", pageId: PAGE_A });
    expect(lookup.referenceCount(PAGE_A, "start")).toBe(3);
    expect(lookup.pageKeyCompletions("intro").map(({ pageKey }) => pageKey)).toEqual([
      "intro",
      "introduction",
    ]);
    expect(lookup.pageKeyCompletions("duct").map(({ pageKey }) => pageKey)).toEqual([
      "introduction",
    ]);
    expect(lookup.tagCompletions(PAGE_B, "sta").map((tag) => tag.header)).toEqual(["Start"]);
  });
});

describe("tag reference rewriting", () => {
  const pageKey = tagTargetRewriter({ kind: "page-key", from: "intro", to: "guide" });
  const tag = tagTargetRewriter({
    kind: "tag",
    pageId: PAGE_A,
    pageKey: "intro",
    from: "start",
    to: "begin",
  });

  it("rewrites qualified tokens everywhere and bare tokens only on the tag's page", () => {
    const source = "{{tag:intro/start}} {{tag:start}} `{{tag:intro/start}}` {{tag:other/start}}";
    expect(rewriteTagTokens(source, pageKey, PAGE_B)).toBe(
      "{{tag:guide/start}} {{tag:start}} `{{tag:intro/start}}` {{tag:other/start}}",
    );
    expect(rewriteTagTokens(source, tag, PAGE_A)).toBe(
      "{{tag:intro/begin}} {{tag:begin}} `{{tag:intro/start}}` {{tag:other/start}}",
    );
    expect(rewriteTagTokens(source, tag, PAGE_B)).toBe(
      "{{tag:intro/begin}} {{tag:start}} `{{tag:intro/start}}` {{tag:other/start}}",
    );
    // Page-less text, such as To-Do tasks, keeps bare tokens.
    expect(rewriteTagTokens("{{tag:start}}", tag, undefined)).toBeUndefined();
    expect(rewriteTagTokens("no tokens", pageKey, PAGE_A)).toBeUndefined();
  });

  it("updates reference elements and card comments but leaves other records alone", () => {
    const board: BoardCanvasRecord = {
      id: "00000000-0000-4000-8000-0000000000b0",
      kind: "board",
      title: "Board",
      position: [0, 0],
      z: 0,
      columns: { c: { name: "To do", order: "a" } },
      cards: {
        one: { columnId: "c", order: "a", title: "One" },
        two: {
          columnId: "c",
          order: "b",
          title: "Two",
          comments: {
            x: {
              author: "a",
              authorId: "a",
              createdAt: "2026-12-18T00:00:00.000Z",
              source: "{{tag:start}}",
            },
          },
        },
      },
    };
    const reference = {
      id: "00000000-0000-4000-8000-0000000000r1",
      kind: "tag-reference" as const,
      target: "intro/start",
      position: [0, 0] as const,
      z: 1,
    };
    const updates = rewriteCanvasTagTargets(
      [board, reference, sourceTag("1", "start")],
      tag,
      PAGE_A,
    );
    expect(updates).toHaveLength(2);
    const cards = updates[0]!.set.cards as BoardCanvasRecord["cards"];
    expect(cards.one).toBe(board.cards.one);
    expect(cards.two?.comments?.x?.source).toBe("{{tag:begin}}");
    expect(updates[1]).toEqual({ id: reference.id, set: { target: "intro/begin" } });
    expect(rewriteCanvasTagTargets([board, reference], tag, PAGE_B)).toEqual([
      { id: reference.id, set: { target: "intro/begin" } },
    ]);
  });

  it("finds the page and source tag that references reach", () => {
    expect(
      pageKeyWinner(
        [
          { pageId: PAGE_C, pageKey: "intro" },
          { pageId: PAGE_A, pageKey: "intro" },
          { pageId: PAGE_B, pageKey: undefined },
        ],
        "intro",
      ),
    ).toBe(PAGE_A);
    expect(sourceTagWinner([sourceTag("9", "start"), sourceTag("1", "start")], "start")).toBe(
      sourceTag("1", "start").id,
    );
    expect(sourceTagWinner([sourceTag("1", "start")], "other")).toBeUndefined();
  });
});
