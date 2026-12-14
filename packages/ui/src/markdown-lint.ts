import { findPageLinks, type PageLinkIndex } from "@squillpad/core-model";

/** Identifies the check that reported a Markdown issue. */
export type MarkdownLintRule =
  | "page-link-missing"
  | "page-link-trashed"
  | "page-link-ambiguous"
  | "link-empty-text"
  | "link-empty-destination"
  | "link-malformed"
  | "heading-level-skip"
  | "heading-empty"
  | "list-marker-inconsistent"
  | "ordered-list-numbering"
  | "code-fence-unclosed"
  | "math-unbalanced"
  | "emphasis-unmatched"
  | "table-row-malformed";

/** One problem in Markdown source, as a non-empty `[from, to)` source range. */
export interface MarkdownLintIssue {
  readonly from: number;
  readonly to: number;
  readonly rule: MarkdownLintRule;
  readonly message: string;
}

export interface MarkdownLintOptions {
  /** Resolves `[[Page]]` links; page link rules are skipped without it. */
  readonly pageLinks?: PageLinkIndex | undefined;
}

interface SourceLine {
  readonly start: number;
  readonly contentStart: number;
  readonly content: string;
  /** Number of `>` blockquote markers before the content. */
  readonly quoteDepth: number;
  kind: "text" | "code" | "math";
  table: boolean;
}

/** Inline text with the source offset of each character. */
interface InlineUnit {
  text: string;
  readonly offsets: number[];
}

interface ListState {
  readonly ordered: boolean;
  readonly marker: string;
  readonly first: number;
  last: number;
  count: number;
  mode?: "same" | "sequential";
}

const QUOTE_PREFIX = /^(?: {0,3}>[ \t]?)*/u;
const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/u;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;
const ATX_HEADING = /^( {0,3})(#{1,6})(?=[ \t]|$)(.*)$/u;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/u;
const LIST_ITEM = /^( *)([-*+]|\d{1,9}[.)])(?=[ \t]|$)/u;
const BLANK = /^[ \t]*$/u;
const ESCAPABLE = /[!-/:-@[-`{-~]/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const WHITESPACE = /\s/u;
const UNMASKED_LINK_SPANS =
  /<[a-z][a-z0-9+.-]{1,31}:[^\s<>]*>|<\/?[a-z][^<>\n]*>|https?:\/\/[^\s<>()]+|www\.[^\s<>()]+|\[\[[^[\]\n]+\]\]/giu;

/**
 * Checks Markdown source for broken links, structural slips and unbalanced syntax.
 * Issues are sorted by position; fenced code and display math are not checked inside.
 */
export function lintMarkdown(
  source: string,
  options: MarkdownLintOptions = {},
): MarkdownLintIssue[] {
  const issues: MarkdownLintIssue[] = [];
  const lines = scanLines(source, issues);
  lintTables(lines, issues);
  for (const unit of lintBlocks(lines, issues)) lintInline(unit, issues);
  if (options.pageLinks !== undefined) lintPageLinks(source, lines, options.pageLinks, issues);
  return issues.sort((a, b) => a.from - b.from || a.to - b.to);
}

function issue(
  issues: MarkdownLintIssue[],
  from: number,
  to: number,
  rule: MarkdownLintRule,
  message: string,
): void {
  issues.push({ from, to: Math.max(to, from + 1), rule, message });
}

/** Splits lines, strips blockquote markers and classifies fenced code and display math. */
function scanLines(source: string, issues: MarkdownLintIssue[]): SourceLine[] {
  const lines: SourceLine[] = [];
  let fence: { char: string; length: number; from: number } | undefined;
  let math: { from: number } | undefined;
  let start = 0;
  for (const raw of source.split("\n")) {
    const prefix = QUOTE_PREFIX.exec(raw)?.[0] ?? "";
    const content = raw.slice(prefix.length);
    const line: SourceLine = {
      start,
      contentStart: start + prefix.length,
      content,
      quoteDepth: [...prefix].filter((char) => char === ">").length,
      kind: "text",
      table: false,
    };
    start += raw.length + 1;
    lines.push(line);
    if (fence !== undefined) {
      line.kind = "code";
      const closing = FENCE_CLOSE.exec(content)?.[1];
      if (closing?.[0] === fence.char && closing.length >= fence.length) fence = undefined;
      continue;
    }
    if (math !== undefined) {
      line.kind = "math";
      if (content.includes("$$")) math = undefined;
      continue;
    }
    const opening = FENCE_OPEN.exec(content);
    const marker = opening?.[2];
    if (opening !== null && marker !== undefined) {
      if (!(marker.startsWith("`") && opening[3]?.includes("`") === true)) {
        line.kind = "code";
        const from = line.contentStart + (opening[1]?.length ?? 0);
        fence = { char: marker[0] as string, length: marker.length, from };
        continue;
      }
    }
    if (/^ {0,3}\$\$/u.test(content)) {
      line.kind = "math";
      const delimiters = content.match(/(?<!\\)\$\$/gu)?.length ?? 0;
      if (delimiters % 2 === 1) math = { from: line.contentStart + content.indexOf("$$") };
    }
  }
  if (fence !== undefined) {
    issue(
      issues,
      fence.from,
      fence.from + fence.length,
      "code-fence-unclosed",
      "Code fence is never closed",
    );
  }
  if (math !== undefined) {
    issue(issues, math.from, math.from + 2, "math-unbalanced", "Display math `$$` is never closed");
  }
  return lines;
}

/** Counts GitHub table cells: unescaped pipes split cells, with optional outer pipes. */
function tableCells(content: string): string[] {
  let row = content.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !isEscaped(row, row.length - 1)) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let index = 0; index < row.length; index += 1) {
    const char = row[index] as string;
    if (char === "\\" && index + 1 < row.length) {
      cell += char + (row[index + 1] as string);
      index += 1;
    } else if (char === "|") {
      cells.push(cell);
      cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell);
  return cells;
}

function hasUnescapedPipe(content: string): boolean {
  for (let index = content.indexOf("|"); index !== -1; index = content.indexOf("|", index + 1)) {
    if (!isEscaped(content, index)) return true;
  }
  return false;
}

function lintTables(lines: SourceLine[], issues: MarkdownLintIssue[]): void {
  for (let index = 0; index + 1 < lines.length; index += 1) {
    const header = lines[index] as SourceLine;
    const delimiter = lines[index + 1] as SourceLine;
    if (header.kind !== "text" || header.table || delimiter.kind !== "text") continue;
    if (header.quoteDepth !== delimiter.quoteDepth || !hasUnescapedPipe(header.content)) continue;
    if (!looksLikeDelimiterRow(delimiter.content)) continue;
    const columns = tableCells(header.content).length;
    const delimiterCells = tableCells(delimiter.content);
    const rowFrom = (line: SourceLine) =>
      line.contentStart + (line.content.length - line.content.trimStart().length);
    const rowTo = (line: SourceLine) => line.contentStart + line.content.trimEnd().length;
    header.table = true;
    delimiter.table = true;
    if (delimiterCells.length !== columns) {
      issue(
        issues,
        rowFrom(delimiter),
        rowTo(delimiter),
        "table-row-malformed",
        `Table delimiter row has ${plural(delimiterCells.length, "cell")}; the header has ${columns}`,
      );
    } else if (delimiterCells.some((cell) => !/^:?-+:?$/u.test(cell.trim()))) {
      issue(
        issues,
        rowFrom(delimiter),
        rowTo(delimiter),
        "table-row-malformed",
        "Table delimiter cells must be dashes with optional colons, such as `---` or `:-:`",
      );
    }
    let row = index + 2;
    for (; row < lines.length; row += 1) {
      const line = lines[row] as SourceLine;
      if (line.kind !== "text" || line.quoteDepth !== header.quoteDepth) break;
      if (BLANK.test(line.content) || !hasUnescapedPipe(line.content)) break;
      line.table = true;
      const cells = tableCells(line.content).length;
      if (cells !== columns) {
        issue(
          issues,
          rowFrom(line),
          rowTo(line),
          "table-row-malformed",
          `Table row has ${plural(cells, "cell")}; the header has ${columns}`,
        );
      }
    }
    index = row - 1;
  }
}

/** Checks headings and lists, and groups the remaining text into inline units. */
/** A row meant as a table delimiter: piped cells that each start or end with dashes. */
function looksLikeDelimiterRow(content: string): boolean {
  if (!content.includes("|") || !content.includes("-")) return false;
  return tableCells(content).every((cell) => /^:?-|-:?$/u.test(cell.trim()));
}

function lintBlocks(lines: readonly SourceLine[], issues: MarkdownLintIssue[]): InlineUnit[] {
  const units: InlineUnit[] = [];
  let unit: InlineUnit | undefined;
  let headingLevel: number | undefined;
  const lists = new Map<number, ListState>();
  let quoteDepth = 0;
  const flush = () => {
    if (unit !== undefined) units.push(unit);
    unit = undefined;
  };
  const append = (line: SourceLine, from: number) => {
    unit ??= { text: "", offsets: [] };
    if (unit.text.length > 0) {
      unit.text += "\n";
      unit.offsets.push(line.contentStart - 1);
    }
    unit.text += line.content.slice(from);
    for (let index = from; index < line.content.length; index += 1) {
      unit.offsets.push(line.contentStart + index);
    }
  };

  for (const line of lines) {
    if (line.kind !== "text") {
      flush();
      continue;
    }
    const { content } = line;
    if (line.quoteDepth !== quoteDepth) {
      flush();
      lists.clear();
      quoteDepth = line.quoteDepth;
    }
    if (BLANK.test(content)) {
      flush();
      continue;
    }
    if (line.table) {
      flush();
      lists.clear();
      append(line, 0);
      flush();
      continue;
    }
    if (THEMATIC_BREAK.test(content)) {
      flush();
      lists.clear();
      continue;
    }
    const heading = ATX_HEADING.exec(content);
    if (heading !== null) {
      flush();
      lists.clear();
      const indent = heading[1]?.length ?? 0;
      const level = heading[2]?.length ?? 1;
      const from = line.contentStart + indent;
      const text = (heading[3] ?? "").replace(/(?:^|[ \t])#+[ \t]*$/u, "").trim();
      if (text.length === 0)
        issue(issues, from, from + level, "heading-empty", "Heading has no text");
      if (headingLevel !== undefined && level > headingLevel + 1) {
        issue(
          issues,
          from,
          from + level,
          "heading-level-skip",
          `Heading jumps from level ${headingLevel} to level ${level}; use level ${headingLevel + 1}`,
        );
      }
      headingLevel = level;
      append(line, indent + level);
      flush();
      continue;
    }
    const item = LIST_ITEM.exec(content);
    if (item !== null) {
      flush();
      const indent = item[1]?.length ?? 0;
      const marker = item[2] ?? "-";
      lintListItem(lists, indent, marker, line.contentStart + indent, issues);
      append(line, indent + marker.length);
      continue;
    }
    // A paragraph at the margin after a blank line or another block ends any open list.
    if (unit === undefined && content.length - content.trimStart().length === 0) lists.clear();
    append(line, 0);
  }
  flush();
  return units;
}

function lintListItem(
  lists: Map<number, ListState>,
  indent: number,
  marker: string,
  from: number,
  issues: MarkdownLintIssue[],
): void {
  for (const key of lists.keys()) if (key > indent) lists.delete(key);
  const ordered = /^\d/u.test(marker);
  const delimiter = ordered ? marker.slice(-1) : marker;
  const number = ordered ? Number.parseInt(marker, 10) : 0;
  const list = lists.get(indent);
  if (list === undefined || list.ordered !== ordered) {
    lists.set(indent, { ordered, marker: delimiter, first: number, last: number, count: 1 });
    return;
  }
  const to = from + marker.length;
  if (delimiter !== list.marker) {
    issue(
      issues,
      ordered ? to - 1 : from,
      to,
      "list-marker-inconsistent",
      `List marker \`${delimiter}\` differs from \`${list.marker}\` earlier in this list`,
    );
  }
  if (ordered) {
    if (list.count === 1) list.mode = number === list.first ? "same" : "sequential";
    const expected = list.mode === "same" ? list.first : list.last + 1;
    if (number !== expected) {
      issue(
        issues,
        from,
        to - 1,
        "ordered-list-numbering",
        `Expected item number ${expected}, found ${number}`,
      );
    }
    list.last = number;
  }
  list.count += 1;
}

function lintInline(unit: InlineUnit, issues: MarkdownLintIssue[]): void {
  const { text } = unit;
  const masked = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\\" && ESCAPABLE.test(text[index + 1] ?? "")) {
      masked.fill(1, index, index + 2);
      index += 1;
    }
  }
  maskCodeSpans(text, masked);
  for (const match of text.matchAll(UNMASKED_LINK_SPANS)) {
    if (masked[match.index] === 0) masked.fill(1, match.index, match.index + match[0].length);
  }
  lintLinks(unit, masked, issues);
  lintInlineMath(unit, masked, issues);
  lintEmphasis(unit, masked, issues);
}

function maskCodeSpans(text: string, masked: Uint8Array): void {
  const runs: { start: number; length: number }[] = [];
  for (const match of text.matchAll(/`+/gu)) {
    if (masked[match.index] === 0) runs.push({ start: match.index, length: match[0].length });
  }
  for (let index = 0; index < runs.length; index += 1) {
    const open = runs[index] as (typeof runs)[number];
    const closeIndex = runs.findIndex((run, at) => at > index && run.length === open.length);
    if (closeIndex === -1) {
      masked.fill(1, open.start, open.start + open.length);
      continue;
    }
    const close = runs[closeIndex] as (typeof runs)[number];
    masked.fill(1, open.start, close.start + close.length);
    index = closeIndex;
  }
}

function lintLinks(unit: InlineUnit, masked: Uint8Array, issues: MarkdownLintIssue[]): void {
  const { text } = unit;
  for (let open = 0; open < text.length; open += 1) {
    if (text[open] !== "[" || masked[open] === 1) continue;
    let depth = 0;
    let close = -1;
    for (let index = open + 1; index < text.length; index += 1) {
      if (masked[index] === 1) continue;
      if (text[index] === "[") depth += 1;
      else if (text[index] === "]") {
        if (depth === 0) {
          close = index;
          break;
        }
        depth -= 1;
      }
    }
    if (close === -1 || text[close + 1] !== "(" || masked[close + 1] === 1) continue;
    const image = open > 0 && text[open - 1] === "!" && masked[open - 1] === 0;
    const start = image ? open - 1 : open;
    const lineEnd = text.indexOf("\n", close) === -1 ? text.length : text.indexOf("\n", close);
    let end = -1;
    let parens = 0;
    for (let index = close + 2; index < lineEnd; index += 1) {
      if (masked[index] === 1) continue;
      if (text[index] === "(") parens += 1;
      else if (text[index] === ")") {
        if (parens === 0) {
          end = index;
          break;
        }
        parens -= 1;
      }
    }
    const range = (to: number) =>
      [unit.offsets[start] ?? 0, (unit.offsets[to - 1] ?? 0) + 1] as const;
    if (end === -1) {
      const [from, to] = range(lineEnd);
      issue(issues, from, to, "link-malformed", "Link is missing its closing `)`");
      masked.fill(1, close + 1, lineEnd);
      continue;
    }
    const [from, to] = range(end + 1);
    const inner = text.slice(close + 2, end).trim();
    let destination: string;
    let rest: string;
    if (inner.startsWith("<")) {
      const angle = inner.indexOf(">");
      destination = angle === -1 ? inner.slice(1) : inner.slice(1, angle);
      rest = angle === -1 ? "" : inner.slice(angle + 1).trim();
    } else {
      const parts = /^(\S*)\s*([\s\S]*)$/u.exec(inner);
      destination = parts?.[1] ?? "";
      rest = parts?.[2] ?? "";
    }
    if (destination.trim().length === 0) {
      issue(
        issues,
        from,
        to,
        "link-empty-destination",
        image ? "Image has no source" : "Link has no destination",
      );
    } else if (rest.length > 0 && !/^(?:"[^"]*"|'[^']*'|\([^)]*\))$/u.test(rest)) {
      issue(
        issues,
        from,
        to,
        "link-malformed",
        "Link destination contains spaces; wrap it in `<…>` or write them as `%20`",
      );
    }
    if (!image && text.slice(open + 1, close).trim().length === 0) {
      issue(issues, from, to, "link-empty-text", "Link has no text");
    }
    masked.fill(1, close + 1, end + 1);
  }
}

function lintInlineMath(unit: InlineUnit, masked: Uint8Array, issues: MarkdownLintIssue[]): void {
  const { text } = unit;
  const open = new Map<number, number>();
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "$" || masked[index] === 1) continue;
    let end = index;
    while (text[end] === "$" && masked[end] === 0) end += 1;
    const length = end - index;
    const start = open.get(length);
    if (start === undefined) open.set(length, index);
    else {
      open.delete(length);
      masked.fill(1, start, end);
    }
    index = end - 1;
  }
  for (const [length, start] of open) {
    const delimiter = "$".repeat(length);
    issue(
      issues,
      unit.offsets[start] ?? 0,
      (unit.offsets[start + length - 1] ?? 0) + 1,
      "math-unbalanced",
      `Unmatched \`${delimiter}\`; close the math or escape it as \`\\${delimiter}\``,
    );
    masked.fill(1, start, start + length);
  }
}

interface DelimiterRun {
  readonly char: string;
  readonly start: number;
  readonly length: number;
  remaining: number;
  readonly canOpen: boolean;
  readonly canClose: boolean;
}

/** Pairs `*`, `_` and `~` runs with simplified CommonMark flanking rules. */
function lintEmphasis(unit: InlineUnit, masked: Uint8Array, issues: MarkdownLintIssue[]): void {
  const { text } = unit;
  const runs: DelimiterRun[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    if ((char !== "*" && char !== "_" && char !== "~") || masked[index] === 1) continue;
    const start = index;
    let end = start;
    while (text[end] === char && masked[end] === 0) end += 1;
    const length = end - start;
    index = end - 1;
    if (char === "~" && length > 2) continue;
    // Masked neighbours such as code spans count as ordinary word characters.
    const before = start === 0 ? " " : masked[start - 1] === 1 ? "a" : (text[start - 1] as string);
    const after = end >= text.length ? " " : masked[end] === 1 ? "a" : (text[end] as string);
    const beforeSpace = WHITESPACE.test(before);
    const afterSpace = WHITESPACE.test(after);
    const beforePunct = PUNCTUATION.test(before);
    const afterPunct = PUNCTUATION.test(after);
    const left = !afterSpace && (!afterPunct || beforeSpace || beforePunct);
    const right = !beforeSpace && (!beforePunct || afterSpace || afterPunct);
    runs.push({
      char,
      start,
      length,
      remaining: length,
      canOpen: char === "_" ? left && (!right || beforePunct) : left,
      canClose: char === "_" ? right && (!left || afterPunct) : right,
    });
  }

  const stack: DelimiterRun[] = [];
  const unmatched: DelimiterRun[] = [];
  for (const run of runs) {
    if (run.canClose) {
      while (run.remaining > 0) {
        let at = stack.length - 1;
        while (
          at >= 0 &&
          !(stack[at]?.char === run.char && (run.char !== "~" || stack[at]?.length === run.length))
        ) {
          at -= 1;
        }
        const opener = stack[at];
        if (opener === undefined) break;
        unmatched.push(...stack.splice(at + 1));
        const used =
          run.char === "~" ? run.length : opener.remaining >= 2 && run.remaining >= 2 ? 2 : 1;
        opener.remaining -= used;
        run.remaining -= used;
        if (opener.remaining === 0) stack.pop();
      }
    }
    if (run.remaining === 0) continue;
    if (run.canOpen) stack.push(run);
    else if (run.canClose) unmatched.push(run);
  }
  unmatched.push(...stack);
  for (const run of unmatched) {
    const marker = run.char.repeat(run.length);
    issue(
      issues,
      unit.offsets[run.start] ?? 0,
      (unit.offsets[run.start + run.length - 1] ?? 0) + 1,
      "emphasis-unmatched",
      `Unmatched \`${marker}\` ${run.char === "~" ? "strikethrough" : "emphasis"} marker`,
    );
  }
}

function lintPageLinks(
  source: string,
  lines: readonly SourceLine[],
  index: PageLinkIndex,
  issues: MarkdownLintIssue[],
): void {
  const mathLines = lines.filter((line) => line.kind === "math");
  for (const link of findPageLinks(source)) {
    const inMath = mathLines.some(
      (line) => link.start >= line.start && link.start < line.contentStart + line.content.length,
    );
    if (inMath) continue;
    const resolution = index.resolve(link.target);
    switch (resolution.status) {
      case "missing":
        issue(issues, link.start, link.end, "page-link-missing", `No page named “${link.target}”`);
        break;
      case "trashed":
        issue(
          issues,
          link.start,
          link.end,
          "page-link-trashed",
          `“${link.target}” is in the recycle bin`,
        );
        break;
      case "ambiguous":
        issue(
          issues,
          link.start,
          link.end,
          "page-link-ambiguous",
          `${resolution.candidates.length} pages are named “${link.target}”; write it as Section/Page`,
        );
        break;
      case "resolved":
        break;
    }
  }
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function isEscaped(text: string, index: number): boolean {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor -= 1) slashes += 1;
  return slashes % 2 === 1;
}
