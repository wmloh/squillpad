import { describe, expect, it } from "vitest";

import { parseMarkdownTable } from "./markdown-table-grid";
import {
  parseTableMetadataLine,
  restoreTableFormulas,
  serializeTableMetadataLine,
  tableMetadataFromGrid,
} from "./markdown-table-metadata";

describe("table metadata comments", () => {
  it("round-trips formulas and widths without breaking the comment or the table", () => {
    const line = serializeTableMetadataLine({
      formulas: { B2: { formula: '=A$1&"-->|<b>"', result: "x-->|<b>" } },
      columnWidths: [128, 240],
    })!;
    expect(line).toMatch(/^<!-- squillpad-table \{.*\} -->$/u);
    // The JSON may not end the comment early, read as a table row or open an HTML tag.
    expect(line.slice(4, -3)).not.toMatch(/--|\||<|>/u);
    expect(parseTableMetadataLine(line)).toEqual({
      formulas: { B2: { formula: '=A$1&"-->|<b>"', result: "x-->|<b>" } },
      columnWidths: [128, 240],
    });
  });

  it("writes nothing when there is nothing to keep and ignores other comments", () => {
    expect(serializeTableMetadataLine({ formulas: {} })).toBeUndefined();
    expect(parseTableMetadataLine("<!-- a note -->")).toBeUndefined();
    expect(parseTableMetadataLine("<!-- squillpad-table {broken -->")).toBeUndefined();
  });

  it("restores formulas only where the Markdown still holds their saved result", () => {
    const grid = parseMarkdownTable(["| a | b |", "| - | - |", "| 5 | 5 |", "| 2 | 9 |"])!;
    const metadata = tableMetadataFromGrid(
      {
        ...grid,
        rows: grid.rows.map((cells, row) =>
          row === 0
            ? cells
            : cells.map((cell, column) => (column === 1 ? { ...cell, input: "=A$2" } : cell)),
        ),
      },
      [
        ["a", "b"],
        ["5", "5"],
        ["2", "5"],
      ],
      undefined,
    );
    expect(Object.keys(metadata.formulas)).toEqual(["B2", "B3"]);
    // B3 was changed to 9 by hand since, so it keeps that value.
    const restored = restoreTableFormulas(grid, metadata);
    expect(restored.rows.map((cells) => cells[1]!.input)).toEqual(["b", "=A$2", "9"]);
  });
});
