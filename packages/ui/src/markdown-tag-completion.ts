import {
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import type { TagLookup } from "@squillpad/core-model";

import { insideExcludedSyntax } from "./markdown-slash-commands";
import { completeTagToken, tagTargetCompletions, tagTokenQuery } from "./tag-registry";

/** What tag target suggestions need: the registry, and the page bare tag IDs resolve on. */
export interface TagCompletionSource {
  readonly lookup: TagLookup | undefined;
  readonly contextPageId: string | undefined;
  /** Called when a token is being typed, so the registry loads if it has not yet. */
  readonly request?: () => void;
}

const MAX_TAG_COMPLETIONS = 50;

/**
 * Suggests targets inside a `{{tag:...` token: the current page's tags and page IDs, then the
 * chosen page's tags. Choosing a page continues with its tags; choosing a tag closes the token
 * and moves the caret after it.
 */
export function tagCompletionSource(getSource: () => TagCompletionSource | undefined) {
  return (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos);
    const query = tagTokenQuery(line.text.slice(0, context.pos - line.from));
    if (query === undefined) return null;
    const from = line.from + query.from;
    if (insideExcludedSyntax(context.state, from)) return null;
    const source = getSource();
    source?.request?.();
    if (source?.lookup === undefined) return null;
    const options = tagTargetCompletions(
      source.lookup,
      query.text,
      source.contextPageId === undefined ? {} : { contextPageId: source.contextPageId },
    )
      .slice(0, MAX_TAG_COMPLETIONS)
      .map(
        (suggestion, order): Completion => ({
          label: suggestion.target,
          ...(suggestion.detail === undefined ? {} : { detail: suggestion.detail }),
          type: `tag-${suggestion.kind}`,
          boost: -order,
          apply: (view, _completion, start, caret) => {
            const change = completeTagToken(
              view.state.sliceDoc(0, view.state.doc.length),
              start,
              caret,
              suggestion,
            );
            view.dispatch({
              changes: { from: change.from, to: change.to, insert: change.insert },
              selection: { anchor: change.caret },
              userEvent: "input.complete",
            });
            if (suggestion.kind === "page") startCompletion(view);
          },
        }),
      );
    if (options.length === 0) return null;
    // Ranking is ours, so CodeMirror keeps this order instead of refiltering the target text.
    return { from, options, filter: false };
  };
}
