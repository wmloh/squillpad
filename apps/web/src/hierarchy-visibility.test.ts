import { describe, expect, it } from "vitest";
import {
  ARCHIVED_METADATA_KEY,
  CANONICAL_SCHEMA_VERSION,
  type NotebookSection,
  type PageManifest,
} from "@squillpad/core-model";

import { moveItem } from "./useNotebookHierarchy";
import { fullOrderMove, isSectionListed, listedPages } from "./hierarchy-visibility";

function page(id: string, archived = false): PageManifest {
  return {
    schemaVersion: CANONICAL_SCHEMA_VERSION,
    id,
    title: id,
    metadata: archived ? { [ARCHIVED_METADATA_KEY]: true } : {},
  };
}

function section(pages: readonly PageManifest[], archived = false): NotebookSection {
  return {
    manifest: {
      schemaVersion: CANONICAL_SCHEMA_VERSION,
      id: "s",
      title: "Section",
      pageIds: pages.map((item) => item.id),
      metadata: archived ? { [ARCHIVED_METADATA_KEY]: true } : {},
    },
    pages,
  } as NotebookSection;
}

const ids = (pages: readonly PageManifest[]) => pages.map((item) => item.id);

describe("hierarchy visibility", () => {
  it("hides archived pages and every page of an archived section from normal navigation", () => {
    const mixed = section([page("a"), page("b", true), page("c")]);
    expect(ids(listedPages(mixed, "active"))).toEqual(["a", "c"]);
    expect(ids(listedPages(mixed, "archived"))).toEqual(["b"]);
    expect(isSectionListed(mixed, "archived")).toBe(true);

    const archived = section([page("a"), page("b", true)], true);
    expect(isSectionListed(archived, "active")).toBe(false);
    expect(listedPages(archived, "active")).toEqual([]);
    expect(ids(listedPages(archived, "archived"))).toEqual(["a", "b"]);
    expect(isSectionListed(section([page("a")]), "archived")).toBe(false);
  });

  it("maps moves among listed items onto the full order around hidden items", () => {
    const all = ["a", "x", "b", "y", "c"];
    const listed = ["a", "b", "c"];
    const apply = (movedId: string, slot: number) => {
      const move = fullOrderMove(all, listed, movedId, slot);
      if (move === undefined) throw new Error("Expected a move");
      return moveItem(all, move.from, move.to);
    };
    expect(apply("a", 1)).toEqual(["x", "b", "a", "y", "c"]);
    expect(apply("c", 0)).toEqual(["c", "a", "x", "b", "y"]);
    expect(apply("a", 2)).toEqual(["x", "b", "y", "c", "a"]);
    expect(apply("b", 1)).toEqual(all);
    expect(fullOrderMove(all, listed, "x", 0)).toBeUndefined();
    expect(fullOrderMove(all, listed, "a", 3)).toBeUndefined();
  });
});
