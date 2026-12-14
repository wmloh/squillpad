import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import {
  ARCHIVED_METADATA_KEY,
  CANONICAL_SCHEMA_VERSION,
  createPageLinkIndex,
  type NotebookHierarchy,
} from "@squillpad/core-model";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { MarkdownPreview } from "./MarkdownPreview";
import { searchMarkdown } from "./markdown-search";
import { PageLinkContext, pageLinkCompletionSource, type PageLinkServices } from "./page-links";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function page(n: number, title: string, metadata: Record<string, unknown> = {}) {
  return { schemaVersion: CANONICAL_SCHEMA_VERSION, id: id(n), title, metadata } as never;
}

const hierarchy = {
  notebook: { sectionIds: [id(1), id(2)] },
  sections: [
    {
      manifest: { id: id(1), title: "Work", pageIds: [id(11), id(12)], metadata: {} },
      pages: [page(11, "Plan"), page(12, "Notes")],
    },
    {
      manifest: { id: id(2), title: "Home", pageIds: [id(21), id(22)], metadata: {} },
      pages: [page(21, "Notes"), page(22, "Planets", { [ARCHIVED_METADATA_KEY]: true })],
    },
  ],
} as unknown as NotebookHierarchy;

const index = createPageLinkIndex(hierarchy, [
  {
    kind: "page",
    id: id(31),
    title: "Gone",
    sectionId: id(1),
    sectionTitle: "Work",
    index: 0,
    deletedAt: "2026-12-14T00:00:00.000Z",
    deletedBy: null,
  },
]);

function renderPreview(source: string, services?: PageLinkServices) {
  return renderToStaticMarkup(
    <PageLinkContext.Provider value={services}>
      <MarkdownPreview source={source} />
    </PageLinkContext.Provider>,
  );
}

describe("page link previews", () => {
  const services: PageLinkServices = {
    index,
    onActivate: vi.fn(),
    hrefFor: (target) => `#page-${target.pageId}`,
    renderIcon: () => <i className="icon" />,
  };

  it("renders each resolution with its status, link and markers", () => {
    const html = renderPreview(
      "[[Plan]] [[Notes]] [[planets]] [[Gone]] [[Nowhere]] `[[Plan]]` [x]([[Plan]])",
      services,
    );
    expect(html).toContain(
      `<a class="page-link is-resolved" href="#page-${id(11)}" data-page-link-status="resolved" title="Work / Plan"><i class="icon"></i><span class="page-link__label">Plan</span></a>`,
    );
    expect(html).toMatch(/class="page-link is-ambiguous" href="#"/u);
    expect(html).toMatch(/class="page-link is-resolved is-archived"[^>]*>.*aria-label="Archived"/u);
    expect(html).toMatch(/class="page-link is-trashed"/u);
    expect(html).toContain('<span class="page-link is-missing"');
    expect(html).toMatch(/<code[^>]*>\[\[Plan\]\]<\/code>/u);
    expect(html.match(/page-link is-/gu)).toHaveLength(5);
  });

  it("shows plain link text without notebook services and searches the visible label", () => {
    expect(renderPreview("See [[Plan]]")).toContain('See <span class="page-link">Plan</span>');
    const result = searchMarkdown(
      [{ id: "a", kind: "markdown", position: [0, 0], z: 0, width: 1, height: 1 } as never],
      { a: "See [[Plan]]" },
      "see plan",
    );
    expect(result.matches).toHaveLength(1);
  });
});

describe("page link completion", () => {
  function complete(doc: string) {
    const state = EditorState.create({ doc });
    const result = pageLinkCompletionSource(() => index)(
      new CompletionContext(state, doc.indexOf("|") === -1 ? doc.length : doc.indexOf("|"), false),
    );
    return result;
  }

  it("suggests live pages after [[ with qualified targets for shared titles", () => {
    const result = complete("Read [[pla");
    expect(result?.from).toBe(5);
    expect(result?.options.map((option) => [option.label, option.detail])).toEqual([
      ["Plan", "Work"],
      ["Planets", "Home · archived"],
    ]);
    const notes = complete("[[note");
    expect(notes?.options.map((option) => option.label)).toEqual(["Notes", "Notes"]);
    expect(complete("[[gone")?.options).toEqual([]);
    // Section titles match only once the query names a section.
    expect(complete("[[or")?.options.map((option) => option.label)).toEqual([]);
    expect(complete("[[home/no")?.options.map((option) => option.detail)).toEqual(["Home"]);
    expect(complete("no link")).toBeNull();
  });

  it("inserts the link target and consumes existing closing brackets", () => {
    for (const [doc, expected] of [
      ["[[note", "[[Home/Notes]]"],
      ["[[no]]", "[[Home/Notes]]"],
    ] as const) {
      const anchor = doc.indexOf("]") === -1 ? doc.length : 4;
      const state = EditorState.create({ doc, selection: { anchor } });
      const view = { state, dispatch: vi.fn() } as unknown as EditorView;
      const result = pageLinkCompletionSource(() => index)(
        new CompletionContext(state, state.selection.main.head, false),
      );
      const option = result?.options.find((candidate) => candidate.detail === "Home");
      const apply = option?.apply;
      if (typeof apply !== "function") throw new Error("Expected an apply function");
      apply(view, option as never, result?.from ?? 0, state.selection.main.head);
      const transaction = (view.dispatch as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as {
        changes: { from: number; to: number; insert: string };
      };
      expect(state.update(transaction).state.doc.toString()).toBe(expected);
    }
  });
});
