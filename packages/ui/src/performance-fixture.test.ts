import { describe, expect, it } from "vitest";

import {
  markdownSourceIds,
  validateCanvasContent,
  validateCanvasRecords,
} from "@squillpad/core-model";

import { createSyntheticStressPage } from "./performance-fixture";

describe("synthetic performance page", () => {
  it("contains thousands of vector strokes, Markdown blocks, and shapes", () => {
    const fixture = createSyntheticStressPage({
      strokeCount: 1_200,
      markdownCount: 180,
      shapeCount: 48,
      pointsPerStroke: 12,
    });
    expect(fixture.elements.filter((element) => element.kind === "ink")).toHaveLength(1_200);
    expect(fixture.elements.filter((element) => element.kind === "markdown")).toHaveLength(180);
    expect(fixture.elements.filter((element) => element.kind === "shape")).toHaveLength(48);
    expect(Object.keys(fixture.markdownSources)).toHaveLength(180);
    expect(validateCanvasRecords(fixture.elements).success).toBe(true);
  });

  it("holds the visible ink fixed and produces a valid layered mix with repeated assets", () => {
    const asset = `assets/${"a".repeat(64)}.png`;
    const options = {
      strokeCount: 12,
      visibleStrokes: 10,
      markdownCount: 1,
      shapeCount: 2,
      boardCount: 1,
      pointsPerStroke: 100,
      offscreen: true,
      imageAssets: [asset, asset],
    };
    const fixture = createSyntheticStressPage(options);
    expect(fixture).toEqual(createSyntheticStressPage(options));
    expect(validateCanvasContent(fixture.elements, fixture.layers).success).toBe(true);
    expect(Object.keys(fixture.markdownSources).sort()).toEqual(
      [...markdownSourceIds(fixture.elements)].sort(),
    );
    const longer = createSyntheticStressPage({ ...options, pointsPerStroke: 1_000 });
    expect(longer.elements.slice(0, 10)).toEqual(fixture.elements.slice(0, 10));
    const offscreenInk = longer.elements[10];
    expect(offscreenInk?.position[0]).toBeGreaterThan(10_000);
    expect(offscreenInk?.kind === "ink" && offscreenInk.points.length).toBe(1_000);
    expect(
      fixture.elements.flatMap((element) => (element.kind === "image" ? [element.asset] : [])),
    ).toEqual([asset, asset]);
  });
});
