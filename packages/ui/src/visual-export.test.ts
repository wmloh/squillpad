import { describe, expect, it } from "vitest";

import {
  applyDiagramCommand,
  buildTagRegistry,
  createTagLookup,
  DIAGRAM_IDENTITY,
  diagramCatalogEntry,
  diagramFreeEndpoint,
  diagramPresetConnection,
  elementBounds,
  instantiateDiagramPreset,
  materializeNativeDiagram,
  type DiagramDocument,
  SOURCE_TAG_COLORS,
  summarizePageTags,
  type CanvasElement,
} from "@squillpad/core-model";

import {
  diagramExportElements,
  embedExportTypography,
  exportDiagramToSvg,
  exportImageAssets,
  exportPageToSvg,
  exportSceneElements,
  MAX_PNG_EXPORT_EDGE,
  rasterizeSvgToPng,
  readMarkdownFile,
} from "./visual-export";

const MARKDOWN_ID = "323e4567-e89b-42d3-a456-426614174002";
const INK_ID = "423e4567-e89b-42d3-a456-426614174003";
const SHAPE_ID = "523e4567-e89b-42d3-a456-426614174004";
const IMAGE_ID = "623e4567-e89b-42d3-a456-426614174005";
const TEXT_GROUP_ID = "723e4567-e89b-42d3-a456-426614174006";

const page: readonly CanvasElement[] = [
  {
    kind: "markdown",
    id: MARKDOWN_ID,
    position: [-20, 10],
    z: 0,
    width: 180,
    height: 100,
    source: `markdown/${MARKDOWN_ID}.md`,
  },
  {
    kind: "ink",
    id: INK_ID,
    position: [200, 40],
    z: 1,
    points: [
      [0, 0],
      [40, 20],
    ],
    style: { color: "#38245f", width: 4, opacity: 1, highlighter: false },
  },
  {
    kind: "shape",
    id: SHAPE_ID,
    position: [80, 150],
    z: 2,
    geometry: { kind: "rectangle", width: 120, height: 60 },
    style: { strokeColor: "#176b45", strokeWidth: 3, fillColor: "#d9cff0", opacity: 1 },
  },
];

describe("visual export", () => {
  it("exports mixed Markdown, vector ink, and shapes with content dimensions", () => {
    const source = "# Exported\n\n$\\alpha^2$";
    const exported = exportPageToSvg({
      elements: page,
      markdownSources: { [MARKDOWN_ID]: source },
    });

    expect(exported.bounds).toEqual({ x: -36, y: -6, width: 294, height: 232 });
    expect(exported.width).toBe(294);
    expect(exported.height).toBe(232);
    expect(exported.svg).toContain("<foreignObject");
    expect(exported.svg).toContain("# Exported");
    expect(exported.svg).toContain("M ");
    expect(exported.svg).toContain('fill="#38245f"');
    expect(exported.svg).toContain("#d9cff0");
  });

  it("serializes native paths, rounded rectangles and plain-text math labels", () => {
    const style = {
      strokeColor: "#111111",
      strokeWidth: 2,
      fillColor: "#abcdef",
      opacity: 1,
      dash: [5, 3],
    };
    const elements: CanvasElement[] = [
      {
        id: SHAPE_ID,
        kind: "shape",
        position: [0, 0],
        z: 0,
        style,
        geometry: {
          kind: "path",
          start: [0, 0],
          closed: false,
          segments: [{ kind: "cubic", control1: [30, 60], control2: [70, -60], to: [100, 0] }],
          endMarker: "diamond",
        },
      },
      {
        id: INK_ID,
        kind: "shape",
        position: [120, 0],
        z: 1,
        style,
        geometry: { kind: "rectangle", width: 80, height: 50, radius: 6 },
      },
      {
        id: IMAGE_ID,
        kind: "shape",
        position: [0, 100],
        z: 2,
        style,
        geometry: {
          kind: "label",
          width: 200,
          height: 70,
          text: {
            source: "Q < K\n$x^2$",
            color: "#111111",
            fontSize: 18,
            minimumFontSize: 10,
            padding: 2,
            alignment: "center",
            wrap: true,
            fit: true,
            rotateWithItem: false,
          },
        },
      },
    ];
    const { svg } = exportPageToSvg({
      elements,
      region: { x: 0, y: -100, width: 250, height: 300 },
    });
    expect(svg).toContain('d="M 0 100 C 30 160 70 40 100 100"');
    expect(svg).toContain('stroke-dasharray="5 3"');
    expect(svg).toContain("<polygon");
    expect(svg).toContain('rx="6"');
    expect(svg).toContain("Q &lt; K");
    expect(svg).toContain('class="katex"');
  });

  it("exports colored tag pills and keeps a headerless source ID in its title", () => {
    const elements: CanvasElement[] = [
      {
        kind: "source-tag",
        id: SHAPE_ID,
        position: [0, 0],
        z: 0,
        tagId: "destination",
        color: "purple",
      },
      { kind: "tag-reference", id: INK_ID, position: [100, 0], z: 1, target: "destination" },
    ];
    const tagLookup = createTagLookup(
      buildTagRegistry(
        [{ pageId: IMAGE_ID, pageKey: "guide", summary: summarizePageTags(elements, {}) }],
        1,
      ),
    );
    const { svg } = exportPageToSvg({ elements, tagLookup, pageId: IMAGE_ID });
    expect(svg).toContain(`height="48" rx="24" fill="${SOURCE_TAG_COLORS.purple}"`);
    expect(svg).toContain("<title>Source tag #destination</title>");
    expect(svg).not.toMatch(/<text[^>]*>#destination<\/text>/u);
    expect(svg).toContain(`stroke:${SOURCE_TAG_COLORS.purple}`);
  });

  it("exports rotated boxes about their centers and triangles as polygons", () => {
    const style = { strokeColor: "#176b45", strokeWidth: 2, fillColor: null, opacity: 1 };
    const exported = exportPageToSvg({
      elements: [
        {
          kind: "shape",
          id: SHAPE_ID,
          position: [0, 0],
          z: 0,
          geometry: { kind: "ellipse", width: 100, height: 40, rotation: 90 },
          style,
        },
        {
          kind: "shape",
          id: INK_ID,
          position: [100, 0],
          z: 1,
          geometry: {
            kind: "triangle",
            vertices: [
              [0, 60],
              [30, 0],
              [60, 60],
            ],
          },
          style,
        },
      ],
      markdownSources: {},
    });
    expect(exported.bounds.y).toBeCloseTo(20 - 50 - 16);
    expect(exported.svg).toMatch(/<ellipse [^>]*transform="rotate\(90 /);
    expect(exported.svg).toContain("<polygon");
    expect(exported.svg).toContain('stroke-linejoin="round"');
  });

  it("uses rendered Markdown HTML when available and respects an explicit region", () => {
    const before = structuredClone(page);
    const exported = exportPageToSvg({
      elements: page,
      markdownSources: { [MARKDOWN_ID]: "source $x$" },
      markdownHtml: {
        [MARKDOWN_ID]: '<h1>Rendered</h1><span class="katex">x</span><br><img src="asset.png">',
      },
      selectedIds: new Set([MARKDOWN_ID]),
      region: { x: -20, y: 10, width: 180, height: 100 },
      background: null,
    });

    expect(exported.width).toBe(180);
    expect(exported.height).toBe(100);
    expect(exported.svg).toContain('<foreignObject x="0" y="0"');
    expect(exported.svg).toContain('<g transform="scale(1)">');
    expect(exported.svg).toContain("Rendered");
    expect(exported.svg).toContain('class="katex"');
    expect(exported.svg).toContain("<br />");
    expect(exported.svg).toContain('<img src="asset.png" />');
    expect(exported.svg).not.toContain('<rect width="100%"');
    expect(page).toEqual(before);
  });

  it("applies the configured Markdown font size to rendered exports", () => {
    const exported = exportPageToSvg({
      elements: page.slice(0, 1),
      markdownSources: { [MARKDOWN_ID]: "Configured size" },
      markdownFontSize: 22,
    });

    expect(exported.svg).toContain("font:400 22px/1.5 Inter,");
  });

  it("exports the subtle text-box group frame behind grouped Markdown", () => {
    const grouped = page.map((element) =>
      element.kind === "markdown" ? { ...element, textGroupId: TEXT_GROUP_ID } : element,
    );
    const exported = exportPageToSvg({ elements: grouped, theme: "dark" });

    expect(exported.svg).toContain(`id="text-group-${TEXT_GROUP_ID}"`);
    expect(exported.svg).toContain('fill="none"');
    expect(exported.svg).toContain("#b6e0c5");
    expect(exported.svg.indexOf(`id="text-group-${TEXT_GROUP_ID}"`)).toBeLessThan(
      exported.svg.indexOf("<foreignObject"),
    );
  });

  it("exports resolved image assets at their world-space bounds", () => {
    const source = "data:image/png;base64,AAAA";
    const exported = exportPageToSvg({
      elements: [
        {
          kind: "image",
          id: IMAGE_ID,
          position: [20, 30],
          z: 0,
          width: 120,
          height: 80,
          asset: `assets/${"a".repeat(64)}.png`,
        },
      ],
      imageSources: { [`assets/${"a".repeat(64)}.png`]: source },
      background: null,
    });

    expect(exported.bounds).toEqual({ x: 4, y: 14, width: 152, height: 112 });
    expect(exported.svg).toContain(`<image x="16" y="16" width="120" height="80" href="${source}"`);
  });

  it("falls back to readable source for off-screen Markdown blocks", () => {
    const exported = exportPageToSvg({
      elements: page.slice(0, 1),
      markdownSources: { [MARKDOWN_ID]: "![asset](assets/image.png)\n\n$$x^2$$" },
    });

    expect(exported.svg).toContain("assets/image.png");
    expect(exported.svg).toContain("$$x^2$$");
  });

  it("uses the dark theme for standalone SVG and PNG source scenes", () => {
    const exported = exportPageToSvg({
      elements: page.slice(0, 1),
      markdownSources: { [MARKDOWN_ID]: "Dark export" },
      theme: "dark",
    });

    expect(exported.svg).toContain('fill="#080909"');
    expect(exported.svg).toContain("background:#222322");
    expect(exported.svg).toContain("color:#eceeea");
    expect(exported.svg).not.toContain("background:#fff;color:#27252b");
  });

  it("resolves each relevant image once for a selection or region", () => {
    const image = (id: string, letter: string, x: number): CanvasElement => ({
      kind: "image",
      id,
      position: [x, 0],
      z: 0,
      width: 50,
      height: 50,
      asset: `assets/${letter.repeat(64)}.png`,
    });
    const repeated = image("a", "a", 0);
    const elements = [repeated, image("b", "a", 60), image("c", "b", 1_000), ...page];

    expect(exportImageAssets(elements)).toEqual([
      `assets/${"a".repeat(64)}.png`,
      `assets/${"b".repeat(64)}.png`,
    ]);
    // The unselected image elsewhere on the page is never requested.
    expect(exportImageAssets(exportSceneElements(elements, new Set(["a", "b", SHAPE_ID])))).toEqual(
      [`assets/${"a".repeat(64)}.png`],
    );
    expect(
      exportSceneElements(elements, undefined, { x: 900, y: 0, width: 200, height: 100 }).map(
        (element) => element.id,
      ),
    ).toEqual(["c"]);
  });

  it("clips a region export while keeping a partly visible text-group frame", () => {
    const grouped = page.map((element) =>
      element.kind === "markdown" ? { ...element, textGroupId: TEXT_GROUP_ID } : element,
    );
    const exported = exportPageToSvg({
      elements: grouped,
      markdownSources: { [MARKDOWN_ID]: "Visible" },
      region: { x: 100, y: 0, width: 150, height: 80 },
    });

    expect(exported.svg).toContain(`id="text-group-${TEXT_GROUP_ID}"`);
    expect(exported.svg).toContain("<foreignObject");
    expect(exported.svg).toContain('fill="#38245f"');
    expect(exported.svg).not.toContain("#d9cff0");
  });

  it("rejects an oversized PNG before allocating a canvas", async () => {
    const exported = exportPageToSvg({
      elements: page,
      region: { x: 0, y: 0, width: MAX_PNG_EXPORT_EDGE + 1, height: 10 },
    });
    await expect(rasterizeSvgToPng(exported)).rejects.toThrow("too large to export");
    await expect(
      rasterizeSvgToPng(exportPageToSvg({ elements: page, scale: 40 })),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it("reads an imported Markdown file without rewriting its source", async () => {
    const source = "# Exact source\r\n\r\n![asset](assets/diagram.svg)\r\n";
    const imported = await readMarkdownFile({
      name: "note.md",
      text: () => Promise.resolve(source),
    });
    expect(imported).toBe(source);
  });

  it("rejects binary files as unsupported Markdown and tags unreadable files as storage", async () => {
    await expect(
      readMarkdownFile({ name: "photo.md", text: () => Promise.resolve("PNG\u0000\u0001") }),
    ).rejects.toMatchObject({ kind: "unsupported" });
    await expect(
      readMarkdownFile({ name: "gone.md", text: () => Promise.reject(new Error("NotReadable")) }),
    ).rejects.toMatchObject({ kind: "storage" });
  });

  describe("diagrams", () => {
    const matrix = instantiateDiagramPreset(diagramCatalogEntry("data-matrix")!, {
      parameters: { rows: 3, columns: 2 },
    });
    const attention = instantiateDiagramPreset(diagramCatalogEntry("rectangle")!, {
      label: "$\\mathrm{softmax}(QK^\\top)$",
      transform: [1, 0, 0, 1, 260, 10],
    });
    const diagram: DiagramDocument = applyDiagramCommand(
      { version: 1, items: [...matrix.items, ...attention.items] },
      {
        kind: "connect",
        ...diagramPresetConnection(diagramCatalogEntry("connector-arrow")!, {
          id: "flow",
          parentId: null,
          start: diagramFreeEndpoint(DIAGRAM_IDENTITY, [140, 40]),
          end: diagramFreeEndpoint(DIAGRAM_IDENTITY, [255, 40]),
        }),
      },
    );

    it("exports only the diagram, cropped to its native parts, with a chosen background", () => {
      const parts = diagramExportElements(diagram);
      const cells = matrix.items.filter(
        (item) => item.kind === "node" && item.geometry.kind === "rectangle",
      );
      expect(cells.length).toBeGreaterThanOrEqual(6);
      const exported = exportDiagramToSvg(diagram, { padding: 4 });
      const left = Math.min(...parts.map((part) => elementBounds(part).x));
      expect(exported.bounds.x).toBeCloseTo(left - 4);
      expect(exported.svg).toContain('<rect width="100%" height="100%" fill="#ffffff"/>');
      // Every native path is drawn: each matrix cell, the shape outline and the connector.
      const paths = parts.filter((part) => part.geometry.kind === "path");
      expect(exported.svg.match(/<path d=/g)).toHaveLength(paths.length);
      // The connector's end marker is a filled outline, not a renderer-specific SVG marker.
      expect(exported.svg).toMatch(/<polygon points="[^"]+" fill="#[0-9a-f]{6}"\/>/i);
      expect(exported.svg).not.toContain("<marker");
      expect(exported.svg).toContain('class="katex"');

      const transparent = exportDiagramToSvg(diagram, { background: null });
      expect(transparent.svg).not.toContain('height="100%" fill=');
    });

    it("matches the export of the placed notebook group", () => {
      const records = materializeNativeDiagram(diagram, [0, 0], {
        groupId: "group",
        revision: "revision",
        z: 0,
        createId: () => "member",
      });
      const placed = exportPageToSvg({ elements: records, padding: 8 });
      expect(exportDiagramToSvg(diagram).svg).toBe(placed.svg);
    });

    it("leaves scenes unchanged where no math stylesheet is available", async () => {
      const exported = exportDiagramToSvg(diagram);
      await expect(embedExportTypography(exported)).resolves.toBe(exported);
    });
  });
});
