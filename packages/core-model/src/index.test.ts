import { describe, expect, it } from "vitest";

import {
  CANONICAL_SCHEMA_VERSION,
  CORE_MODEL_VERSION,
  DEFAULT_LAYER,
  PAGE_GAP,
  elementFitsLayout,
  fitElementsInLayout,
  deletePage,
  insertPage,
  movePage,
  layoutContentBottom,
  nearestPageIndex,
  pageCountForSlots,
  pageIsEmpty,
  pageStackHeight,
  removePage,
  pageIndexAtPoint,
  pageRectangle,
  scrollPageHeight,
  layerIdOf,
  validateCanvasLines,
  validateCanvasContent,
  canonicalCoordinate,
  measureCanonicalCanvasBytes,
  measureCanonicalCanvasRecordBytes,
  serializeCanonicalJson,
  serializeCanvasJsonLines,
  validateCanvasRecord,
  validateCanvasRecords,
  validateNotebookManifest,
  validatePageManifest,
  validateSectionManifest,
  type CanvasRecord,
} from "./index";

const PROJECT_ID = "018f1f2e-7c8a-7b1c-8d2e-3f4a5b6c7d8e";
const SECTION_ID = "123e4567-e89b-42d3-a456-426614174000";
const PAGE_ID = "223e4567-e89b-42d3-a456-426614174001";
const MARKDOWN_ID = "323e4567-e89b-42d3-a456-426614174002";
const INK_ID = "423e4567-e89b-42d3-a456-426614174003";
const SHAPE_ID = "523e4567-e89b-42d3-a456-426614174004";
const IMAGE_ID = "623e4567-e89b-42d3-a456-426614174005";

describe("core model", () => {
  it("exposes a positive model version", () => {
    expect(CORE_MODEL_VERSION).toBeGreaterThan(0);
  });
});

describe("canonical manifests", () => {
  it("validates the notebook, section, and page formats", () => {
    expect(
      validateNotebookManifest({
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        projectId: PROJECT_ID,
        title: "Research notebook",
        sectionIds: [SECTION_ID],
        settings: { defaultZoom: 1, metadata: { theme: "system" } },
      }).success,
    ).toBe(true);
    expect(
      validateSectionManifest({
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        id: SECTION_ID,
        title: "Ideas",
        pageIds: [PAGE_ID],
        metadata: {},
      }).success,
    ).toBe(true);
    expect(
      validatePageManifest({
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        id: PAGE_ID,
        title: "Sketch",
        metadata: { pinned: false },
      }).success,
    ).toBe(true);
  });

  it("validates vertical flow only on sized pages", () => {
    const page = {
      schemaVersion: CANONICAL_SCHEMA_VERSION,
      id: PAGE_ID,
      title: "Notes",
      metadata: {},
    };
    const canvasSize = { width: 794, height: 1123 };
    expect(validatePageManifest(page)).toEqual({ success: true, data: page });
    expect(validatePageManifest({ ...page, canvasSize }).success).toBe(true);
    for (const canvasFlow of ["scroll", "pages"]) {
      const manifest = { ...page, canvasSize, canvasFlow };
      expect(validatePageManifest(manifest)).toEqual({ success: true, data: manifest });
      expect(validatePageManifest({ ...page, canvasFlow }).success).toBe(false);
    }
    expect(validatePageManifest({ ...page, canvasSize, canvasFlow: "fixed" }).success).toBe(false);
  });

  it("rejects path-like IDs, duplicate ordering entries, and unknown fields", () => {
    const result = validateNotebookManifest({
      schemaVersion: CANONICAL_SCHEMA_VERSION,
      projectId: "../outside",
      title: "Unsafe",
      sectionIds: [SECTION_ID, SECTION_ID],
      settings: { defaultZoom: 1, metadata: {} },
      surprise: true,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.issues.map((issue) => issue.path)).toEqual(
        expect.arrayContaining(["$.projectId", "$.sectionIds[1]", "$.surprise"]),
      );
    }
  });
});

describe("canvas records", () => {
  const markdown: CanvasRecord = {
    kind: "markdown",
    id: MARKDOWN_ID,
    position: [-20.125, 10.5],
    z: 2,
    width: 480,
    height: 240,
    source: `markdown/${MARKDOWN_ID}.md`,
  };
  const ink: CanvasRecord = {
    kind: "ink",
    id: INK_ID,
    position: [0, 0],
    z: 1,
    points: [
      [0, 0],
      [12.25, 8.75],
    ],
    style: { color: "#1f2937", width: 2.5, opacity: 1, highlighter: false },
  };
  const shape: CanvasRecord = {
    kind: "shape",
    id: SHAPE_ID,
    position: [40, 50],
    z: 3,
    geometry: { kind: "rectangle", width: 120, height: 80 },
    style: { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1 },
  };
  const image: CanvasRecord = {
    kind: "image",
    id: IMAGE_ID,
    position: [80, 90],
    z: 4,
    width: 320,
    height: 180,
    asset: `assets/${"a".repeat(64)}.png`,
  };

  it("round-trips ordered page slots with or without layers", () => {
    const pageSlots = [PAGE_ID, SECTION_ID];
    for (const layers of [undefined, [DEFAULT_LAYER]]) {
      const lines = serializeCanvasJsonLines([shape], layers, undefined, pageSlots)
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown);
      expect(validateCanvasLines(lines)).toEqual({
        success: true,
        data: { canvas: [shape], pageSlots, ...(layers ? { layers } : {}) },
      });
    }
    expect(validateCanvasLines([{ pageSlots: [] }]).success).toBe(true);
    expect(validateCanvasLines([{ pageSlots: [PAGE_ID, PAGE_ID] }]).success).toBe(false);
    expect(validateCanvasLines([{ pageSlots: ["invalid"] }]).success).toBe(false);
  });

  it("fits scroll and discrete page placements with the preset width and page gaps", () => {
    const size = { width: 600, height: 400 };
    const block = { ...markdown, position: [40, 500] as const };
    const scroll = { size, flow: "scroll" as const };
    const pages = { size, flow: "pages" as const, pageCount: 2 };
    expect(pageRectangle(pages, 1)).toEqual({ x: 0, y: 400 + PAGE_GAP, ...size });
    expect(pageCountForSlots()).toBe(1);
    expect(pageCountForSlots([])).toBe(1);
    expect(pageCountForSlots([PAGE_ID, SECTION_ID])).toBe(2);
    expect(nearestPageIndex(pages, 410)).toBe(0);
    expect(nearestPageIndex(pages, 440)).toBe(1);
    expect(pageIndexAtPoint(pages, { x: 10, y: 440 })).toBeUndefined();
    expect(pageIndexAtPoint(pages, { x: 10, y: 500 })).toBe(1);
    expect(pageIndexAtPoint(scroll, { x: 10, y: 10000 })).toBe(0);
    expect(pageIndexAtPoint(scroll, { x: 610, y: 10000 })).toBeUndefined();
    expect(elementFitsLayout(block, { size })).toBe(false);
    expect(elementFitsLayout(block, scroll)).toBe(true);
    expect(elementFitsLayout(block, pages)).toBe(true);
    const straddling = { ...block, position: [200, 350] as const };
    expect(elementFitsLayout(straddling, pages)).toBe(false);
    expect(fitElementsInLayout([straddling], pages)?.[0]?.position).toEqual([120, 448]);
    expect(fitElementsInLayout([block], pages, 0)?.[0]?.position).toEqual([40, 160]);
    expect(
      fitElementsInLayout([{ ...block, position: [-20, -10] }], scroll)?.[0]?.position,
    ).toEqual([0, 0]);
    expect(fitElementsInLayout([block, { ...block, position: [40, 10] }], pages)).toBeUndefined();
    expect(fitElementsInLayout([{ ...block, height: 500 }], pages)).toBeUndefined();
    expect(fitElementsInLayout([{ ...block, width: 700 }], scroll)).toBeUndefined();
    expect(layoutContentBottom([])).toBe(0);
    expect(layoutContentBottom([markdown, block])).toBe(740);
    expect(scrollPageHeight(size, 0, 300)).toBe(400);
    expect(scrollPageHeight(size, 90, 300)).toBe(400);
    expect(scrollPageHeight(size, 740, 300)).toBe(1040);
  });

  it("inserts and removes discrete pages, moving later content by one page and gap", () => {
    const size = { width: 600, height: 400 };
    const stride = 400 + PAGE_GAP;
    const pages = { size, flow: "pages" as const, pageCount: 2 };
    const first = { ...markdown, id: "first", position: [40, 100] as const };
    const second = { ...markdown, id: "second", position: [40, stride + 100] as const };
    const ids = ["a", "b", "c"].map((suffix) => `00000000-0000-4000-8000-00000000000${suffix}`);
    let next = 0;
    const createId = () => ids[next++]!;
    expect(pageStackHeight(pages)).toBe(800 + PAGE_GAP);
    expect(pageStackHeight({ size })).toBe(400);

    const inserted = insertPage([first, second], pages, [PAGE_ID, SECTION_ID], 1, createId);
    expect(inserted.pageSlots).toEqual([PAGE_ID, ids[0], SECTION_ID]);
    expect(inserted.elements.map((element) => element.position)).toEqual([
      [40, 100],
      [40, 2 * stride + 100],
    ]);
    const three = { ...pages, pageCount: 3 };
    expect(pageIsEmpty(inserted.elements, three, 1)).toBe(true);
    expect(pageIsEmpty(inserted.elements, three, 2)).toBe(false);
    // Hidden or locked content still keeps its page.
    expect(removePage(inserted.elements, three, inserted.pageSlots, 2)).toBeUndefined();
    expect(removePage(inserted.elements, three, inserted.pageSlots, 1)).toEqual({
      elements: [first, second],
      pageSlots: [PAGE_ID, SECTION_ID],
    });

    // A stack without stored slots gets one for its existing page; the last page stays.
    const appended = insertPage([first], { ...pages, pageCount: 1 }, undefined, 1, createId);
    expect(appended).toEqual({ elements: [first], pageSlots: [ids[1], ids[2]] });
    expect(removePage([], { ...pages, pageCount: 1 }, [PAGE_ID], 0)).toBeUndefined();
  });

  it("moves and deletes discrete pages with their content", () => {
    const stride = 400 + PAGE_GAP;
    const pages = { size: { width: 600, height: 400 }, flow: "pages" as const, pageCount: 3 };
    const elements = [0, 1, 2].map((page) => ({
      ...markdown,
      id: `on-${page}`,
      position: [40, page * stride + 100 + page] as const,
    }));
    const rows = (edit: ReturnType<typeof movePage>) =>
      edit && [
        edit.pageSlots.join(""),
        ...edit.elements.map(({ id, position }) => [id, position[1]]),
      ];
    expect(rows(movePage(elements, pages, ["a", "b", "c"], 0, 2))).toEqual([
      "bca",
      ["on-0", 2 * stride + 100],
      ["on-1", 101],
      ["on-2", stride + 102],
    ]);
    expect(rows(movePage(elements, pages, ["a", "b", "c"], 2, 1))).toEqual([
      "acb",
      ["on-0", 100],
      ["on-1", 2 * stride + 101],
      ["on-2", stride + 102],
    ]);
    expect(movePage(elements, pages, ["a", "b", "c"], 1, 3)).toBeUndefined();
    expect(rows(deletePage(elements, pages, ["a", "b", "c"], 1))).toEqual([
      "ac",
      ["on-0", 100],
      ["on-2", stride + 102],
    ]);
    expect(deletePage(elements, { ...pages, pageCount: 1 }, ["a"], 0)).toBeUndefined();
  });

  it("reads unversioned records and default layers and validates layer headers and membership", () => {
    expect(validateCanvasLines([markdown]).success).toBe(false);
    expect(validateCanvasLines([shape])).toEqual({ success: true, data: { canvas: [shape] } });
    expect(layerIdOf(markdown)).toBe(DEFAULT_LAYER.id);
    const layer = { ...DEFAULT_LAYER, id: SECTION_ID, name: "Notes", order: 1 };
    const layers = [DEFAULT_LAYER, layer];
    const canvas = [{ ...shape, layerId: layer.id }];
    const lines = serializeCanvasJsonLines(canvas, layers)
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
    expect(validateCanvasLines(lines)).toEqual({ success: true, data: { canvas, layers } });
    for (const invalid of [
      undefined,
      [],
      [layer],
      [DEFAULT_LAYER],
      [...layers, layer],
      ...[{ visible: 0 }, { locked: 1 }, { name: " " }, { order: 0 }, { id: "bad" }].map(
        (patch) => [DEFAULT_LAYER, { ...layer, ...patch }],
      ),
    ]) {
      expect(validateCanvasContent(canvas, invalid).success).toBe(false);
    }
  });
  it("validates Markdown, asset-backed images, numeric vector ink, and semantic shapes", () => {
    expect(validateCanvasRecord(markdown).success).toBe(true);
    expect(validateCanvasRecord(image).success).toBe(true);
    expect(validateCanvasRecord(ink).success).toBe(true);
    expect(validateCanvasRecord(shape).success).toBe(true);
    expect(markdown).not.toHaveProperty("markdown");
    expect(validateCanvasRecord({ ...markdown, textGroupId: SECTION_ID }).success).toBe(true);
    expect(validateCanvasRecord({ ...markdown, markdownStyleId: SECTION_ID }).success).toBe(true);
    expect(validateCanvasRecord({ ...markdown, textGroupId: "not-a-stable-id" }).success).toBe(
      false,
    );
    expect(validateCanvasRecord({ ...ink, textGroupId: SECTION_ID }).success).toBe(false);
  });

  it("writes smaller versioned lines, preserving nonzero ink starts and the unpacked fallback", () => {
    const longInk = {
      ...ink,
      points: Array.from({ length: 100 }, (_, i) => [-20 + i / 10, -0.125] as const),
      style: { ...ink.style, color: "紫", smoothing: 0 },
    };
    const tap = {
      ...ink,
      id: PROJECT_ID,
      z: 0,
      points: [[0, 0] as const],
      style: { ...ink.style, opacity: 0.35, highlighter: true },
    };
    const records = [image, shape, markdown, longInk, tap];
    const layers = [DEFAULT_LAYER];
    const compact = serializeCanvasJsonLines(records, layers);
    const lines = compact
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
    expect(lines).toEqual([
      { layers },
      tap,
      expect.objectContaining({
        v: 1,
        style: { color: "紫", width: 2.5, smoothing: 0 },
      }),
      expect.objectContaining({ v: 1, kind: "markdown" }),
      shape,
      image,
    ]);
    expect(typeof (lines[2] as { points: unknown }).points).toBe("string");
    expect(lines[3]).not.toHaveProperty("source");
    expect(validateCanvasLines(lines)).toEqual({
      success: true,
      data: { canvas: [...records].reverse(), layers },
    });
    expect(compact).toBe(serializeCanvasJsonLines([...records].reverse(), layers));
    const bytes = measureCanonicalCanvasRecordBytes(records);
    const unpackedBytes = Object.fromEntries(
      records.map((record) => [
        record.id,
        new TextEncoder().encode(JSON.stringify(record) + "\n").byteLength,
      ]),
    );
    expect(bytes[INK_ID]).toBeLessThan(unpackedBytes[INK_ID]! * 0.7);
    expect(bytes[MARKDOWN_ID]).toBeLessThan(unpackedBytes[MARKDOWN_ID]!);
    expect(bytes[PROJECT_ID]).toBe(unpackedBytes[PROJECT_ID]);
    expect(measureCanonicalCanvasBytes(records, layers)).toBe(
      new TextEncoder().encode(compact).byteLength,
    );
    expect(measureCanonicalCanvasBytes(records, layers)).toBe(
      Object.values(bytes).reduce((sum, length) => sum + length, 0) +
        measureCanonicalCanvasBytes([], layers),
    );
    const outOfRange = { ...ink, points: [[2 ** 41, 0] as const] };
    const unpacked = JSON.parse(serializeCanvasJsonLines([outOfRange])) as unknown;
    expect(unpacked).toEqual(outOfRange);
    expect(validateCanvasLines([unpacked])).toEqual({
      success: true,
      data: { canvas: [outOfRange] },
    });
    const highlighter = { ...longInk, style: tap.style };
    const encoded = JSON.parse(serializeCanvasJsonLines([highlighter])) as unknown;
    expect(encoded).toMatchObject({ v: 1, style: tap.style });
    expect(validateCanvasLines([encoded])).toEqual({
      success: true,
      data: { canvas: [highlighter] },
    });
  });

  it("rejects malformed compact lines and applies collection validation after decoding", () => {
    const { source: _source, ...note } = markdown;
    const compactNote = { ...note, v: 1 };
    const packed = { ...ink, v: 1, points: "AQEAAA==" };
    for (const lines of [
      [{ ...compactNote, v: 2 }],
      [{ ...compactNote, id: "../escape" }],
      [{ ...compactNote, source: markdown.source }],
      [markdown, compactNote],
      [{ ...compactNote, layerId: SECTION_ID }],
      [{ ...packed, points: ink.points }],
      [{ ...packed, points: "AQE=" }],
      [{ ...packed, style: { ...ink.style, opacity: null } }],
      [{ ...packed, extra: true }],
      [{ ...shape, v: 1 }],
      [{ layers: [DEFAULT_LAYER], v: 1 }, compactNote],
    ]) {
      expect(validateCanvasLines(lines).success).toBe(false);
    }
    expect(validateCanvasRecord(compactNote).success).toBe(false);
    expect(validateCanvasLines([note]).success).toBe(false);
  });

  it("rejects duplicate permanent object IDs across the page", () => {
    const result = validateCanvasRecords([markdown, { ...markdown, z: 4 }]);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.issues).toContainEqual({
        path: "$[1].id",
        message: "must not duplicate another object ID",
      });
    }
  });

  it("accepts semantic arrows and extended deterministic ink style settings", () => {
    expect(
      validateCanvasRecord({
        id: "423e4567-e89b-42d3-a456-426614174003",
        kind: "shape",
        position: [0, 0],
        z: 0,
        geometry: { kind: "arrow", start: [0, 0], end: [20, 10] },
        style: { strokeColor: "#111111", strokeWidth: 2, fillColor: null, opacity: 1 },
      }).success,
    ).toBe(true);
    expect(
      validateCanvasRecord({
        id: "523e4567-e89b-42d3-a456-426614174004",
        kind: "ink",
        position: [0, 0],
        z: 0,
        points: [[0, 0]],
        style: {
          color: "#111111",
          width: 4,
          opacity: 1,
          highlighter: false,
          smoothing: 0.65,
        },
      }).success,
    ).toBe(true);
  });

  it("accepts optional box rotation and three-vertex triangles in canonical form only", () => {
    const valid = (geometry: unknown) => validateCanvasRecord({ ...shape, geometry }).success;
    expect(valid({ kind: "ellipse", width: 120, height: 80, rotation: -32.5 })).toBe(true);
    expect(valid({ kind: "rectangle", width: 120, height: 80, rotation: 180 })).toBe(true);
    expect(valid({ kind: "rectangle", width: 120, height: 80, rotation: 0 })).toBe(false);
    expect(valid({ kind: "rectangle", width: 120, height: 80, rotation: -180 })).toBe(false);
    expect(valid({ kind: "rectangle", width: 120, height: 80, rotation: 12.0001 })).toBe(false);
    expect(
      valid({
        kind: "triangle",
        vertices: [
          [0, 40],
          [30, 0],
          [60, 40],
        ],
      }),
    ).toBe(true);
    expect(
      valid({
        kind: "triangle",
        vertices: [
          [0, 40],
          [30, 0],
        ],
      }),
    ).toBe(false);
    expect(
      valid({
        kind: "triangle",
        vertices: [
          [0, 40],
          [30, 0],
          [60, 40],
        ],
        rotation: 5,
      }),
    ).toBe(false);
    expect(valid({ kind: "line", start: [0, 0], end: [5, 5], rotation: 5 })).toBe(false);
  });

  it("requires the Markdown filename to match the permanent object ID", () => {
    expect(validateCanvasRecord({ ...markdown, source: "markdown/renamed.md" }).success).toBe(
      false,
    );
  });

  it("requires page-local content-addressed raster assets", () => {
    expect(validateCanvasRecord({ ...image, asset: "https://example.com/image.png" }).success).toBe(
      false,
    );
    expect(validateCanvasRecord({ ...image, asset: `assets/${"a".repeat(64)}.svg` }).success).toBe(
      false,
    );
  });

  it("rejects raster ink, prerendered shapes, and excess numeric precision", () => {
    expect(validateCanvasRecord({ ...ink, points: [[1.0001, 0]] }).success).toBe(false);
    expect(validateCanvasRecord({ ...ink, raster: "stroke.png" }).success).toBe(false);
    expect(validateCanvasRecord({ ...shape, svg: "<rect />" }).success).toBe(false);
  });

  it("serializes records in deterministic stacking order with one record per LF line", () => {
    const serialized = serializeCanvasJsonLines([shape, markdown, ink]);
    const lines = serialized.trimEnd().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines.map((line) => (JSON.parse(line) as { id: string }).id)).toEqual([
      INK_ID,
      MARKDOWN_ID,
      SHAPE_ID,
    ]);
    expect(serialized.endsWith("\n")).toBe(true);
    expect(serialized).not.toContain("\r");
  });

  it("measures canonical handwriting bytes without counting derived render geometry", () => {
    const bytes = measureCanonicalCanvasBytes([ink]);
    const perRecord = measureCanonicalCanvasRecordBytes([ink]);
    expect(bytes).toBe(perRecord[INK_ID]);
    expect(bytes).toBe(new TextEncoder().encode(serializeCanvasJsonLines([ink])).byteLength);
    expect(serializeCanvasJsonLines([ink])).not.toContain("svg");
  });
});

describe("canonical serialization", () => {
  it("sorts keys recursively, preserves Unicode, and ends with one LF", () => {
    expect(serializeCanonicalJson({ z: "✓", nested: { b: 2, a: 1 }, a: true })).toBe(
      '{\n  "a": true,\n  "nested": {\n    "a": 1,\n    "b": 2\n  },\n  "z": "✓"\n}\n',
    );
  });

  it("accepts an optional boolean lock flag and omits an unlocked flag from canonical lines", () => {
    const shape: CanvasRecord = {
      kind: "shape",
      id: SHAPE_ID,
      position: [0, 0],
      z: 0,
      geometry: { kind: "rectangle", width: 10, height: 10 },
      style: { strokeColor: "#000000", strokeWidth: 2, fillColor: null, opacity: 1 },
    };

    expect(validateCanvasRecord({ ...shape, locked: true }).success).toBe(true);
    expect(validateCanvasRecord({ ...shape, locked: "yes" })).toMatchObject({
      success: false,
      issues: [{ path: "$.locked" }],
    });
    expect(serializeCanvasJsonLines([{ ...shape, locked: true }])).toContain('"locked":true');
    expect(serializeCanvasJsonLines([{ ...shape, locked: false }])).toBe(
      serializeCanvasJsonLines([shape]),
    );
  });

  it("quantizes coordinates without negative zero", () => {
    expect(canonicalCoordinate(12.34567)).toBe(12.346);
    expect(canonicalCoordinate(-0.0001)).toBe(0);
  });

  it("rejects non-finite and over-precise canonical values before persistence", () => {
    const result = validateCanvasRecord({
      kind: "ink",
      id: INK_ID,
      position: [Number.NaN, 0],
      z: 0,
      points: [[0.0001, 0]],
      style: { color: "#000", width: 2, opacity: 1, highlighter: false },
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.issues.map((issue) => issue.path)).toEqual(
        expect.arrayContaining(["$.position[0]", "$.points[0][0]"]),
      );
    }
  });
});
