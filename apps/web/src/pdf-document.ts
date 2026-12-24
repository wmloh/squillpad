import { PDF_TO_CANVAS_SCALE } from "@squillpad/core-model";
import type * as PdfJs from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

/** A rectangle on one PDF page, in canvas units from its top left corner. */
export interface PdfRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PdfRender {
  /** Resolves true when drawn and false when canceled. */
  readonly done: Promise<boolean>;
  readonly cancel: () => void;
}

/** An open PDF, measured in canvas units with one-based page numbers. */
export interface PdfDocument {
  readonly pageCount: number;
  readonly pageSize: (page: number) => Promise<{ readonly width: number; readonly height: number }>;
  /** Sizes the canvas to the region at `scale` pixels per canvas unit and draws it. */
  readonly render: (
    page: number,
    canvas: HTMLCanvasElement,
    scale: number,
    region: PdfRegion,
  ) => PdfRender;
  readonly close: () => void;
}

let sharedWorker: PdfJs.PDFWorker | undefined;

/**
 * One worker serves every PDF and stays running, so a stored PDF can be reopened offline. Browsers
 * on the LAN have no service worker to supply the worker script again.
 */
function pdfWorker(pdfjs: typeof PdfJs) {
  if (sharedWorker === undefined) {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    const worker = new pdfjs.PDFWorker();
    sharedWorker = worker;
    // A worker that could not start is replaced on the next attempt.
    void worker.promise.catch(() => {
      if (sharedWorker === worker) sharedWorker = undefined;
    });
  }
  return sharedWorker;
}

/** Opens a PDF, rejecting with a message that can be shown to the person who chose the file. */
export async function openPdf(file: Blob): Promise<PdfDocument> {
  // Loaded on demand because most pages never show a PDF.
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const resource = (folder: string) => new URL(`pdfjs/${folder}/`, document.baseURI).href;
  const task = pdfjs.getDocument({
    data: await file.arrayBuffer(),
    worker: pdfWorker(pdfjs),
    cMapUrl: resource("cmaps"),
    standardFontDataUrl: resource("standard_fonts"),
    wasmUrl: resource("wasm"),
    // The host's security policy blocks WebAssembly; the JavaScript decoders are used instead.
    useWasm: false,
  });
  const pdf = await task.promise.catch((error: unknown) => {
    void task.destroy();
    const name = error instanceof Error ? error.name : "";
    if (name === "PasswordException") {
      throw new Error("This PDF is password protected. Remove the password and try again.");
    }
    if (name === "InvalidPDFException") throw new Error("This file is not a readable PDF.");
    throw error;
  });
  return {
    pageCount: pdf.numPages,
    pageSize: async (page) => {
      const { width, height } = (await pdf.getPage(page)).getViewport({
        scale: PDF_TO_CANVAS_SCALE,
      });
      return { width, height };
    },
    render: (pageNumber, canvas, scale, region) => {
      let canceled = false;
      let cancelRender: (() => void) | undefined;
      const draw = async () => {
        const page = await pdf.getPage(pageNumber);
        if (canceled) return false;
        canvas.width = Math.max(1, Math.round(region.width * scale));
        canvas.height = Math.max(1, Math.round(region.height * scale));
        const render = page.render({
          canvas,
          viewport: page.getViewport({
            scale: PDF_TO_CANVAS_SCALE * scale,
            offsetX: -region.x * scale,
            offsetY: -region.y * scale,
          }),
        });
        cancelRender = () => render.cancel();
        await render.promise;
        return true;
      };
      return {
        done: draw().catch((error: unknown) => {
          if (canceled) return false;
          throw error;
        }),
        cancel: () => {
          canceled = true;
          cancelRender?.();
        },
      };
    },
    close: () => void task.destroy(),
  };
}

const shared = new Map<string, { readonly document: Promise<PdfDocument>; users: number }>();

/** Shares one open document between views of the same page until every view releases it. */
export function acquirePdf(
  key: string,
  load: () => Promise<Blob>,
): { readonly document: Promise<PdfDocument>; readonly release: () => void } {
  const entry = shared.get(key) ?? { document: load().then(openPdf), users: 0 };
  shared.set(key, entry);
  entry.users += 1;
  return {
    document: entry.document,
    release: () => {
      entry.users -= 1;
      if (entry.users > 0) return;
      if (shared.get(key) === entry) shared.delete(key);
      void entry.document.then(
        (document) => document.close(),
        () => undefined,
      );
    },
  };
}
