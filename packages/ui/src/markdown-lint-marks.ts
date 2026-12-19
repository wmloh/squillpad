import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, hoverTooltip, keymap } from "@codemirror/view";

import type { MarkdownLintIssue } from "./markdown-lint";

/** Replaces the marked issues; an empty list clears them. */
export const setMarkdownIssues = StateEffect.define<readonly MarkdownLintIssue[]>();

const issueMark = Decoration.mark({ class: "cm-markdown-issue" });

/** Issues from the last check, mapped through edits; an edited issue is dropped. */
export const markdownIssueField = StateField.define<readonly MarkdownLintIssue[]>({
  create: () => [],
  update(issues, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setMarkdownIssues)) return effect.value;
    }
    if (!transaction.docChanged || issues.length === 0) return issues;
    const ranges: [number, number][] = [];
    transaction.changes.iterChangedRanges((fromA, toA) => ranges.push([fromA, toA]));
    return issues.flatMap((issue) =>
      ranges.some(([fromA, toA]) => fromA < issue.to && toA > issue.from)
        ? []
        : [
            {
              ...issue,
              from: transaction.changes.mapPos(issue.from, 1),
              to: transaction.changes.mapPos(issue.to, -1),
            },
          ],
    );
  },
  provide: (field) =>
    EditorView.decorations.from(field, (issues) =>
      Decoration.set(
        issues.map((issue) => issueMark.range(issue.from, issue.to)),
        true,
      ),
    ),
});

/**
 * Picks the issue after or before the selection, wrapping at the ends. A selection that is
 * exactly one issue steps from that issue, so issues sharing a start are all reachable.
 */
export function adjacentMarkdownIssue(
  issues: readonly MarkdownLintIssue[],
  selection: { readonly from: number; readonly to: number },
  direction: 1 | -1,
): MarkdownLintIssue | undefined {
  if (issues.length === 0) return undefined;
  const sorted = [...issues].sort((a, b) => a.from - b.from || a.to - b.to);
  const current = sorted.findIndex(
    (issue) => issue.from === selection.from && issue.to === selection.to,
  );
  if (current !== -1) {
    return sorted[(current + direction + sorted.length) % sorted.length];
  }
  if (direction === 1) {
    return sorted.find((issue) => issue.from > selection.from) ?? sorted[0];
  }
  return [...sorted].reverse().find((issue) => issue.from < selection.from) ?? sorted.at(-1);
}

/** Selects and scrolls to the next or previous marked issue. */
export function moveToMarkdownIssue(view: EditorView, direction: 1 | -1): boolean {
  const issues = view.state.field(markdownIssueField, false) ?? [];
  const target = adjacentMarkdownIssue(issues, view.state.selection.main, direction);
  if (target === undefined) return false;
  view.dispatch({
    selection: { anchor: target.from, head: target.to },
    effects: EditorView.scrollIntoView(target.from, { y: "center" }),
    userEvent: "select",
  });
  return true;
}

const issueHover = hoverTooltip((view, pos) => {
  const issues = view.state
    .field(markdownIssueField)
    .filter((issue) => pos >= issue.from && pos <= issue.to);
  if (issues.length === 0) return null;
  return {
    pos: Math.min(...issues.map((issue) => issue.from)),
    end: Math.max(...issues.map((issue) => issue.to)),
    above: true,
    create: () => {
      const dom = document.createElement("div");
      dom.className = "cm-markdown-issue-tooltip";
      for (const issue of issues) {
        const message = document.createElement("div");
        message.className = "cm-markdown-issue-message";
        message.textContent = issue.message;
        dom.append(message);
      }
      return { dom };
    },
  };
});

/** Issue marks, hover messages and Alt+F8 / Shift+Alt+F8 navigation for the Markdown editor. */
export const markdownIssueExtension = [
  markdownIssueField,
  issueHover,
  keymap.of([
    { key: "Alt-F8", run: (view) => moveToMarkdownIssue(view, 1) },
    { key: "Shift-Alt-F8", run: (view) => moveToMarkdownIssue(view, -1) },
  ]),
];
