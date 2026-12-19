import { describe, expect, it } from "vitest";

import { LivePageRetention } from "./live-page-retention";

describe("live page retention", () => {
  it("keeps the most recently used inactive pages warm and releases older ones first", () => {
    const retention = new LivePageRetention();
    for (const pageId of ["a", "b", "c", "d", "e"]) retention.touch(pageId);
    retention.touch("b");
    expect(retention.releasable(["a", "b", "c", "d", "e"], new Set(["e"]), 2)).toEqual(["a", "c"]);
  });

  it("never releases pinned pages and reaches a stable set after repeated navigation", () => {
    const retention = new LivePageRetention();
    let live = new Set<string>();
    const pages = ["a", "b", "c", "d", "e", "f"];
    for (let cycle = 0; cycle < 2; cycle += 1) {
      for (const pageId of pages) {
        retention.touch(pageId);
        live.add(pageId);
        const pinned = new Set([pageId, "a"]);
        const released = retention.releasable(live, pinned, 2);
        expect(released).not.toContain(pageId);
        expect(released).not.toContain("a");
        for (const id of released) retention.forget(id);
        live = new Set([...live].filter((id) => !released.includes(id)));
        expect(live.size).toBeLessThanOrEqual(4);
      }
    }
    expect(live).toEqual(new Set(["a", "d", "e", "f"]));
  });

  it("releases nothing while every inactive page fits within the warm limit", () => {
    const retention = new LivePageRetention();
    retention.touch("a");
    retention.touch("b");
    expect(retention.releasable(["a", "b"], new Set(["b"]))).toEqual([]);
  });
});
