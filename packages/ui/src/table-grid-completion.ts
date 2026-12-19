/**
 * Suggestions while typing in a table editor cell: formula functions after `=`, tag reference
 * targets inside `{{tag:...`, and pages after `[[`.
 */

import type { PageLinkIndex, TagLookup } from "@squillpad/core-model";

import { pageLinkSuggestions } from "./page-links";
import { FORMULA_FUNCTIONS, isFormula, type FormulaFunction } from "./table-grid-formula";
import { completeTagToken, tagTargetCompletions, tagTokenQuery } from "./tag-registry";

export interface CellSuggestion {
  readonly key: string;
  readonly label: string;
  readonly detail?: string;
  readonly kind: "function" | "page" | "tag" | "page-link";
  /** The text range replaced, what replaces it, and where the caret goes afterwards. */
  readonly from: number;
  readonly to: number;
  readonly insert: string;
  readonly caret: number;
  /** Choosing it leads on to more suggestions, as a page leads to its tags. */
  readonly continues: boolean;
}

export interface CellSuggestionSources {
  readonly tagLookup?: TagLookup | undefined;
  readonly contextPageId?: string | undefined;
  readonly pageLinks?: PageLinkIndex | undefined;
}

export interface CellSuggestionResult {
  readonly items: readonly CellSuggestion[];
  /** The function whose arguments the caret is in, for a signature hint. */
  readonly signature?: FormulaFunction;
  /** A tag token is being typed, so the tag registry is needed. */
  readonly wantsTags: boolean;
}

const MAX_SUGGESTIONS = 8;
const NAME_BEFORE = /(^|[^A-Za-z0-9_.$"])([A-Za-z][A-Za-z0-9_.]*)$/u;
const NAME_AFTER = /^[A-Za-z0-9_.]*/u;
const PAGE_LINK_BEFORE = /\[\[([^[\]\n]*)$/u;

function functionNamed(name: string): FormulaFunction | undefined {
  return FORMULA_FUNCTIONS.find((entry) => entry.name === name.toUpperCase());
}

/** The innermost function call whose parentheses hold the caret. */
function enclosingFunction(formula: string, caret: number): FormulaFunction | undefined {
  const stack: string[] = [];
  let quoted = false;
  for (let index = 1; index < caret; index += 1) {
    const character = formula[index];
    if (character === '"') quoted = !quoted;
    if (quoted) continue;
    if (character === "(")
      stack.push(/[A-Za-z][A-Za-z0-9_.]*$/u.exec(formula.slice(1, index))?.[0] ?? "");
    else if (character === ")") stack.pop();
  }
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    if (stack[index]!.length > 0) return functionNamed(stack[index]!);
  }
  return undefined;
}

function formulaSuggestions(text: string, caret: number): CellSuggestionResult {
  const before = text.slice(0, caret);
  const quotes = (before.slice(1).match(/"/gu) ?? []).length;
  if (quotes % 2 === 1) return { items: [], wantsTags: false };
  const match = NAME_BEFORE.exec(before);
  const items: CellSuggestion[] = [];
  if (match !== null || before === "=") {
    const typed = match?.[2] ?? "";
    const from = caret - typed.length;
    const rest = NAME_AFTER.exec(text.slice(caret))?.[0] ?? "";
    const to = caret + rest.length;
    const opened = text[to] === "(";
    const whole = (typed + rest).toUpperCase();
    for (const entry of FORMULA_FUNCTIONS) {
      if (!entry.name.startsWith(typed.toUpperCase())) continue;
      // Nothing to add to a call that is already written out.
      if (opened && entry.name === whole) continue;
      items.push({
        key: `function:${entry.name}`,
        label: entry.name,
        detail: entry.description,
        kind: "function",
        from,
        to,
        insert: opened ? entry.name : `${entry.name}(`,
        caret: from + entry.name.length + 1,
        continues: false,
      });
    }
  }
  const signature = enclosingFunction(text, caret);
  return signature === undefined
    ? { items, wantsTags: false }
    : { items, signature, wantsTags: false };
}

/** Suggestions for a cell's text with the caret at `caret`. */
export function cellSuggestions(
  text: string,
  caret: number,
  sources: CellSuggestionSources,
): CellSuggestionResult {
  if (isFormula(text) || text === "=") return formulaSuggestions(text, caret);
  const before = text.slice(0, caret);
  const tag = tagTokenQuery(before);
  if (tag !== undefined) {
    const lookup = sources.tagLookup;
    if (lookup === undefined) return { items: [], wantsTags: true };
    const items = tagTargetCompletions(
      lookup,
      tag.text,
      sources.contextPageId === undefined ? {} : { contextPageId: sources.contextPageId },
    )
      .slice(0, MAX_SUGGESTIONS)
      .map((suggestion): CellSuggestion => {
        const change = completeTagToken(text, tag.from, caret, suggestion);
        return {
          key: `${suggestion.kind}:${suggestion.target}`,
          label: suggestion.target,
          ...(suggestion.detail === undefined ? {} : { detail: suggestion.detail }),
          kind: suggestion.kind,
          from: change.from,
          to: change.to,
          insert: change.insert,
          caret: change.caret,
          continues: suggestion.kind === "page",
        };
      });
    return { items, wantsTags: true };
  }
  const link = PAGE_LINK_BEFORE.exec(before);
  if (link !== null && sources.pageLinks !== undefined && before[link.index - 1] !== "\\") {
    const closing = text.startsWith("]]", caret);
    const items = pageLinkSuggestions(sources.pageLinks, link[1]!)
      .slice(0, MAX_SUGGESTIONS)
      .map((suggestion): CellSuggestion => {
        const insert = `[[${suggestion.target}]]`;
        return {
          key: `page-link:${suggestion.target}`,
          label: suggestion.title,
          detail: suggestion.detail,
          kind: "page-link",
          from: link.index,
          to: closing ? caret + 2 : caret,
          insert,
          caret: link.index + insert.length,
          continues: false,
        };
      });
    return { items, wantsTags: false };
  }
  return { items: [], wantsTags: false };
}

/** Applies a suggestion to the text it was made for. */
export function applyCellSuggestion(
  text: string,
  suggestion: CellSuggestion,
): { readonly text: string; readonly caret: number } {
  return {
    text: text.slice(0, suggestion.from) + suggestion.insert + text.slice(suggestion.to),
    caret: suggestion.caret,
  };
}

/** A `[text](url)` link for a cell, or a `<url>` autolink when there is no text. */
export function markdownLink(text: string, url: string): string {
  const target = url.trim();
  const label = text.replace(/\r\n?|\n/gu, " ").trim();
  const hasScheme = /^[a-z][a-z0-9+.-]*:/iu.test(target);
  if (label.length === 0 && hasScheme && !/[\s<>]/u.test(target)) return `<${target}>`;
  const destination = /[\s()<>]/u.test(target)
    ? `<${target.replace(/</gu, "%3C").replace(/>/gu, "%3E")}>`
    : target;
  const shown = (label.length === 0 ? target : label).replace(/([[\]\\])/gu, "\\$1");
  return `[${shown}](${destination})`;
}

/** Inserts `token` into `text` between `start` and `end`, spacing it from neighbouring words. */
export function insertToken(
  text: string,
  start: number,
  end: number,
  token: string,
): { readonly text: string; readonly caret: number } {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before.length > 0 && !/\s$/u.test(before) ? " " : "";
  const trail = after.length > 0 && !/^\s/u.test(after) ? " " : "";
  const next = `${before}${lead}${token}${trail}${after}`;
  return { text: next, caret: before.length + lead.length + token.length };
}
