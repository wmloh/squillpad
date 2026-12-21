import {
  DEFAULT_SOURCE_TAG_COLOR,
  SOURCE_TAG_COLORS,
  BOARD_CARD_LINE_HEIGHT,
  BOARD_CARD_PADDING_Y,
  BOARD_CHIP_GAP,
  BOARD_CHIP_HEIGHT,
  BOARD_CHIP_ROW_HEIGHT,
  BOARD_PADDING,
  BOARD_TITLE_HEIGHT,
  boardCardChipRows,
  boardColumnOverLimit,
  boardDoneColumnId,
  boardDueState,
  boardLayout,
  boundsOverlap,
  localIsoDate,
  DEFAULT_MARKDOWN_FONT_SIZE,
  wrapBoardCardTitle,
  elementBounds,
  isCurvedArrow,
  arrowCurve,
  shapeOutline,
  pathMarkerOutlines,
  pointShapeSvgPath,
  elementsByZ,
  nativeDiagramAdapter,
  projectDiagram,
  textBoxGroupBounds,
  type BoardCanvasRecord,
  type CanvasBounds,
  type CanvasElement,
  type DiagramDocument,
  type ImageCanvasRecord,
  type InkCanvasRecord,
  type ShapeCanvasRecord,
  type SourceTagCanvasRecord,
  type TagReferenceCanvasRecord,
  type TagLookup,
  tagElementSize,
} from "@squillpad/core-model";

import {
  fitNativeLabel,
  inlineCss,
  nativeLabelContentStyle,
  nativeLabelFrame,
  nativeLabelHtml,
} from "./native-shape-rendering";
import { blobDataUrl } from "./canvas-clipboard";
import { renderInkPath } from "./ink-engine";
import { TABLE_FILL_OPACITY, tableSvgParts } from "./drawing-tools";
import { CanvasOperationError, failAs } from "./canvas-operation-failure";

/** Largest PNG edge, in pixels, that export will allocate. */
export const MAX_PNG_EXPORT_EDGE = 16_384;
/** Largest PNG area, in pixels, that export will allocate. */
export const MAX_PNG_EXPORT_PIXELS = 8_192 * 8_192;

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XHTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

/** Options for a vector scene export. */
export interface SvgExportOptions {
  readonly elements: readonly CanvasElement[];
  readonly markdownSources?: Readonly<Record<string, string>>;
  readonly markdownHtml?: Readonly<Record<string, string>>;
  readonly imageSources?: Readonly<Record<string, string>>;
  readonly markdownFontSize?: number;
  readonly theme?: "light" | "dark";
  readonly tagLookup?: TagLookup;
  readonly pageId?: string;
  readonly selectedIds?: ReadonlySet<string>;
  readonly region?: CanvasBounds;
  readonly padding?: number;
  readonly background?: string | null;
  readonly scale?: number;
}

/** Options for a diagram-only export of its native projection. */
export interface DiagramExportOptions {
  /** A solid color, or `null` for a transparent background. Defaults to white paper. */
  readonly background?: string | null;
  readonly padding?: number;
  readonly scale?: number;
}

/** A serialized SVG plus the world-space region and raster dimensions it represents. */
export interface SvgExportResult {
  readonly svg: string;
  readonly bounds: CanvasBounds;
  readonly width: number;
  readonly height: number;
}

/** The result of rasterizing an SVG scene for an ordinary image application. */
export interface PngExportResult {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
}

/** Minimal file contract used by the browser Markdown importer. */
export interface MarkdownFileLike {
  readonly name: string;
  readonly text: () => Promise<string>;
}

/**
 * Returns the objects a selection or region export draws: the selection when given, limited to
 * objects that overlap an explicit region. Resolve images and Markdown for these objects only.
 */
export function exportSceneElements(
  elements: readonly CanvasElement[],
  selectedIds?: ReadonlySet<string>,
  region?: CanvasBounds,
): readonly CanvasElement[] {
  return elements.filter(
    (element) =>
      (selectedIds === undefined || selectedIds.has(element.id)) &&
      (region === undefined || boundsOverlap(elementBounds(element), region)),
  );
}

/** Lists each image asset the given objects reference once, in first-use order. */
export function exportImageAssets(elements: readonly CanvasElement[]): readonly string[] {
  return [
    ...new Set(elements.flatMap((element) => (element.kind === "image" ? [element.asset] : []))),
  ];
}

/** Rejects raster dimensions a browser canvas cannot reliably allocate, before allocating it. */
export function assertPngExportSize(width: number, height: number): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width > MAX_PNG_EXPORT_EDGE ||
    height > MAX_PNG_EXPORT_EDGE ||
    width * height > MAX_PNG_EXPORT_PIXELS
  ) {
    throw new RangeError(
      `A ${Math.ceil(width)}×${Math.ceil(height)} PNG is too large to export. Export a selection or the visible region instead.`,
    );
  }
}

/** Reads Markdown as text without normalizing syntax, line endings, or relative asset paths. */
export async function readMarkdownFile(file: MarkdownFileLike): Promise<string> {
  const text = await failAs("storage", file.text());
  // NUL characters do not occur in text documents and mark binary files chosen by mistake.
  if (text.includes("\u0000")) {
    throw new CanvasOperationError("unsupported", "The selected file contains binary data");
  }
  return text;
}

/**
 * Serializes selected or full-page canvas objects without changing their canonical coordinates.
 *
 * Markdown uses the supplied preview HTML. Where none is available, its original source is shown in
 * a readable `<pre>` fallback; this keeps math delimiters and unsupported Markdown visible rather
 * than silently dropping them. With an explicit region, objects outside it are omitted.
 */
export function exportPageToSvg(options: SvgExportOptions): SvgExportResult {
  const scale = positiveScale(options.scale ?? 1);
  const theme = options.theme ?? "light";
  const markdownFontSize = positiveNumber(options.markdownFontSize ?? DEFAULT_MARKDOWN_FONT_SIZE);
  const sourceElements = options.selectedIds
    ? options.elements.filter((element) => options.selectedIds?.has(element.id))
    : [...options.elements];
  const allTextGroups = textGroupFrames(sourceElements);
  const content = unionBounds([
    ...sourceElements.map(elementBounds),
    ...allTextGroups.map((group) => group.bounds),
  ]);
  const padding = Math.max(0, options.padding ?? 16);
  const bounds = options.region ?? paddedBounds(content, padding);
  const elements = elementsByZ(exportSceneElements(sourceElements, undefined, options.region));
  // Frames come from every grouped block, so a partly visible group keeps its full outline.
  const textGroups = allTextGroups.filter((group) => boundsOverlap(group.bounds, bounds));
  const width = Math.max(1, Math.ceil(bounds.width * scale));
  const height = Math.max(1, Math.ceil(bounds.height * scale));
  const markdownSources = options.markdownSources ?? {};
  const markdownHtml = options.markdownHtml ?? {};
  const imageSources = options.imageSources ?? {};
  const background =
    options.background === null
      ? ""
      : `<rect width="100%" height="100%" fill="${xmlAttribute(options.background ?? (theme === "dark" ? "#080909" : "#ffffff"))}"/>`;
  const scene = [
    ...textGroups.map((group) => serializeTextGroupFrame(group.id, group.bounds, bounds, theme)),
    ...elements.map((element) =>
      serializeElement(
        element,
        bounds,
        markdownSources,
        markdownHtml,
        imageSources,
        options.tagLookup,
        options.pageId,
        markdownFontSize,
      ),
    ),
  ].join("");

  return {
    svg: [
      `<svg xmlns="${SVG_NAMESPACE}" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">`,
      `<style>${exportStyles(theme, markdownFontSize)}</style>`,
      background,
      `<g transform="scale(${numberValue(scale)})">${scene}</g>`,
      "</svg>",
    ].join(""),
    bounds,
    width,
    height,
  };
}

/** The native shapes a diagram projects to, in paint order, as the notebook would store them. */
export function diagramExportElements(document: DiagramDocument): readonly ShapeCanvasRecord[] {
  return projectDiagram(document, [0, 0], nativeDiagramAdapter(document)).map((part, index) => ({
    kind: "shape",
    id: `diagram-part-${index}`,
    z: index,
    ...part.native,
  }));
}

/**
 * Serializes only a diagram, cropped to its content bounds. It uses the same native projection and
 * renderer as notebook exports, so geometry, markers and label fitting match the placed diagram.
 */
export function exportDiagramToSvg(
  document: DiagramDocument,
  options: DiagramExportOptions = {},
): SvgExportResult {
  return exportPageToSvg({
    elements: diagramExportElements(document),
    theme: "light",
    background: options.background === undefined ? "#ffffff" : options.background,
    padding: options.padding ?? 8,
    ...(options.scale === undefined ? {} : { scale: options.scale }),
  });
}

const KATEX_FAMILY = /^KaTeX_/;
const fontDataUrls = new Map<string, Promise<string>>();

/**
 * Makes math in an exported scene standalone. The page's KaTeX rules the scene uses are copied
 * into the SVG, and the KaTeX fonts they name are embedded as WOFF2 data URLs, so SVG files and
 * rasterized PNG and PDF pages keep their scientific typography. Scenes without math, or pages
 * without the KaTeX stylesheet, are returned unchanged.
 */
export async function embedExportTypography(exported: SvgExportResult): Promise<SvgExportResult> {
  if (typeof document === "undefined" || !/class="[^"]*\bkatex\b/.test(exported.svg))
    return exported;
  const used = new Set(
    [...exported.svg.matchAll(/class="([^"]*)"/g)].flatMap((match) => match[1]!.split(/\s+/)),
  );
  const rules: string[] = [];
  const families = new Set<string>();
  const faces: CSSFontFaceRule[] = [];
  for (const rule of documentCssRules()) {
    if (isRule(rule, "CSSFontFaceRule")) {
      if (KATEX_FAMILY.test(unquote(rule.style.getPropertyValue("font-family")))) faces.push(rule);
    } else if (isRule(rule, "CSSStyleRule") && /\.katex\b/.test(rule.selectorText)) {
      const applies = rule.selectorText
        .replace(/:not\([^)]*\)/g, "")
        .split(",")
        .some((selector) =>
          [...selector.matchAll(/\.([\w-]+)/g)].every(([, name]) => used.has(name!)),
        );
      if (!applies) continue;
      rules.push(rule.cssText);
      for (const family of rule.style.fontFamily.split(","))
        if (KATEX_FAMILY.test(unquote(family))) families.add(unquote(family));
    }
  }
  if (rules.length === 0) return exported;
  const fonts = await Promise.all(
    faces
      .filter((face) => families.has(unquote(face.style.getPropertyValue("font-family"))))
      .map(async (face) => {
        const source = woff2Source(face);
        if (source === undefined) return "";
        const data = await fontDataUrl(source);
        const property = (name: string) => face.style.getPropertyValue(name) || "normal";
        return `@font-face{font-family:${unquote(face.style.getPropertyValue("font-family"))};src:url(${data}) format("woff2");font-weight:${property("font-weight")};font-style:${property("font-style")}}`;
      }),
  );
  const css = [...fonts, ...rules].join("").replaceAll("]]>", "]]\\>");
  const at = exported.svg.indexOf("<style>");
  return {
    ...exported,
    svg: `${exported.svg.slice(0, at)}<style><![CDATA[${css}]]></style>${exported.svg.slice(at)}`,
  };
}

function documentCssRules(): CSSRule[] {
  const rules: CSSRule[] = [];
  const visit = (list: CSSRuleList) => {
    for (const rule of Array.from(list)) {
      if ("cssRules" in rule && !isRule(rule, "CSSStyleRule"))
        visit((rule as CSSGroupingRule).cssRules);
      else rules.push(rule);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      visit(sheet.cssRules);
    } catch {
      // Cross-origin stylesheets cannot be read; KaTeX is bundled with the application.
    }
  }
  return rules;
}

function isRule<T extends "CSSFontFaceRule" | "CSSStyleRule">(
  rule: CSSRule,
  name: T,
): rule is T extends "CSSFontFaceRule" ? CSSFontFaceRule : CSSStyleRule {
  const constructor = (globalThis as Record<string, unknown>)[name];
  return typeof constructor === "function" && rule instanceof constructor;
}

function unquote(value: string): string {
  return value.trim().replace(/^(['"])(.*)\1$/, "$2");
}

function woff2Source(face: CSSFontFaceRule): string | undefined {
  const source = face.style.getPropertyValue("src");
  const match = /url\(\s*(['"]?)([^'")]+)\1\s*\)\s*format\(\s*['"]?woff2/i.exec(source);
  if (match === null) return undefined;
  return new URL(match[2]!, face.parentStyleSheet?.href ?? document.baseURI).href;
}

function fontDataUrl(url: string): Promise<string> {
  let pending = fontDataUrls.get(url);
  if (pending === undefined) {
    pending = fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(`Export could not load the math font ${url}`);
        return response.blob();
      })
      .then((blob) => blobDataUrl(new Blob([blob], { type: "font/woff2" })));
    // A failed load can be retried by the next export.
    pending.catch(() => fontDataUrls.delete(url));
    fontDataUrls.set(url, pending);
  }
  return pending;
}

function textGroupFrames(elements: readonly CanvasElement[]) {
  const ids = new Set(
    elements.flatMap((element) =>
      element.kind === "markdown" && element.textGroupId !== undefined ? [element.textGroupId] : [],
    ),
  );
  return [...ids].flatMap((id) => {
    const bounds = textBoxGroupBounds(elements, id);
    return bounds === undefined ? [] : [{ bounds, id }];
  });
}

function serializeTextGroupFrame(
  id: string,
  frame: CanvasBounds,
  region: CanvasBounds,
  theme: "light" | "dark",
): string {
  const x = frame.x - region.x;
  const y = frame.y - region.y;
  const start = theme === "dark" ? "#536a60" : "#d8deea";
  const highlight = theme === "dark" ? "#b6e0c5" : "#89b9ef";
  return `<defs><linearGradient id="text-group-${id}" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="${start}" stop-opacity="0.38"/><stop offset="0.32" stop-color="${highlight}" stop-opacity="0.9"/><stop offset="0.7" stop-color="${start}" stop-opacity="0.42"/><stop offset="1" stop-color="${highlight}" stop-opacity="0.74"/></linearGradient><filter id="text-group-glow-${id}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs><rect x="${numberValue(x)}" y="${numberValue(y)}" width="${numberValue(frame.width)}" height="${numberValue(frame.height)}" rx="18" fill="none" stroke="url(#text-group-${id})" stroke-width="1.5" filter="url(#text-group-glow-${id})"/>`;
}

/** Converts a serialized SVG scene to a PNG in browsers that provide a canvas element. */
export async function rasterizeSvgToPng(
  exported: SvgExportResult,
  scale = 1,
): Promise<PngExportResult> {
  return rasterizeSvg(exported, scale, async (canvas) => ({
    blob: await canvasBlob(canvas),
    width: canvas.width,
    height: canvas.height,
  }));
}

/** Reads the same rendered scene as PNG export for lossless embedding in a PDF. */
export function rasterizeSvgToImageData(exported: SvgExportResult): Promise<ImageData> {
  return rasterizeSvg(exported, 1, (canvas, context) =>
    context.getImageData(0, 0, canvas.width, canvas.height),
  );
}

async function rasterizeSvg<T>(
  exported: SvgExportResult,
  scale: number,
  encode: (canvas: HTMLCanvasElement, context: CanvasRenderingContext2D) => T | Promise<T>,
): Promise<T> {
  const rasterScale = positiveScale(scale);
  const width = Math.max(1, Math.ceil(exported.width * rasterScale));
  const height = Math.max(1, Math.ceil(exported.height * rasterScale));
  assertPngExportSize(width, height);
  if (typeof document === "undefined" || typeof Image === "undefined") {
    throw new Error("PNG export requires a browser canvas");
  }
  const canvasSafeSvg = sanitizeSvgForCanvas(exported.svg, true);
  const url = URL.createObjectURL(new Blob([canvasSafeSvg], { type: "image/svg+xml" }));
  try {
    return await rasterizeSvgUrl(url, width, height, encode);
  } catch (error) {
    if (!isCanvasSecurityError(error)) throw error;

    // Retry through a data URL after removing every external resource for older engines.
    return await rasterizeSvgUrl(
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sanitizeSvgForCanvas(exported.svg, false))}`,
      width,
      height,
      encode,
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Starts a browser download for text, SVG, or PNG export data. */
export function downloadExport(
  filename: string,
  contents: string | Blob,
  mimeType = "application/octet-stream",
): void {
  if (typeof document === "undefined") return;
  const blob = typeof contents === "string" ? new Blob([contents], { type: mimeType }) : contents;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function serializeElement(
  element: CanvasElement,
  region: CanvasBounds,
  markdownSources: Readonly<Record<string, string>>,
  markdownHtml: Readonly<Record<string, string>>,
  imageSources: Readonly<Record<string, string>>,
  tagLookup: TagLookup | undefined,
  pageId: string | undefined,
  markdownFontSize: number,
): string {
  if (element.kind === "markdown") {
    return serializeMarkdown(
      element,
      region,
      markdownSources[element.id] ?? "",
      markdownHtml[element.id],
    );
  }
  if (element.kind === "image") return serializeImage(element, region, imageSources[element.asset]);
  if (element.kind === "ink") return serializeInk(element, region);
  if (element.kind === "board") return serializeBoard(element, region);
  if (element.kind === "source-tag" || element.kind === "tag-reference") {
    return serializeTag(element, region, tagLookup, pageId, markdownFontSize);
  }
  return serializeShape(element, region);
}

/** Draws the filled destination pill and the outlined reference pill. */
function serializeTag(
  element: SourceTagCanvasRecord | TagReferenceCanvasRecord,
  region: CanvasBounds,
  tagLookup: TagLookup | undefined,
  pageId: string | undefined,
  markdownFontSize: number,
): string {
  const { width, height } = tagElementSize(element);
  const x = element.position[0] - region.x;
  const y = element.position[1] - region.y;
  const n = numberValue;
  const rect = `x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n(height)}" rx="${n(height / 2)}"`;
  if (element.kind === "source-tag") {
    const color = SOURCE_TAG_COLORS[element.color ?? DEFAULT_SOURCE_TAG_COLOR];
    const iconX = element.header === undefined ? x + width / 2 : x + 27;
    const iconY = y + height / 2;
    const header =
      element.header === undefined
        ? ""
        : `<svg x="${n(x + 47)}" y="${n(y)}" width="${n(Math.max(0, width - 62))}" height="${n(height)}" overflow="hidden"><text class="tag-export-header" x="0" y="${n(height / 2 + markdownFontSize * 1.5 * 0.35)}">${escapeXml(element.header)}</text></svg>`;
    return `<g class="tag-export tag-export--source-tag"><title>Source tag #${escapeXml(element.tagId)}</title><rect ${rect} fill="${color}"/><g fill="none" stroke="white" stroke-width="1.8"><circle cx="${n(iconX)}" cy="${n(iconY)}" r="9"/><circle cx="${n(iconX)}" cy="${n(iconY)}" r="5"/></g><circle cx="${n(iconX)}" cy="${n(iconY)}" r="1.8" fill="white"/>${header}</g>`;
  }
  const resolution = tagLookup?.resolve(element.target, pageId);
  const resolved = resolution?.status === "resolved" ? resolution.tag : undefined;
  const color =
    resolved === undefined
      ? undefined
      : SOURCE_TAG_COLORS[resolved.color ?? DEFAULT_SOURCE_TAG_COLOR];
  const tint =
    color === undefined ? "" : ` style="fill:${color};fill-opacity:0.13;stroke:${color}"`;
  return `<g class="tag-export tag-export--tag-reference"><rect class="tag-export-pill" ${rect}${tint}/><text class="tag-export-target" x="${n(x + 12)}" y="${n(y + height / 2 + 4.5)}">${escapeXml(resolved?.header ?? element.target)}</text></g>`;
}

/** Draws a board from its shared layout so the export matches the canvas and the minimap. */
function serializeBoard(element: BoardCanvasRecord, region: CanvasBounds): string {
  const layout = boardLayout(element);
  const today = localIsoDate();
  const doneColumnId = boardDoneColumnId(element);
  const x = element.position[0] - region.x;
  const y = element.position[1] - region.y;
  const rect = (
    className: string,
    box: { x: number; y: number; width: number; height: number },
    radius: number,
  ) =>
    `<rect class="${className}" x="${numberValue(box.x)}" y="${numberValue(box.y)}" width="${numberValue(box.width)}" height="${numberValue(box.height)}" rx="${radius}"/>`;
  const text = (className: string, left: number, baseline: number, value: string) =>
    `<text class="${className}" x="${numberValue(left)}" y="${numberValue(baseline)}">${escapeXml(value)}</text>`;
  const parts = [
    rect("board-export", { x: 0, y: 0, width: layout.width, height: layout.height }, 10),
    text(
      "board-export-title",
      BOARD_PADDING + 4,
      BOARD_PADDING + BOARD_TITLE_HEIGHT / 2 + 6,
      element.title,
    ),
  ];
  for (const column of layout.columns) {
    parts.push(rect("board-export-column", column, 8));
    const done = column.id === doneColumnId;
    parts.push(
      text(
        "board-export-column-name",
        column.x + 12,
        column.y + 25,
        `${done ? "✓ " : ""}${column.column.name}`,
      ),
    );
    if (column.column.wipLimit !== undefined) {
      const over = boardColumnOverLimit(column.column, column.cards.length);
      parts.push(
        `<text class="board-export-column-name${over ? " is-over" : ""}" x="${numberValue(column.x + column.width - 12)}" y="${numberValue(column.y + 25)}" text-anchor="end">${column.cards.length}/${column.column.wipLimit}</text>`,
      );
    }
    for (const card of column.cards) {
      parts.push(rect("board-export-card", card, 6));
      wrapBoardCardTitle(card.card.title).forEach((line, index) => {
        parts.push(
          text(
            "board-export-card-title",
            card.x + 12,
            card.y + BOARD_CARD_PADDING_Y + 15 + index * BOARD_CARD_LINE_HEIGHT,
            line,
          ),
        );
      });
      if (card.card.color !== undefined) {
        parts.push(
          `<rect x="${numberValue(card.x)}" y="${numberValue(card.y + 3)}" width="4" height="${numberValue(card.height - 6)}" rx="2" fill="${card.card.color}"/>`,
        );
      }
      const chipTop = card.y + BOARD_CARD_PADDING_Y + card.lines * BOARD_CARD_LINE_HEIGHT;
      boardCardChipRows(element, card.card).forEach((row, rowIndex) => {
        const top = chipTop + rowIndex * BOARD_CHIP_ROW_HEIGHT + BOARD_CHIP_GAP;
        for (const chip of row) {
          const left = card.x + 13 + chip.x;
          const dueState =
            chip.due === undefined || done ? undefined : boardDueState(chip.due, today);
          const state = dueState === undefined ? "" : ` is-${dueState}`;
          // Like the card face: priority, labels and urgent due dates are filled, the rest plain.
          const filled =
            chip.kind === "priority" ||
            chip.color !== undefined ||
            dueState === "soon" ||
            dueState === "overdue";
          if (chip.kind === "assignee") {
            parts.push(
              `<circle class="board-export-chip" cx="${numberValue(left + chip.width / 2)}" cy="${numberValue(top + BOARD_CHIP_HEIGHT / 2)}" r="${numberValue(BOARD_CHIP_HEIGHT / 2)}"/>`,
            );
          } else if (filled) {
            parts.push(
              `<rect class="board-export-chip${state}" x="${numberValue(left)}" y="${numberValue(top)}" width="${numberValue(chip.width)}" height="${BOARD_CHIP_HEIGHT}" rx="4"/>`,
            );
          }
          const dotOnly = chip.color !== undefined && chip.text.length === 0;
          if (chip.color !== undefined) {
            parts.push(
              `<circle cx="${numberValue(dotOnly ? left + chip.width / 2 : left + 9)}" cy="${numberValue(top + BOARD_CHIP_HEIGHT / 2)}" r="4" fill="${chip.color}"/>`,
            );
          }
          const label = chip.text || (chip.kind === "notes" ? "✎" : "");
          if (label.length > 0) {
            const centered = chip.kind === "priority" || chip.kind === "assignee";
            const x = centered ? left + 3 : left + (chip.color !== undefined ? 17 : filled ? 4 : 2);
            parts.push(text("board-export-chip-text", x, top + 13, label));
          }
        }
      });
      if (card.card.pageId !== undefined) {
        parts.push(
          text(
            "board-export-card-link",
            card.x + 12,
            card.y + card.height - BOARD_CARD_PADDING_Y - 3,
            "↗ Linked page",
          ),
        );
      }
    }
  }
  const scale =
    element.scale === undefined || element.scale === 1 ? "" : ` scale(${element.scale})`;
  return `<g transform="translate(${numberValue(x)} ${numberValue(y)})${scale}">${parts.join("")}</g>`;
}

function serializeMarkdown(
  element: CanvasElement & { readonly kind: "markdown" },
  region: CanvasBounds,
  source: string,
  renderedHtml: string | undefined,
): string {
  const x = element.position[0] - region.x;
  const y = element.position[1] - region.y;
  const content =
    renderedHtml === undefined
      ? `<pre class="markdown-export-source">${escapeXml(source)}</pre>`
      : `<div class="markdown-export-content">${normalizeForeignObjectHtml(renderedHtml)}</div>`;
  return `<foreignObject x="${numberValue(x)}" y="${numberValue(y)}" width="${numberValue(element.width)}" height="${numberValue(element.height)}"><div xmlns="${XHTML_NAMESPACE}" class="markdown-export-block">${content}</div></foreignObject>`;
}

function serializeInk(element: InkCanvasRecord, region: CanvasBounds): string {
  const bounds = elementBounds(element);
  const x = bounds.x - region.x;
  const y = bounds.y - region.y;
  const path = renderInkPath(element, bounds);
  return `<path transform="translate(${numberValue(x)} ${numberValue(y)})" d="${xmlAttribute(path)}" fill="${xmlAttribute(element.style.color)}" opacity="${numberValue(element.style.opacity)}"/>`;
}

function serializeImage(element: ImageCanvasRecord, region: CanvasBounds, source?: string): string {
  const x = element.position[0] - region.x;
  const y = element.position[1] - region.y;
  return `<image x="${numberValue(x)}" y="${numberValue(y)}" width="${numberValue(element.width)}" height="${numberValue(element.height)}" href="${xmlAttribute(source ?? element.asset)}" preserveAspectRatio="none"/>`;
}

function serializeShape(element: ShapeCanvasRecord, region: CanvasBounds): string {
  const bounds = elementBounds(element);
  const x = bounds.x - region.x;
  const y = bounds.y - region.y;
  const style = element.style;
  const geometry = element.geometry;
  const dash = style.dash?.length ? ` stroke-dasharray="${style.dash.join(" ")}"` : "";
  if (geometry.kind === "polygon" || geometry.kind === "path") {
    const pointShape = { ...element, geometry };
    const fill =
      geometry.kind === "path" && !geometry.closed ? "none" : (style.fillColor ?? "none");
    const markers = pathMarkerOutlines(pointShape)
      .map(
        (points) =>
          `<polygon points="${points.map((p) => `${numberValue(p.x - region.x)},${numberValue(p.y - region.y)}`).join(" ")}" fill="${xmlAttribute(style.strokeColor)}"/>`,
      )
      .join("");
    return `<g opacity="${style.opacity}"><path d="${pointShapeSvgPath(pointShape, region)}" fill="${xmlAttribute(fill)}" stroke="${xmlAttribute(style.strokeColor)}" stroke-width="${style.strokeWidth}"${dash} stroke-linejoin="round" stroke-linecap="round"/>${markers}</g>`;
  }
  if (geometry.kind === "label") {
    const frame = nativeLabelFrame(geometry, element.position, bounds);
    const { text } = geometry;
    const layout = frame.bounds;
    const html = nativeLabelHtml(text.source);
    const contentStyle = nativeLabelContentStyle(text);
    let fontSize = text.fontSize;
    let overflow = false;
    if (typeof document !== "undefined" && document.body) {
      const measurement = document.createElement("div");
      measurement.style.cssText = `${inlineCss(contentStyle)};position:fixed;visibility:hidden;width:${layout.width}px;left:-100000px;top:0`;
      measurement.innerHTML = html;
      document.body.append(measurement);
      try {
        overflow = fitNativeLabel(measurement, text, layout.width, layout.height);
        fontSize = Number.parseFloat(measurement.style.fontSize);
      } finally {
        measurement.remove();
      }
    }
    const rotate = frame.rotation
      ? ` transform="rotate(${frame.rotation} ${frame.center.x} ${frame.center.y})"`
      : "";
    return `<g transform="translate(${x} ${y})" opacity="${style.opacity}"><g${rotate}><foreignObject x="${layout.x}" y="${layout.y}" width="${layout.width}" height="${layout.height}"><div xmlns="${XHTML_NAMESPACE}" style="width:100%;height:100%;display:flex;flex-direction:column;justify-content:${overflow ? "start" : "center"};overflow:hidden"><div style="${xmlAttribute(inlineCss({ ...contentStyle, fontSize }))}">${normalizeForeignObjectHtml(html)}</div></div></foreignObject>${overflow ? `<text x="${layout.x + layout.width}" y="${layout.y + layout.height}" text-anchor="end" font-size="${Math.min(text.fontSize, 14)}" fill="${text.color}">…</text>` : ""}</g></g>`;
  }
  if (geometry.kind === "line" || geometry.kind === "arrow") {
    const marker =
      geometry.kind === "arrow"
        ? `<defs><marker id="export-arrow-${element.id}" markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto" markerUnits="strokeWidth"><path d="M 0 0 L 5 2.5 L 0 5 Z" fill="${xmlAttribute(style.strokeColor)}"/></marker></defs>`
        : "";
    if (isCurvedArrow(element)) {
      const { start, control, end } = arrowCurve(element);
      const point = (value: { x: number; y: number }) =>
        `${numberValue(value.x - bounds.x)} ${numberValue(value.y - bounds.y)}`;
      return `<g transform="translate(${numberValue(x)} ${numberValue(y)})">${marker}<path d="M ${point(start)} Q ${point(control)} ${point(end)}" fill="none" stroke="${xmlAttribute(style.strokeColor)}" stroke-width="${numberValue(style.strokeWidth)}"${dash} stroke-linecap="round" opacity="${numberValue(style.opacity)}" marker-end="url(#export-arrow-${element.id})"/></g>`;
    }
    return `<g transform="translate(${numberValue(x)} ${numberValue(y)})">${marker}<line x1="${numberValue(element.position[0] + geometry.start[0] - bounds.x)}" y1="${numberValue(element.position[1] + geometry.start[1] - bounds.y)}" x2="${numberValue(element.position[0] + geometry.end[0] - bounds.x)}" y2="${numberValue(element.position[1] + geometry.end[1] - bounds.y)}" stroke="${xmlAttribute(style.strokeColor)}" stroke-width="${numberValue(style.strokeWidth)}"${dash} opacity="${numberValue(style.opacity)}"${geometry.kind === "arrow" ? ` marker-end="url(#export-arrow-${element.id})"` : ""}/></g>`;
  }
  const fill = style.fillColor === null ? "none" : xmlAttribute(style.fillColor);
  if (geometry.kind === "table") {
    // Group opacity keeps crossing borders from darkening where they overlap.
    const parts = tableSvgParts({ ...element, geometry }, region)
      .map((part) =>
        part.kind === "rect"
          ? `<rect x="${numberValue(part.x)}" y="${numberValue(part.y)}" width="${numberValue(part.width)}" height="${numberValue(part.height)}"${part.radius > 0 ? ` rx="${numberValue(part.radius)}"` : ""} fill="${fill}" fill-opacity="${TABLE_FILL_OPACITY}"/>`
          : `<line x1="${numberValue(part.x1)}" y1="${numberValue(part.y1)}" x2="${numberValue(part.x2)}" y2="${numberValue(part.y2)}"/>`,
      )
      .join("");
    return `<g stroke="${xmlAttribute(style.strokeColor)}" stroke-width="${numberValue(style.strokeWidth)}"${dash} opacity="${numberValue(style.opacity)}">${parts}</g>`;
  }
  const paint = `fill="${fill}" stroke="${xmlAttribute(style.strokeColor)}" stroke-width="${numberValue(style.strokeWidth)}" opacity="${numberValue(style.opacity)}"${dash}`;
  if (geometry.kind === "triangle") {
    const points = shapeOutline(element)
      .map((point) => `${numberValue(point.x - region.x)},${numberValue(point.y - region.y)}`)
      .join(" ");
    return `<polygon points="${points}" stroke-linejoin="round" ${paint}/>`;
  }
  const left = element.position[0] - region.x;
  const top = element.position[1] - region.y;
  const rotation = geometry.rotation ?? 0;
  const transform =
    rotation === 0
      ? ""
      : ` transform="rotate(${numberValue(rotation)} ${numberValue(left + geometry.width / 2)} ${numberValue(top + geometry.height / 2)})"`;
  if (geometry.kind === "rectangle") {
    return `<rect x="${numberValue(left + style.strokeWidth / 2)}" y="${numberValue(top + style.strokeWidth / 2)}" width="${numberValue(Math.max(0, geometry.width - style.strokeWidth))}" height="${numberValue(Math.max(0, geometry.height - style.strokeWidth))}"${geometry.radius === undefined ? "" : ` rx="${numberValue(geometry.radius)}"`}${transform} ${paint}/>`;
  }
  return `<ellipse cx="${numberValue(left + geometry.width / 2)}" cy="${numberValue(top + geometry.height / 2)}" rx="${numberValue(Math.max(0, geometry.width - style.strokeWidth) / 2)}" ry="${numberValue(Math.max(0, geometry.height - style.strokeWidth) / 2)}"${transform} ${paint}/>`;
}

function unionBounds(bounds: readonly CanvasBounds[]): CanvasBounds | undefined {
  if (bounds.length === 0) return undefined;
  const minX = Math.min(...bounds.map((value) => value.x));
  const minY = Math.min(...bounds.map((value) => value.y));
  const maxX = Math.max(...bounds.map((value) => value.x + value.width));
  const maxY = Math.max(...bounds.map((value) => value.y + value.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function paddedBounds(bounds: CanvasBounds | undefined, padding: number): CanvasBounds {
  if (bounds === undefined) return { x: 0, y: 0, width: 1, height: 1 };
  return {
    x: bounds.x - padding,
    y: bounds.y - padding,
    width: Math.max(1, bounds.width + padding * 2),
    height: Math.max(1, bounds.height + padding * 2),
  };
}

function exportStyles(theme: "light" | "dark", markdownFontSize: number): string {
  const colors =
    theme === "dark"
      ? {
          blockBackground: "#222322",
          blockBorder: "#3e433f",
          codeBackground: "#282b29",
          link: "#afd0bb",
          muted: "#a4a7a1",
          tableBorder: "#3a3d39",
          text: "#eceeea",
          quoteBorder: "#80ae96",
          callouts: {
            note: "126 167 239",
            tip: "108 197 150",
            important: "184 151 239",
            warning: "224 170 75",
            caution: "240 138 152",
          },
        }
      : {
          blockBackground: "#fff",
          blockBorder: "#d2dbd5",
          codeBackground: "#eef3ef",
          link: "#2a6247",
          muted: "#59645c",
          tableBorder: "#d3dbd5",
          text: "#242826",
          quoteBorder: "#b4cebd",
          callouts: {
            note: "47 98 184",
            tip: "29 122 76",
            important: "115 70 181",
            warning: "148 96 0",
            caution: "180 35 53",
          },
        };
  const tag =
    theme === "dark"
      ? {
          pill: "#24302a",
          border: "#6f9a83",
          text: "#cfe3d6",
        }
      : {
          pill: "#e4efe8",
          border: "#6f9a83",
          text: "#1e4534",
        };
  const board =
    theme === "dark"
      ? {
          surface: "#1b1d1c",
          column: "#252826",
          card: "#2f3330",
          border: "#3e433f",
          chip: "#3a3f3b",
          soon: "#5a4a1c",
          overdue: "#5c2a2a",
        }
      : {
          surface: "#f3f5f4",
          column: "#e7ecea",
          card: "#ffffff",
          border: "#d2dbd5",
          chip: "#eef2f0",
          soon: "#fbecc4",
          overdue: "#f8d7d7",
        };
  return [
    `.tag-export-pill{fill:${tag.pill};stroke:${tag.border};stroke-width:1.5}`,
    `.tag-export-header,.tag-export-target{font-family:Inter,ui-sans-serif,system-ui,sans-serif}.tag-export-header{font-size:${numberValue(markdownFontSize * 1.5)}px;font-weight:700;fill:white}.tag-export-target{font-size:13px;font-weight:600;fill:${tag.text}}`,
    `.board-export{fill:${board.surface};stroke:${board.border}}.board-export-column{fill:${board.column}}.board-export-card{fill:${board.card};stroke:${board.border}}`,
    `.board-export-title,.board-export-column-name,.board-export-card-title,.board-export-card-link{font-family:Inter,ui-sans-serif,system-ui,sans-serif;fill:${colors.text}}.board-export-title{font-size:16px;font-weight:650}.board-export-column-name{font-size:13px;font-weight:650}.board-export-card-title{font-size:14px}.board-export-card-link{font-size:12px;fill:${colors.link}}`,
    `.board-export-chip{fill:${board.chip}}.board-export-chip.is-soon{fill:${board.soon}}.board-export-chip.is-overdue{fill:${board.overdue}}.board-export-chip-text{font-family:Inter,ui-sans-serif,system-ui,sans-serif;font-size:11px;fill:${colors.text}}.board-export-column-name.is-over{fill:rgb(${colors.callouts.caution})}`,
    `.markdown-export-block{box-sizing:border-box;width:100%;height:100%;padding:13px;border:1px solid ${colors.blockBorder};border-radius:4px;background:${colors.blockBackground};color:${colors.text};font:400 ${numberValue(markdownFontSize)}px/1.5 Inter,ui-sans-serif,system-ui,sans-serif;overflow:hidden;--markdown-export-mono:ui-monospace,SFMono-Regular,Consolas,monospace}`,
    ".markdown-export-content{overflow:hidden;overflow-wrap:anywhere}",
    ".markdown-export-content>:first-child{margin-top:0}.markdown-export-content>:last-child{margin-bottom:0}",
    `.markdown-export-content pre,.markdown-export-content code{font-family:var(--markdown-export-mono);background:${colors.codeBackground};border-radius:3px}.markdown-export-content pre{padding:10px;white-space:pre-wrap;overflow-wrap:anywhere}.markdown-export-content code{padding:1px 3px}.markdown-export-content pre code{padding:0}`,
    `.markdown-export-content blockquote{margin-left:0;padding-left:10px;border-left:3px solid ${colors.quoteBorder};color:${colors.muted}}.markdown-export-content a{color:${colors.link}}.markdown-export-content table{width:100%;border-collapse:collapse}.markdown-export-content th,.markdown-export-content td{padding:4px 7px;border:1px solid ${colors.tableBorder};text-align:left}`,
    ".markdown-export-content blockquote.markdown-callout{padding:7px 12px;border-radius:0 5px 5px 0;color:inherit}.markdown-export-content .markdown-callout>:first-child{margin-top:0}.markdown-export-content .markdown-callout>:last-child{margin-bottom:0}.markdown-export-content .markdown-callout__title{display:flex;align-items:center;gap:0.4em;margin-bottom:0;font-weight:600}.markdown-export-content .markdown-callout__title+*{margin-top:5px}.markdown-export-content .markdown-callout__icon{flex:none;width:1.05em;height:1.05em}",
    ...Object.entries(colors.callouts).map(
      ([kind, rgb]) =>
        `.markdown-export-content blockquote[data-markdown-callout="${kind}"]{border-left-color:rgb(${rgb});background:rgb(${rgb} / 10%)}.markdown-export-content [data-markdown-callout="${kind}"]>.markdown-callout__title{color:rgb(${rgb})}`,
    ),
    ".markdown-export-source{box-sizing:border-box;width:100%;height:100%;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;overflow:hidden;font:16px/1.5 var(--markdown-export-mono)}",
    // Markdown math is sized like its text; label math keeps KaTeX's own size, as on the canvas.
    ".markdown-export-content .katex{font-size:1em;line-height:1.2}.markdown-export-content .katex-display{display:block;margin:1em 0;overflow:hidden;text-align:center}.markdown-export-content .katex-display>.katex{display:inline-block}.katex-error{color:#a3203e}",
  ].join("");
}

function normalizeForeignObjectHtml(html: string): string {
  return html
    .replaceAll("&nbsp;", "&#160;")
    .replaceAll("&copy;", "&#169;")
    .replaceAll("&times;", "&#215;")
    .replace(
      /<(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)(\b[^>]*)>/gi,
      (match: string, tag: string, attributes: string) =>
        match.endsWith("/>") ? match : `<${tag}${attributes} />`,
    );
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function xmlAttribute(value: string): string {
  return escapeXml(value);
}

function numberValue(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function positiveScale(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 1;
}

function positiveNumber(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MARKDOWN_FONT_SIZE;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("PNG export could not decode the SVG scene"));
    image.src = url;
  });
}

async function rasterizeSvgUrl<T>(
  url: string,
  width: number,
  height: number,
  encode: (canvas: HTMLCanvasElement, context: CanvasRenderingContext2D) => T | Promise<T>,
): Promise<T> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("PNG export could not create a 2D canvas");
  const image = await loadImage(url);
  // Decoding first lets embedded fonts settle before the scene is drawn.
  await image.decode?.().catch(() => undefined);
  context.drawImage(image, 0, 0, width, height);
  return encode(canvas, context);
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) reject(new Error("PNG export could not encode the canvas"));
      else resolve(blob);
    }, "image/png");
  });
}

function sanitizeSvgForCanvas(svg: string, preserveSameOriginResources: boolean): string {
  if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") {
    return stripExternalResourceTags(svg);
  }

  const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
  if (parsed.querySelector("parsererror") !== null) return stripExternalResourceTags(svg);

  for (const resource of parsed.querySelectorAll(
    "img, image, video, audio, iframe, object, embed, link",
  )) {
    const source =
      resource.getAttribute("src") ??
      resource.getAttribute("href") ??
      resource.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    if (source === null || !isCanvasSafeResource(source, preserveSameOriginResources)) {
      resource.remove();
    }
  }
  for (const element of parsed.querySelectorAll("[style]")) {
    if (/\burl\s*\(/i.test(element.getAttribute("style") ?? "")) {
      element.removeAttribute("style");
    }
  }
  // Embedded data URLs, such as math fonts, cannot taint the canvas; other URLs are removed.
  for (const style of parsed.querySelectorAll("style")) {
    if (/\burl\s*\(\s*(?!['"]?data:)/i.test(style.textContent ?? "")) style.remove();
  }
  return new XMLSerializer().serializeToString(parsed.documentElement);
}

function isCanvasSafeResource(source: string, preserveSameOriginResources: boolean): boolean {
  if (/^data:image\/(?:png|jpe?g|gif|webp);/i.test(source)) return true;
  if (!preserveSameOriginResources) return false;
  try {
    const resolved = new URL(source, document.baseURI);
    return resolved.origin === window.location.origin;
  } catch {
    return false;
  }
}

function stripExternalResourceTags(svg: string): string {
  return svg.replace(
    /<(img|image|video|audio|iframe|object|embed|link)\b[^>]*(?:\/?>[\s\S]*?<\/\1\s*>|\/?>)/gi,
    "",
  );
}

function isCanvasSecurityError(error: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" &&
      error instanceof DOMException &&
      error.name === "SecurityError") ||
    (error instanceof Error && /tainted|origin-clean|securityerror/i.test(error.message))
  );
}
