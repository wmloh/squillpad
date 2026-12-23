import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  pageIndexesInSpan,
  pageRectangle,
  pdfPaperTheme,
  type CanvasPageLayout,
  type CanvasPageSize,
  type PageManifest,
  type PdfBackground,
  type PdfColorMode,
} from "@squillpad/core-model";
import type { CanvasPaper, CanvasPaperView } from "@squillpad/ui";

import { acquirePdf, type PdfDocument, type PdfRegion } from "./pdf-document";

/** Largest whole-page drawing; beyond it only the visible part is drawn at full resolution. */
const PAGE_PIXELS = 4_000_000;
const REDRAW_DELAY_MS = 140;

type PdfState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly document: PdfDocument }
  | { readonly status: "failed" };

/** Builds the canvas backdrop for a page with a PDF, or undefined for other pages. */
export function usePdfPaper(
  manifest: PageManifest | undefined,
  slots: readonly string[] | undefined,
  loadAsset: (asset: string) => Promise<Blob>,
): CanvasPaper | undefined {
  const pdf = manifest?.pdf;
  const canvasSize = manifest?.canvasSize;
  const pageId = manifest?.id;
  const asset = pdf?.asset;
  const loadRef = useRef(loadAsset);
  loadRef.current = loadAsset;
  const key = asset === undefined ? undefined : `${pageId}/${asset}`;
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly state: PdfState }>();
  useEffect(() => {
    if (key === undefined || asset === undefined) return;
    let current = true;
    const { document, release } = acquirePdf(key, () => loadRef.current(asset));
    document.then(
      (opened) => {
        if (current) setLoaded({ key, state: { status: "ready", document: opened } });
      },
      () => {
        if (current) setLoaded({ key, state: { status: "failed" } });
      },
    );
    return () => {
      current = false;
      setLoaded(undefined);
      release();
    };
  }, [asset, key]);
  return useMemo(() => {
    if (pdf === undefined || canvasSize === undefined) return undefined;
    const state: PdfState =
      loaded !== undefined && loaded.key === key ? loaded.state : { status: "loading" };
    return {
      theme: pdfPaperTheme(pdf.colorMode),
      contentSlots: new Set(Object.keys(pdf.sheets)),
      render: (view) => (
        <PdfPaper state={state} pdf={pdf} canvasSize={canvasSize} slots={slots ?? []} view={view} />
      ),
    };
  }, [canvasSize, key, loaded, pdf, slots]);
}

function PdfPaper({
  state,
  pdf,
  canvasSize,
  slots,
  view: { camera, viewport },
}: {
  readonly state: PdfState;
  readonly pdf: PdfBackground;
  readonly canvasSize: CanvasPageSize;
  readonly slots: readonly string[];
  readonly view: CanvasPaperView;
}) {
  if (slots.length === 0) return null;
  const layout: CanvasPageLayout = { size: canvasSize, flow: "pages", pageCount: slots.length };
  const top = -camera.y / camera.zoom;
  const height = viewport.height / camera.zoom;
  // Half a viewport ahead on each side, so ordinary scrolling reaches sheets already drawn.
  const [first, last] = pageIndexesInSpan(layout, top - height / 2, top + height * 1.5);
  return slots.slice(first, last + 1).map((slot, offset) => {
    const sheet = pageRectangle(layout, first + offset);
    const page = pdf.sheets[slot];
    return (
      <div
        key={slot}
        className="pdf-sheet"
        data-theme={pdfPaperTheme(pdf.colorMode)}
        style={{
          transform: `translate(${camera.x}px, ${camera.y + sheet.y * camera.zoom}px)`,
          width: sheet.width * camera.zoom,
          height: sheet.height * camera.zoom,
        }}
      >
        {page !== undefined &&
          (state.status === "ready" ? (
            <PdfPage
              document={state.document}
              page={page}
              colorMode={pdf.colorMode}
              area={{ x: pdf.marginLeft, width: pdf.contentWidth, height: sheet.height }}
              zoom={camera.zoom}
              visible={{
                x: -camera.x / camera.zoom,
                y: top - sheet.y,
                width: viewport.width / camera.zoom,
                height,
              }}
            />
          ) : (
            <p className="pdf-sheet__status">
              {state.status === "loading"
                ? "Loading PDF…"
                : "The PDF could not be loaded. Reopen this page to try again."}
            </p>
          ))}
      </div>
    );
  });
}

/** One PDF page centered at true size in its sheet's PDF area. */
export function PdfPage({
  document,
  page,
  colorMode,
  area,
  zoom,
  visible,
}: {
  readonly document: PdfDocument;
  readonly page: number;
  readonly colorMode: PdfColorMode;
  readonly area: { readonly x: number; readonly width: number; readonly height: number };
  /** Screen pixels per canvas unit. */
  readonly zoom: number;
  /** The part of the sheet on screen, in canvas units; omit when the whole sheet is shown. */
  readonly visible?: PdfRegion;
}) {
  const [size, setSize] = useState<{ readonly width: number; readonly height: number }>();
  const [failed, setFailed] = useState(false);
  const wholeRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let current = true;
    setSize(undefined);
    setFailed(false);
    document.pageSize(page).then(
      (next) => {
        if (current) setSize(next);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [document, page]);

  const x = size === undefined ? 0 : area.x + (area.width - size.width) / 2;
  const y = size === undefined ? 0 : (area.height - size.height) / 2;
  const screenScale = zoom * (globalThis.devicePixelRatio || 1);
  const wholeLimit = size === undefined ? 1 : Math.sqrt(PAGE_PIXELS / (size.width * size.height));
  // Half-octave steps keep small zoom changes from redrawing the page.
  const wholeScale = Math.min(wholeLimit, 2 ** (Math.ceil(Math.log2(screenScale) * 2) / 2));
  const whole = useMemo(() => (size === undefined ? undefined : { x: 0, y: 0, ...size }), [size]);
  usePdfDrawing(wholeRef, document, page, size, whole, wholeScale, setFailed);

  const detail =
    size === undefined || visible === undefined || screenScale <= wholeScale * 1.05
      ? undefined
      : intersect({ ...visible, x: visible.x - x, y: visible.y - y }, size);
  usePdfDrawing(detailRef, document, page, size, detail, screenScale, setFailed);

  if (failed) return <p className="pdf-sheet__status">PDF page {page} could not be drawn.</p>;
  if (size === undefined) return null;
  return (
    <div
      className="pdf-page"
      role="img"
      aria-label={`PDF page ${page}`}
      data-pdf-colors={colorMode}
      style={{
        left: x * zoom,
        top: y * zoom,
        width: size.width * zoom,
        height: size.height * zoom,
      }}
    >
      <div ref={wholeRef} />
      <div ref={detailRef} />
    </div>
  );
}

/**
 * Keeps a layer showing a region of a PDF page. The previous drawing stays, stretched into place,
 * until the next one is complete, so zooming and panning never flash an empty page.
 */
function usePdfDrawing(
  layerRef: RefObject<HTMLDivElement | null>,
  document: PdfDocument,
  page: number,
  size: { readonly width: number; readonly height: number } | undefined,
  region: PdfRegion | undefined,
  scale: number,
  onFailedChange: (failed: boolean) => void,
) {
  const { x, y, width, height } = region ?? { x: 0, y: 0, width: 0, height: 0 };
  useEffect(() => {
    const layer = layerRef.current;
    if (layer === null || size === undefined) return;
    if (width <= 0 || height <= 0) {
      layer.replaceChildren();
      return;
    }
    let cancel: (() => void) | undefined;
    const timer = setTimeout(
      () => {
        const canvas = globalThis.document.createElement("canvas");
        Object.assign(canvas.style, {
          left: `${(x / size.width) * 100}%`,
          top: `${(y / size.height) * 100}%`,
          width: `${(width / size.width) * 100}%`,
          height: `${(height / size.height) * 100}%`,
        });
        const render = document.render(page, canvas, scale, { x, y, width, height });
        cancel = render.cancel;
        render.done.then(
          (drawn) => {
            if (drawn) layer.replaceChildren(canvas);
          },
          () => onFailedChange(true),
        );
      },
      layer.childElementCount === 0 ? 0 : REDRAW_DELAY_MS,
    );
    return () => {
      clearTimeout(timer);
      cancel?.();
    };
  }, [document, height, layerRef, onFailedChange, page, scale, size, width, x, y]);
}

function intersect(
  region: PdfRegion,
  size: { readonly width: number; readonly height: number },
): PdfRegion | undefined {
  const x = Math.max(0, region.x);
  const y = Math.max(0, region.y);
  const width = Math.min(size.width, region.x + region.width) - x;
  const height = Math.min(size.height, region.y + region.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}
