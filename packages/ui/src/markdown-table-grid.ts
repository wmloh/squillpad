/**
 * The grid behind the floating table editor: reading and writing GFM pipe tables, CSV and
 * spreadsheet clipboard text. Row 0 is the Markdown header row; cell text is the user's input
 * (plain inline Markdown or an `=` formula), and whole-cell formatting is kept apart from it.
 */

export type GridAlignment = "none" | "left" | "center" | "right";

export interface GridCellFormat {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly strike?: boolean;
  readonly code?: boolean;
}

export interface GridCell {
  /** What the user typed: inline Markdown text, or a formula starting with `=`. */
  readonly input: string;
  readonly format: GridCellFormat;
}

export interface TableGrid {
  /** Row 0 is the header; every row has one cell per column. */
  readonly rows: readonly (readonly GridCell[])[];
  readonly alignments: readonly GridAlignment[];
}

/** Body rows below the header and columns, matching the `/table4x3` limits. */
export const GRID_MAX_BODY_ROWS = 100;
export const GRID_MAX_COLUMNS = 20;

export const EMPTY_CELL: GridCell = { input: "", format: {} };

export function createTableGrid(bodyRows: number, columns: number): TableGrid {
  const width = clamp(columns, 1, GRID_MAX_COLUMNS);
  const height = clamp(bodyRows, 1, GRID_MAX_BODY_ROWS) + 1;
  return {
    rows: Array.from({ length: height }, (_row, row) =>
      Array.from({ length: width }, (_cell, column) =>
        row === 0 ? { input: `Column ${column + 1}`, format: {} } : EMPTY_CELL,
      ),
    ),
    alignments: Array.from({ length: width }, () => "none"),
  };
}

/** Resizes a grid, keeping existing cells and trimming from the bottom and right. */
export function resizeTableGrid(grid: TableGrid, bodyRows: number, columns: number): TableGrid {
  const width = clamp(columns, 1, GRID_MAX_COLUMNS);
  const height = clamp(bodyRows, 1, GRID_MAX_BODY_ROWS) + 1;
  return {
    rows: Array.from({ length: height }, (_row, row) =>
      Array.from(
        { length: width },
        (_cell, column) =>
          grid.rows[row]?.[column] ??
          (row === 0 ? { input: `Column ${column + 1}`, format: {} } : EMPTY_CELL),
      ),
    ),
    alignments: Array.from({ length: width }, (_value, column) =>
      column < grid.alignments.length ? grid.alignments[column]! : "none",
    ),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(Number.isFinite(value) ? value : min)));
}

// ---------------------------------------------------------------------------------------------
// Markdown cells

/** A Markdown cell value: pipes escaped, line breaks flattened, then whole-cell formatting. */
export function formatMarkdownCell(text: string, format: GridCellFormat): string {
  let value = text.replace(/\r\n?|\n/gu, " ").trim();
  if (value.length === 0) return "";
  if (format.code === true) {
    const longest = Math.max(0, ...[...value.matchAll(/`+/gu)].map((match) => match[0].length));
    const fence = "`".repeat(longest + 1);
    const pad = value.startsWith("`") || value.endsWith("`") ? " " : "";
    value = `${fence}${pad}${value}${pad}${fence}`;
  }
  // Escape pipes not already escaped; in GFM tables this holds inside code spans too.
  value = value.replace(/(^|[^\\])((?:\\\\)*)\|/gu, "$1$2\\|");
  if (format.bold === true && format.italic === true) value = `***${value}***`;
  else if (format.bold === true) value = `**${value}**`;
  else if (format.italic === true) value = `*${value}*`;
  if (format.strike === true) value = `~~${value}~~`;
  return value;
}

/** Reads a Markdown cell back into text and whole-cell formatting. */
export function parseMarkdownCell(source: string): GridCell {
  let value = source.trim().replace(/\\\|/gu, "|");
  const format: { bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean } = {};
  const unwrap = (marker: string): boolean => {
    if (value.length <= marker.length * 2) return false;
    if (!value.startsWith(marker) || !value.endsWith(marker)) return false;
    const inner = value.slice(marker.length, -marker.length);
    // `**a** and **b**` is not one bold run.
    if (inner.includes(marker) || /^\s|\s$/u.test(inner)) return false;
    value = inner;
    return true;
  };
  if (unwrap("~~")) format.strike = true;
  if (unwrap("***") || unwrap("___")) {
    format.bold = true;
    format.italic = true;
  } else if (unwrap("**") || unwrap("__")) {
    format.bold = true;
    if (unwrap("*") || unwrap("_")) format.italic = true;
  } else if (unwrap("*") || unwrap("_")) {
    format.italic = true;
    if (unwrap("**") || unwrap("__")) format.bold = true;
  }
  const code = /^(`+)(.*?)\1$/su.exec(value);
  if (code !== null && !code[2]!.includes(code[1]!)) {
    const inner = code[2]!;
    value = /^ .* $/su.test(inner) && inner.trim().length > 0 ? inner.slice(1, -1) : inner;
    format.code = true;
  }
  return { input: value, format };
}

/** Splits a table row on unescaped pipes, dropping the optional outer pipes. */
export function splitMarkdownTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (/(^|[^\\])(\\\\)*\|$/u.test(text)) text = text.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (character === "\\" && index + 1 < text.length) {
      current += character + text[index + 1];
      index += 1;
    } else if (character === "|") {
      cells.push(current);
      current = "";
    } else {
      current += character;
    }
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

const DELIMITER_CELL = /^:?-+:?$/u;

export function isMarkdownTableDelimiterRow(line: string): boolean {
  if (!line.includes("-")) return false;
  const cells = splitMarkdownTableRow(line);
  return cells.length > 0 && cells.every((cell) => DELIMITER_CELL.test(cell));
}

function alignmentFromDelimiter(cell: string): GridAlignment {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return "none";
}

/** Reads table lines (prefix already removed) into a grid, or undefined if they are not one. */
export function parseMarkdownTable(lines: readonly string[]): TableGrid | undefined {
  if (lines.length < 2 || !isMarkdownTableDelimiterRow(lines[1]!)) return undefined;
  const header = splitMarkdownTableRow(lines[0]!);
  const delimiter = splitMarkdownTableRow(lines[1]!);
  if (header.length !== delimiter.length) return undefined;
  const width = Math.min(header.length, GRID_MAX_COLUMNS);
  const body = lines.slice(2, 2 + GRID_MAX_BODY_ROWS).map(splitMarkdownTableRow);
  const rows = [header, ...body].map((cells) =>
    Array.from({ length: width }, (_value, column) => parseMarkdownCell(cells[column] ?? "")),
  );
  if (rows.length === 1) rows.push(Array.from({ length: width }, () => EMPTY_CELL));
  return {
    rows,
    alignments: delimiter.slice(0, width).map(alignmentFromDelimiter),
  };
}

/** Display width of a string, counting wide East Asian characters as two columns. */
function textWidth(text: string): number {
  let width = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    width +=
      code >= 0x1100 &&
      /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\uFF00-\uFFEF]/u.test(
        character,
      )
        ? 2
        : 1;
  }
  return width;
}

/** Writes rows of display values as an aligned GFM pipe table, one string per line. */
export function serializeMarkdownTable(
  values: readonly (readonly string[])[],
  formats: readonly (readonly GridCellFormat[])[],
  alignments: readonly GridAlignment[],
): string[] {
  const cells = values.map((row, rowIndex) =>
    row.map((value, column) => formatMarkdownCell(value, formats[rowIndex]?.[column] ?? {})),
  );
  const columns = alignments.length;
  const widths = Array.from({ length: columns }, (_value, column) =>
    Math.max(3, ...cells.map((row) => textWidth(row[column] ?? ""))),
  );
  const pad = (text: string, column: number) => {
    const space = " ".repeat(widths[column]! - textWidth(text));
    const alignment = alignments[column];
    if (alignment === "right") return space + text;
    if (alignment === "center") {
      const left = Math.floor(space.length / 2);
      return space.slice(0, left) + text + space.slice(left);
    }
    return text + space;
  };
  const line = (row: readonly string[]) =>
    `| ${row.map((cell, column) => pad(cell, column)).join(" | ")} |`;
  const delimiter = alignments.map((alignment, column) => {
    const width = widths[column]!;
    if (alignment === "left") return `:${"-".repeat(width - 1)}`;
    if (alignment === "right") return `${"-".repeat(width - 1)}:`;
    if (alignment === "center") return `:${"-".repeat(width - 2)}:`;
    return "-".repeat(width);
  });
  return [line(cells[0] ?? []), `| ${delimiter.join(" | ")} |`, ...cells.slice(1).map(line)];
}

// ---------------------------------------------------------------------------------------------
// Tables in a Markdown document

export interface MarkdownTableRange {
  /** 1-based first and last document line of the table. */
  readonly startLine: number;
  readonly endLine: number;
  /** Indentation and quote markers repeated before every table line. */
  readonly prefix: string;
}

const LINE_PREFIX = /^[ \t]*(?:>[ \t]?)*[ \t]*/u;
const FENCE = /^[ \t>]*(`{3,}|~{3,})/u;

function hasUnescapedPipe(text: string): boolean {
  return /(^|[^\\])(\\\\)*\|/u.test(text);
}

/** Finds GFM tables outside fenced code; `lines` are the document's lines in order. */
export function findMarkdownTables(lines: readonly string[]): MarkdownTableRange[] {
  const tables: MarkdownTableRange[] = [];
  let fence: string | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index]!;
    const marker = FENCE.exec(text)?.[1];
    if (fence !== undefined) {
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) {
        fence = undefined;
      }
      continue;
    }
    if (marker !== undefined) {
      fence = marker;
      continue;
    }
    const prefix = LINE_PREFIX.exec(text)![0];
    const next = lines[index + 1];
    if (
      next === undefined ||
      !hasUnescapedPipe(text.slice(prefix.length)) ||
      !next.startsWith(prefix) ||
      !isMarkdownTableDelimiterRow(next.slice(prefix.length)) ||
      splitMarkdownTableRow(text.slice(prefix.length)).length !==
        splitMarkdownTableRow(next.slice(prefix.length)).length
    ) {
      continue;
    }
    let end = index + 1;
    while (end + 1 < lines.length) {
      const row = lines[end + 1]!;
      if (!row.startsWith(prefix)) break;
      const body = row.slice(prefix.length);
      if (body.trim().length === 0 || !hasUnescapedPipe(body)) break;
      end += 1;
    }
    tables.push({ startLine: index + 1, endLine: end + 1, prefix });
    index = end;
  }
  return tables;
}

/** The table containing a 1-based line, if any. */
export function markdownTableAtLine(
  lines: readonly string[],
  lineNumber: number,
): MarkdownTableRange | undefined {
  return findMarkdownTables(lines).find(
    (table) => lineNumber >= table.startLine && lineNumber <= table.endLine,
  );
}

// ---------------------------------------------------------------------------------------------
// CSV and spreadsheet clipboard text

/** Guesses the separator from the first record: tab, semicolon or comma. */
export function detectDelimiter(text: string): string {
  // Separators inside quoted fields are text.
  const firstLine = firstRecord(text).replace(/"(?:[^"]|"")*"/gu, "");
  const counts = ["\t", ";", ","].map((delimiter) => ({
    delimiter,
    count: firstLine.split(delimiter).length - 1,
  }));
  const best = counts.reduce((a, b) => (b.count > a.count ? b : a));
  return best.count === 0 ? "," : best.delimiter;
}

function firstRecord(text: string): string {
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') quoted = !quoted;
    else if (!quoted && (character === "\n" || character === "\r")) return text.slice(0, index);
  }
  return text;
}

/** Parses RFC 4180 delimited text; quoted fields may hold separators, quotes and line breaks. */
export function parseDelimited(text: string, delimiter = detectDelimiter(text)): string[][] {
  const source = text.replace(/^\uFEFF/u, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let fieldStarted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += character;
      }
      continue;
    }
    if (character === '"' && !fieldStarted) {
      quoted = true;
      fieldStarted = true;
    } else if (character === delimiter) {
      row.push(field);
      field = "";
      fieldStarted = false;
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && source[index + 1] === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      fieldStarted = false;
    } else {
      field += character;
      fieldStarted = true;
    }
  }
  if (fieldStarted || field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Writes rows as delimited text, quoting fields that need it. */
export function serializeDelimited(rows: readonly (readonly string[])[], delimiter = ","): string {
  const quote = (value: string) =>
    value.includes(delimiter) || /["\r\n]/u.test(value) || /^\s|\s$/u.test(value)
      ? `"${value.replace(/"/gu, '""')}"`
      : value;
  return rows.map((row) => row.map(quote).join(delimiter)).join("\r\n");
}

/** Builds a grid from imported records: the first record becomes the header. */
export function tableGridFromRecords(records: readonly (readonly string[])[]): TableGrid {
  const cleaned = records.filter((record) => record.some((value) => value.trim().length > 0));
  const width = clamp(Math.max(1, ...cleaned.map((record) => record.length)), 1, GRID_MAX_COLUMNS);
  const height = clamp(cleaned.length - 1, 1, GRID_MAX_BODY_ROWS) + 1;
  return {
    rows: Array.from({ length: height }, (_row, row) =>
      Array.from({ length: width }, (_cell, column) => {
        const value = cleaned[row]?.[column] ?? "";
        return { input: value.replace(/\r\n?|\n/gu, " ").trim(), format: {} };
      }),
    ),
    alignments: Array.from({ length: width }, () => "none"),
  };
}
