import {
  acceptCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, Prec, type EditorState, type TransactionSpec } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";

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

const TABLE_HEADER = "Column 1";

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
  {
    label: "Table",
    detail: "| |",
    keywords: ["grid"],
    blankLineBefore: true,
    ownLine: true,
    build: (continuation) => ({
      text: `| ${TABLE_HEADER} | Column 2 |\n${continuation}| --- | --- |\n${continuation}|  |  |`,
      from: 2,
      to: 2 + TABLE_HEADER.length,
    }),
  },
  callout("NOTE", "Note", ["info"]),
  callout("TIP", "Tip", ["hint"]),
  callout("IMPORTANT", "Important", []),
  callout("WARNING", "Warning", []),
  callout("CAUTION", "Caution", ["danger"]),
];

/** Finds a `/query` trigger ending at `pos`, or undefined where a `/` is ordinary text. */
export function slashCommandTrigger(
  state: EditorState,
  pos: number,
): { readonly from: number; readonly query: string; readonly prefix: string } | undefined {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const slash = before.indexOf("/");
  if (slash < 0) return undefined;
  const prefix = before.slice(0, slash);
  const query = before.slice(slash + 1);
  if (!QUERY.test(query) || !LINE_PREFIX.test(prefix)) return undefined;
  const from = line.from + slash;
  if (insideExcludedSyntax(state, from) || insideMath(state, line.number)) return undefined;
  return { from, query, prefix };
}

function insideExcludedSyntax(state: EditorState, pos: number): boolean {
  const tree = ensureSyntaxTree(state, pos + 1, 50) ?? syntaxTree(state);
  for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, 1); node; ) {
    if (EXCLUDED_SYNTAX.has(node.name)) return true;
    node = node.parent;
  }
  return false;
}

/**
 * The Markdown parser has no math syntax, so track `$$` blocks outside code fences and unbalanced
 * inline `$` delimiters in the paragraph before the line.
 */
function insideMath(state: EditorState, lineNumber: number): boolean {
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
  return displayMath || hasOpenInlineMath(paragraph);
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

/** A slash command that runs outside the text: it removes its `/query` and then acts. */
export interface SlashAction {
  readonly label: string;
  readonly detail: string;
  readonly keywords: readonly string[];
  readonly run: () => void;
}

/**
 * Offers Markdown blocks after a `/` typed at the start of a line, after indentation or a list or
 * quote marker, followed by any current actions. Space, Escape or moving the caret closes the
 * menu and keeps the `/`.
 */
export function createSlashCommandCompletionSource(
  getActions: () => readonly SlashAction[],
): (context: CompletionContext) => CompletionResult | null {
  return (context) => {
    const trigger = slashCommandTrigger(context.state, context.pos);
    if (trigger === undefined) return null;
    const insertions = SLASH_COMMANDS.map((command) => ({
      command,
      apply: (view: EditorView, from: number, to: number) =>
        view.dispatch(applySlashCommand(view.state, command, from, to, trigger.prefix)),
    }));
    const actions = getActions().map((command) => ({
      command,
      apply: (view: EditorView, from: number, to: number) => {
        view.dispatch({ changes: { from, to, insert: "" }, userEvent: "input.complete" });
        command.run();
      },
    }));
    // Our ranking, so CodeMirror keeps this order instead of refiltering the `/query` text.
    const options: Completion[] = [...insertions, ...actions]
      .flatMap((entry) => {
        const rank = queryRank(entry.command, trigger.query);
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
export const slashCommandCompletionSource = createSlashCommandCompletionSource(() => []);

/** Lets Tab accept a highlighted completion before it indents list lines. */
export const completionTabKeymap = Prec.highest(keymap.of([{ key: "Tab", run: acceptCompletion }]));
