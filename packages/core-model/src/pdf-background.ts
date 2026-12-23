import type { CanvasPageSize } from "./canonical-format.js";

export const PDF_COLOR_MODES = ["original", "inverted", "inverted-hue"] as const;

/** `inverted-hue` swaps light and dark but keeps colors near their original hue. */
export type PdfColorMode = (typeof PDF_COLOR_MODES)[number];

/** Stays below the 100 MB per-file limit of common Git hosts. */
export const MAX_PDF_BYTES = 50 * 1024 * 1024;
export const MAX_PDF_SHEETS = 500;
/** The widest margin on one side, as a percentage of the PDF width. */
export const MAX_PDF_MARGIN_PERCENT = 200;
/** PDF lengths are 72 units per inch; canvas pages are sized at 96. */
export const PDF_TO_CANVAS_SCALE = 96 / 72;

const MAX_PDF_CONTENT_LENGTH = 50_000;
const PDF_ASSET_PATTERN = /^assets\/[0-9a-f]{64}\.pdf$/;
const SLOT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A PDF drawn behind a discrete page stack. */
export interface PdfBackground {
  /** The original file, stored with the page. */
  readonly asset: string;
  readonly colorMode: PdfColorMode;
  /** Blank canvas left of the PDF area, in canvas units. */
  readonly marginLeft: number;
  /** Width of the area PDF pages are centered in; the rest of the sheet is the right margin. */
  readonly contentWidth: number;
  /** One-based PDF page numbers by page slot ID. Slots without an entry are blank sheets. */
  readonly sheets: Readonly<Record<string, number>>;
}

export function isPdfAssetPath(value: unknown): value is string {
  return typeof value === "string" && PDF_ASSET_PATTERN.test(value);
}

export function isPdfColorMode(value: unknown): value is PdfColorMode {
  return PDF_COLOR_MODES.some((mode) => mode === value);
}

/** The theme that stays readable on a PDF page's paper. */
export function pdfPaperTheme(mode: PdfColorMode): "light" | "dark" {
  return mode === "original" ? "light" : "dark";
}

/** Reports the first problem with a stored PDF background, or undefined when it is valid. */
export function pdfBackgroundProblem(
  value: unknown,
  canvasSize: unknown,
  canvasFlow: unknown,
): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "must be an object";
  }
  const pdf = value as Record<string, unknown>;
  const keys = ["asset", "colorMode", "contentWidth", "marginLeft", "sheets"];
  if (Object.keys(pdf).sort().join() !== keys.join()) return `must have exactly ${keys.join(", ")}`;
  if (!isPdfAssetPath(pdf.asset)) return "asset must be a page-local content-addressed PDF path";
  if (!isPdfColorMode(pdf.colorMode)) return "colorMode is unknown";
  if (canvasFlow !== "pages") return "requires discrete pages";
  const { marginLeft, contentWidth, sheets } = pdf;
  const width = (canvasSize as CanvasPageSize | undefined)?.width;
  if (
    typeof marginLeft !== "number" ||
    typeof contentWidth !== "number" ||
    typeof width !== "number" ||
    !(marginLeft >= 0) ||
    !(contentWidth > 0) ||
    !(marginLeft + contentWidth <= width)
  ) {
    return "PDF area must fit the page width";
  }
  if (typeof sheets !== "object" || sheets === null || Array.isArray(sheets)) {
    return "sheets must be an object";
  }
  const entries = Object.entries(sheets);
  if (
    entries.length === 0 ||
    entries.length > MAX_PDF_SHEETS ||
    entries.some(
      ([slot, page]) => !SLOT_ID_PATTERN.test(slot) || !Number.isSafeInteger(page) || page < 1,
    )
  ) {
    return "sheets must map page slots to PDF page numbers";
  }
  return undefined;
}

/**
 * Reads page numbers such as `1-5, 8` in ascending order without duplicates. Throws a message for
 * the person who typed it when the text is not a range within the document.
 */
export function parsePdfPageRange(text: string, pageCount: number): readonly number[] {
  if (text.trim() === "") throw new Error("Enter at least one page.");
  const pages = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^\s*(\d{1,7})(?:\s*[-–]\s*(\d{1,7}))?\s*$/.exec(part);
    if (match === null) throw new Error("Use page numbers and ranges, such as 1-5, 8.");
    const first = Number(match[1]);
    const last = match[2] === undefined ? first : Number(match[2]);
    if (first < 1 || last > pageCount || first > pageCount) {
      throw new Error(`Choose pages from 1 to ${pageCount}.`);
    }
    if (last < first) throw new Error("A range must start with its lower page number.");
    // Checked before expanding, so a huge range costs nothing.
    if (last - first >= MAX_PDF_SHEETS) throw new Error(tooManySheets());
    for (let page = first; page <= last; page += 1) pages.add(page);
    if (pages.size > MAX_PDF_SHEETS) throw new Error(tooManySheets());
  }
  return [...pages].sort((a, b) => a - b);
}

function tooManySheets(): string {
  return `Choose at most ${MAX_PDF_SHEETS} pages.`;
}

export interface PdfPageLayoutInput {
  /** The largest PDF page width and height, in canvas units. */
  readonly contentWidth: number;
  readonly contentHeight: number;
  /** Blank space on each side, as a percentage of the PDF width. */
  readonly marginLeftPercent: number;
  readonly marginRightPercent: number;
}

/** Sizes the shared sheet around the largest PDF page and its margins. */
export function pdfPageLayout(input: PdfPageLayoutInput): {
  readonly canvasSize: CanvasPageSize;
  readonly marginLeft: number;
  readonly contentWidth: number;
} {
  const { contentWidth, contentHeight, marginLeftPercent, marginRightPercent } = input;
  if (
    [contentWidth, contentHeight].some((length) => !(length > 0) || length > MAX_PDF_CONTENT_LENGTH)
  ) {
    throw new Error("The PDF page size is not supported");
  }
  if (
    [marginLeftPercent, marginRightPercent].some(
      (percent) => !(percent >= 0) || percent > MAX_PDF_MARGIN_PERCENT,
    )
  ) {
    throw new Error(`Margins must be from 0 to ${MAX_PDF_MARGIN_PERCENT}% of the PDF width`);
  }
  const width = Math.ceil(contentWidth);
  const marginLeft = Math.round((width * marginLeftPercent) / 100);
  const marginRight = Math.round((width * marginRightPercent) / 100);
  return {
    canvasSize: { width: marginLeft + width + marginRight, height: Math.ceil(contentHeight) },
    marginLeft,
    contentWidth: width,
  };
}
