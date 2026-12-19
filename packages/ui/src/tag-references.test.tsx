import { CompletionContext, type Completion } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { buildTagRegistry, createTagLookup } from "@squillpad/core-model";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarkdownPreview } from "./MarkdownPreview";
import { tagCompletionSource } from "./markdown-tag-completion";
import { completeTagToken, TagRegistryContext, tagTokenQuery } from "./tag-registry";
import { TagReferenceContext, TagTokenText, type TagReferenceServices } from "./tag-references";

const CURRENT = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";

const lookup = createTagLookup(
  buildTagRegistry(
    [
      {
        pageId: CURRENT,
        pageKey: undefined,
        summary: {
          sourceTags: [{ tagId: "start", elementId: "e1", header: "Start", position: [0, 0] }],
          references: {},
        },
      },
      {
        pageId: OTHER,
        pageKey: "setup",
        summary: {
          sourceTags: [
            { tagId: "install", elementId: "e2", header: "Install", position: [0, 0] },
            { tagId: "step-2", elementId: "e3", position: [0, 0] },
          ],
          references: {},
        },
      },
    ],
    1,
  ),
);

function render(children: ReactNode, references?: TagReferenceServices) {
  return renderToStaticMarkup(
    <TagRegistryContext.Provider value={{ lookup, retain: () => () => undefined }}>
      <TagReferenceContext.Provider value={references}>{children}</TagReferenceContext.Provider>
    </TagRegistryContext.Provider>,
  );
}

const chips = (html: string) =>
  [
    ...html.matchAll(/<(a|span) class="tag-reference-chip is-([a-z-]+)"[^>]*>.*?__label">(.*?)</gu),
  ].map(([, element, status, label]) => `${element} ${status} ${label}`);

describe("tag reference chips", () => {
  const onPage: TagReferenceServices = { contextPageId: CURRENT, follow: () => undefined };

  it("renders Markdown tokens as chips resolved on the containing page", () => {
    const html = render(
      <MarkdownPreview
        source={
          "Go {{tag:start}}, {{tag:setup/install}}, {{tag:setup/step-2}}, {{tag:setup/gone}}, " +
          "{{tag:nowhere/x}}. \\{{tag:start}} `{{tag:start}}` {{tag:Bad}} [{{tag:start}}](/x)"
        }
      />,
      onPage,
    );
    expect(chips(html)).toEqual([
      "a resolved Start",
      "a resolved Install",
      "a resolved setup/step-2",
      "span missing-tag setup/gone",
      "span missing-page nowhere/x",
    ]);
    expect(html).toContain('title="Go to Install · setup/install"');
    expect(html).toMatch(
      /\. \{\{tag:start\}\} <code[^>]*>\{\{tag:start\}\}<\/code> \{\{tag:Bad\}\} <a href="\/x">/u,
    );
  });

  it("cannot follow without a follow service and shows targets without a registry", () => {
    expect(
      chips(render(<MarkdownPreview source="{{tag:start}}" />, { contextPageId: CURRENT })),
    ).toEqual(["span resolved Start"]);
    expect(renderToStaticMarkup(<MarkdownPreview source="{{tag:setup/install}}" />)).toMatch(
      /<span class="tag-reference-chip is-loading"[^>]*>.*__label">setup\/install</u,
    );
  });

  it("requires a page ID in text that belongs to no page", () => {
    const html = render(
      <TagTokenText text={"Read {{tag:setup/install}} then {{tag:start}}\n`{{tag:start}}`"} />,
      { contextPageId: undefined, follow: () => undefined },
    );
    expect(chips(html)).toEqual(["a resolved Install", "span missing-page start"]);
    expect(html).toContain('title="Name the page here, as page-id/start"');
    expect(html).toContain("`{{tag:start}}`");
  });
});

describe("tag token completion", () => {
  it("finds the target being typed and completes it through closing braces", () => {
    expect(tagTokenQuery("See {{tag:set")).toEqual({ from: 10, text: "set" });
    expect(tagTokenQuery("See {{tag:")).toEqual({ from: 10, text: "" });
    expect(tagTokenQuery("See \\{{tag:set")).toBeUndefined();
    expect(tagTokenQuery("{{tag:set}} x")).toBeUndefined();
    const apply = (source: string, completion: { target: string; kind: "page" | "tag" }) => {
      const caret = source.indexOf("|");
      const text = source.replace("|", "");
      const query = tagTokenQuery(text.slice(0, caret))!;
      const change = completeTagToken(text, query.from, caret, completion);
      const next = text.slice(0, change.from) + change.insert + text.slice(change.to);
      return `${next.slice(0, change.caret)}|${next.slice(change.caret)}`;
    };
    expect(apply("{{tag:se|}} after", { target: "setup/", kind: "page" })).toBe(
      "{{tag:setup/|}} after",
    );
    expect(apply("{{tag:setup/in|st}} x", { target: "setup/install", kind: "tag" })).toBe(
      "{{tag:setup/install}}| x",
    );
    expect(apply("{{tag:st|", { target: "start", kind: "tag" })).toBe("{{tag:start}}|");
  });

  it("suggests the current page's tags and page IDs in the editor", () => {
    let state = EditorState.create({
      doc: "See {{tag:}} now",
      selection: { anchor: 10 },
      extensions: [markdown()],
    });
    const source = tagCompletionSource(() => ({ lookup, contextPageId: CURRENT }));
    const result = source(new CompletionContext(state, 10, false))!;
    expect(result.options.map((option) => [option.label, option.detail])).toEqual([
      ["start", "Start"],
      ["setup/", "Page"],
    ]);
    const view = {
      get state() {
        return state;
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;
    const pick = (option: Completion) =>
      typeof option.apply === "function" &&
      option.apply(view, option, result.from, state.selection.main.head);
    pick(result.options[0]!);
    expect(state.doc.toString()).toBe("See {{tag:start}} now");
    expect(state.selection.main.head).toBe("See {{tag:start}}".length);

    const inCode = EditorState.create({ doc: "`{{tag:`", extensions: [markdown()] });
    expect(source(new CompletionContext(inCode, 7, false))).toBeNull();
    const noRegistry = tagCompletionSource(() => ({ lookup: undefined, contextPageId: CURRENT }));
    expect(noRegistry(new CompletionContext(state, 10, false))).toBeNull();
  });
});
