import { buildTagRegistry, createTagLookup } from "@squillpad/core-model";
import { describe, expect, it } from "vitest";

import {
  applyCellSuggestion,
  cellSuggestions,
  insertToken,
  markdownLink,
} from "./table-grid-completion";
import { FORMULA_FUNCTIONS } from "./table-grid-formula";

const PAGE = "00000000-0000-4000-8000-00000000000a";

const lookup = createTagLookup(
  buildTagRegistry(
    [
      {
        pageId: PAGE,
        pageKey: undefined,
        summary: {
          sourceTags: [{ tagId: "start", elementId: "e1", header: "Start", position: [0, 0] }],
          references: {},
        },
      },
    ],
    1,
  ),
);

describe("cell suggestions", () => {
  it("suggests every function by its first letter, and completes a name with its parenthesis", () => {
    const initial = cellSuggestions("=", 1, {}).items;
    expect(initial.map((item) => item.label)).toEqual(FORMULA_FUNCTIONS.map((entry) => entry.name));
    expect(applyCellSuggestion("=", initial[0]!)).toEqual({
      text: `=${initial[0]!.label}(`,
      caret: initial[0]!.label.length + 2,
    });
    const all = FORMULA_FUNCTIONS.flatMap((entry) =>
      cellSuggestions(`=${entry.name[0]}`, 2, {}).items.map((item) => item.label),
    );
    expect(new Set(all)).toEqual(new Set(FORMULA_FUNCTIONS.map((entry) => entry.name)));

    const text = "=1+su";
    const [sum] = cellSuggestions(text, text.length, {}).items;
    expect(sum?.label).toBe("SUM");
    expect(applyCellSuggestion(text, sum!)).toEqual({ text: "=1+SUM(", caret: 7 });
  });

  it("skips references, strings and finished calls, and hints the enclosing signature", () => {
    expect(cellSuggestions("=$A", 3, {}).items).toHaveLength(0);
    expect(cellSuggestions('="su', 4, {}).items).toHaveLength(0);
    expect(cellSuggestions("=SUM(", 4, {}).items).toHaveLength(0);
    const inside = cellSuggestions("=ROUND(A1, ", 11, {});
    expect(inside.items).toHaveLength(0);
    expect(inside.signature?.name).toBe("ROUND");
  });

  it("suggests tag targets inside a tag token and closes it", () => {
    const text = "See {{tag:st";
    const result = cellSuggestions(text, text.length, { tagLookup: lookup, contextPageId: PAGE });
    expect(result.wantsTags).toBe(true);
    const start = result.items.find((item) => item.label === "start")!;
    expect(applyCellSuggestion(text, start).text).toBe("See {{tag:start}}");
  });
});

describe("references from the toolbar", () => {
  it("writes links, escaping text and wrapping awkward destinations", () => {
    expect(markdownLink("Docs [v2]", "https://example.com/a")).toBe(
      "[Docs \\[v2\\]](https://example.com/a)",
    );
    expect(markdownLink("", "https://example.com")).toBe("<https://example.com>");
    expect(markdownLink("Spec", "files/my spec (1).pdf")).toBe("[Spec](<files/my spec (1).pdf>)");
  });

  it("spaces an inserted token from neighbouring words", () => {
    expect(insertToken("Total", 5, 5, "{{tag:a}}")).toEqual({
      text: "Total {{tag:a}}",
      caret: 15,
    });
    expect(insertToken("ab", 1, 1, "x")).toEqual({ text: "a x b", caret: 3 });
  });
});
