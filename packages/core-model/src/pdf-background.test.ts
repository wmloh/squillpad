import { describe, expect, it } from "vitest";

import { validatePageManifest } from "./canonical-format.js";
import { pageIndexesInSpan } from "./bounded-canvas.js";
import { parsePdfPageRange, pdfPageLayout } from "./pdf-background.js";

const PAGE_ID = "c23e4567-e89b-42d3-a456-426614174001";
const SLOT_ID = "c23e4567-e89b-42d3-a456-426614174002";

describe("PDF page ranges", () => {
  it("reads pages and ranges in order without duplicates", () => {
    expect(parsePdfPageRange(" 8, 1-3,2 – 4", 10)).toEqual([1, 2, 3, 4, 8]);
    expect(parsePdfPageRange("1-3, 5-9", 10)).toEqual([1, 2, 3, 5, 6, 7, 8, 9]);
  });

  it.each(["", "0", "11", "3-1", "1-", "a", "1,,2", "4-900000"])("rejects %j", (text) => {
    expect(() => parsePdfPageRange(text, 10)).toThrow();
  });

  it("limits the number of sheets", () => {
    expect(parsePdfPageRange("1-500", 900)).toHaveLength(500);
    expect(() => parsePdfPageRange("1-501", 900)).toThrow("at most 500");
    expect(() => parsePdfPageRange("1-400, 500-700", 900)).toThrow("at most 500");
  });
});

describe("PDF page layout", () => {
  const size = { contentWidth: 793.7, contentHeight: 1122.5 };

  it("adds the same margin on both sides as a share of the PDF width", () => {
    expect(pdfPageLayout({ ...size, marginPercent: 50 })).toEqual({
      canvasSize: { width: 1588, height: 1123 },
      marginLeft: 397,
      contentWidth: 794,
    });
  });

  it.each([-1, 201, Number.NaN])("rejects a margin of %s percent", (percent) => {
    expect(() => pdfPageLayout({ ...size, marginPercent: percent })).toThrow("Margins");
  });
});

describe("PDF page manifests", () => {
  const pdf = {
    asset: `assets/${"a".repeat(64)}.pdf`,
    colorMode: "original",
    marginLeft: 100,
    contentWidth: 600,
    sheets: { [SLOT_ID]: 1 },
  };
  const manifest = {
    schemaVersion: 2,
    id: PAGE_ID,
    title: "Paper",
    metadata: {},
    canvasSize: { width: 800, height: 900 },
    canvasFlow: "pages",
    pdf,
  };

  it("accepts a PDF behind discrete pages", () => {
    expect(validatePageManifest(manifest).success).toBe(true);
  });

  it.each([
    ["another flow", { ...manifest, canvasFlow: "scroll" }],
    ["a path outside the page", { ...manifest, pdf: { ...pdf, asset: "../secret.pdf" } }],
    ["an unknown color mode", { ...manifest, pdf: { ...pdf, colorMode: "sepia" } }],
    ["a PDF area wider than the page", { ...manifest, pdf: { ...pdf, contentWidth: 701 } }],
    ["no sheets", { ...manifest, pdf: { ...pdf, sheets: {} } }],
    ["an unknown field", { ...manifest, pdf: { ...pdf, extra: true } }],
  ])("rejects %s", (_name, value) => {
    expect(validatePageManifest(value).success).toBe(false);
  });
});

it("finds the discrete pages touching a vertical span", () => {
  const layout = { size: { width: 100, height: 100 }, flow: "pages", pageCount: 5 } as const;
  expect(pageIndexesInSpan(layout, 101, 147)).toEqual([1, 0]);
  expect(pageIndexesInSpan(layout, 99, 148)).toEqual([0, 1]);
  expect(pageIndexesInSpan(layout, -500, 9999)).toEqual([0, 4]);
});
