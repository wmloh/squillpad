import {
  acceptCompletion,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, Prec, type EditorState, type TransactionSpec } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import {
  expandMarkdownTemplate,
  type MarkdownTemplate,
  type TemplateValues,
} from "@squillpad/core-model";

/** Indentation, quote markers and list markers (with an optional task box) before a `/`. */
const LINE_PREFIX =
  /^(?:[ \t]*(?:>[ \t]?|(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?))*[ \t]*$/u;
const LIST_MARKER = /((?:[-*+]|\d{1,9}[.)])[ \t]+)(?:\[[ xX]\][ \t]+)?/gu;
const QUERY = /^[\p{L}\p{N}]*$/u;
/** Syntax where a `/` is text: code, link destinations and raw HTML. */
const EXCLUDED_SYNTAX = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "URL",
  "Autolink",
  "HTMLBlock",
  "CommentBlock",
]);

interface SlashInsertion {
  /** Text replacing the `/query` trigger. */
  readonly text: string;
  /** Selection within `text`; a caret when `to` is omitted. */
  readonly from: number;
  readonly to?: number;
}

interface SlashCommand {
  readonly label: string;
  readonly detail: string;
  readonly keywords: readonly string[];
  /** Starts after a blank line, so a paragraph above does not absorb it. */
  readonly blankLineBefore?: boolean;
  /** Moves text after the caret to a following line. */
  readonly ownLine?: boolean;
  /** Opens the next completion menu after inserting, such as tag targets. */
  readonly continues?: boolean;
  /** Opens the floating table editor at this size when one is available. */
  readonly tableEditor?: { readonly rows: number; readonly columns: number };
  readonly build: (continuation: string) => SlashInsertion;
}

const caretAfter = (text: string): SlashInsertion => ({ text, from: text.length });

function callout(type: string, label: string, keywords: readonly string[]): SlashCommand {
  return {
    label: `${label} callout`,
    detail: `> [!${type}]`,
    keywords: ["callout", "alert", "admonition", ...keywords],
    build: (continuation) => caretAfter(`> [!${type}]\n${continuation}> `),
  };
}

export const TABLE_MAX_COLUMNS = 20;
export const TABLE_MAX_ROWS = 100;
/** `table4x3`: four body rows and three columns. */
const TABLE_SIZE_QUERY = /^table(\d{1,3})x(\d{1,3})$/iu;
/** A table query still being typed, such as `table3` or `table3x`. */
const TABLE_PARTIAL_QUERY = /^table\d{0,3}x?$/iu;

/**
 * A table of this size: the floating table editor where the editor offers one, otherwise a
 * Markdown table with numbered headers, the first header selected.
 */
function tableCommand(columns: number, rows: number, label: string, detail: string): SlashCommand {
  return {
    label,
    detail,
    keywords: ["grid", "spreadsheet", "excel"],
    blankLineBefore: true,
    ownLine: true,
    tableEditor: { rows, columns },
    build: (continuation) => {
      const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
      const count = Array.from({ length: columns }, (_value, index) => index);
      const lines = [
        line(count.map((index) => `Column ${index + 1}`)),
        line(count.map(() => "---")),
        ...Array.from({ length: rows }, () => line(count.map(() => ""))),
      ];
      return { text: lines.join(`\n${continuation}`), from: 2, to: 2 + "Column 1".length };
    },
  };
}

/** The sized table a `/table4x3` query asks for, or undefined outside the table limits. */
export function tableSizeFromQuery(
  query: string,
): { readonly columns: number; readonly rows: number } | undefined {
  const match = TABLE_SIZE_QUERY.exec(query);
  if (match === null) return undefined;
  const rows = Number(match[1]);
  const columns = Number(match[2]);
  if (columns < 1 || rows < 1 || columns > TABLE_MAX_COLUMNS || rows > TABLE_MAX_ROWS) {
    return undefined;
  }
  return { columns, rows };
}

const DEFAULT_TABLE = tableCommand(2, 1, "Table", "/table4x3 sets rows × columns");

/** `{{tag:}}` with the caret on its target, continuing with page ID and tag ID suggestions. */
const TAG_REFERENCE_COMMAND: SlashCommand = {
  label: "Tag reference",
  detail: "{{tag:…}}",
  keywords: ["link", "anchor"],
  continues: true,
  build: () => ({ text: "{{tag:}}", from: "{{tag:".length }),
};
/** A query that may be heading for `/tag` in the middle of a line. */
const INLINE_TAG_QUERY = /^(?:t|ta|tag)$/iu;

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { label: "Heading 1", detail: "#", keywords: ["h1", "title"], build: () => caretAfter("# ") },
  { label: "Heading 2", detail: "##", keywords: ["h2"], build: () => caretAfter("## ") },
  { label: "Heading 3", detail: "###", keywords: ["h3"], build: () => caretAfter("### ") },
  {
    label: "Bulleted list",
    detail: "-",
    keywords: ["bullet", "unordered", "ul"],
    build: () => caretAfter("- "),
  },
  {
    label: "Numbered list",
    detail: "1.",
    keywords: ["ordered", "ol"],
    build: () => caretAfter("1. "),
  },
  {
    label: "Task list",
    detail: "- [ ]",
    keywords: ["todo", "checkbox", "checklist"],
    build: () => caretAfter("- [ ] "),
  },
  { label: "Quote", detail: ">", keywords: ["blockquote"], build: () => caretAfter("> ") },
  {
    label: "Divider",
    detail: "---",
    keywords: ["hr", "rule", "separator", "line"],
    blankLineBefore: true,
    build: (continuation) => caretAfter(`---\n${continuation}`),
  },
  {
    label: "Code block",
    detail: "```",
    keywords: ["fence", "pre"],
    ownLine: true,
    build: (continuation) => {
      const opening = `\`\`\`\n${continuation}`;
      return { text: `${opening}\n${continuation}\`\`\``, from: opening.length };
    },
  },
  DEFAULT_TABLE,
  callout("NOTE", "Note", ["info"]),
  callout("TIP", "Tip", ["hint"]),
  callout("IMPORTANT", "Important", []),
  callout("WARNING", "Warning", []),
  callout("CAUTION", "Caution", ["danger"]),
  TAG_REFERENCE_COMMAND,
];

/**
 * Finds a `/query` trigger ending at `pos`, or undefined where a `/` is ordinary text. After a
 * space in the middle of a line, only `/t`, `/ta` and `/tag` trigger, offering just the tag
 * reference (`inline`).
 */
export function slashCommandTrigger(
  state: EditorState,
  pos: number,
):
  | {
      readonly from: number;
      readonly query: string;
      readonly prefix: string;
      readonly inline: boolean;
    }
  | undefined {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const slash = before.lastIndexOf("/");
  if (slash < 0) return undefined;
  const prefix = before.slice(0, slash);
  const query = before.slice(slash + 1);
  if (!QUERY.test(query)) return undefined;
  const inline = !LINE_PREFIX.test(prefix);
  if (inline && !(/\s$/u.test(prefix) && INLINE_TAG_QUERY.test(query))) return undefined;
  const from = line.from + slash;
  if (insideExcludedSyntax(state, from) || insideMath(state, line.number, prefix)) return undefined;
  return { from, query, prefix, inline };
}

/** Reports whether a position lies in code, a link destination or raw HTML. */
export function insideExcludedSyntax(state: EditorState, pos: number): boolean {
  const tree = ensureSyntaxTree(state, pos + 1, 50) ?? syntaxTree(state);
  for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, 1); node; ) {
    if (EXCLUDED_SYNTAX.has(node.name)) return true;
    node = node.parent;
  }
  return false;
}

/**
 * The Markdown parser has no math syntax, so track `$$` blocks outside code fences and unbalanced
 * inline `$` delimiters in the paragraph before the line and the line's text before `pos`.
 */
function insideMath(state: EditorState, lineNumber: number, lineBefore: string): boolean {
  let fence: string | undefined;
  let displayMath = false;
  let paragraph = "";
  for (let number = 1; number < lineNumber; number += 1) {
    const text = state.doc.line(number).text;
    const content = text.replace(/^[\s>]*(?:(?:[-*+]|\d{1,9}[.)])\s+)?/u, "").trimEnd();
    const fenceMarker = /^(`{3,}|~{3,})/u.exec(content)?.[1];
    if (fence !== undefined) {
      if (
        fenceMarker !== undefined &&
        fenceMarker[0] === fence[0] &&
        fenceMarker.length >= fence.length
      ) {
        fence = undefined;
      }
      continue;
    }
    if (displayMath) {
      if (content.endsWith("$$")) displayMath = false;
      continue;
    }
    if (fenceMarker !== undefined) {
      fence = fenceMarker;
      paragraph = "";
    } else if (content.startsWith("$$") && (content.length < 4 || !content.endsWith("$$"))) {
      displayMath = true;
      paragraph = "";
    } else {
      paragraph = content.length === 0 ? "" : `${paragraph}${content}\n`;
    }
  }
  return displayMath || hasOpenInlineMath(paragraph + lineBefore);
}

function hasOpenInlineMath(text: string): boolean {
  let open = 0;
  for (const match of text.replace(/(`+)[^`]*?\1/gu, "").matchAll(/\\.|\$+/gu)) {
    if (match[0].startsWith("\\")) continue;
    if (open === 0) open = match[0].length;
    else if (open === match[0].length) open = 0;
  }
  return open !== 0;
}

/** Ranks label word matches before keyword matches; undefined when neither matches. */
function queryRank(
  command: Pick<SlashCommand, "label" | "keywords">,
  query: string,
): number | undefined {
  const needle = query.toLowerCase();
  if (
    command.label
      .toLowerCase()
      .split(" ")
      .some((word) => word.startsWith(needle))
  )
    return 0;
  return command.keywords.some((word) => word.startsWith(needle)) ? 1 : undefined;
}

/** Builds the change that replaces a `/query` trigger with a command's Markdown. */
export function applySlashCommand(
  state: EditorState,
  command: SlashCommand,
  from: number,
  to: number,
  prefix: string,
): TransactionSpec {
  const line = state.doc.lineAt(from);
  const continuation = prefix.replace(LIST_MARKER, (_match, marker: string) =>
    " ".repeat(marker.length),
  );
  const insertion = command.build(continuation);
  let text = insertion.text;
  let start = from;
  let lead = 0;
  // A divider or table directly under a paragraph would become a heading or paragraph text.
  if (
    command.blankLineBefore === true &&
    prefix.trim().length === 0 &&
    line.number > 1 &&
    state.doc.line(line.number - 1).text.trim().length > 0
  ) {
    start = line.from;
    text = `\n${prefix}${text}`;
    lead = 1 + prefix.length;
  }
  const rest = state.sliceDoc(to, state.doc.lineAt(to).to);
  if (command.ownLine === true && rest.trim().length > 0) text += `\n${continuation}`;
  return {
    changes: { from: start, to, insert: text },
    selection: EditorSelection.single(
      start + lead + insertion.from,
      start + lead + (insertion.to ?? insertion.from),
    ),
    scrollIntoView: true,
    userEvent: "input.complete",
  };
}

/** Opens the floating table editor for a slash command's `/query` range. */
export type SlashTableEditorOpener = (
  view: EditorView,
  from: number,
  to: number,
  prefix: string,
  size: { readonly rows: number; readonly columns: number },
) => void;

/** Project Markdown templates the slash menu offers after its built-in entries. */
export interface SlashTemplateSource {
  readonly templates: readonly Pick<MarkdownTemplate, "id" | "name" | "body">[];
  /** Values for `{{date}}` and `{{title}}`, read when a template is inserted. */
  readonly values: () => TemplateValues;
}

/** Builds the change that replaces a `/query` trigger with a template's text, inline. */
export function applySlashTemplate(
  template: Pick<MarkdownTemplate, "body">,
  values: TemplateValues,
  from: number,
  to: number,
): TransactionSpec {
  const { text, caret } = expandMarkdownTemplate(template.body, values);
  return {
    changes: { from, to, insert: text },
    selection: EditorSelection.cursor(from + caret),
    scrollIntoView: true,
    userEvent: "input.complete",
  };
}

/** Built-in entries for a query: a `/table4x3` query offers only that sized table. */
function builtinCommands(query: string): readonly SlashCommand[] {
  const size = tableSizeFromQuery(query);
  if (size !== undefined) {
    return [
      tableCommand(
        size.columns,
        size.rows,
        `Table ${size.rows}×${size.columns}`,
        `${size.rows} ${size.rows === 1 ? "row" : "rows"}, ${size.columns} ${
          size.columns === 1 ? "column" : "columns"
        }`,
      ),
    ];
  }
  return SLASH_COMMANDS;
}

/**
 * Offers Markdown blocks after a `/` typed at the start of a line, after indentation or a list or
 * quote marker, followed by the project's Markdown templates. Everything is inserted inline,
 * except tables, which open the floating table editor when `getTableEditor` provides one.
 * Space, Escape or moving the caret closes the menu and keeps the `/`.
 */
export function createSlashCommandCompletionSource(
  getTemplates: () => SlashTemplateSource | undefined,
  getTableEditor: () => SlashTableEditorOpener | undefined = () => undefined,
): (context: CompletionContext) => CompletionResult | null {
  return (context) => {
    const trigger = slashCommandTrigger(context.state, context.pos);
    if (trigger === undefined) return null;
    const partialTable =
      tableSizeFromQuery(trigger.query) === undefined && TABLE_PARTIAL_QUERY.test(trigger.query);
    const commands = trigger.inline ? [TAG_REFERENCE_COMMAND] : builtinCommands(trigger.query);
    const insertions = commands.map((command) => ({
      command,
      // The sized table and a table query still being typed always match their table entry.
      forced: command === DEFAULT_TABLE ? partialTable : command.label.startsWith("Table "),
      apply: (view: EditorView, from: number, to: number) => {
        const openTableEditor = getTableEditor();
        if (command.tableEditor !== undefined && openTableEditor !== undefined) {
          openTableEditor(view, from, to, trigger.prefix, command.tableEditor);
          return;
        }
        view.dispatch(applySlashCommand(view.state, command, from, to, trigger.prefix));
        if (command.continues === true) startCompletion(view);
      },
    }));
    const source = trigger.inline ? undefined : getTemplates();
    const templates = (source?.templates ?? []).map((template) => ({
      command: { label: template.name, detail: "Template", keywords: [] as readonly string[] },
      forced: false,
      apply: (view: EditorView, from: number, to: number) =>
        view.dispatch(applySlashTemplate(template, source!.values(), from, to)),
    }));
    // Our ranking, so CodeMirror keeps this order instead of refiltering the `/query` text.
    // Built-ins come before templates of the same rank.
    const options: Completion[] = [...insertions, ...templates]
      .flatMap((entry) => {
        const rank = entry.forced ? 0 : queryRank(entry.command, trigger.query);
        return rank === undefined ? [] : [{ ...entry, rank }];
      })
      .sort((a, b) => a.rank - b.rank)
      .map(({ command, apply }) => ({
        label: command.label,
        detail: command.detail,
        type: "slash-command",
        apply: (view, _completion, from, to) => apply(view, from, to),
      }));
    if (options.length === 0) return null;
    return { from: trigger.from, options, filter: false };
  };
}

/** The slash menu with Markdown insertions only. */
export const slashCommandCompletionSource = createSlashCommandCompletionSource(() => undefined);

/** Lets Tab accept a highlighted completion before it indents list lines. */
export const completionTabKeymap = Prec.highest(keymap.of([{ key: "Tab", run: acceptCompletion }]));
