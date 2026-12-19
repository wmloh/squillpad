import { CompletionContext } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";

import { createSlashCommandCompletionSource } from "./markdown-slash-commands";
import {
  tableEditorChange,
  tableEditorRequestAtCaret,
  type TableEditorRequest,
} from "./markdown-table-editor";
import { createTableGrid } from "./markdown-table-grid";

const TABLE = ["| a | b |", "| --- | --- |", "| 1 | 2 |"];

function apply(
  doc: string,
  request: Omit<TableEditorRequest, "grid" | "origin">,
  lines?: string[],
) {
  const state = EditorState.create({ doc, extensions: [markdown()] });
  const change = tableEditorChange(
    state,
    { ...request, grid: createTableGrid(1, 2), origin: undefined },
    lines,
  );
  return change === undefined ? doc : state.update(change).state.doc.toString();
}

describe("table editor results", () => {
  it("replaces a slash query with the table, keeping quote continuations", () => {
    const doc = "Intro\n> /table\nAfter";
    const from = doc.indexOf("/");
    const request = {
      mode: "insert" as const,
      from,
      to: from + 6,
      original: "/table",
      prefix: "> ",
    };
    expect(apply(doc, request, TABLE)).toBe(
      "Intro\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |\nAfter",
    );
    // Cancelling removes the query the command was chosen from.
    expect(apply(doc, request)).toBe("Intro\n> \nAfter");
  });

  it("replaces an edited table in place, found again after edits above it", () => {
    const original = "| x |\n| - |\n| y |";
    const doc = `Added line\n\nTitle\n\n${original}\n\nEnd`;
    const request = {
      mode: "edit" as const,
      from: 7,
      to: 7 + original.length,
      original,
      prefix: "",
    };
    expect(apply(doc, request, TABLE)).toBe(`Added line\n\nTitle\n\n${TABLE.join("\n")}\n\nEnd`);
    expect(apply(doc, request)).toBe(doc);
  });

  it("adds a table from the shortcut as its own block", () => {
    const doc = "Some text\nMore";
    const request = { mode: "insert" as const, from: 4, to: 4, original: "", prefix: "" };
    expect(apply(doc, request, TABLE)).toBe(`Some text\n\n${TABLE.join("\n")}\n\nMore`);
  });
});

describe("table metadata", () => {
  it("opens a table with its saved formulas and widths, and replaces the comment with it", () => {
    const comment = '<!-- squillpad-table {"formulas":{"B2":["=A$2*2","4"]},"widths":[200,0]} -->';
    const doc = `Intro\n> ${comment}\n> | a | b |\n> | - | - |\n> | 2 | 4 |\nEnd`;
    const state = EditorState.create({ doc, selection: { anchor: doc.indexOf("| 2") } });
    const request = tableEditorRequestAtCaret({
      state,
      coordsAtPos: () => null,
    } as unknown as EditorView)!;
    expect(request.grid.rows[1]!.map((cell) => cell.input)).toEqual(["2", "=A$2*2"]);
    expect(request.columnWidths).toEqual([200, 0]);
    expect(request.from).toBe(doc.indexOf("> <!--"));
    const result = state.update(tableEditorChange(state, request, TABLE)!).state.doc.toString();
    expect(result).toBe(`Intro\n${TABLE.map((line) => `> ${line}`).join("\n")}\nEnd`);
  });
});

describe("table slash commands", () => {
  it("open the table editor at the requested size when one is offered", () => {
    const open = vi.fn();
    const source = createSlashCommandCompletionSource(
      () => undefined,
      () => open,
    );
    const state = EditorState.create({ doc: "/table4x3", extensions: [markdown()] });
    const result = source(new CompletionContext(state, state.doc.length, false))!;
    const option = result.options[0]!;
    const dispatch = vi.fn();
    (option.apply as (view: EditorView, completion: unknown, from: number, to: number) => void)(
      { state, dispatch } as unknown as EditorView,
      option,
      0,
      9,
    );
    expect(open).toHaveBeenCalledWith(expect.anything(), 0, 9, "", { rows: 4, columns: 3 });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
