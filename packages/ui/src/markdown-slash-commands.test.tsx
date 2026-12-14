import { CompletionContext } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarkdownPreview } from "./MarkdownPreview";
import {
  applySlashCommand,
  SLASH_COMMANDS,
  slashCommandCompletionSource,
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

/** Applies the named command at the caret and marks the resulting selection with `|` or `[]`. */
function insert(doc: string, label: string): string {
  const state = stateAt(doc);
  const pos = state.selection.main.head;
  const result = complete(doc);
  const command = SLASH_COMMANDS.find((candidate) => candidate.label === label);
  if (result === null || command === undefined) throw new Error(`No ${label} command`);
  const line = state.doc.lineAt(result.from);
  const prefix = state.sliceDoc(line.from, result.from);
  const next = state.update(applySlashCommand(state, command, result.from, pos, prefix)).state;
  const { from, to } = next.selection.main;
  const text = next.doc.toString();
  return from === to
    ? `${text.slice(0, from)}|${text.slice(from)}`
    : `${text.slice(0, from)}[${text.slice(from, to)}]${text.slice(to)}`;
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
