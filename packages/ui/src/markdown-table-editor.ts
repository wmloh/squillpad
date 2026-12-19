import { RangeSet, StateField, type EditorState, type TransactionSpec } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";

import {
  createTableGrid,
  findMarkdownTables,
  parseMarkdownTable,
  type MarkdownTableRange,
  type TableGrid,
} from "./markdown-table-grid";
import { applySlashCommand } from "./markdown-slash-commands";
import { parseTableMetadataLine, restoreTableFormulas } from "./markdown-table-metadata";

export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** What the floating table editor was opened for, and where its table goes back. */
export interface TableEditorRequest {
  readonly mode: "insert" | "edit";
  readonly grid: TableGrid;
  /** Column widths saved with the table, when it has any. */
  readonly columnWidths?: readonly number[];
  /**
   * Document range the result replaces: the `/table` query, the caret, or the table lines with
   * the metadata comment above them.
   */
  readonly from: number;
  readonly to: number;
  /** The document text in that range when opened, to find it again after remote edits. */
  readonly original: string;
  /** Quote or list continuation before a slash command, or the table's line prefix. */
  readonly prefix: string;
  /** Screen rectangle the editor grows from. */
  readonly origin: ScreenRect | undefined;
}

function documentLines(state: EditorState): string[] {
  return state.doc.toString().split("\n");
}

function originAt(view: EditorView, pos: number): ScreenRect | undefined {
  const coords = view.coordsAtPos(pos);
  return coords === null
    ? undefined
    : { left: coords.left, top: coords.top, width: 1, height: coords.bottom - coords.top };
}

function editRequest(
  view: EditorView,
  table: MarkdownTableRange,
  origin?: ScreenRect,
): TableEditorRequest | undefined {
  const { state } = view;
  let from = state.doc.line(table.startLine).from;
  const to = state.doc.line(table.endLine).to;
  const lines = [];
  for (let number = table.startLine; number <= table.endLine; number += 1) {
    lines.push(state.doc.line(number).text.slice(table.prefix.length));
  }
  const parsed = parseMarkdownTable(lines);
  if (parsed === undefined) return undefined;
  let grid = parsed;
  let columnWidths: readonly number[] | undefined;
  if (table.startLine > 1) {
    const above = state.doc.line(table.startLine - 1);
    const metadata = above.text.startsWith(table.prefix)
      ? parseTableMetadataLine(above.text.slice(table.prefix.length))
      : undefined;
    if (metadata !== undefined) {
      from = above.from;
      grid = restoreTableFormulas(parsed, metadata);
      columnWidths = metadata.columnWidths;
    }
  }
  return {
    mode: "edit",
    grid,
    ...(columnWidths === undefined ? {} : { columnWidths }),
    from,
    to,
    original: state.sliceDoc(from, to),
    prefix: table.prefix,
    origin: origin ?? originAt(view, from),
  };
}

/** Opens the table under the caret, or a new table below the caret's line. */
export function tableEditorRequestAtCaret(view: EditorView): TableEditorRequest | undefined {
  const { state } = view;
  const head = state.selection.main.head;
  const lineNumber = state.doc.lineAt(head).number;
  const table = findMarkdownTables(documentLines(state)).find(
    (range) => lineNumber >= range.startLine && lineNumber <= range.endLine,
  );
  if (table !== undefined) return editRequest(view, table, originAt(view, head));
  return {
    mode: "insert",
    grid: createTableGrid(2, 3),
    from: head,
    to: head,
    original: "",
    prefix: "",
    origin: originAt(view, head),
  };
}

/** The request for a `/table` or `/table4x3` slash command between `from` and `to`. */
export function tableEditorRequestForSlash(
  view: EditorView,
  from: number,
  to: number,
  prefix: string,
  size: { readonly rows: number; readonly columns: number },
): TableEditorRequest {
  return {
    mode: "insert",
    grid: createTableGrid(size.rows, size.columns),
    from,
    to,
    original: view.state.sliceDoc(from, to),
    prefix,
    origin: originAt(view, from),
  };
}

/** Where the request's range is now: unchanged, found again once, or gone. */
function locate(
  state: EditorState,
  request: TableEditorRequest,
): { from: number; to: number } | undefined {
  if (
    request.to <= state.doc.length &&
    state.sliceDoc(request.from, request.to) === request.original
  ) {
    return { from: request.from, to: request.to };
  }
  if (request.original.length === 0) return undefined;
  const text = state.doc.toString();
  const first = text.indexOf(request.original);
  if (first < 0 || text.indexOf(request.original, first + 1) >= 0) return undefined;
  return { from: first, to: first + request.original.length };
}

/**
 * The change writing finished table lines for a request, or removing the `/table` query when
 * the editor was cancelled (`lines` undefined). A table edited away by someone else meanwhile
 * is added at the end rather than lost.
 */
export function tableEditorChange(
  state: EditorState,
  request: TableEditorRequest,
  lines: readonly string[] | undefined,
): TransactionSpec | undefined {
  const range = locate(state, request);
  if (lines === undefined) {
    if (request.mode !== "insert" || range === undefined || request.original.length === 0) {
      return undefined;
    }
    return {
      changes: { from: range.from, to: range.to },
      selection: { anchor: range.from },
      userEvent: "delete",
    };
  }
  if (request.mode === "edit" && range !== undefined) {
    const text = lines.map((line) => request.prefix + line).join("\n");
    return {
      changes: { from: range.from, to: range.to, insert: text },
      selection: { anchor: range.from + text.length },
      scrollIntoView: true,
      userEvent: "input",
    };
  }
  if (range !== undefined && request.original.length > 0) {
    // A slash command: reuse its blank-line and own-line rules.
    return applySlashCommand(
      state,
      {
        label: "Table",
        detail: "",
        keywords: [],
        blankLineBefore: true,
        ownLine: true,
        build: (continuation) => {
          const text = lines.join(`\n${continuation}`);
          return { text, from: text.length };
        },
      },
      range.from,
      range.to,
      request.prefix,
    );
  }
  // From the shortcut, or the original place is gone: a block of its own after the line.
  const at = range === undefined ? state.doc.length : range.from;
  const line = state.doc.lineAt(at);
  const empty = line.text.trim().length === 0;
  const previous = line.number > 1 ? state.doc.line(line.number - 1).text.trim() : "";
  const lead = empty ? (previous.length > 0 ? "\n" : "") : "\n\n";
  const from = empty ? line.from : line.to;
  const to = empty ? line.to : line.to;
  const after = state.sliceDoc(to, Math.min(state.doc.length, to + 1));
  const trail = after.length > 0 && state.doc.lineAt(to + 1).text.trim().length > 0 ? "\n" : "";
  const text = `${lead}${lines.join("\n")}${trail}`;
  return {
    changes: { from, to, insert: text },
    selection: { anchor: from + lead.length + lines.join("\n").length },
    scrollIntoView: true,
    userEvent: "input",
  };
}

// ---------------------------------------------------------------------------------------------
// Gutter button beside each table

class TableGutterMarker extends GutterMarker {
  constructor(readonly title: string) {
    super();
  }
  override eq(other: GutterMarker): boolean {
    return other instanceof TableGutterMarker && other.title === this.title;
  }
  override toDOM(): Node {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-table-editor-button";
    button.title = this.title;
    button.setAttribute("aria-label", "Edit table in the table editor");
    button.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M3.5 9.5h17M3.5 14.5h17M9.5 4.5v15M15 4.5v15"/></svg>';
    return button;
  }
}

const tableRangesField = StateField.define<readonly MarkdownTableRange[]>({
  create: (state) => findMarkdownTables(documentLines(state)),
  update: (value, transaction) =>
    transaction.docChanged ? findMarkdownTables(documentLines(transaction.state)) : value,
});

class TableMetadataWidget extends WidgetType {
  override toDOM(): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "cm-table-metadata";
    chip.textContent = "Table metadata";
    chip.title = "Copy with the table to preserve formulas and column widths";
    return chip;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

const tableMetadataDecoration = Decoration.replace({ widget: new TableMetadataWidget() });

function metadataDecorations(state: EditorState): DecorationSet {
  const ranges = [];
  let fence: string | undefined;
  for (let number = 1; number <= state.doc.lines; number += 1) {
    const line = state.doc.line(number);
    const marker = /^[ \t>]*(`{3,}|~{3,})/u.exec(line.text)?.[1];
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
    const prefix = /^[ \t]*(?:>[ \t]?)*[ \t]*/u.exec(line.text)![0];
    if (parseTableMetadataLine(line.text.slice(prefix.length)) === undefined) continue;
    ranges.push(tableMetadataDecoration.range(line.from + prefix.length, line.to));
  }
  return Decoration.set(ranges);
}

const tableMetadataField = StateField.define<DecorationSet>({
  create: metadataDecorations,
  update: (value, transaction) =>
    transaction.docChanged ? metadataDecorations(transaction.state) : value,
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) => view.state.field(field)),
  ],
});

/** Replaces the comment visually while keeping the original source in CodeMirror's document. */
export const tableMetadataIndicator = [
  tableMetadataField,
  EditorView.domEventHandlers({
    click: (event, view) => {
      if (!(event.target instanceof Element) || !event.target.matches(".cm-table-metadata")) {
        return false;
      }
      if (!view.state.selection.main.empty) return false;
      const line = view.state.doc.lineAt(view.posAtDOM(event.target));
      view.state.field(tableMetadataField).between(line.from, line.to, (from, to) => {
        view.dispatch({ selection: { anchor: from, head: to } });
      });
      return true;
    },
  }),
];

/** A gutter with a table-editor button on the first line of every table. */
export function tableEditorGutter(options: {
  readonly title: () => string;
  readonly open: (request: TableEditorRequest) => void;
}) {
  return [
    tableRangesField,
    gutter({
      class: "cm-table-editor-gutter",
      markers: (view) => {
        const marker = new TableGutterMarker(options.title());
        return RangeSet.of(
          view.state
            .field(tableRangesField)
            .map((table) => marker.range(view.state.doc.line(table.startLine).from)),
        );
      },
      domEventHandlers: {
        mousedown: (view, block, event) => {
          if (
            !(event.target instanceof Element) ||
            event.target.closest(".cm-table-editor-button") === null
          ) {
            return false;
          }
          const lineNumber = view.state.doc.lineAt(block.from).number;
          const table = view.state
            .field(tableRangesField)
            .find((range) => range.startLine === lineNumber);
          if (table === undefined) return false;
          event.preventDefault();
          const bounds = event.target.closest(".cm-table-editor-button")!.getBoundingClientRect();
          const request = editRequest(view, table, {
            left: bounds.left,
            top: bounds.top,
            width: bounds.width,
            height: bounds.height,
          });
          if (request !== undefined) options.open(request);
          return true;
        },
      },
    }),
  ];
}
