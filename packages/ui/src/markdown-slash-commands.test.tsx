import { CompletionContext, type Completion } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarkdownPreview } from "./MarkdownPreview";
import {
  applySlashCommand,
  createSlashCommandCompletionSource,
  SLASH_COMMANDS,
  slashCommandCompletionSource,
  type SlashTemplateSource,
} from "./markdown-slash-commands";

/** Builds a state with the caret at `|`, or at the end. */
function stateAt(doc: string) {
  const caret = doc.indexOf("|");
  const text = caret < 0 ? doc : doc.slice(0, caret) + doc.slice(caret + 1);
  return EditorState.create({
    doc: text,
    selection: { anchor: caret < 0 ? text.length : caret },
    extensions: [markdown()],
  });
}

function complete(doc: string) {
  const state = stateAt(doc);
  return slashCommandCompletionSource(
    new CompletionContext(state, state.selection.main.head, false),
  );
}

const TEMPLATES: SlashTemplateSource = {
  templates: [
    { id: "a", name: "Standup", body: "## Standup {{date}}\n\n- {{cursor}}\n\n{{title}}" },
    { id: "b", name: "Table", body: "| a |" },
  ],
  values: () => ({ date: "2026-12-15", title: "Plans" }),
};
const withTemplates = createSlashCommandCompletionSource(() => TEMPLATES);

function selectionMarked(state: EditorState): string {
  const { from, to } = state.selection.main;
  const text = state.doc.toString();
  return from === to
    ? `${text.slice(0, from)}|${text.slice(from)}`
    : `${text.slice(0, from)}[${text.slice(from, to)}]${text.slice(to)}`;
}

/** Runs a menu option the way CodeMirror does, through a minimal view. */
function choose(doc: string, pick: (options: readonly Completion[]) => Completion | undefined) {
  let state = stateAt(doc);
  const result = withTemplates(new CompletionContext(state, state.selection.main.head, false));
  const option = result === null ? undefined : pick(result.options);
  if (result === null || option === undefined || typeof option.apply !== "function") {
    throw new Error(`No option for ${doc}`);
  }
  const view = {
    get state() {
      return state;
    },
    dispatch: (spec: TransactionSpec) => {
      state = state.update(spec).state;
    },
  } as unknown as EditorView;
  option.apply(view, option, result.from, state.selection.main.head);
  return selectionMarked(state);
}

/** Applies the named command at the caret and marks the resulting selection with `|` or `[]`. */
function insert(doc: string, label: string): string {
  const state = stateAt(doc);
  const pos = state.selection.main.head;
  const result = complete(doc);
  const command = SLASH_COMMANDS.find((candidate) => candidate.label === label);
  if (result === null || command === undefined) throw new Error(`No ${label} command`);
  const line = state.doc.lineAt(result.from);
  const prefix = state.sliceDoc(line.from, result.from);
  return selectionMarked(
    state.update(applySlashCommand(state, command, result.from, pos, prefix)).state,
  );
}

describe("slash command completion", () => {
  it("opens at line starts and after list or quote markers", () => {
    for (const doc of ["/", "  /", "Text\n/he", "- /", "12. /", "- [ ] /", "> /", "> - /", ">/"]) {
      expect(complete(doc), doc).not.toBeNull();
    }
    expect(complete("Text\n/h")?.from).toBe(5);
  });

  it("stays closed for ordinary slashes, code, math and link destinations", () => {
    for (const doc of [
      "a/",
      "and/or",
      "/ ",
      "//",
      "/tmp",
      "-/",
      "```\n/",
      "~~~js\nx\n/",
      "Para\n\n    /",
      "`code\n/`",
      "$$\n/",
      "Cost $x +\n/",
      "[link](\n/path)",
      "<div>\n/",
    ]) {
      expect(complete(doc), doc).toBeNull();
    }
    // Closed constructs end their exclusion.
    for (const doc of ["```\nx\n```\n/", "$$\nx\n$$\n/", "$a$ and `$`\n/", "$$x$$\n/"]) {
      expect(complete(doc), doc).not.toBeNull();
    }
  });

  it("filters by label words and keywords in menu order", () => {
    const labels = (doc: string) => complete(doc)?.options.map((option) => option.label);
    expect(labels("/")).toHaveLength(SLASH_COMMANDS.length);
    expect(labels("/h")).toEqual(["Heading 1", "Heading 2", "Heading 3", "Divider", "Tip callout"]);
    expect(labels("/c")).toEqual([
      "Code block",
      "Note callout",
      "Tip callout",
      "Important callout",
      "Warning callout",
      "Caution callout",
      "Task list",
    ]);
    expect(labels("/H2")).toEqual(["Heading 2"]);
    expect(labels("/todo")).toEqual(["Task list"]);
    expect(labels("/call")).toHaveLength(5);
  });

  it("replaces the trigger and places the caret in the inserted Markdown", () => {
    expect(insert("Intro\n/hea", "Heading 2")).toBe("Intro\n## |");
    expect(insert("- /", "Task list")).toBe("- - [ ] |");
    expect(insert("/", "Numbered list")).toBe("1. |");
    expect(insert("/|Existing", "Quote")).toBe("> |Existing");
    expect(insert("Intro\n/", "Divider")).toBe("Intro\n\n---\n|");
    expect(insert("/", "Divider")).toBe("---\n|");
    expect(insert("/co|rest", "Code block")).toBe("```\n|\n```\nrest");
    expect(insert("- /", "Code block")).toBe("- ```\n  |\n  ```");
    expect(insert("Intro\n/tab", "Table")).toBe(
      "Intro\n\n| [Column 1] | Column 2 |\n| --- | --- |\n|  |  |",
    );
    expect(insert("> /", "Warning callout")).toBe("> > [!WARNING]\n> > |");
    expect(insert("1. /", "Note callout")).toBe("1. > [!NOTE]\n   > |");
  });

  it("sizes tables from the query, within limits", () => {
    const labels = (doc: string) => complete(doc)?.options.map((option) => option.label);
    expect(labels("/table3")).toEqual(["Table"]);
    expect(labels("/table3x")).toEqual(["Table"]);
    expect(labels("/Table2x3")).toEqual(["Table 2×3"]);
    expect(labels("/table1x21")).toBeUndefined();
    expect(labels("/table101x1")).toBeUndefined();
    expect(labels("/table1x0")).toBeUndefined();
    expect(choose("Intro\n/table2x3", (options) => options[0])).toBe(
      "Intro\n\n| [Column 1] | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |",
    );
  });

  it("offers project templates after built-ins and inserts them inline", () => {
    const labels = withTemplates(new CompletionContext(stateAt("/ta"), 3, false))?.options.map(
      (option) => [option.label, option.detail],
    );
    expect(labels).toEqual([
      ["Task list", "- [ ]"],
      ["Table", "/table4x3 sets rows × columns"],
      ["Tag reference", "{{tag:…}}"],
      ["Table", "Template"],
    ]);
    expect(choose("Notes\n- /st|", (options) => options[0])).toBe(
      "Notes\n- ## Standup 2026-12-15\n\n- |\n\nPlans",
    );
    // Without a cursor marker the caret goes after the text.
    expect(choose("/ta", (options) => options[3])).toBe("| a ||");
  });

  it("inserts a tag token at line starts or after a space mid-line", () => {
    const labels = (doc: string) => complete(doc)?.options.map((option) => option.label);
    expect(insert("/tag", "Tag reference")).toBe("{{tag:|}}");
    expect(labels("See /t")).toEqual(["Tag reference"]);
    expect(labels("See /TAG")).toEqual(["Tag reference"]);
    expect(choose("See /tag| now", (options) => options[0])).toBe("See {{tag:|}} now");
    for (const doc of ["See /", "See /h", "See/tag", "a /tags", "`x /tag|`", "$x /tag"]) {
      expect(complete(doc), doc).toBeNull();
    }
  });
});

describe("callout previews", () => {
  const render = (source: string) => renderToStaticMarkup(<MarkdownPreview source={source} />);

  it("renders each GitHub alert with a title and icon", () => {
    for (const kind of ["NOTE", "Tip", "important", "WARNING", "CAUTION"]) {
      const lower = kind.toLowerCase();
      const html = render(`> [!${kind}]\n> Body *text*`);
      expect(html).toMatch(
        new RegExp(`<blockquote class="markdown-callout" data-markdown-callout="${lower}"`, "u"),
      );
      expect(html).toMatch(
        /<p class="markdown-callout__title"><svg class="markdown-callout__icon"[^>]*aria-hidden="true"[^>]*>(?:<path d="[^"]+"><\/path>)+<\/svg>[A-Z][a-z]+<\/p>/u,
      );
      expect(html).toContain(`>${lower[0]!.toUpperCase()}${lower.slice(1)}</p>`);
      expect(html).toMatch(/<p[^>]*>Body <em[^>]*>text<\/em><\/p>/u);
      expect(html).not.toContain("[!");
    }
    expect(render("> [!NOTE]")).toMatch(/markdown-callout__title.*<\/p>\s*<\/blockquote>/su);
  });

  it("leaves other blockquotes and markers alone", () => {
    for (const source of ["> [!NOTE] inline", "> [!OTHER]\n> x", "> Quote\n> [!NOTE]", "[!NOTE]"]) {
      const html = render(source);
      expect(html, source).not.toContain("markdown-callout");
      expect(html, source).toContain("[!");
    }
    expect(render("```\n> [!NOTE]\n```")).not.toContain("markdown-callout");
  });
});
