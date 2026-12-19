/**
 * Table editor information that Markdown tables cannot hold, such as formulas and column widths,
 * kept in a hidden HTML comment on the line just above the table. The table itself still holds
 * plain values, so the note reads the same everywhere the comment is ignored.
 */

import type { TableGrid } from "./markdown-table-grid";
import { cellLabel, isFormula } from "./table-grid-formula";

export interface TableFormulaRecord {
  readonly formula: string;
  /** The value written to the Markdown cell, to notice when the cell was edited by hand. */
  readonly result: string;
}

export interface TableMetadata {
  /** Formula cells by A1 label, counting the header as row 1. */
  readonly formulas: Readonly<Record<string, TableFormulaRecord>>;
  /** Column widths in pixels; absent when every column has the default width. */
  readonly columnWidths?: readonly number[];
}

const MARKER = "squillpad-table";
const LINE = /^<!--[ \t]*squillpad-table[ \t]+(\{.*\})[ \t]*-->[ \t]*$/u;
const LABEL = /^([A-Z]{1,3})([1-9]\d{0,4})$/u;
const MAX_WIDTH = 4000;

/** How a result reads once written to a Markdown cell and read back. */
export function markdownCellText(value: string): string {
  return value.replace(/\r\n?|\n/gu, " ").trim();
}

/** Reads a metadata comment line (prefix already removed), or undefined if it is not one. */
export function parseTableMetadataLine(line: string): TableMetadata | undefined {
  const match = LINE.exec(line.trim());
  if (match === null) return undefined;
  let data: unknown;
  try {
    data = JSON.parse(match[1]!);
  } catch {
    return undefined;
  }
  if (typeof data !== "object" || data === null) return undefined;
  const record = data as { formulas?: unknown; widths?: unknown };
  const formulas: Record<string, TableFormulaRecord> = {};
  if (typeof record.formulas === "object" && record.formulas !== null) {
    for (const [label, entry] of Object.entries(record.formulas)) {
      if (!LABEL.test(label) || !Array.isArray(entry)) continue;
      const [formula, result] = entry as unknown[];
      if (typeof formula !== "string" || typeof result !== "string" || !isFormula(formula)) {
        continue;
      }
      formulas[label] = { formula, result };
    }
  }
  const widths = Array.isArray(record.widths)
    ? record.widths.map((width) =>
        typeof width === "number" && Number.isFinite(width) && width > 0
          ? Math.min(MAX_WIDTH, Math.round(width))
          : 0,
      )
    : undefined;
  return widths !== undefined && widths.some((width) => width > 0)
    ? { formulas, columnWidths: widths }
    : { formulas };
}

/** The comment line for metadata, or undefined when there is nothing to keep. */
export function serializeTableMetadataLine(metadata: TableMetadata): string | undefined {
  const formulas = Object.entries(metadata.formulas);
  const widths = metadata.columnWidths;
  if (formulas.length === 0 && widths === undefined) return undefined;
  const data: { formulas?: Record<string, [string, string]>; widths?: readonly number[] } = {};
  if (formulas.length > 0) {
    data.formulas = Object.fromEntries(
      formulas.map(([label, entry]) => [label, [entry.formula, entry.result]]),
    );
  }
  if (widths !== undefined) data.widths = widths;
  // Keep the JSON from ending the comment early or reading as a table row or HTML.
  const json = JSON.stringify(data)
    .replace(/--/gu, "-\\u002d")
    .replace(/\|/gu, "\\u007c")
    .replace(/</gu, "\\u003c")
    .replace(/>/gu, "\\u003e");
  return `<!-- ${MARKER} ${json} -->`;
}

/** Collects the metadata to keep for a grid; `results` are the values written to Markdown. */
export function tableMetadataFromGrid(
  grid: TableGrid,
  results: readonly (readonly string[])[],
  columnWidths: readonly number[] | undefined,
): TableMetadata {
  const formulas: Record<string, TableFormulaRecord> = {};
  grid.rows.forEach((cells, row) =>
    cells.forEach((cell, column) => {
      if (!isFormula(cell.input)) return;
      formulas[cellLabel(row, column)] = {
        formula: cell.input,
        result: markdownCellText(results[row]?.[column] ?? ""),
      };
    }),
  );
  return columnWidths === undefined ? { formulas } : { formulas, columnWidths };
}

/**
 * Puts saved formulas back into a grid read from Markdown. A cell edited by hand since, so that
 * its text no longer matches the saved result, keeps its Markdown value instead.
 */
export function restoreTableFormulas(grid: TableGrid, metadata: TableMetadata): TableGrid {
  if (Object.keys(metadata.formulas).length === 0) return grid;
  return {
    ...grid,
    rows: grid.rows.map((cells, row) =>
      cells.map((cell, column) => {
        const saved = metadata.formulas[cellLabel(row, column)];
        if (saved === undefined || markdownCellText(cell.input) !== saved.result) return cell;
        return { ...cell, input: saved.formula };
      }),
    ),
  };
}
