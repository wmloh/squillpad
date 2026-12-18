import { buildTagRegistry, createTagLookup } from "@squillpad/core-model";
import { describe, expect, it } from "vitest";

import { tagTargetCompletions } from "./tag-registry";

const CURRENT = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";

const lookup = createTagLookup(
  buildTagRegistry(
    [
      {
        pageId: CURRENT,
        pageKey: undefined,
        summary: {
          sourceTags: [{ tagId: "start", elementId: "e1", header: "Start", position: [0, 0] }],
          references: {},
        },
      },
      {
        pageId: OTHER,
        pageKey: "setup",
        summary: {
          sourceTags: [
            { tagId: "install", elementId: "e2", header: "Install", position: [0, 0] },
            { tagId: "step-2", elementId: "e3", position: [0, 0] },
          ],
          references: {},
        },
      },
    ],
    1,
  ),
);

describe("tag target completions", () => {
  it("offers the current page's tags and page IDs, then the chosen page's tags", () => {
    expect(tagTargetCompletions(lookup, "s", { contextPageId: CURRENT })).toEqual([
      { target: "start", detail: "Start", kind: "tag" },
      { target: "setup/", detail: "Page", kind: "page" },
    ]);
    expect(tagTargetCompletions(lookup, "setup/st")).toEqual([
      { target: "setup/step-2", kind: "tag" },
      { target: "setup/install", detail: "Install", kind: "tag" },
    ]);
    expect(tagTargetCompletions(lookup, "unknown/")).toEqual([]);
  });

  it("offers only page IDs when references must name their page", () => {
    expect(
      tagTargetCompletions(lookup, "s", { contextPageId: CURRENT, requirePageKey: true }),
    ).toEqual([{ target: "setup/", detail: "Page", kind: "page" }]);
  });
});
