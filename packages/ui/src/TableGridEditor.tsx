import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type FocusEvent as ReactFocusEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { ConfirmationDialog } from "./ConfirmationDialog";
import { useEscapeLayer } from "./escape-stack";
import {
  EMPTY_CELL,
  GRID_MAX_BODY_ROWS,
  GRID_MAX_COLUMNS,
  parseDelimited,
  resizeTableGrid,
  serializeDelimited,
  serializeMarkdownTable,
  tableGridFromRecords,
  type GridAlignment,
  type GridCell,
  type GridCellFormat,
  type TableGrid,
} from "./markdown-table-grid";
import { serializeTableMetadataLine, tableMetadataFromGrid } from "./markdown-table-metadata";
import { MOTION_LAYOUT_MS, prefersReducedMotion } from "./motion";
import { usePageLinks } from "./page-links";
import {
  CellSuggestionList,
  ReferencePopover,
  type EditorRect,
  type ReferencePopoverKind,
} from "./TableGridCompletions";
import {
  applyCellSuggestion,
  cellSuggestions,
  insertToken,
  type CellSuggestion,
} from "./table-grid-completion";
import { fillShift, fillValues } from "./table-grid-fill";
import {
  adjustFormulaForStructure,
  cellLabel,
  columnLabel,
  displayValue,
  evaluateGrid,
  isFormula,
  shiftFormula,
  type CellValue,
} from "./table-grid-formula";
import {
  clampTableGridLayout,
  defaultTableGridLayout,
  readTableGridLayout,
  writeTableGridLayout,
  type TableGridLayout,
} from "./table-grid-layout";
import type { ScreenRect } from "./markdown-table-editor";
import { useTagReferences } from "./tag-references";
import { TagRegistryContext } from "./tag-registry";
import { ToolIcon } from "./ToolIcon";

type Phase = "opening" | "open" | "closing";

interface CellPosition {
  readonly row: number;
  readonly column: number;
}

interface Selection {
  readonly anchor: CellPosition;
  readonly focus: CellPosition;
}

interface FormulaPoint extends Selection {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

interface Rect {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

interface CellEdit {
  readonly row: number;
  readonly column: number;
  readonly text: string;
  /** Started by typing over the cell: arrow keys then commit and move, as in a spreadsheet. */
  readonly replace: boolean;
  readonly field: "cell" | "bar";
}

interface ClipboardSnapshot {
  readonly text: string;
  readonly origin: CellPosition;
  readonly cells: readonly (readonly GridCell[])[];
}

/** Where a reference from the toolbar goes: a span of one cell's text. */
interface ReferenceTarget {
  readonly row: number;
  readonly column: number;
  readonly start: number;
  readonly end: number;
  /** The cell was being edited, so editing continues after the insertion. */
  readonly editing: boolean;
}

interface ReferencePopoverState {
  readonly key: number;
  readonly kind: ReferencePopoverKind;
  readonly open: boolean;
  readonly anchor: EditorRect;
  readonly target: ReferenceTarget;
  readonly text: string;
}

export interface TableGridEditorProps {
  readonly initialGrid: TableGrid;
  /** Column widths saved with the table; missing columns use the default width. */
  readonly initialColumnWidths?: readonly number[];
  /** Inserting a new table or replacing one read from the Markdown. */
  readonly mode: "insert" | "edit";
  /** Screen rectangle of the trigger, where the editor grows from and returns to. */
  readonly origin: ScreenRect | undefined;
  /** Positioned container to float in, such as the canvas overlay; the page otherwise. */
  readonly portalTarget?: HTMLElement | null;
  /**
   * Called at once with the Markdown lines, or undefined when discarded: the table, after a
   * hidden comment holding its formulas and column widths when it has any.
   */
  readonly onFinish: (lines: readonly string[] | undefined) => void;
  /** Called once the closing motion has finished. */
  readonly onClosed: () => void;
  /** Where keyboard focus goes after the editor closes, such as the Markdown source. */
  readonly returnFocus?: () => HTMLElement | null | undefined;
}

const HISTORY_LIMIT = 200;
const DEFAULT_COLUMN_WIDTH = 128;
const MIN_COLUMN_WIDTH = 56;
const MAX_COLUMN_WIDTH = 520;
const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
const POINT_MODE_BEFORE = /[=+\-*/^(,:<>&;]\s*$/u;

function rectOf(selection: Selection): Rect {
  return {
    top: Math.min(selection.anchor.row, selection.focus.row),
    bottom: Math.max(selection.anchor.row, selection.focus.row),
    left: Math.min(selection.anchor.column, selection.focus.column),
    right: Math.max(selection.anchor.column, selection.focus.column),
  };
}

function inRect(rect: Rect, row: number, column: number): boolean {
  return row >= rect.top && row <= rect.bottom && column >= rect.left && column <= rect.right;
}

function sameFormat(a: GridCellFormat, b: GridCellFormat): boolean {
  return (
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.strike) === Boolean(b.strike) &&
    Boolean(a.code) === Boolean(b.code)
  );
}

function mapCells(
  grid: TableGrid,
  rect: Rect,
  update: (cell: GridCell, row: number, column: number) => GridCell,
): TableGrid {
  return {
    ...grid,
    rows: grid.rows.map((cells, row) =>
      row < rect.top || row > rect.bottom
        ? cells
        : cells.map((cell, column) =>
            column < rect.left || column > rect.right ? cell : update(cell, row, column),
          ),
    ),
  };
}

function browserStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * A large, draggable spreadsheet-style editor for one Markdown table. Edits stay in a draft
 * until Insert writes the table as plain Markdown, with formula results in place of formulas;
 * the formulas themselves are kept in a hidden comment above the table.
 */
export function TableGridEditor({
  initialGrid,
  initialColumnWidths,
  mode,
  origin,
  portalTarget,
  onFinish,
  onClosed,
  returnFocus,
}: TableGridEditorProps) {
  const titleId = useId();
  const statusId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const cellInputRef = useRef<HTMLInputElement>(null);
  const barInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const finishedRef = useRef(false);
  const callbacksRef = useRef({ onFinish, onClosed, returnFocus });
  callbacksRef.current = { onFinish, onClosed, returnFocus };

  const [phase, setPhase] = useState<Phase>("opening");
  const [grid, setGrid] = useState<TableGrid>(initialGrid);
  const [history, setHistory] = useState<{
    readonly past: readonly TableGrid[];
    readonly future: readonly TableGrid[];
  }>({ past: [], future: [] });
  const [dirty, setDirty] = useState(false);
  const [selection, setSelection] = useState<Selection>({
    anchor: { row: mode === "insert" ? 0 : 1, column: 0 },
    focus: { row: mode === "insert" ? 0 : 1, column: 0 },
  });
  const [edit, setEdit] = useState<CellEdit | undefined>(undefined);
  const [formulaPoint, setFormulaPoint] = useState<FormulaPoint | undefined>(undefined);
  const [fillTarget, setFillTarget] = useState<Rect | undefined>(undefined);
  const [columnWidths, setColumnWidths] = useState<readonly number[]>(() =>
    Array.from({ length: GRID_MAX_COLUMNS }, (_value, column) => {
      const width = initialColumnWidths?.[column] ?? 0;
      return width > 0
        ? Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width))
        : DEFAULT_COLUMN_WIDTH;
    }),
  );
  const [message, setMessage] = useState<string>("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [layout, setLayout] = useState<TableGridLayout | undefined>(() =>
    readTableGridLayout(browserStorage()),
  );
  const [sizeDraft, setSizeDraft] = useState<{ rows: string; columns: string } | undefined>(
    undefined,
  );
  const clipboardRef = useRef<ClipboardSnapshot | undefined>(undefined);
  const selectDragRef = useRef<number | undefined>(undefined);
  const fillDragRef = useRef<{ pointerId: number; alternate: boolean } | undefined>(undefined);
  const pointPointerRef = useRef<number | undefined>(undefined);
  const windowDragRef = useRef<
    | {
        pointerId: number;
        mode: "move" | "resize";
        startX: number;
        startY: number;
        layout: TableGridLayout;
      }
    | undefined
  >(undefined);
  const columnDragRef = useRef<
    { pointerId: number; column: number; startX: number; width: number } | undefined
  >(undefined);

  const rowCount = grid.rows.length;
  const columnCount = grid.alignments.length;
  const rect = rectOf(selection);
  const active = selection.anchor;

  const inputs = useMemo(() => grid.rows.map((cells) => cells.map((cell) => cell.input)), [grid]);
  const values = useMemo(() => evaluateGrid(inputs), [inputs]);

  // Suggestions for the cell being edited: functions, tag references and page links.
  const tagRegistry = useContext(TagRegistryContext);
  const contextPageId = useTagReferences()?.contextPageId;
  const pageLinkIndex = usePageLinks()?.index;
  const suggestionListId = useId();
  const [caret, setCaret] = useState<number | undefined>(undefined);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const [suggestionAnchor, setSuggestionAnchor] = useState<EditorRect | undefined>(undefined);
  const [anchorTick, setAnchorTick] = useState(0);
  const suggestionResult =
    edit !== undefined && suggestionsOpen && caret !== undefined
      ? cellSuggestions(edit.text, Math.min(caret, edit.text.length), {
          tagLookup: tagRegistry?.lookup,
          contextPageId,
          pageLinks: pageLinkIndex,
        })
      : undefined;
  const suggestionItems = suggestionResult?.items ?? [];
  const suggestionShown =
    suggestionResult !== undefined &&
    (suggestionItems.length > 0 || suggestionResult.signature !== undefined);
  const activeSuggestionIndex = Math.max(0, Math.min(activeSuggestion, suggestionItems.length - 1));
  // The tag registry loads once a tag token is typed, then stays loaded while the editor is open.
  const wantsTags = suggestionResult?.wantsTags === true;
  const [tagsRequested, setTagsRequested] = useState(false);
  useEffect(() => {
    if (wantsTags) setTagsRequested(true);
  }, [wantsTags]);
  const retainTags = tagRegistry?.retain;
  useEffect(() => (tagsRequested ? retainTags?.() : undefined), [tagsRequested, retainTags]);

  const suggestionAria = (field: boolean): Record<string, string | undefined> => {
    const listed = field && suggestionShown && suggestionItems.length > 0;
    return {
      "aria-autocomplete": "list",
      "aria-controls": listed ? suggestionListId : undefined,
      "aria-activedescendant": listed ? `${suggestionListId}-${activeSuggestionIndex}` : undefined,
    };
  };

  const [referencePopover, setReferencePopover] = useState<ReferencePopoverState | undefined>(
    undefined,
  );
  const referenceKeyRef = useRef(0);
  const pendingCaretRef = useRef<number | undefined>(undefined);
  const cancellingRef = useRef(false);

  // -------------------------------------------------------------------------------------------
  // Surface, layout and motion

  const surfaceSize = useCallback(() => {
    if (portalTarget !== null && portalTarget !== undefined) {
      return { width: portalTarget.clientWidth, height: portalTarget.clientHeight };
    }
    return { width: window.innerWidth, height: window.innerHeight };
  }, [portalTarget]);

  const surfaceOffset = useCallback(() => {
    if (portalTarget !== null && portalTarget !== undefined) {
      const bounds = portalTarget.getBoundingClientRect();
      return { left: bounds.left, top: bounds.top };
    }
    return { left: 0, top: 0 };
  }, [portalTarget]);

  const [shownLayout, setShownLayout] = useState<TableGridLayout>(() =>
    clampTableGridLayout(layout ?? defaultTableGridLayout(surfaceSize()), surfaceSize()),
  );

  useLayoutEffect(() => {
    const update = () => {
      const surface = surfaceSize();
      setShownLayout(clampTableGridLayout(layout ?? defaultTableGridLayout(surface), surface));
    };
    update();
    const target = portalTarget ?? undefined;
    if (target !== undefined && typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(update);
      observer.observe(target);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [layout, portalTarget, surfaceSize]);

  // Grow from and shrink back to the trigger.
  const originStyle = useMemo((): CSSProperties => {
    if (origin === undefined) return {};
    const offset = surfaceOffset();
    const centerX = origin.left + origin.width / 2 - offset.left;
    const centerY = origin.top + origin.height / 2 - offset.top;
    return {
      "--table-grid-origin-x": `${centerX - (shownLayout.left + shownLayout.width / 2)}px`,
      "--table-grid-origin-y": `${centerY - (shownLayout.top + shownLayout.height / 2)}px`,
    } as CSSProperties;
  }, [origin, shownLayout, surfaceOffset]);

  useEffect(() => {
    if (phase !== "opening") return;
    const timer = window.setTimeout(
      () => setPhase("open"),
      prefersReducedMotion() ? 0 : MOTION_LAYOUT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== "closing") return;
    const timer = window.setTimeout(
      () => {
        const root = rootRef.current;
        const active = document.activeElement;
        if (active === null || active === document.body || root?.contains(active) === true) {
          callbacksRef.current.returnFocus?.()?.focus({ preventScroll: true });
        }
        callbacksRef.current.onClosed();
      },
      prefersReducedMotion() ? 0 : MOTION_LAYOUT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    gridRef.current?.focus({ preventScroll: true });
  }, []);

  const finish = useCallback((lines: readonly string[] | undefined) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    setConfirmDiscard(false);
    setPhase("closing");
    callbacksRef.current.onFinish(lines);
  }, []);

  // -------------------------------------------------------------------------------------------
  // Grid changes and history

  const commitGrid = useCallback((next: TableGrid | ((current: TableGrid) => TableGrid)) => {
    setGrid((current) => {
      const resolved = typeof next === "function" ? next(current) : next;
      if (resolved === current) return current;
      setHistory((entries) => ({
        past: [...entries.past, current].slice(-HISTORY_LIMIT),
        future: [],
      }));
      setDirty(true);
      return resolved;
    });
  }, []);

  const undo = () => {
    const previous = history.past[history.past.length - 1];
    if (previous === undefined) return;
    setHistory({ past: history.past.slice(0, -1), future: [grid, ...history.future] });
    setGrid(previous);
    setDirty(true);
    clampSelectionTo(previous);
  };
  const redo = () => {
    const next = history.future[0];
    if (next === undefined) return;
    setHistory({ past: [...history.past, grid], future: history.future.slice(1) });
    setGrid(next);
    setDirty(true);
    clampSelectionTo(next);
  };

  const clampSelectionTo = (target: TableGrid) => {
    const maxRow = target.rows.length - 1;
    const maxColumn = target.alignments.length - 1;
    const clampPosition = (position: CellPosition) => ({
      row: Math.min(position.row, maxRow),
      column: Math.min(position.column, maxColumn),
    });
    setSelection((current) => ({
      anchor: clampPosition(current.anchor),
      focus: clampPosition(current.focus),
    }));
  };

  const select = (anchor: CellPosition, focus: CellPosition = anchor) => {
    setSelection({ anchor, focus });
    scrollCellIntoView(focus);
  };

  const scrollCellIntoView = (position: CellPosition) => {
    window.requestAnimationFrame(() => {
      const cell = scrollRef.current?.querySelector<HTMLElement>(
        `[data-row="${position.row}"][data-column="${position.column}"]`,
      );
      cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  };

  const focusGrid = () => gridRef.current?.focus({ preventScroll: true });

  // -------------------------------------------------------------------------------------------
  // Editing cells

  const beginEdit = (
    position: CellPosition,
    options: { text?: string; replace?: boolean; field?: "cell" | "bar" } = {},
  ) => {
    setFormulaPoint(undefined);
    const text = options.text ?? grid.rows[position.row]?.[position.column]?.input ?? "";
    setEdit({
      row: position.row,
      column: position.column,
      text,
      replace: options.replace ?? false,
      field: options.field ?? "cell",
    });
    setCaret(text.length);
    setSuggestionsOpen(true);
    setActiveSuggestion(0);
    // The cell input focuses itself as it mounts, before the next key arrives.
  };

  /** Writes the edited text; returns the grid the edit produced. */
  const commitEdit = (): TableGrid => {
    if (edit === undefined || cancellingRef.current) return grid;
    const { row, column, text } = edit;
    setFormulaPoint(undefined);
    setEdit(undefined);
    const clean = text.replace(/\r\n?|[\n\t]/gu, " ");
    if (grid.rows[row]?.[column]?.input === clean) return grid;
    const next = mapCells(grid, { top: row, bottom: row, left: column, right: column }, (cell) => ({
      ...cell,
      input: clean,
    }));
    commitGrid(next);
    return next;
  };

  const cancelEdit = () => {
    // Moving focus blurs the input, whose blur handler would otherwise commit the edit.
    cancellingRef.current = true;
    setFormulaPoint(undefined);
    setEdit(undefined);
    focusGrid();
    cancellingRef.current = false;
  };

  const move = (rows: number, columns: number, extend = false) => {
    const from = extend ? selection.focus : selection.anchor;
    const target = {
      row: Math.min(rowCount - 1, Math.max(0, from.row + rows)),
      column: Math.min(columnCount - 1, Math.max(0, from.column + columns)),
    };
    if (extend) select(selection.anchor, target);
    else select(target);
  };

  /** Tab and Enter wrap within a multi-cell selection, as in a spreadsheet. */
  const advance = (rows: number, columns: number) => {
    if (rect.top === rect.bottom && rect.left === rect.right) {
      move(rows, columns);
      return;
    }
    let { row, column } = active;
    if (columns !== 0) {
      column += columns;
      if (column > rect.right) {
        column = rect.left;
        row = row + 1 > rect.bottom ? rect.top : row + 1;
      } else if (column < rect.left) {
        column = rect.right;
        row = row - 1 < rect.top ? rect.bottom : row - 1;
      }
    } else {
      row += rows;
      if (row > rect.bottom) {
        row = rect.top;
        column = column + 1 > rect.right ? rect.left : column + 1;
      } else if (row < rect.top) {
        row = rect.bottom;
        column = column - 1 < rect.left ? rect.right : column - 1;
      }
    }
    setSelection({ anchor: { row, column }, focus: selection.focus });
    scrollCellIntoView({ row, column });
  };

  /** Ctrl+Arrow: to the edge of the current block of filled cells, or the next filled cell. */
  const jump = (rows: number, columns: number, extend: boolean) => {
    const from = extend ? selection.focus : selection.anchor;
    const filled = (row: number, column: number) =>
      (grid.rows[row]?.[column]?.input ?? "").trim().length > 0;
    const inside = (row: number, column: number) =>
      row >= 0 && column >= 0 && row < rowCount && column < columnCount;
    let row = from.row;
    let column = from.column;
    if (!inside(row + rows, column + columns)) return;
    if (filled(row, column) && filled(row + rows, column + columns)) {
      while (inside(row + rows, column + columns) && filled(row + rows, column + columns)) {
        row += rows;
        column += columns;
      }
    } else {
      row += rows;
      column += columns;
      while (inside(row + rows, column + columns) && !filled(row, column)) {
        row += rows;
        column += columns;
      }
    }
    const target = { row, column };
    if (extend) select(selection.anchor, target);
    else select(target);
  };

  // -------------------------------------------------------------------------------------------
  // Formatting, structure and fills

  const toggleFormat = (key: keyof GridCellFormat, target: Rect = rect) => {
    let all = true;
    for (let row = target.top; row <= target.bottom; row += 1) {
      for (let column = target.left; column <= target.right; column += 1) {
        if (grid.rows[row]?.[column]?.format[key] !== true) all = false;
      }
    }
    commitGrid((current) =>
      mapCells(current, target, (cell) => {
        const format = { ...cell.format, [key]: !all };
        if (!format[key]) delete format[key];
        return sameFormat(format, cell.format) ? cell : { ...cell, format };
      }),
    );
  };

  const setAlignment = (alignment: GridAlignment) => {
    commitGrid((current) => ({
      ...current,
      alignments: current.alignments.map((value, column) =>
        column >= rect.left && column <= rect.right
          ? value === alignment
            ? "none"
            : alignment
          : value,
      ),
    }));
  };

  const adjustAll = (
    cells: readonly (readonly GridCell[])[],
    axis: "row" | "column",
    index: number,
    count: number,
  ) =>
    cells.map((row) =>
      row.map((cell) =>
        isFormula(cell.input)
          ? { ...cell, input: adjustFormulaForStructure(cell.input, axis, index, count) }
          : cell,
      ),
    );

  const insertRows = (below: boolean) => {
    const count = rect.bottom - rect.top + 1;
    const available = GRID_MAX_BODY_ROWS + 1 - rowCount;
    if (available <= 0) {
      setMessage(`Tables hold at most ${GRID_MAX_BODY_ROWS} rows below the header.`);
      return;
    }
    const inserted = Math.min(count, available);
    const index = below ? rect.bottom + 1 : Math.max(1, rect.top);
    commitGrid((current) => {
      const adjusted = adjustAll(current.rows, "row", index, inserted);
      const blank = Array.from({ length: inserted }, () =>
        Array.from({ length: current.alignments.length }, () => EMPTY_CELL),
      );
      return {
        ...current,
        rows: [...adjusted.slice(0, index), ...blank, ...adjusted.slice(index)],
      };
    });
    select({ row: index, column: rect.left }, { row: index + inserted - 1, column: rect.right });
  };

  const deleteRows = () => {
    const count = rect.bottom - rect.top + 1;
    if (rowCount - count < 2) {
      setMessage("A table keeps its header and at least one row.");
      return;
    }
    commitGrid((current) => {
      const adjusted = adjustAll(current.rows, "row", rect.top, -count);
      return {
        ...current,
        rows: [...adjusted.slice(0, rect.top), ...adjusted.slice(rect.bottom + 1)],
      };
    });
    const row = Math.min(rect.top, rowCount - count - 1);
    select({ row, column: active.column });
  };

  const insertColumns = (right: boolean) => {
    const count = rect.right - rect.left + 1;
    const available = GRID_MAX_COLUMNS - columnCount;
    if (available <= 0) {
      setMessage(`Tables hold at most ${GRID_MAX_COLUMNS} columns.`);
      return;
    }
    const inserted = Math.min(count, available);
    const index = right ? rect.right + 1 : rect.left;
    commitGrid((current) => {
      const adjusted = adjustAll(current.rows, "column", index, inserted);
      return {
        rows: adjusted.map((cells, row) => [
          ...cells.slice(0, index),
          ...Array.from({ length: inserted }, (_value, offset) =>
            row === 0 ? { input: `Column ${index + offset + 1}`, format: {} } : EMPTY_CELL,
          ),
          ...cells.slice(index),
        ]),
        alignments: [
          ...current.alignments.slice(0, index),
          ...Array.from({ length: inserted }, (): GridAlignment => "none"),
          ...current.alignments.slice(index),
        ],
      };
    });
    setColumnWidths((widths) =>
      [
        ...widths.slice(0, index),
        ...Array.from({ length: inserted }, () => DEFAULT_COLUMN_WIDTH),
        ...widths.slice(index),
      ].slice(0, GRID_MAX_COLUMNS),
    );
    select({ row: rect.top, column: index }, { row: rect.bottom, column: index + inserted - 1 });
  };

  const deleteColumns = () => {
    const count = rect.right - rect.left + 1;
    if (columnCount - count < 1) {
      setMessage("A table keeps at least one column.");
      return;
    }
    commitGrid((current) => {
      const adjusted = adjustAll(current.rows, "column", rect.left, -count);
      return {
        rows: adjusted.map((cells) => [
          ...cells.slice(0, rect.left),
          ...cells.slice(rect.right + 1),
        ]),
        alignments: [
          ...current.alignments.slice(0, rect.left),
          ...current.alignments.slice(rect.right + 1),
        ],
      };
    });
    setColumnWidths((widths) => [
      ...widths.slice(0, rect.left),
      ...widths.slice(rect.right + 1),
      ...Array.from({ length: count }, () => DEFAULT_COLUMN_WIDTH),
    ]);
    select({ row: active.row, column: Math.min(rect.left, columnCount - count - 1) });
  };

  const clearSelection = () => {
    commitGrid((current) =>
      mapCells(current, rect, (cell) => (cell.input === "" ? cell : { ...cell, input: "" })),
    );
  };

  /** Fills `target` from `source`, which shares a side with it. */
  const applyFill = (source: Rect, target: Rect, alternate: boolean) => {
    commitGrid((current) => {
      const rows = current.rows.map((cells) => [...cells]);
      const vertical = target.left === source.left && target.right === source.right;
      if (vertical) {
        const down = target.bottom > source.bottom;
        const count = down ? target.bottom - source.bottom : source.top - target.top;
        for (let column = source.left; column <= source.right; column += 1) {
          const sourceCells = rows
            .slice(source.top, source.bottom + 1)
            .map((cells) => cells[column]!);
          const filled = fillValues(
            sourceCells.map((cell) => cell.input),
            count,
            { direction: down ? 1 : -1, alternate, shift: fillShift("row") },
          );
          filled.forEach((input, index) => {
            const row = down ? source.bottom + 1 + index : source.top - 1 - index;
            const length = sourceCells.length;
            const position = down ? length + index : -1 - index;
            const format = sourceCells[((position % length) + length) % length]!.format;
            rows[row]![column] = { input, format };
          });
        }
      } else {
        const right = target.right > source.right;
        const count = right ? target.right - source.right : source.left - target.left;
        for (let row = source.top; row <= source.bottom; row += 1) {
          const sourceCells = rows[row]!.slice(source.left, source.right + 1);
          const filled = fillValues(
            sourceCells.map((cell) => cell.input),
            count,
            { direction: right ? 1 : -1, alternate, shift: fillShift("column") },
          );
          filled.forEach((input, index) => {
            const column = right ? source.right + 1 + index : source.left - 1 - index;
            const length = sourceCells.length;
            const position = right ? length + index : -1 - index;
            const format = sourceCells[((position % length) + length) % length]!.format;
            rows[row]![column] = { input, format };
          });
        }
      }
      return { ...current, rows };
    });
    setSelection({
      anchor: { row: Math.min(source.top, target.top), column: Math.min(source.left, target.left) },
      focus: {
        row: Math.max(source.bottom, target.bottom),
        column: Math.max(source.right, target.right),
      },
    });
  };

  /** Ctrl+D and Ctrl+R copy the first row or column of the selection (or the one before). */
  const fillDownOrRight = (axis: "row" | "column") => {
    if (axis === "row") {
      const single = rect.top === rect.bottom;
      const sourceRow = single ? rect.top - 1 : rect.top;
      if (sourceRow < 0) return;
      const first = single ? rect.top : rect.top + 1;
      commitGrid((current) =>
        mapCells(current, { ...rect, top: first }, (_cell, row, column) => {
          const from = current.rows[sourceRow]![column]!;
          return { ...from, input: shiftFormula(from.input, row - sourceRow, 0) };
        }),
      );
    } else {
      const single = rect.left === rect.right;
      const sourceColumn = single ? rect.left - 1 : rect.left;
      if (sourceColumn < 0) return;
      const first = single ? rect.left : rect.left + 1;
      commitGrid((current) =>
        mapCells(current, { ...rect, left: first }, (_cell, row, column) => {
          const from = current.rows[row]![sourceColumn]!;
          return { ...from, input: shiftFormula(from.input, 0, column - sourceColumn) };
        }),
      );
    }
  };

  const resize = (bodyRows: number, columns: number) => {
    const next = resizeTableGrid(grid, bodyRows, columns);
    if (next.rows.length === rowCount && next.alignments.length === columnCount) return;
    commitGrid(next);
    clampSelectionTo(next);
  };

  // -------------------------------------------------------------------------------------------
  // Clipboard and files

  const selectionText = (target: Rect) =>
    serializeDelimited(
      Array.from({ length: target.bottom - target.top + 1 }, (_row, rowOffset) =>
        Array.from({ length: target.right - target.left + 1 }, (_cell, columnOffset) =>
          displayValue(values[target.top + rowOffset]![target.left + columnOffset]!),
        ),
      ),
      "\t",
    );

  const copySelection = (event: ReactClipboardEvent) => {
    const text = selectionText(rect);
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    clipboardRef.current = {
      text,
      origin: { row: rect.top, column: rect.left },
      cells: grid.rows
        .slice(rect.top, rect.bottom + 1)
        .map((cells) => cells.slice(rect.left, rect.right + 1)),
    };
  };

  const pasteCells = (pasted: readonly (readonly GridCell[])[], shiftFrom?: CellPosition) => {
    const height = pasted.length;
    const width = Math.max(0, ...pasted.map((row) => row.length));
    if (height === 0 || width === 0) return;
    // One value pasted over a range fills the whole range.
    const fillRange =
      height === 1 && width === 1 && (rect.bottom > rect.top || rect.right > rect.left);
    const top = fillRange ? rect.top : active.row;
    const left = fillRange ? rect.left : active.column;
    const bottom = fillRange ? rect.bottom : top + height - 1;
    const right = fillRange ? rect.right : left + width - 1;
    const neededRows = Math.min(GRID_MAX_BODY_ROWS + 1, Math.max(rowCount, bottom + 1));
    const neededColumns = Math.min(GRID_MAX_COLUMNS, Math.max(columnCount, right + 1));
    const truncated = bottom + 1 > neededRows || right + 1 > neededColumns;
    commitGrid((current) => {
      const grown = resizeTableGrid(current, neededRows - 1, neededColumns);
      return mapCells(
        grown,
        {
          top,
          left,
          bottom: Math.min(bottom, neededRows - 1),
          right: Math.min(right, neededColumns - 1),
        },
        (_cell, row, column) => {
          const source = pasted[(row - top) % height]?.[(column - left) % width] ?? EMPTY_CELL;
          if (shiftFrom === undefined || !isFormula(source.input)) return source;
          const sourceRow = shiftFrom.row + ((row - top) % height);
          const sourceColumn = shiftFrom.column + ((column - left) % width);
          return {
            ...source,
            input: shiftFormula(source.input, row - sourceRow, column - sourceColumn),
          };
        },
      );
    });
    setSelection({
      anchor: { row: top, column: left },
      focus: { row: Math.min(bottom, neededRows - 1), column: Math.min(right, neededColumns - 1) },
    });
    setMessage(truncated ? "Pasted data past the table limits was left out." : "");
  };

  const pasteText = (event: ReactClipboardEvent) => {
    const text = event.clipboardData.getData("text/plain");
    if (text.length === 0) return;
    event.preventDefault();
    const snapshot = clipboardRef.current;
    if (snapshot !== undefined && snapshot.text === text) {
      pasteCells(snapshot.cells, snapshot.origin);
      return;
    }
    const records = parseDelimited(text.replace(/\r?\n$/u, ""), "\t");
    pasteCells(
      records.map((record) =>
        record.map((value) => ({ input: value.replace(/\r\n?|\n/gu, " ").trim(), format: {} })),
      ),
    );
  };

  const importFile = async (file: File) => {
    if (file.size > IMPORT_MAX_BYTES) {
      setMessage("That file is larger than 5 MB.");
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      setMessage("The file could not be read.");
      return;
    }
    const records = parseDelimited(text);
    if (records.length === 0) {
      setMessage("The file has no rows.");
      return;
    }
    const next = tableGridFromRecords(records);
    const width = Math.max(...records.map((record) => record.length));
    const notes: string[] = [];
    if (records.length - 1 > GRID_MAX_BODY_ROWS) notes.push(`the first ${GRID_MAX_BODY_ROWS} rows`);
    if (width > GRID_MAX_COLUMNS) notes.push(`the first ${GRID_MAX_COLUMNS} columns`);
    commitGrid(next);
    setEdit(undefined);
    setFormulaPoint(undefined);
    select({ row: 0, column: 0 });
    setMessage(
      notes.length === 0
        ? `Imported ${file.name}.`
        : `Imported ${file.name}, keeping ${notes.join(" and ")}.`,
    );
    focusGrid();
  };

  const exportCsv = () => {
    const text = serializeDelimited(
      values.map((row) => row.map(displayValue)),
      ",",
    );
    const url = URL.createObjectURL(
      new Blob([`\uFEFF${text}`], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "table.csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // -------------------------------------------------------------------------------------------
  // Finishing

  const markdownLines = (from: TableGrid = grid) => {
    const computed =
      from === grid
        ? values
        : evaluateGrid(from.rows.map((cells) => cells.map((cell) => cell.input)));
    const results = computed.map((row) => row.map(displayValue));
    const table = serializeMarkdownTable(
      results,
      from.rows.map((cells) => cells.map((cell) => cell.format)),
      from.alignments,
    );
    const widths = columnWidths.slice(0, from.alignments.length);
    const metadata = serializeTableMetadataLine(
      tableMetadataFromGrid(
        from,
        results,
        widths.every((width) => width === DEFAULT_COLUMN_WIDTH) ? undefined : widths,
      ),
    );
    return metadata === undefined ? table : [metadata, ...table];
  };

  const insert = () => {
    const next = commitEdit();
    finish(markdownLines(next));
  };

  const requestCancel = () => {
    if (dirty || edit !== undefined) setConfirmDiscard(true);
    else finish(undefined);
  };

  // Escape pressed outside the editor, for example after a click on the canvas, takes the same
  // steps as inside it: the innermost open step first, then the editor itself.
  useEscapeLayer(phase !== "closing", {
    element: () => rootRef.current,
    onEscape: () => {
      if (fillDragRef.current !== undefined) {
        fillDragRef.current = undefined;
        setFillTarget(undefined);
      } else if (suggestionShown && suggestionsOpen) setSuggestionsOpen(false);
      else if (edit !== undefined || formulaPoint !== undefined) cancelEdit();
      else if (sizeDraft !== undefined) setSizeDraft(undefined);
      else requestCancel();
    },
  });

  // -------------------------------------------------------------------------------------------
  // Keyboard

  const formatShortcut = (event: ReactKeyboardEvent): keyof GridCellFormat | undefined => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return undefined;
    const key = event.key.toLowerCase();
    if (key === "b" && !event.shiftKey) return "bold";
    if (key === "i" && !event.shiftKey) return "italic";
    if (event.code === "Digit5" && !event.shiftKey) return "strike";
    if (event.code === "Backquote" && !event.shiftKey) return "code";
    return undefined;
  };

  const gridKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key;
    const format = formatShortcut(event);
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (format !== undefined) {
      handled();
      toggleFormat(format);
      return;
    }
    if (mod && key === "Enter") {
      handled();
      insert();
      return;
    }
    if (key === "Escape") {
      handled();
      if (fillDragRef.current !== undefined) {
        fillDragRef.current = undefined;
        setFillTarget(undefined);
        return;
      }
      requestCancel();
      return;
    }
    if (key.startsWith("Arrow")) {
      handled();
      const rows = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
      const columns = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
      if (mod) jump(rows, columns, event.shiftKey);
      else move(rows, columns, event.shiftKey);
      return;
    }
    if (key === "Tab") {
      handled();
      advance(0, event.shiftKey ? -1 : 1);
      return;
    }
    if (key === "Enter") {
      handled();
      advance(event.shiftKey ? -1 : 1, 0);
      return;
    }
    if (key === "Home") {
      handled();
      const target = mod ? { row: 0, column: 0 } : { row: active.row, column: 0 };
      if (event.shiftKey) select(selection.anchor, target);
      else select(target);
      return;
    }
    if (key === "End" && mod) {
      handled();
      const target = { row: rowCount - 1, column: columnCount - 1 };
      if (event.shiftKey) select(selection.anchor, target);
      else select(target);
      return;
    }
    if (key === "PageDown" || key === "PageUp") {
      handled();
      move(key === "PageDown" ? 10 : -10, 0, event.shiftKey);
      return;
    }
    if (key === "F2") {
      handled();
      beginEdit(active);
      return;
    }
    if (key === "Delete" || key === "Backspace") {
      handled();
      clearSelection();
      return;
    }
    if (mod && !event.altKey) {
      const lower = key.toLowerCase();
      if (lower === "z" && !event.shiftKey) {
        handled();
        undo();
        return;
      }
      if ((lower === "z" && event.shiftKey) || lower === "y") {
        handled();
        redo();
        return;
      }
      if (lower === "a") {
        handled();
        select({ row: 0, column: 0 }, { row: rowCount - 1, column: columnCount - 1 });
        return;
      }
      if (lower === "d") {
        handled();
        fillDownOrRight("row");
        return;
      }
      if (lower === "r") {
        handled();
        fillDownOrRight("column");
        return;
      }
      if (key === " ") {
        handled();
        select({ row: 0, column: rect.left }, { row: rowCount - 1, column: rect.right });
        return;
      }
      if ((key === "+" || key === "=") && event.shiftKey) {
        handled();
        if (rect.left === 0 && rect.right === columnCount - 1 && rowCount > 1) insertRows(false);
        else if (rect.top === 0 && rect.bottom === rowCount - 1) insertColumns(false);
        else insertRows(false);
        return;
      }
      if (key === "-") {
        handled();
        if (rect.top === 0 && rect.bottom === rowCount - 1) deleteColumns();
        else deleteRows();
        return;
      }
      return;
    }
    if (key === " " && event.shiftKey) {
      handled();
      select({ row: rect.top, column: 0 }, { row: rect.bottom, column: columnCount - 1 });
      return;
    }
    if (key.length === 1 && !event.altKey) {
      handled();
      beginEdit(active, { text: key, replace: true });
    }
  };

  const editorKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>, field: "cell" | "bar") => {
    if (event.nativeEvent.isComposing) return;
    event.stopPropagation();
    const mod = event.ctrlKey || event.metaKey;
    if (formulaPoint !== undefined && event.key === "Escape") {
      event.preventDefault();
      cancelEdit();
      return;
    }
    if (!mod && !event.altKey && event.key.startsWith("Arrow") && edit !== undefined) {
      const source = formulaPoint ?? pointModeInsertion();
      if (source !== undefined) {
        event.preventDefault();
        const from = formulaPoint?.focus ?? edit;
        const rows = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        const columns = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        const row = Math.max(0, Math.min(rowCount - 1, from.row + rows));
        const column = Math.max(0, Math.min(columnCount - 1, from.column + columns));
        if (row === from.row && column === from.column) return;
        const focus = { row, column };
        const anchor = event.shiftKey && formulaPoint !== undefined ? formulaPoint.anchor : focus;
        writeReference({ ...source, anchor, focus });
        scrollCellIntoView(focus);
        return;
      }
    }
    if (formulaPoint !== undefined && !["Shift", "Control", "Alt", "Meta"].includes(event.key)) {
      setFormulaPoint(undefined);
    }
    if (suggestionItems.length > 0 && !event.altKey && !mod) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActiveSuggestion(
          (activeSuggestionIndex + step + suggestionItems.length) % suggestionItems.length,
        );
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        event.preventDefault();
        chooseSuggestion(suggestionItems[activeSuggestionIndex]!);
        return;
      }
    }
    if (event.key === "Escape" && suggestionShown) {
      event.preventDefault();
      setSuggestionsOpen(false);
      return;
    }
    const format = formatShortcut(event);
    if (format !== undefined && edit !== undefined) {
      event.preventDefault();
      toggleFormat(format, {
        top: edit.row,
        bottom: edit.row,
        left: edit.column,
        right: edit.column,
      });
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.altKey) return; // Markdown cells hold no line breaks.
      if (mod) {
        insert();
        return;
      }
      commitEdit();
      focusGrid();
      advance(event.shiftKey ? -1 : 1, 0);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      commitEdit();
      focusGrid();
      advance(0, event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      cancelEdit();
      return;
    }
    if (
      field === "cell" &&
      edit?.replace === true &&
      !mod &&
      !event.shiftKey &&
      event.key.startsWith("Arrow")
    ) {
      event.preventDefault();
      commitEdit();
      focusGrid();
      const rows = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      const columns = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      move(rows, columns);
    }
  };

  // -------------------------------------------------------------------------------------------
  // Pointer: cells, fill handle, formula references, window and columns

  const cellAt = (clientX: number, clientY: number): CellPosition | undefined => {
    const element = document.elementFromPoint(clientX, clientY);
    const cell = element instanceof Element ? element.closest<HTMLElement>("[data-row]") : null;
    if (cell === null || !gridRef.current?.contains(cell)) return undefined;
    return { row: Number(cell.dataset.row), column: Number(cell.dataset.column) };
  };

  const activeEditInput = () =>
    edit === undefined ? null : edit.field === "cell" ? cellInputRef.current : barInputRef.current;

  /** Puts the caret in the edited input once its new text has rendered. */
  const placeCaret = (position: number) => {
    pendingCaretRef.current = position;
  };
  useLayoutEffect(() => {
    const position = pendingCaretRef.current;
    const input = activeEditInput();
    if (position === undefined || input === null) return;
    pendingCaretRef.current = undefined;
    input.focus({ preventScroll: true });
    input.setSelectionRange(position, position);
    // activeEditInput reads refs; the edit is what changes them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit]);

  /** Follows the caret of the edited input, reopening suggestions as the text changes. */
  const trackCaret = (input: HTMLInputElement, changed: boolean) => {
    setCaret(input.selectionStart ?? input.value.length);
    if (changed) {
      setFormulaPoint(undefined);
      setSuggestionsOpen(true);
      setActiveSuggestion(0);
    }
  };

  const chooseSuggestion = (suggestion: CellSuggestion) => {
    if (edit === undefined) return;
    setFormulaPoint(undefined);
    const next = applyCellSuggestion(edit.text, suggestion);
    setEdit({ ...edit, text: next.text, replace: false });
    setCaret(next.caret);
    setActiveSuggestion(0);
    // A function goes on to its signature hint, a page to its tags.
    setSuggestionsOpen(suggestion.continues || suggestion.kind === "function");
    placeCaret(next.caret);
  };

  const editorRect = (element: Element): EditorRect | undefined => {
    const root = rootRef.current;
    if (root === null) return undefined;
    const bounds = root.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return {
      left: box.left - bounds.left - root.clientLeft,
      top: box.top - bounds.top - root.clientTop,
      width: box.width,
      height: box.height,
    };
  };

  useLayoutEffect(() => {
    if (!suggestionShown) return;
    const input = activeEditInput();
    const next = input === null ? undefined : editorRect(input);
    setSuggestionAnchor((current) =>
      current !== undefined &&
      next !== undefined &&
      current.left === next.left &&
      current.top === next.top &&
      current.width === next.width &&
      current.height === next.height
        ? current
        : next,
    );
    // activeEditInput and editorRect read refs; the dependencies are what moves the input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    suggestionShown,
    edit?.row,
    edit?.column,
    edit?.field,
    shownLayout,
    columnWidths,
    anchorTick,
  ]);

  // ---------------------------------------------------------------------------------------------
  // Tag references and links from the toolbar

  const openReferencePopover = (kind: ReferencePopoverKind, button: HTMLElement) => {
    if (referencePopover?.open === true) {
      const same = referencePopover.kind === kind;
      setReferencePopover({ ...referencePopover, open: false });
      if (same) return;
    }
    const anchor = editorRect(button);
    if (anchor === undefined) return;
    const editing = edit !== undefined && edit.row === active.row && edit.column === active.column;
    const input = editing ? activeEditInput() : null;
    const base = editing ? edit.text : activeCell.input;
    const start = Math.min(
      base.length,
      editing ? (input?.selectionStart ?? base.length) : base.length,
    );
    const end = Math.max(
      start,
      Math.min(base.length, editing ? (input?.selectionEnd ?? start) : start),
    );
    if (editing) commitEdit();
    referenceKeyRef.current += 1;
    setReferencePopover({
      key: referenceKeyRef.current,
      kind,
      open: true,
      anchor,
      target: { row: active.row, column: active.column, start, end, editing },
      text: base.slice(start, end),
    });
  };

  const insertReference = (token: string) => {
    const state = referencePopover;
    if (state === undefined) return;
    setReferencePopover({ ...state, open: false });
    const { row, column, editing } = state.target;
    const cell = grid.rows[row]?.[column];
    if (cell === undefined) {
      focusGrid();
      return;
    }
    const base = cell.input;
    const start = Math.min(state.target.start, base.length);
    const next = insertToken(
      base,
      start,
      Math.max(start, Math.min(state.target.end, base.length)),
      token,
    );
    select({ row, column });
    if (editing) {
      setEdit({ row, column, text: next.text, replace: false, field: "cell" });
      setCaret(next.caret);
      setSuggestionsOpen(false);
      placeCaret(next.caret);
      return;
    }
    commitGrid((current) =>
      mapCells(current, { top: row, bottom: row, left: column, right: column }, (value) => ({
        ...value,
        input: next.text,
      })),
    );
    focusGrid();
  };

  const dismissReferencePopover = useCallback((returnFocus: boolean) => {
    setReferencePopover((current) =>
      current === undefined || !current.open ? current : { ...current, open: false },
    );
    if (returnFocus) gridRef.current?.focus({ preventScroll: true });
  }, []);

  /** A formula operand can be picked with the keyboard or pointer. */
  const pointModeInsertion = (): Pick<FormulaPoint, "text" | "start" | "end"> | undefined => {
    const input = activeEditInput();
    if (edit === undefined || input === null || !edit.text.startsWith("=")) return undefined;
    const start = input.selectionStart ?? edit.text.length;
    const end = input.selectionEnd ?? start;
    const before = edit.text.slice(0, start);
    if ((before.match(/"/gu)?.length ?? 0) % 2 !== 0) return undefined;
    return POINT_MODE_BEFORE.test(before) ? { text: edit.text, start, end } : undefined;
  };

  const writeReference = (point: FormulaPoint) => {
    if (edit === undefined) return;
    const { top, left, bottom, right } = rectOf(point);
    const reference =
      top === bottom && left === right
        ? cellLabel(top, left)
        : `${cellLabel(top, left)}:${cellLabel(bottom, right)}`;
    const text = point.text.slice(0, point.start) + reference + point.text.slice(point.end);
    setFormulaPoint(point);
    setEdit({ ...edit, text, replace: false });
    const caret = point.start + reference.length;
    setCaret(caret);
    setSuggestionsOpen(true);
    placeCaret(caret);
  };

  const cellPointerDown = (event: ReactPointerEvent<HTMLElement>, position: CellPosition) => {
    if (event.button !== 0) return;
    const insertion =
      edit !== undefined && (edit.row !== position.row || edit.column !== position.column)
        ? (formulaPoint ?? pointModeInsertion())
        : undefined;
    if (insertion !== undefined) {
      event.preventDefault();
      pointPointerRef.current = event.pointerId;
      writeReference({ ...insertion, anchor: position, focus: position });
      scrollRef.current?.setPointerCapture(event.pointerId);
      return;
    }
    if (edit !== undefined) {
      if (edit.row === position.row && edit.column === position.column) {
        setFormulaPoint(undefined);
        return;
      }
      commitEdit();
    }
    event.preventDefault();
    focusGrid();
    if (event.shiftKey) select(selection.anchor, position);
    else select(position);
    selectDragRef.current = event.pointerId;
    scrollRef.current?.setPointerCapture(event.pointerId);
  };

  const scrollPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pointPointerRef.current === event.pointerId && formulaPoint !== undefined) {
      const position = cellAt(event.clientX, event.clientY);
      if (position !== undefined) writeReference({ ...formulaPoint, focus: position });
      return;
    }
    if (fillDragRef.current?.pointerId === event.pointerId) {
      fillDragRef.current.alternate = event.ctrlKey || event.metaKey;
      const position = cellAt(event.clientX, event.clientY);
      if (position === undefined) return;
      const down = position.row - rect.bottom;
      const up = rect.top - position.row;
      const right = position.column - rect.right;
      const left = rect.left - position.column;
      const vertical = Math.max(down, up);
      const horizontal = Math.max(right, left);
      if (vertical <= 0 && horizontal <= 0) {
        setFillTarget(undefined);
      } else if (vertical >= horizontal) {
        setFillTarget(
          down > 0
            ? { ...rect, top: rect.bottom + 1, bottom: position.row }
            : { ...rect, top: position.row, bottom: rect.top - 1 },
        );
      } else {
        setFillTarget(
          right > 0
            ? { ...rect, left: rect.right + 1, right: position.column }
            : { ...rect, left: position.column, right: rect.left - 1 },
        );
      }
      return;
    }
    if (selectDragRef.current === event.pointerId) {
      const position = cellAt(event.clientX, event.clientY);
      if (
        position !== undefined &&
        (position.row !== selection.focus.row || position.column !== selection.focus.column)
      ) {
        setSelection((current) => ({ anchor: current.anchor, focus: position }));
      }
    }
  };

  const scrollPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pointPointerRef.current === event.pointerId) {
      pointPointerRef.current = undefined;
      return;
    }
    const fill = fillDragRef.current;
    if (fill?.pointerId === event.pointerId) {
      fillDragRef.current = undefined;
      const target = fillTarget;
      setFillTarget(undefined);
      if (target !== undefined)
        applyFill(rect, target, fill.alternate || event.ctrlKey || event.metaKey);
      focusGrid();
      return;
    }
    if (selectDragRef.current === event.pointerId) selectDragRef.current = undefined;
  };

  const startFill = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (edit !== undefined) commitEdit();
    fillDragRef.current = { pointerId: event.pointerId, alternate: event.ctrlKey || event.metaKey };
    scrollRef.current?.setPointerCapture(event.pointerId);
  };

  const headerPointerDown = (
    event: ReactPointerEvent<HTMLElement>,
    kind: "row" | "column" | "all",
    index = 0,
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    if (edit !== undefined) commitEdit();
    focusGrid();
    if (kind === "all") {
      select({ row: 0, column: 0 }, { row: rowCount - 1, column: columnCount - 1 });
    } else if (kind === "row") {
      const anchorRow = event.shiftKey ? selection.anchor.row : index;
      setSelection({
        anchor: { row: anchorRow, column: 0 },
        focus: { row: index, column: columnCount - 1 },
      });
    } else {
      const anchorColumn = event.shiftKey ? selection.anchor.column : index;
      setSelection({
        anchor: { row: 0, column: anchorColumn },
        focus: { row: rowCount - 1, column: index },
      });
    }
  };

  const startColumnResize = (event: ReactPointerEvent<HTMLElement>, column: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    columnDragRef.current = {
      pointerId: event.pointerId,
      column,
      startX: event.clientX,
      width: columnWidths[column] ?? DEFAULT_COLUMN_WIDTH,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveColumnResize = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = columnDragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    const width = Math.min(
      MAX_COLUMN_WIDTH,
      Math.max(MIN_COLUMN_WIDTH, Math.round(drag.width + event.clientX - drag.startX)),
    );
    setColumnWidths((widths) =>
      widths.map((value, index) => (index === drag.column ? width : value)),
    );
  };
  const endColumnResize = (event: ReactPointerEvent<HTMLElement>) => {
    if (columnDragRef.current?.pointerId === event.pointerId) columnDragRef.current = undefined;
  };

  const startWindowDrag = (event: ReactPointerEvent<HTMLElement>, dragMode: "move" | "resize") => {
    if (event.button !== 0 || phase !== "open") return;
    if (
      dragMode === "move" &&
      event.target instanceof Element &&
      event.target.closest("button, input, label, select, textarea") !== null
    ) {
      return;
    }
    event.preventDefault();
    windowDragRef.current = {
      pointerId: event.pointerId,
      mode: dragMode,
      startX: event.clientX,
      startY: event.clientY,
      layout: shownLayout,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveWindowDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = windowDragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    setShownLayout(
      clampTableGridLayout(
        drag.mode === "move"
          ? { ...drag.layout, left: drag.layout.left + dx, top: drag.layout.top + dy }
          : { ...drag.layout, width: drag.layout.width + dx, height: drag.layout.height + dy },
        surfaceSize(),
      ),
    );
  };
  const endWindowDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (windowDragRef.current?.pointerId !== event.pointerId) return;
    windowDragRef.current = undefined;
    setLayout(shownLayout);
    writeTableGridLayout(shownLayout, browserStorage());
  };
  const nudgeWindow = (event: ReactKeyboardEvent<HTMLElement>) => {
    // Only the heading itself moves the window; its size fields keep their arrow keys.
    if (event.target !== event.currentTarget) return;
    const step = event.shiftKey ? 32 : 8;
    const delta =
      event.key === "ArrowLeft"
        ? [-step, 0]
        : event.key === "ArrowRight"
          ? [step, 0]
          : event.key === "ArrowUp"
            ? [0, -step]
            : event.key === "ArrowDown"
              ? [0, step]
              : undefined;
    if (delta === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const next = clampTableGridLayout(
      { ...shownLayout, left: shownLayout.left + delta[0]!, top: shownLayout.top + delta[1]! },
      surfaceSize(),
    );
    setShownLayout(next);
    setLayout(next);
    writeTableGridLayout(next, browserStorage());
  };

  // -------------------------------------------------------------------------------------------
  // Drag and drop import

  const dragHasFiles = (event: ReactDragEvent) => [...event.dataTransfer.types].includes("Files");
  const dragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    setDropActive(true);
  };
  const dragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
      return;
    setDropActive(false);
  };
  const drop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropActive(false);
    const file = event.dataTransfer.files[0];
    if (file !== undefined) void importFile(file);
  };

  // -------------------------------------------------------------------------------------------
  // Derived display

  const activeCell = grid.rows[active.row]?.[active.column] ?? EMPTY_CELL;
  const selectionFormat = (key: keyof GridCellFormat) => {
    for (let row = rect.top; row <= rect.bottom; row += 1) {
      for (let column = rect.left; column <= rect.right; column += 1) {
        if (grid.rows[row]?.[column]?.format[key] !== true) return false;
      }
    }
    return true;
  };
  const selectionAlignment = (() => {
    const first = grid.alignments[rect.left];
    for (let column = rect.left; column <= rect.right; column += 1) {
      if (grid.alignments[column] !== first) return undefined;
    }
    return first;
  })();

  const summary = (() => {
    if (rect.top === rect.bottom && rect.left === rect.right) return "";
    let count = 0;
    let numeric = 0;
    let sum = 0;
    for (let row = rect.top; row <= rect.bottom; row += 1) {
      for (let column = rect.left; column <= rect.right; column += 1) {
        const value = values[row]![column]!;
        if (value.kind === "empty") continue;
        count += 1;
        if (value.kind === "number") {
          numeric += 1;
          sum += value.value;
        }
      }
    }
    const parts = [`Count: ${count}`];
    if (numeric > 0) {
      parts.push(`Sum: ${displayValue({ kind: "number", value: sum })}`);
      parts.push(`Average: ${displayValue({ kind: "number", value: sum / numeric })}`);
    }
    return parts.join("   ");
  })();

  const barValue =
    edit !== undefined && edit.row === active.row && edit.column === active.column
      ? edit.text
      : activeCell.input;

  const rootStyle = {
    left: shownLayout.left,
    top: shownLayout.top,
    width: shownLayout.width,
    height: shownLayout.height,
    ...originStyle,
  } as CSSProperties;

  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  const content = (
    <div
      ref={rootRef}
      className={`table-grid-editor is-${phase}${portalTarget ? "" : " is-fixed"}${dropActive ? " is-drop-target" : ""}`}
      style={rootStyle}
      role="dialog"
      inert={phase === "closing"}
      aria-labelledby={titleId}
      aria-describedby={statusId}
      data-canvas-editor="active"
      onPointerDown={stop}
      onDoubleClick={stop}
      onWheel={stop}
      onContextMenu={stop}
      onKeyDown={stop}
      onDragOver={dragOver}
      onDragLeave={dragLeave}
      onDrop={drop}
    >
      <div
        className="table-grid-editor__heading"
        tabIndex={0}
        aria-label="Move table editor with the arrow keys"
        onPointerDown={(event) => startWindowDrag(event, "move")}
        onPointerMove={moveWindowDrag}
        onPointerUp={endWindowDrag}
        onPointerCancel={endWindowDrag}
        onKeyDown={nudgeWindow}
      >
        <h2 id={titleId} className="table-grid-editor__title">
          {mode === "insert" ? "New table" : "Edit table"}
        </h2>
        <div className="table-grid-editor__size" role="group" aria-label="Table size">
          <label>
            <span>Rows</span>
            <input
              type="number"
              min={1}
              max={GRID_MAX_BODY_ROWS}
              value={sizeDraft?.rows ?? String(rowCount - 1)}
              title={`Rows below the header (1–${GRID_MAX_BODY_ROWS})`}
              onChange={(event) =>
                setSizeDraft({
                  rows: event.target.value,
                  columns: sizeDraft?.columns ?? String(columnCount),
                })
              }
              onBlur={() => {
                if (sizeDraft === undefined) return;
                resize(Number(sizeDraft.rows), Number(sizeDraft.columns));
                setSizeDraft(undefined);
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  event.preventDefault();
                  setSizeDraft(undefined);
                  focusGrid();
                }
              }}
            />
          </label>
          <span aria-hidden="true">×</span>
          <label>
            <span>Columns</span>
            <input
              type="number"
              min={1}
              max={GRID_MAX_COLUMNS}
              value={sizeDraft?.columns ?? String(columnCount)}
              title={`Columns (1–${GRID_MAX_COLUMNS})`}
              onChange={(event) =>
                setSizeDraft({
                  rows: sizeDraft?.rows ?? String(rowCount - 1),
                  columns: event.target.value,
                })
              }
              onBlur={() => {
                if (sizeDraft === undefined) return;
                resize(Number(sizeDraft.rows), Number(sizeDraft.columns));
                setSizeDraft(undefined);
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  event.preventDefault();
                  setSizeDraft(undefined);
                  focusGrid();
                }
              }}
            />
          </label>
        </div>
        <button
          className="table-grid-editor__close"
          type="button"
          aria-label="Close table editor without inserting"
          title="Close without inserting (Esc)"
          onClick={requestCancel}
        >
          <ToolIcon>
            <path d="m7 7 10 10M17 7 7 17" />
          </ToolIcon>
        </button>
      </div>

      <div className="table-grid-editor__toolbar" role="toolbar" aria-label="Table tools">
        <div className="table-grid-editor__group" role="group" aria-label="Cell formatting">
          <ToolbarButton
            label="Bold"
            shortcut="Ctrl+B"
            pressed={selectionFormat("bold")}
            onClick={() => toggleFormat("bold")}
          >
            <span className="table-grid-editor__glyph is-bold">B</span>
          </ToolbarButton>
          <ToolbarButton
            label="Italic"
            shortcut="Ctrl+I"
            pressed={selectionFormat("italic")}
            onClick={() => toggleFormat("italic")}
          >
            <span className="table-grid-editor__glyph is-italic">I</span>
          </ToolbarButton>
          <ToolbarButton
            label="Strikethrough"
            shortcut="Ctrl+5"
            pressed={selectionFormat("strike")}
            onClick={() => toggleFormat("strike")}
          >
            <span className="table-grid-editor__glyph is-strike">S</span>
          </ToolbarButton>
          <ToolbarButton
            label="Inline code"
            shortcut="Ctrl+`"
            pressed={selectionFormat("code")}
            onClick={() => toggleFormat("code")}
          >
            <ToolIcon>
              <path d="m9 7-5 5 5 5M15 7l5 5-5 5" />
            </ToolIcon>
          </ToolbarButton>
        </div>
        <div className="table-grid-editor__group" role="group" aria-label="Column alignment">
          {(["left", "center", "right"] as const).map((alignment) => (
            <ToolbarButton
              key={alignment}
              label={`Align column ${alignment}`}
              pressed={selectionAlignment === alignment}
              onClick={() => setAlignment(alignment)}
            >
              <AlignIcon alignment={alignment} />
            </ToolbarButton>
          ))}
        </div>
        <div className="table-grid-editor__group" role="group" aria-label="Rows and columns">
          <ToolbarButton
            label="Insert row above"
            shortcut="Ctrl+Shift+="
            onClick={() => insertRows(false)}
          >
            <StructureIcon kind="row-above" />
          </ToolbarButton>
          <ToolbarButton label="Insert row below" onClick={() => insertRows(true)}>
            <StructureIcon kind="row-below" />
          </ToolbarButton>
          <ToolbarButton label="Delete selected rows" shortcut="Ctrl+-" onClick={deleteRows}>
            <StructureIcon kind="row-delete" />
          </ToolbarButton>
          <ToolbarButton label="Insert column left" onClick={() => insertColumns(false)}>
            <StructureIcon kind="column-left" />
          </ToolbarButton>
          <ToolbarButton label="Insert column right" onClick={() => insertColumns(true)}>
            <StructureIcon kind="column-right" />
          </ToolbarButton>
          <ToolbarButton label="Delete selected columns" onClick={deleteColumns}>
            <StructureIcon kind="column-delete" />
          </ToolbarButton>
        </div>
        <div className="table-grid-editor__group" role="group" aria-label="References">
          <ToolbarButton
            label="Insert tag reference"
            disabled={isFormula(barValue)}
            pressed={referencePopover?.open === true && referencePopover.kind === "tag"}
            trigger
            onClick={(event) => openReferencePopover("tag", event.currentTarget)}
          >
            <ToolIcon>
              <path d="M4 12V5.5A1.5 1.5 0 0 1 5.5 4H12l8 8-8 8z" />
              <path d="M8.5 8.5h.01" strokeWidth="2.6" />
            </ToolIcon>
          </ToolbarButton>
          <ToolbarButton
            label="Insert link"
            disabled={isFormula(barValue)}
            pressed={referencePopover?.open === true && referencePopover.kind === "link"}
            trigger
            onClick={(event) => openReferencePopover("link", event.currentTarget)}
          >
            <ToolIcon>
              <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
              <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
            </ToolIcon>
          </ToolbarButton>
        </div>
        <div className="table-grid-editor__group" role="group" aria-label="History">
          <ToolbarButton
            label="Undo"
            shortcut="Ctrl+Z"
            disabled={history.past.length === 0}
            onClick={undo}
          >
            <ToolIcon>
              <path d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6" />
            </ToolIcon>
          </ToolbarButton>
          <ToolbarButton
            label="Redo"
            shortcut="Ctrl+Y"
            disabled={history.future.length === 0}
            onClick={redo}
          >
            <ToolIcon>
              <path d="m15 7 5 5-5 5M20 12H10a6 6 0 0 0-6 6" />
            </ToolIcon>
          </ToolbarButton>
        </div>
        <div className="table-grid-editor__group is-end" role="group" aria-label="CSV">
          <button
            className="table-grid-editor__text-button"
            type="button"
            title="Import a CSV or TSV file; you can also drop one on the editor"
            onClick={() => fileInputRef.current?.click()}
          >
            <ToolIcon>
              <path d="M12 4v11M7 10l5 5 5-5M5 19h14" />
            </ToolIcon>
            Import CSV
          </button>
          <button
            className="table-grid-editor__text-button"
            type="button"
            title="Download the table as CSV (formula results)"
            onClick={exportCsv}
          >
            <ToolIcon>
              <path d="M12 15V4M7 9l5-5 5 5M5 19h14" />
            </ToolIcon>
            Export CSV
          </button>
          <input
            ref={fileInputRef}
            className="table-grid-editor__file"
            type="file"
            accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file !== undefined) void importFile(file);
            }}
          />
        </div>
      </div>

      <div className="table-grid-editor__formula">
        <span className="table-grid-editor__address" aria-label="Active cell">
          {rect.top === rect.bottom && rect.left === rect.right
            ? cellLabel(active.row, active.column)
            : `${cellLabel(rect.top, rect.left)}:${cellLabel(rect.bottom, rect.right)}`}
        </span>
        <span className="table-grid-editor__fx" aria-hidden="true">
          fx
        </span>
        <input
          ref={barInputRef}
          className="table-grid-editor__bar"
          type="text"
          aria-label={`Contents of ${cellLabel(active.row, active.column)}`}
          spellCheck={false}
          autoComplete="off"
          {...suggestionAria(edit?.field === "bar")}
          value={barValue}
          onFocus={() => {
            if (edit === undefined) beginEdit(active, { field: "bar" });
            else if (edit.field !== "bar") {
              setFormulaPoint(undefined);
              setEdit({ ...edit, field: "bar", replace: false });
            }
          }}
          onPointerDown={() => setFormulaPoint(undefined)}
          onChange={(event) => {
            setEdit({
              row: edit?.row ?? active.row,
              column: edit?.column ?? active.column,
              text: event.target.value,
              replace: false,
              field: "bar",
            });
            trackCaret(event.currentTarget, true);
          }}
          onSelect={(event) => trackCaret(event.currentTarget, false)}
          onBlur={(event) => {
            if (pointPointerRef.current !== undefined) return;
            if (event.relatedTarget === cellInputRef.current) return;
            if (edit?.field === "bar") commitEdit();
          }}
          onKeyDown={(event) => editorKeyDown(event, "bar")}
        />
      </div>

      <div
        ref={scrollRef}
        className="table-grid-editor__scroll"
        onScroll={() => {
          if (suggestionShown) setAnchorTick((tick) => tick + 1);
        }}
        onPointerMove={scrollPointerMove}
        onPointerUp={scrollPointerUp}
        onPointerCancel={scrollPointerUp}
      >
        <div
          ref={gridRef}
          className="table-grid-editor__grid"
          role="grid"
          aria-label="Table cells"
          aria-rowcount={rowCount}
          aria-colcount={columnCount}
          aria-multiselectable="true"
          tabIndex={0}
          onKeyDown={gridKeyDown}
          onCopy={(event) => {
            if (event.target !== event.currentTarget) return;
            copySelection(event);
          }}
          onCut={(event) => {
            if (event.target !== event.currentTarget) return;
            copySelection(event);
            clearSelection();
          }}
          onPaste={(event) => {
            if (event.target !== event.currentTarget) return;
            pasteText(event);
          }}
          style={{
            gridTemplateColumns: `3rem ${grid.alignments
              .map((_value, column) => `${columnWidths[column] ?? DEFAULT_COLUMN_WIDTH}px`)
              .join(" ")}`,
          }}
        >
          <div
            className="table-grid-editor__corner"
            role="columnheader"
            title="Select all (Ctrl+A)"
            onPointerDown={(event) => headerPointerDown(event, "all")}
          />
          {grid.alignments.map((alignment, column) => (
            <div
              key={`h${column}`}
              className={`table-grid-editor__column-header${
                column >= rect.left && column <= rect.right ? " is-in-selection" : ""
              }`}
              role="columnheader"
              onPointerDown={(event) => headerPointerDown(event, "column", column)}
            >
              <span>{columnLabel(column)}</span>
              {alignment !== "none" && (
                <span className="table-grid-editor__align-mark" aria-label={`aligned ${alignment}`}>
                  <AlignIcon alignment={alignment} />
                </span>
              )}
              <span
                className="table-grid-editor__column-resize"
                aria-hidden="true"
                onPointerDown={(event) => startColumnResize(event, column)}
                onPointerMove={moveColumnResize}
                onPointerUp={endColumnResize}
                onPointerCancel={endColumnResize}
                onDoubleClick={() =>
                  setColumnWidths((widths) =>
                    widths.map((value, index) => (index === column ? DEFAULT_COLUMN_WIDTH : value)),
                  )
                }
              />
            </div>
          ))}
          {grid.rows.map((cells, row) => (
            <GridRow
              key={row}
              row={row}
              cells={cells}
              values={values[row]!}
              alignments={grid.alignments}
              rect={rect}
              active={active}
              fillTarget={fillTarget}
              referenceTarget={formulaPoint === undefined ? undefined : rectOf(formulaPoint)}
              edit={edit?.row === row && edit.field === "cell" ? edit : undefined}
              cellInputRef={cellInputRef}
              onRowHeaderPointerDown={(event) => headerPointerDown(event, "row", row)}
              onCellPointerDown={cellPointerDown}
              onCellDoubleClick={(position) => beginEdit(position)}
              onFillPointerDown={startFill}
              editAria={suggestionAria(edit?.field === "cell")}
              onEditChange={(input) => {
                if (edit === undefined) return;
                setEdit({ ...edit, text: input.value });
                trackCaret(input, true);
              }}
              onEditSelect={(input) => trackCaret(input, false)}
              onEditKeyDown={(event) => editorKeyDown(event, "cell")}
              onEditBlur={(event) => {
                if (pointPointerRef.current !== undefined) return;
                if (event.relatedTarget === barInputRef.current) return;
                if (edit?.field === "cell") commitEdit();
              }}
            />
          ))}
        </div>
      </div>

      <div className="table-grid-editor__footer">
        <p id={statusId} className="table-grid-editor__status" role="status">
          {message ||
            summary ||
            "Formulas start with =. Copy the Table metadata indicator with the Markdown table to keep formulas and column widths."}
        </p>
        <button className="table-grid-editor__cancel" type="button" onClick={requestCancel}>
          Cancel
        </button>
        <button
          className="table-grid-editor__insert"
          type="button"
          title="Write the table into the note (Ctrl+Enter)"
          onClick={insert}
        >
          {mode === "insert" ? "Insert table" : "Update table"}
        </button>
      </div>
      <button
        className="table-grid-editor__resize"
        type="button"
        aria-label="Resize table editor"
        title="Drag to resize table editor"
        onPointerDown={(event) => {
          event.stopPropagation();
          startWindowDrag(event, "resize");
        }}
        onPointerMove={moveWindowDrag}
        onPointerUp={endWindowDrag}
        onPointerCancel={endWindowDrag}
      />
      {dropActive && (
        <div className="table-grid-editor__drop" aria-hidden="true">
          Drop a CSV or TSV file to import it
        </div>
      )}
      <CellSuggestionList
        id={suggestionListId}
        items={suggestionItems}
        signature={suggestionResult?.signature}
        activeIndex={activeSuggestionIndex}
        anchor={suggestionShown ? suggestionAnchor : undefined}
        bounds={shownLayout}
        onChoose={chooseSuggestion}
      />
      {referencePopover !== undefined && (
        <ReferencePopover
          key={referencePopover.key}
          kind={referencePopover.kind}
          open={referencePopover.open}
          anchor={referencePopover.anchor}
          bounds={shownLayout}
          initialText={referencePopover.text}
          onInsert={insertReference}
          onDismiss={dismissReferencePopover}
          onClosed={() =>
            setReferencePopover((current) =>
              current?.key === referencePopover.key && !current.open ? undefined : current,
            )
          }
        />
      )}
      <ConfirmationDialog
        open={confirmDiscard}
        title="Discard this table?"
        description={
          mode === "insert"
            ? "The table has not been inserted. Your changes in the table editor will be lost."
            : "The table in the note stays as it was. Your changes in the table editor will be lost."
        }
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        onConfirm={() => {
          // Let the confirmation finish closing and hand focus back before the editor goes.
          setConfirmDiscard(false);
          window.setTimeout(
            () => finish(undefined),
            prefersReducedMotion() ? 0 : MOTION_LAYOUT_MS + 40,
          );
        }}
        onCancel={() => {
          setConfirmDiscard(false);
          focusGrid();
        }}
        fallbackFocus={() => (finishedRef.current ? returnFocus?.() : gridRef.current)}
      />
    </div>
  );

  const target = portalTarget ?? (typeof document === "undefined" ? null : document.body);
  return target === null ? content : createPortal(content, target);
}

// ---------------------------------------------------------------------------------------------
// Rows and cells

interface GridRowProps {
  readonly row: number;
  readonly cells: readonly GridCell[];
  readonly values: readonly CellValue[];
  readonly alignments: readonly GridAlignment[];
  readonly rect: Rect;
  readonly active: CellPosition;
  readonly fillTarget: Rect | undefined;
  readonly referenceTarget: Rect | undefined;
  readonly edit: CellEdit | undefined;
  readonly cellInputRef: RefObject<HTMLInputElement | null>;
  readonly onRowHeaderPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onCellPointerDown: (
    event: ReactPointerEvent<HTMLElement>,
    position: CellPosition,
  ) => void;
  readonly onCellDoubleClick: (position: CellPosition) => void;
  readonly onFillPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly editAria: Record<string, string | undefined>;
  readonly onEditChange: (input: HTMLInputElement) => void;
  readonly onEditSelect: (input: HTMLInputElement) => void;
  readonly onEditKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  readonly onEditBlur: (event: ReactFocusEvent<HTMLInputElement>) => void;
}

function GridRow({
  row,
  cells,
  values,
  alignments,
  rect,
  active,
  fillTarget,
  referenceTarget,
  edit,
  cellInputRef,
  onRowHeaderPointerDown,
  onCellPointerDown,
  onCellDoubleClick,
  onFillPointerDown,
  editAria,
  onEditChange,
  onEditSelect,
  onEditKeyDown,
  onEditBlur,
}: GridRowProps) {
  const rowSelected = row >= rect.top && row <= rect.bottom;
  return (
    <div
      className={`table-grid-editor__row${row === 0 ? " is-header" : ""}`}
      role="row"
      aria-rowindex={row + 1}
    >
      <div
        className={`table-grid-editor__row-header${rowSelected ? " is-in-selection" : ""}`}
        role="rowheader"
        title={row === 0 ? "Header row" : undefined}
        onPointerDown={onRowHeaderPointerDown}
      >
        {row + 1}
      </div>
      {cells.map((cell, column) => {
        const value = values[column]!;
        const selected = inRect(rect, row, column);
        const isActive = active.row === row && active.column === column;
        const editing = edit?.column === column;
        const filling = fillTarget !== undefined && inRect(fillTarget, row, column);
        const alignment = alignments[column];
        const numeric = value.kind === "number";
        const classes = [
          "table-grid-editor__cell",
          selected ? "is-selected" : "",
          isActive ? "is-active" : "",
          filling ? "is-fill-preview" : "",
          referenceTarget !== undefined && inRect(referenceTarget, row, column)
            ? "is-reference-preview"
            : "",
          value.kind === "error" ? "is-error" : "",
          cell.format.bold ? "is-bold" : "",
          cell.format.italic ? "is-italic" : "",
          cell.format.strike ? "is-strike" : "",
          cell.format.code ? "is-code" : "",
          isFormula(cell.input) ? "is-formula" : "",
          `align-${alignment === "none" ? (numeric ? "right" : "left") : alignment}`,
          selected && row === rect.top ? "edge-top" : "",
          selected && row === rect.bottom ? "edge-bottom" : "",
          selected && column === rect.left ? "edge-left" : "",
          selected && column === rect.right ? "edge-right" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const shown = displayValue(value);
        return (
          <div
            key={column}
            className={classes}
            role="gridcell"
            aria-colindex={column + 1}
            aria-selected={selected}
            title={isFormula(cell.input) ? cell.input : undefined}
            data-row={row}
            data-column={column}
            onPointerDown={(event) => onCellPointerDown(event, { row, column })}
            onDoubleClick={() => onCellDoubleClick({ row, column })}
          >
            {editing ? (
              <input
                ref={cellInputRef}
                className="table-grid-editor__cell-input"
                type="text"
                aria-label={`Edit ${cellLabel(row, column)}`}
                spellCheck={false}
                autoComplete="off"
                {...editAria}
                value={edit.text}
                autoFocus
                onFocus={(event) => {
                  const length = event.currentTarget.value.length;
                  event.currentTarget.setSelectionRange(length, length);
                }}
                onChange={(event) => onEditChange(event.currentTarget)}
                onSelect={(event) => onEditSelect(event.currentTarget)}
                onKeyDown={onEditKeyDown}
                onBlur={onEditBlur}
              />
            ) : (
              <span className="table-grid-editor__value">{shown}</span>
            )}
            {row === rect.bottom && column === rect.right && !editing && (
              <span
                className="table-grid-editor__fill-handle"
                title="Drag to fill; hold Ctrl to switch between a series and copies"
                onPointerDown={onFillPointerDown}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Toolbar pieces

function ToolbarButton({
  label,
  shortcut,
  pressed,
  disabled = false,
  trigger = false,
  onClick,
  children,
}: {
  readonly label: string;
  readonly shortcut?: string;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  /** Opens a popover, which leaves this button to toggle it rather than dismissing itself. */
  readonly trigger?: boolean;
  readonly onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      className={`table-grid-editor__tool${pressed === true ? " is-active" : ""}`}
      type="button"
      aria-label={label}
      {...(pressed === undefined ? {} : { "aria-pressed": pressed })}
      title={shortcut === undefined ? label : `${label} (${shortcut})`}
      disabled={disabled}
      {...(trigger ? { "data-table-popover-trigger": "", "aria-haspopup": "dialog" as const } : {})}
      // Keep keyboard focus on the grid so shortcuts and typing continue there.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function AlignIcon({ alignment }: { readonly alignment: "left" | "center" | "right" }) {
  const lines =
    alignment === "left"
      ? "M4 6h16M4 10h10M4 14h16M4 18h10"
      : alignment === "center"
        ? "M4 6h16M7 10h10M4 14h16M7 18h10"
        : "M4 6h16M10 10h10M4 14h16M10 18h10";
  return (
    <ToolIcon>
      <path d={lines} />
    </ToolIcon>
  );
}

function StructureIcon({
  kind,
}: {
  readonly kind:
    | "row-above"
    | "row-below"
    | "row-delete"
    | "column-left"
    | "column-right"
    | "column-delete";
}) {
  switch (kind) {
    case "row-above":
      return (
        <ToolIcon>
          <rect x="3" y="12" width="18" height="8" rx="1.5" />
          <path d="M12 3v6M9 6h6" />
        </ToolIcon>
      );
    case "row-below":
      return (
        <ToolIcon>
          <rect x="3" y="4" width="18" height="8" rx="1.5" />
          <path d="M12 15v6M9 18h6" />
        </ToolIcon>
      );
    case "row-delete":
      return (
        <ToolIcon>
          <rect x="3" y="8" width="18" height="8" rx="1.5" />
          <path d="m9.5 10 5 4M14.5 10l-5 4" />
        </ToolIcon>
      );
    case "column-left":
      return (
        <ToolIcon>
          <rect x="12" y="3" width="8" height="18" rx="1.5" />
          <path d="M3 12h6M6 9v6" />
        </ToolIcon>
      );
    case "column-right":
      return (
        <ToolIcon>
          <rect x="4" y="3" width="8" height="18" rx="1.5" />
          <path d="M15 12h6M18 9v6" />
        </ToolIcon>
      );
    case "column-delete":
      return (
        <ToolIcon>
          <rect x="8" y="3" width="8" height="18" rx="1.5" />
          <path d="m10 9.5 4 5M14 9.5l-4 5" />
        </ToolIcon>
      );
  }
}
