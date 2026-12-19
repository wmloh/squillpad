import { describe, expect, it } from "vitest";

import { CANONICAL_SCHEMA_VERSION } from "./canonical-format";
import type { NotebookHierarchy } from "./hierarchy";
import { ARCHIVED_METADATA_KEY, NOTEBOOK_ICON_METADATA_KEY } from "./notebook-organization";
import {
  createPageLinkIndex,
  exportPageLinks,
  findPageLinks,
  importPageLinks,
  pageLinkSlug,
  rewritePageLinks,
} from "./page-links";
import type { TrashItem } from "./recycle-bin";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface PageSpec {
  readonly id: number;
  readonly title: string;
  readonly metadata?: Record<string, unknown>;
}

function hierarchy(
  sections: readonly {
    readonly id: number;
    readonly title: string;
    readonly pages: readonly PageSpec[];
    readonly metadata?: Record<string, unknown>;
  }[],
): NotebookHierarchy {
  return {
    notebook: {
      schemaVersion: CANONICAL_SCHEMA_VERSION,
      projectId: id(999),
      title: "Notebook",
      sectionIds: sections.map((section) => id(section.id)),
      settings: { metadata: {} },
    } as unknown as NotebookHierarchy["notebook"],
    sections: sections.map((section) => ({
      manifest: {
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        id: id(section.id),
        title: section.title,
        pageIds: section.pages.map((page) => id(page.id)),
        metadata: (section.metadata ?? {}) as never,
      },
      pages: section.pages.map((page) => ({
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        id: id(page.id),
        title: page.title,
        metadata: (page.metadata ?? {}) as never,
      })),
    })),
  };
}

const notebook = hierarchy([
  {
    id: 1,
    title: "Work",
    pages: [
      { id: 11, title: "Plan", metadata: { [NOTEBOOK_ICON_METADATA_KEY]: "star" } },
      { id: 12, title: "Notes" },
    ],
  },
  {
    id: 2,
    title: "Home",
    pages: [
      { id: 21, title: "Notes" },
      { id: 22, title: "Old", metadata: { [ARCHIVED_METADATA_KEY]: true } },
    ],
  },
]);

const trashedPage: TrashItem = {
  kind: "page",
  id: id(31),
  title: "Gone",
  sectionId: id(1),
  sectionTitle: "Work",
  index: 0,
  deletedAt: "2026-12-14T00:00:00.000Z",
  deletedBy: null,
};

describe("findPageLinks", () => {
  it("finds links outside code and escapes, trimming their targets", () => {
    const source = [
      "See [[ Plan ]] and [[Work/Notes]].",
      "Inline `[[Code]]`, ``a ` [[Double]]`` and \\[[Escaped]].",
      "```",
      "[[Fenced]]",
      "```",
      "~~~~ js",
      "[[Tilde]]",
      "~~~~",
      "After [[Plan]] and [[]] or [[a",
      "b]].",
    ].join("\n");
    expect(findPageLinks(source).map((link) => link.target)).toEqual([
      "Plan",
      "Work/Notes",
      "Plan",
    ]);
    const [first] = findPageLinks(source);
    expect(source.slice(first?.start, first?.end)).toBe("[[ Plan ]]");
  });

  it("treats an unclosed fence as code to the end", () => {
    expect(findPageLinks("[[A]]\n```\n[[B]]")).toHaveLength(1);
  });
});

describe("createPageLinkIndex", () => {
  const index = createPageLinkIndex(notebook, [
    trashedPage,
    {
      kind: "section",
      id: id(4),
      title: "Archive",
      sectionId: id(4),
      sectionTitle: "Archive",
      index: 2,
      pageCount: 3,
      deletedAt: "2026-12-14T00:00:00.000Z",
      deletedBy: "ana",
    },
  ]);

  it("resolves unique titles case-insensitively with icons and archive markers", () => {
    expect(index.resolve("plan")).toMatchObject({
      status: "resolved",
      target: { pageId: id(11), icon: "star", archived: false },
    });
    expect(index.resolve("OLD")).toMatchObject({ status: "resolved", target: { archived: true } });
  });

  it("reports ambiguous titles and resolves their section-qualified form", () => {
    const ambiguous = index.resolve("Notes");
    expect(ambiguous.status).toBe("ambiguous");
    expect(ambiguous.status === "ambiguous" && ambiguous.candidates.map((c) => c.pageId)).toEqual([
      id(12),
      id(21),
    ]);
    expect(index.resolve("home / notes")).toMatchObject({
      status: "resolved",
      target: { pageId: id(21) },
    });
  });

  it("reports trashed and missing targets", () => {
    expect(index.resolve("Gone")).toEqual({
      status: "trashed",
      candidates: [{ itemId: id(31), kind: "page", title: "Gone", sectionTitle: "Work" }],
    });
    expect(index.resolve("Archive/Anything")).toMatchObject({
      status: "trashed",
      candidates: [{ kind: "section", itemId: id(4) }],
    });
    expect(index.resolve("Nowhere")).toEqual({ status: "missing" });
  });

  it("chooses the shortest unique link target", () => {
    expect(index.linkTarget(id(11))).toBe("Plan");
    expect(index.linkTarget(id(11), { qualified: true })).toBe("Work/Plan");
    expect(index.linkTarget(id(21))).toBe("Home/Notes");
    expect(index.linkTarget(id(77))).toBeUndefined();
  });
});

describe("rewritePageLinks", () => {
  it("follows a page rename and keeps the qualified form", () => {
    const after = hierarchy([
      {
        id: 1,
        title: "Work",
        pages: [
          { id: 11, title: "Roadmap" },
          { id: 12, title: "Notes" },
        ],
      },
      { id: 2, title: "Home", pages: [{ id: 21, title: "Notes" }] },
    ]);
    const source = "[[Plan]], [[work/plan]], [[Notes]], [[Home/Notes]], `[[Plan]]`";
    expect(
      rewritePageLinks(source, createPageLinkIndex(notebook), createPageLinkIndex(after)),
    ).toBe("[[Roadmap]], [[Work/Roadmap]], [[Notes]], [[Home/Notes]], `[[Plan]]`");
  });

  it("qualifies links when a rename makes their title ambiguous", () => {
    const after = hierarchy([
      { id: 1, title: "Work", pages: [{ id: 11, title: "Plan" }] },
      { id: 2, title: "Home", pages: [{ id: 21, title: "Plan" }] },
    ]);
    const before = hierarchy([
      { id: 1, title: "Work", pages: [{ id: 11, title: "Plan" }] },
      { id: 2, title: "Home", pages: [{ id: 21, title: "Errands" }] },
    ]);
    expect(
      rewritePageLinks(
        "[[Plan]] [[Errands]]",
        createPageLinkIndex(before),
        createPageLinkIndex(after),
      ),
    ).toBe("[[Work/Plan]] [[Home/Plan]]");
  });

  it("follows a section rename and leaves unaffected sources alone", () => {
    const after = hierarchy([
      {
        id: 1,
        title: "Job",
        pages: [
          { id: 11, title: "Plan" },
          { id: 12, title: "Notes" },
        ],
      },
      { id: 2, title: "Home", pages: [{ id: 21, title: "Notes" }] },
    ]);
    const before = createPageLinkIndex(notebook);
    const next = createPageLinkIndex(after);
    expect(rewritePageLinks("[[Work/Notes]] [[Plan]]", before, next)).toBe(
      "[[Job/Notes]] [[Plan]]",
    );
    expect(rewritePageLinks("[[Plan]] [[Missing]]", before, next)).toBeUndefined();
  });
});

describe("Markdown export and import", () => {
  const index = createPageLinkIndex(notebook);

  it("slugs titles for file names", () => {
    expect(pageLinkSlug("  Café Notes: Week 1! ")).toBe("cafe-notes-week-1");
    expect(pageLinkSlug("???")).toBe("untitled");
  });

  it("round-trips resolved links through relative paths", () => {
    const source = "[[Plan]], [[Home/Notes]], [[Notes]], [[Missing]], `[[Plan]]`";
    const exported = exportPageLinks(source, index);
    expect(exported).toBe(
      "[Plan](../work/plan.md), [Home/Notes](../home/notes.md), [[Notes]], [[Missing]], `[[Plan]]`",
    );
    expect(importPageLinks(exported, index)).toBe(
      "[[Plan]], [[Home/Notes]], [[Notes]], [[Missing]], `[[Plan]]`",
    );
  });

  it("keeps unresolvable, image and code relative links on import", () => {
    const source =
      "[x](../work/unknown.md) ![i](../work/plan.md) `[p](../work/plan.md)` [p](./plan.md)";
    expect(importPageLinks(source, index)).toBe(source);
  });
});
