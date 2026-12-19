import {
  formatTagTarget,
  type TagLookup,
  type TagResolution,
  type TagTarget,
} from "@squillpad/core-model";
import { createContext, useContext, useEffect } from "react";

/** The project tag registry, provided by the application around canvases and editors. */
export interface TagRegistryServices {
  /** The latest registry; undefined until it first loads. */
  readonly lookup: TagLookup | undefined;
  /**
   * Keeps the registry loaded and current while a consumer needs it, so the host builds its
   * index only once something uses tags. Returns the release.
   */
  readonly retain: () => () => void;
}

export const TagRegistryContext = createContext<TagRegistryServices | undefined>(undefined);

/** Reads the tag registry, loading it while the calling component is mounted. */
export function useTagRegistry(): TagLookup | undefined {
  const services = useContext(TagRegistryContext);
  const retain = services?.retain;
  useEffect(() => retain?.(), [retain]);
  return services?.lookup;
}

/** Resolves a reference target against the registry; undefined until it loads. */
export function useTagResolution(
  target: TagTarget | string,
  contextPageId: string | undefined,
): TagResolution | undefined {
  return useTagRegistry()?.resolve(target, contextPageId);
}

/** One autocomplete suggestion for a tag reference target. */
export interface TagTargetCompletion {
  /** The target text to insert, such as `page-id/` or `page-id/tag-id`. */
  readonly target: string;
  /** Shown beside the target: a tag header or the kind of entry. */
  readonly detail?: string;
  /** Selecting a page completion continues with that page's tags. */
  readonly kind: "page" | "tag";
}

/**
 * Suggests targets for partially typed reference text. Before a `/`, it offers page IDs (as
 * `page-id/`) and, unless `requirePageKey` is set, the context page's tags as bare targets.
 * After `page-id/`, it offers that page's tags. To-Do references set `requirePageKey`.
 */
export function tagTargetCompletions(
  lookup: TagLookup,
  text: string,
  options: { readonly contextPageId?: string; readonly requirePageKey?: boolean } = {},
): readonly TagTargetCompletion[] {
  const slash = text.indexOf("/");
  if (slash !== -1) {
    const pageKey = text.slice(0, slash);
    const pageId = lookup.pageIdForKey(pageKey);
    if (pageId === undefined) return [];
    return lookup.tagCompletions(pageId, text.slice(slash + 1)).map((tag) => ({
      target: formatTagTarget({ pageKey, tagId: tag.tagId }),
      ...(tag.header === undefined ? {} : { detail: tag.header }),
      kind: "tag",
    }));
  }
  const local =
    options.requirePageKey === true || options.contextPageId === undefined
      ? []
      : lookup.tagCompletions(options.contextPageId, text).map(
          (tag): TagTargetCompletion => ({
            target: tag.tagId,
            ...(tag.header === undefined ? {} : { detail: tag.header }),
            kind: "tag",
          }),
        );
  const pages = lookup.pageKeyCompletions(text).map(
    ({ pageKey }): TagTargetCompletion => ({
      target: `${pageKey}/`,
      detail: "Page",
      kind: "page",
    }),
  );
  return [...local, ...pages];
}

const TAG_TOKEN_QUERY = /\{\{tag:([a-z0-9/-]*)$/u;

/**
 * Finds an unfinished `{{tag:...` token ending at the caret, given the text before it. `from`
 * is where the target text starts, right after `{{tag:`.
 */
export function tagTokenQuery(
  before: string,
): { readonly from: number; readonly text: string } | undefined {
  const match = TAG_TOKEN_QUERY.exec(before);
  if (match === null || before[match.index - 1] === "\\") return undefined;
  const text = match[1] ?? "";
  return { from: before.length - text.length, text };
}

/**
 * Completes the token whose target starts at `from`, replacing the target text through any rest
 * of it after the caret and its closing braces. A page completion leaves the caret before `}}`
 * to continue with a tag ID; a tag completion puts it after the token.
 */
export function completeTagToken(
  source: string,
  from: number,
  caret: number,
  completion: Pick<TagTargetCompletion, "target" | "kind">,
): { readonly from: number; readonly to: number; readonly insert: string; readonly caret: number } {
  const rest = /^[a-z0-9/-]*(?:\}\})?/u.exec(source.slice(caret))?.[0] ?? "";
  const insert = `${completion.target}}}`;
  return {
    from,
    to: caret + rest.length,
    insert,
    caret: from + completion.target.length + (completion.kind === "tag" ? 2 : 0),
  };
}
