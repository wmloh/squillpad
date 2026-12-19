import { EditorState } from "@codemirror/state";
import type { PageLinkIndex, PageLinkResolution, PageLinkTarget } from "@squillpad/core-model";
import { describe, expect, it } from "vitest";

import { lintMarkdown, type MarkdownLintIssue } from "./markdown-lint";
import {
  adjacentMarkdownIssue,
  markdownIssueField,
  setMarkdownIssues,
} from "./markdown-lint-marks";

const page = (title: string): PageLinkTarget => ({
  sectionId: "s",
  sectionTitle: "Notes",
  pageId: title,
  title,
  archived: false,
});

const pageLinks: PageLinkIndex = {
  pages: [],
  resolve(target): PageLinkResolution {
    switch (target) {
      case "Home":
        return { status: "resolved", target: page("Home") };
      case "Plan":
        return { status: "ambiguous", candidates: [page("Plan"), page("Plan")] };
      case "Old":
        return {
          status: "trashed",
          candidates: [{ itemId: "t", kind: "page", title: "Old", sectionTitle: "Notes" }],
        };
      default:
        return { status: "missing" };
    }
  },
  linkTarget: () => undefined,
  pageForSlugs: () => undefined,
};

/** Lists `rule: flagged text` pairs for compact assertions. */
function check(source: string): string[] {
  return lintMarkdown(source, { pageLinks }).map(
    (issue) => `${issue.rule}: ${source.slice(issue.from, issue.to)}`,
  );
}

describe("lintMarkdown", () => {
  it("accepts clean Markdown of every checked kind", () => {
    const source = [
      "# Title",
      "",
      '## Part with [[Home]] and [a link](https://example.com/a_b "Title")',
      "",
      "- one *two* **three** ~~four~~",
      "- snake_case and 2 * 3 cost $x$",
      "  * nested list with its own marker",
      "",
      "1. first",
      "2. second",
      "",
      "Paragraph",
      "1) same",
      "1) numbers",
      "",
      "| A | B |",
      "| :-- | --: |",
      "| `a\\|b` | \\* |",
      "",
      "```js",
      "const broken = [](x) **",
      "```",
      "",
      "$$",
      "a_b * c $",
      "$$",
      "",
      "***",
      "![](image.png) and <https://x.y/a_b_> and \\$5",
    ].join("\n");
    expect(check(source)).toEqual([]);
  });

  it("reports broken, trashed and ambiguous page links only with an index", () => {
    const source = "See [[Home]], [[Gone]], [[Old]] and [[Plan]] but not `[[Code]]`.";
    expect(check(source)).toEqual([
      "page-link-missing: [[Gone]]",
      "page-link-trashed: [[Old]]",
      "page-link-ambiguous: [[Plan]]",
    ]);
    expect(lintMarkdown(source)).toEqual([]);
  });

  it("reports empty and malformed inline links", () => {
    expect(check("[](https://a.b) [text]() ![alt](<>) [x](a b) [y](z")).toEqual([
      "link-empty-text: [](https://a.b)",
      "link-empty-destination: [text]()",
      "link-empty-destination: ![alt](<>)",
      "link-malformed: [x](a b)",
      "link-malformed: [y](z",
    ]);
    expect(check("[ok](<a b>) [t](u 'title') [ref] (not a link) `[](x)`")).toEqual([]);
  });

  it("reports heading level skips and empty headings", () => {
    expect(check("# A\n### C\n## B\n#\n## #")).toEqual([
      "heading-level-skip: ###",
      "heading-empty: #",
      "heading-empty: ##",
    ]);
    expect(check("## Start low\n# Up\n## Down\n### Deeper\n# C# #")).toEqual([]);
  });

  it("reports mixed list markers and broken ordered numbering", () => {
    const source =
      "- a\n* b\n\nText\n1. a\n2. b\n\n4. c\n\nText\n3. x\n3) y\n\nText\n1. p\n1. q\n2. r";
    expect(check(source)).toEqual([
      "list-marker-inconsistent: *",
      "ordered-list-numbering: 4",
      "list-marker-inconsistent: )",
      "ordered-list-numbering: 2",
    ]);
    expect(check("- a\n  - b\n- c\n\nText\n\n* d\n\n5. e\n6. f\n   1. g")).toEqual([]);
  });

  it("reports unclosed code fences and display math", () => {
    expect(check("Text\n```ts\n**")).toEqual(["code-fence-unclosed: ```"]);
    expect(check("~~~~\n```\n~~~~")).toEqual([]);
    expect(check("$$\nx")).toEqual(["math-unbalanced: $$"]);
  });

  it("reports unbalanced inline math", () => {
    expect(check("Costs $5 today")).toEqual(["math-unbalanced: $"]);
    expect(check("$$a$$ and $b$\nover $c\nlines$ and \\$ and `$`")).toEqual([]);
  });

  it("reports unmatched emphasis and strikethrough markers", () => {
    expect(check("**bold\n\n*one **two*\n\n~~gone\n\nend_ _x")).toEqual([
      "emphasis-unmatched: **",
      "emphasis-unmatched: *",
      "emphasis-unmatched: **",
      "emphasis-unmatched: ~~",
      "emphasis-unmatched: _",
      "emphasis-unmatched: _",
    ]);
    expect(
      check("*a\nb* **c *d* e** _f_ ~g~ `*` \\* https://a.b/x_y_ [*x*](u_v) $a*b$ a*b*c"),
    ).toEqual([]);
  });

  it("reports table rows and delimiters that do not match the header", () => {
    expect(check("| A | B |\n| --- |\n| 1 | 2 |")).toEqual(["table-row-malformed: | --- |"]);
    expect(check("A | B\n--- | -x-\n1 | 2")).toEqual(["table-row-malformed: --- | -x-"]);
    expect(check("| A | B |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |\n| \\| | 2 |")).toEqual([
      "table-row-malformed: | 1 |",
      "table-row-malformed: | 1 | 2 | 3 |",
    ]);
  });

  it("checks inside blockquotes with source offsets", () => {
    const source = "> # A\n> ### B\n> - x\n> + y";
    expect(check(source)).toEqual(["heading-level-skip: ###", "list-marker-inconsistent: +"]);
  });
});

describe("Markdown issue marks", () => {
  const issue = (from: number, to: number): MarkdownLintIssue => ({
    from,
    to,
    rule: "heading-empty",
    message: "m",
  });

  it("maps marks through edits and drops a mark once its range is edited", () => {
    let state = EditorState.create({ doc: "aa bb cc", extensions: [markdownIssueField] });
    state = state.update({
      effects: setMarkdownIssues.of([issue(0, 2), issue(3, 5), issue(6, 8)]),
    }).state;
    state = state.update({ changes: { from: 0, insert: "xx" } }).state;
    expect(state.field(markdownIssueField).map((i) => [i.from, i.to])).toEqual([
      [2, 4],
      [5, 7],
      [8, 10],
    ]);
    state = state.update({ changes: { from: 6, to: 6, insert: "!" } }).state;
    state = state.update({ changes: { from: 9, to: 10 } }).state;
    expect(state.field(markdownIssueField).map((i) => [i.from, i.to])).toEqual([[2, 4]]);
    state = state.update({ effects: setMarkdownIssues.of([]) }).state;
    expect(state.field(markdownIssueField)).toEqual([]);
  });

  it("steps through issues from the selection and wraps at the ends", () => {
    const issues = [issue(10, 12), issue(2, 4), issue(2, 6)];
    expect(adjacentMarkdownIssue(issues, { from: 0, to: 0 }, 1)).toEqual(issue(2, 4));
    expect(adjacentMarkdownIssue(issues, { from: 2, to: 4 }, 1)).toEqual(issue(2, 6));
    expect(adjacentMarkdownIssue(issues, { from: 2, to: 6 }, 1)).toEqual(issue(10, 12));
    expect(adjacentMarkdownIssue(issues, { from: 10, to: 12 }, 1)).toEqual(issue(2, 4));
    expect(adjacentMarkdownIssue(issues, { from: 2, to: 4 }, -1)).toEqual(issue(10, 12));
    expect(adjacentMarkdownIssue(issues, { from: 8, to: 8 }, -1)).toEqual(issue(2, 6));
    expect(adjacentMarkdownIssue([], { from: 0, to: 0 }, 1)).toBeUndefined();
  });
});
