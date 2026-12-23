import type { EditorView } from "@codemirror/view";

export interface MarkdownEditorTextChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

export interface MarkdownEditorSelection {
  readonly anchor: number;
  readonly head: number;
}

export interface MarkdownEditorEdit {
  readonly changes: readonly MarkdownEditorTextChange[];
  readonly selection: MarkdownEditorSelection;
}

/** Creates a Markdown edit that toggles an inline marker around the selection. */
export function createMarkdownInlineFormattingEdit(
  source: string,
  anchor: number,
  head: number,
  marker: string,
): MarkdownEditorEdit {
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  const markerLength = marker.length;
  if (markerLength === 0) {
    return { changes: [], selection: { anchor, head } };
  }

  const before = source.slice(Math.max(0, from - markerLength), from);
  const after = source.slice(to, to + markerLength);
  const outside = before === marker && after === marker;
  if (outside && (marker !== "*" || isItalic(source.slice(0, from), source.slice(to)))) {
    return {
      changes: [
        { from: from - markerLength, to: from, insert: "" },
        { from: to, to: to + markerLength, insert: "" },
      ],
      selection: preserveSelectionDirection(anchor, head, from - markerLength, to - markerLength),
    };
  }

  const selected = source.slice(from, to);
  if (
    selected.length >= markerLength * 2 &&
    selected.startsWith(marker) &&
    selected.endsWith(marker) &&
    (marker !== "*" || isItalic(/^\**/u.exec(selected)![0], /\**$/u.exec(selected)![0]))
  ) {
    return {
      changes: [
        { from, to: from + markerLength, insert: "" },
        { from: to - markerLength, to, insert: "" },
      ],
      selection: preserveSelectionDirection(anchor, head, from, to - markerLength * 2),
    };
  }

  if (from === to) {
    return {
      changes: [{ from, to, insert: marker + marker }],
      selection: { anchor: from + markerLength, head: from + markerLength },
    };
  }

  return {
    changes: [{ from, to, insert: marker + selected + marker }],
    selection: preserveSelectionDirection(anchor, head, from + markerLength, to + markerLength),
  };
}

/** Whether adjoining asterisks include an italic one: `*` and `***` do, but `**` is only bold. */
function isItalic(before: string, after: string): boolean {
  return /\**$/u.exec(before)![0].length % 2 === 1 && /^\**/u.exec(after)![0].length % 2 === 1;
}

/** Creates a Markdown link edit and selects the URL placeholder for replacement. */
export function createMarkdownLinkEdit(
  source: string,
  anchor: number,
  head: number,
): MarkdownEditorEdit {
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  const label = source.slice(from, to) || "link text";
  const url = "url";
  const insert = `[${label}](${url})`;
  const urlStart = from + 1 + label.length + 2;

  return {
    changes: [{ from, to, insert }],
    selection: { anchor: urlStart, head: urlStart + url.length },
  };
}

const MARKDOWN_INDENT_UNIT = 2;
const MARKDOWN_LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)/;

interface MarkdownLine {
  readonly from: number;
  readonly indent: number;
  /** Column where a list item's content starts, which is where nested items must begin. */
  readonly contentColumn: number | undefined;
}

/**
 * Creates an edit that indents or outdents every line touched by the selection.
 * List items nest under their previous sibling's content column and outdent to their parent's
 * column so the result stays a valid nested Markdown list; other lines move by two spaces.
 */
export function createMarkdownIndentEdit(
  source: string,
  anchor: number,
  head: number,
  direction: "indent" | "outdent",
): MarkdownEditorEdit {
  const lines = parseMarkdownLines(source);
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  const first = lineIndexAt(lines, from);
  let last = lineIndexAt(lines, to);
  if (last > first && lines[last]!.from === to) last -= 1;

  const changes: MarkdownEditorTextChange[] = [];
  for (let index = first; index <= last; index += 1) {
    const line = lines[index]!;
    if (direction === "indent") {
      const target =
        line.contentColumn === undefined
          ? line.indent + MARKDOWN_INDENT_UNIT
          : (findListLine(lines, index, (other) => other.indent === line.indent)?.contentColumn ??
            line.contentColumn);
      const amount = Math.max(target - line.indent, MARKDOWN_INDENT_UNIT);
      changes.push({ from: line.from, to: line.from, insert: " ".repeat(amount) });
    } else {
      const target =
        line.contentColumn === undefined
          ? line.indent - MARKDOWN_INDENT_UNIT
          : (findListLine(lines, index, (other) => other.indent < line.indent)?.indent ??
            line.indent - (line.contentColumn - line.indent));
      const amount = Math.min(line.indent, line.indent - Math.max(0, target));
      if (amount > 0) changes.push({ from: line.from, to: line.from + amount, insert: "" });
    }
  }

  const map = (position: number) => {
    let mapped = position;
    for (const change of changes) {
      if (change.insert.length > 0) {
        if (position >= change.from) mapped += change.insert.length;
      } else if (position > change.from) {
        mapped -= Math.min(position, change.to) - change.from;
      }
    }
    return mapped;
  };
  return { changes, selection: { anchor: map(anchor), head: map(head) } };
}

function parseMarkdownLines(source: string): MarkdownLine[] {
  const lines: MarkdownLine[] = [];
  let from = 0;
  for (const text of source.split("\n")) {
    const indent = text.length - text.trimStart().length;
    const listItem = MARKDOWN_LIST_ITEM.exec(text);
    lines.push({
      from,
      indent,
      contentColumn:
        listItem === null
          ? undefined
          : listItem[1]!.length + listItem[2]!.length + Math.max(1, listItem[3]!.length),
    });
    from += text.length + 1;
  }
  return lines;
}

function lineIndexAt(lines: readonly MarkdownLine[], position: number): number {
  let index = 0;
  while (index + 1 < lines.length && lines[index + 1]!.from <= position) index += 1;
  return index;
}

/** Finds the nearest earlier list item matching the predicate, stopping at a shallower item. */
function findListLine(
  lines: readonly MarkdownLine[],
  index: number,
  matches: (line: MarkdownLine) => boolean,
): MarkdownLine | undefined {
  const current = lines[index]!;
  for (let previous = index - 1; previous >= 0; previous -= 1) {
    const line = lines[previous]!;
    if (line.contentColumn === undefined) continue;
    if (matches(line)) return line;
    if (line.indent < current.indent) return undefined;
  }
  return undefined;
}

export function indentMarkdownLines(view: EditorView): boolean {
  return applyMarkdownIndent(view, "indent");
}

export function outdentMarkdownLines(view: EditorView): boolean {
  return applyMarkdownIndent(view, "outdent");
}

function applyMarkdownIndent(view: EditorView, direction: "indent" | "outdent"): boolean {
  if (view.state.readOnly) return false;
  const selection = view.state.selection.main;
  const edit = createMarkdownIndentEdit(
    view.state.doc.toString(),
    selection.anchor,
    selection.head,
    direction,
  );
  // Tab is consumed even without a change so focus stays in the editor.
  if (edit.changes.length === 0) return true;
  view.dispatch({
    changes: edit.changes,
    selection: edit.selection,
    userEvent: direction === "indent" ? "input.indent" : "delete.dedent",
  });
  return true;
}

export function toggleMarkdownInlineFormatting(view: EditorView, marker: string): boolean {
  const selection = view.state.selection.main;
  const edit = createMarkdownInlineFormattingEdit(
    view.state.doc.toString(),
    selection.anchor,
    selection.head,
    marker,
  );
  view.dispatch({ changes: edit.changes, selection: edit.selection, userEvent: "input" });
  return true;
}

export function insertMarkdownLink(view: EditorView): boolean {
  const selection = view.state.selection.main;
  const edit = createMarkdownLinkEdit(view.state.doc.toString(), selection.anchor, selection.head);
  view.dispatch({ changes: edit.changes, selection: edit.selection, userEvent: "input" });
  return true;
}

function preserveSelectionDirection(
  anchor: number,
  head: number,
  from: number,
  to: number,
): MarkdownEditorSelection {
  return anchor <= head ? { anchor: from, head: to } : { anchor: to, head: from };
}
