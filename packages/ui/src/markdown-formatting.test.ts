import { describe, expect, it } from "vitest";

import {
  createMarkdownIndentEdit,
  createMarkdownInlineFormattingEdit,
  createMarkdownLinkEdit,
} from "./markdown-formatting";

describe("Markdown inline formatting", () => {
  it("wraps a selection and keeps the formatted text selected", () => {
    expect(createMarkdownInlineFormattingEdit("hello world", 6, 11, "**")).toEqual({
      changes: [{ from: 6, to: 11, insert: "**world**" }],
      selection: { anchor: 8, head: 13 },
    });
  });

  it("removes markers outside a selected range", () => {
    expect(createMarkdownInlineFormattingEdit("hello **world**", 8, 13, "**")).toEqual({
      changes: [
        { from: 6, to: 8, insert: "" },
        { from: 13, to: 15, insert: "" },
      ],
      selection: { anchor: 6, head: 11 },
    });
  });

  it.each([
    ["**word**", 2, 6, "***word***"],
    ["**word**", 0, 8, "***word***"],
    ["***word***", 3, 7, "**word**"],
    ["*word*", 1, 5, "word"],
    ["****", 2, 2, "******"],
  ])("toggles italic in %j at %i-%i without breaking bold", (source, anchor, head, expected) => {
    const { changes } = createMarkdownInlineFormattingEdit(source, anchor, head, "*");
    const result = [...changes]
      .reverse()
      .reduce(
        (text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to),
        source,
      );
    expect(result).toBe(expected);
  });

  it("inserts an empty pair and places the cursor between markers", () => {
    expect(createMarkdownInlineFormattingEdit("hello", 5, 5, "*")).toEqual({
      changes: [{ from: 5, to: 5, insert: "**" }],
      selection: { anchor: 6, head: 6 },
    });
  });

  it("turns selected text into a link and selects its URL placeholder", () => {
    expect(createMarkdownLinkEdit("Read this", 0, 4)).toEqual({
      changes: [{ from: 0, to: 4, insert: "[Read](url)" }],
      selection: { anchor: 7, head: 10 },
    });
  });
});

describe("Markdown indentation", () => {
  const apply = (source: string, anchor: number, head: number, direction: "indent" | "outdent") => {
    const edit = createMarkdownIndentEdit(source, anchor, head, direction);
    let result = source;
    for (const change of [...edit.changes].reverse()) {
      result = result.slice(0, change.from) + change.insert + result.slice(change.to);
    }
    return { result, selection: edit.selection };
  };

  it("nests list items and checkboxes under the previous sibling's content column", () => {
    expect(apply("- one\n- [ ] two", 13, 13, "indent")).toEqual({
      result: "- one\n  - [ ] two",
      selection: { anchor: 15, head: 15 },
    });
    expect(apply("10. one\n11. two", 10, 10, "indent").result).toBe("10. one\n    11. two");
  });

  it("outdents a nested item to its parent's column", () => {
    expect(apply("1. one\n   - two", 12, 12, "outdent")).toEqual({
      result: "1. one\n- two",
      selection: { anchor: 9, head: 9 },
    });
  });

  it("moves every selected line and two spaces for plain text", () => {
    expect(apply("a\nb\nc", 0, 4, "indent").result).toBe("  a\n  b\nc");
    expect(apply("   a\nb", 4, 4, "outdent")).toEqual({
      result: " a\nb",
      selection: { anchor: 2, head: 2 },
    });
    expect(apply("a", 1, 1, "outdent").selection).toEqual({ anchor: 1, head: 1 });
  });
});
