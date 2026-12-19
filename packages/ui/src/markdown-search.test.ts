import { describe, expect, it } from "vitest";

import { markdownPreviewTree, type MarkdownAstNode } from "./markdown-preview-pipeline";
import {
  countMarkdownMatches,
  highlightMarkdownSearchMatches,
  searchMarkdown,
} from "./markdown-search";

describe("Markdown search", () => {
  it("indexes case-insensitive matches in visual canvas order", () => {
    const result = searchMarkdown(
      [
        {
          id: "markdown-two",
          kind: "markdown",
          position: [0, 0],
          z: 2,
          width: 100,
          height: 72,
          source: "",
        },
        {
          id: "markdown-one",
          kind: "markdown",
          position: [0, 0],
          z: 1,
          width: 100,
          height: 72,
          source: "",
        },
      ],
      { "markdown-one": "Alpha alpha", "markdown-two": "No match" },
      "alpha",
    );

    expect(result.blocks).toEqual([
      { elementId: "markdown-one", matchOffset: 0, matchCount: 2 },
      { elementId: "markdown-two", matchOffset: 2, matchCount: 0 },
    ]);
    expect(result.matches).toEqual([
      { elementId: "markdown-one", occurrence: 0, index: 0 },
      { elementId: "markdown-one", occurrence: 1, index: 1 },
    ]);
  });

  it("ignores empty and whitespace-only queries", () => {
    expect(searchMarkdown([], {}, "   ")).toEqual({ blocks: [], matches: [] });
  });

  it.each([
    ["a link label but not its destination", "[Guide](https://example.com/guide)", "guide", 1],
    ["hidden link destinations", "[Guide](https://example.com/guide)", "example", 0],
    ["a phrase split by emphasis", "Spatial **note**book pages", "notebook pages", 1],
    ["a phrase across a soft line break", "First line\nsecond line", "line second", 1],
    ["no phrase across separate blocks", "# Heading\n\nParagraph", "heading paragraph", 0],
    ["highlighted code once", "```js\nconst value = 1;\n```", "const value", 1],
    ["inline code without backticks", "Run `pnpm test` now", "`pnpm", 0],
    ["rendered math once per formula", "$x+y$ and $x+y$", "x", 2],
    ["no footnote label hidden for screen readers", "Text[^1]\n\n[^1]: Note", "footnotes", 0],
    ["no Markdown syntax", "**bold** and ==marked==", "**", 0],
    ["text inside inline highlights", "a ==marked== word", "marked word", 1],
  ])("matches %s", (_label, source, query, count) => {
    expect(countMarkdownMatches(source, query)).toBe(count);
  });

  it("maps matches back to source text after case folding changes its length", () => {
    // "İ" lowercases to two code units, which must not shift later highlights.
    const tree = markdownPreviewTree("İstanbul and Ankara");
    highlightMarkdownSearchMatches(tree, "ANKARA", 0, 0);
    expect(markTexts(tree)).toEqual([["0", "Ankara"]]);

    const folded = markdownPreviewTree("İstanbul and Ankara");
    highlightMarkdownSearchMatches(folded, "İSTANBUL", 0, undefined);
    expect(markTexts(folded)).toEqual([["0", "İstanbul"]]);
  });

  it("numbers every piece of a formatted match with one match index", () => {
    const tree = markdownPreviewTree("Spatial **note**book and note**book**");
    highlightMarkdownSearchMatches(tree, "notebook", 4, 5);
    expect(markTexts(tree)).toEqual([
      ["4", "note"],
      ["4", "book"],
      ["5", "note"],
      ["5", "book"],
    ]);
    expect(countMarkdownMatches("Spatial **note**book and note**book**", "notebook")).toBe(2);
  });
});

function markTexts(node: MarkdownAstNode): [string, string][] {
  const match = node.properties?.["data-markdown-search-match"];
  if (node.tagName === "mark" && typeof match === "string") {
    return [[match, (node.children ?? []).map((child) => child.value ?? "").join("")]];
  }
  return (node.children ?? []).flatMap(markTexts);
}
