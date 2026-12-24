import { describe, expect, it } from "vitest";

import {
  findMarkdownTables,
  formatMarkdownCell,
  parseDelimited,
  parseMarkdownCell,
  parseMarkdownTable,
  serializeDelimited,
  serializeMarkdownTable,
  tableGridFromRecords,
} from "./markdown-table-grid";

describe("Markdown table cells", () => {
  it("round-trips whole-cell formatting, pipes and code", () => {
    const cases = [
      { input: "plain", format: {} },
      { input: "a|b", format: {} },
      { input: "loud", format: { bold: true } },
      { input: "both", format: { bold: true, italic: true } },
      { input: "gone", format: { strike: true, italic: true } },
      { input: "x | `y`", format: { code: true } },
    ];
    for (const cell of cases) {
      expect(parseMarkdownCell(formatMarkdownCell(cell.input, cell.format))).toEqual(cell);
    }
    expect(formatMarkdownCell("a|b", { bold: true })).toBe("**a\\|b**");
    expect(formatMarkdownCell("x | `y`", { code: true })).toBe("`` x \\| `y` ``");
    expect(formatMarkdownCell("two\nlines", {})).toBe("two lines");
  });

  it("leaves partly formatted text as Markdown", () => {
    expect(parseMarkdownCell("**a** and **b**")).toEqual({ input: "**a** and **b**", format: {} });
    expect(parseMarkdownCell("[link](x) *y*")).toEqual({ input: "[link](x) *y*", format: {} });
  });
});

describe("Markdown tables", () => {
  it("reads alignment and ragged rows, and writes an aligned table", () => {
    const grid = parseMarkdownTable([
      "| Name | Qty | Note |",
      "| :--- | ---: | :-: |",
      "| **Pen** | 3 |",
      "| Ink \\| blue | 10 | ok | extra |",
    ])!;
    expect(grid.alignments).toEqual(["left", "right", "center"]);
    expect(grid.rows[1]).toEqual([
      { input: "Pen", format: { bold: true } },
      { input: "3", format: {} },
      { input: "", format: {} },
    ]);
    expect(grid.rows[2]![0]!.input).toBe("Ink | blue");
    const lines = serializeMarkdownTable(
      grid.rows.map((row) => row.map((cell) => cell.input)),
      grid.rows.map((row) => row.map((cell) => cell.format)),
      grid.alignments,
    );
    expect(lines).toEqual([
      "| Name        | Qty | Note |",
      "| :---------- | --: | :--: |",
      "| **Pen**     |   3 |      |",
      "| Ink \\| blue |  10 |  ok  |",
    ]);
    expect(parseMarkdownTable(lines)).toEqual(grid);
  });

  it("finds tables outside code fences, with quote prefixes", () => {
    const doc = [
      "Intro",
      "",
      "| a | b |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "```",
      "| c | d |",
      "|---|---|",
      "```",
      "> | e |",
      "> | - |",
      "> | 3 |",
      "not | a table",
    ];
    expect(findMarkdownTables(doc)).toEqual([
      { startLine: 3, endLine: 5, prefix: "" },
      { startLine: 11, endLine: 13, prefix: "> " },
    ]);
  });
});

describe("CSV", () => {
  it("parses quoted fields and detects the separator", () => {
    expect(parseDelimited('a,"b, c","say ""hi"""\r\n1,"two\nlines",3\n')).toEqual([
      ["a", "b, c", 'say "hi"'],
      ["1", "two\nlines", "3"],
    ]);
    expect(parseDelimited("x;y\n1;2")).toEqual([
      ["x", "y"],
      ["1", "2"],
    ]);
    expect(parseDelimited('"Last, first, middle";y\n1;2')[0]).toEqual(["Last, first, middle", "y"]);
    expect(parseDelimited("x\ty\n1\t2")).toEqual([
      ["x", "y"],
      ["1", "2"],
    ]);
  });

  it("writes fields back with quoting where needed", () => {
    const rows = [["a", "b, c", 'q"', " pad"]];
    expect(serializeDelimited(rows)).toBe('a,"b, c","q"""," pad"');
    expect(parseDelimited(serializeDelimited(rows), ",")).toEqual(rows);
  });

  it("builds a grid with the first record as header and flattens line breaks", () => {
    const grid = tableGridFromRecords([["h1", "h2"], ["one\ntwo"], [""]]);
    expect(grid.rows.map((row) => row.map((cell) => cell.input))).toEqual([
      ["h1", "h2"],
      ["one two", ""],
    ]);
  });
});
