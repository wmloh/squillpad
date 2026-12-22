import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

/** A rendered construct's range in its Markdown source. */
export interface MarkdownPassage {
  readonly from: number;
  readonly to: number;
}

const PASSAGE_SELECTOR = "[data-markdown-source-start][data-markdown-source-end]";

function passageOf(element: HTMLElement): MarkdownPassage | undefined {
  const from = Number(element.dataset.markdownSourceStart);
  const to = Number(element.dataset.markdownSourceEnd);
  return Number.isFinite(from) && Number.isFinite(to) && from <= to ? { from, to } : undefined;
}

/** The innermost rendered passage around an element, inside `root`. */
export function markdownPassageAround(
  target: Element,
  root: HTMLElement,
): MarkdownPassage | undefined {
  const element = target.closest<HTMLElement>(PASSAGE_SELECTOR);
  return element !== null && root.contains(element) ? passageOf(element) : undefined;
}

/**
 * The smallest rendered passage holding a source offset. Offsets that render nothing of their own,
 * such as blank lines and table rules, use the nearest passage.
 */
export function markdownPassageAt(root: HTMLElement, offset: number): MarkdownPassage | undefined {
  let best: { readonly passage: MarkdownPassage; readonly distance: number } | undefined;
  for (const element of root.querySelectorAll<HTMLElement>(PASSAGE_SELECTOR)) {
    const passage = passageOf(element);
    if (passage === undefined) continue;
    const distance = Math.max(passage.from - offset, offset - passage.to, 0);
    if (
      best === undefined ||
      distance < best.distance ||
      (distance === best.distance &&
        passage.to - passage.from <= best.passage.to - best.passage.from)
    ) {
      best = { passage, distance };
    }
  }
  return best?.passage;
}

/** The rendered elements for a passage. Math wrappers have no box, so their content stands in. */
export function markdownPassageElements(
  root: HTMLElement,
  passage: MarkdownPassage,
): readonly HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(PASSAGE_SELECTOR)]
    .filter((element) => {
      const candidate = passageOf(element);
      return candidate?.from === passage.from && candidate.to === passage.to;
    })
    .map((element) =>
      element.classList.contains("markdown-math-source-position") &&
      element.firstElementChild instanceof HTMLElement
        ? element.firstElementChild
        : element,
    );
}

/** Marks one passage in the source editor, or clears the mark. */
export const setMarkdownPassage = StateEffect.define<MarkdownPassage | undefined>();

const passageMark = Decoration.mark({ class: "cm-markdown-passage" });

export const markdownPassageExtension = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    let next = marks.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setMarkdownPassage)) continue;
      const length = transaction.state.doc.length;
      const from = Math.min(effect.value?.from ?? 0, length);
      const to = Math.min(effect.value?.to ?? 0, length);
      next = from < to ? Decoration.set([passageMark.range(from, to)]) : Decoration.none;
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});
