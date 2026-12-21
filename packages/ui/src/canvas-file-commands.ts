import {
  exportPageLinks,
  importPageLinks,
  linearizeMarkdownBlocks,
  pageRectangle,
  type CanvasElement,
  type CanvasPageLayout,
  type PageLinkIndex,
  type TagLookup,
} from "@squillpad/core-model";

import { blobDataUrl } from "./canvas-clipboard";
import type { Bounds, Point } from "./canvas-camera";
import { failAs, type ReportCanvasFailure } from "./canvas-operation-failure";
import { renderMarkdownPreviewHtml } from "./MarkdownPreview";
import { exportRasterPdf } from "./pdf-export";
import {
  downloadExport,
  embedExportTypography,
  exportImageAssets,
  exportPageToSvg,
  exportSceneElements,
  rasterizeSvgToImageData,
  rasterizeSvgToPng,
  readMarkdownFile,
} from "./visual-export";

interface FileCommandContext {
  readonly pageId: string;
  /** Converts `[[Page]]` links to and from relative `../<section>/<page>.md` paths when set. */
  readonly pageLinkIndex: PageLinkIndex | undefined;
  readonly tagLookup?: TagLookup | undefined;
  readonly markdownElements?: readonly CanvasElement[];
  readonly elements: readonly CanvasElement[];
  readonly sources: Readonly<Record<string, string>>;
  readonly selectedIds: ReadonlySet<string> | undefined;
  readonly region: Bounds | undefined;
  readonly pageLayout?: CanvasPageLayout | undefined;
  readonly theme: "light" | "dark";
  readonly markdownFontSize: number;
  readonly loadImage: ((asset: string) => Promise<Blob>) | undefined;
  readonly position: Point;
  readonly canImport: () => boolean;
  readonly addMarkdown: (source: string, position: Point) => void;
  readonly reportFailure: ReportCanvasFailure;
}

export function createCanvasFileCommands(getContext: () => FileCommandContext) {
  function exportMarkdownPage() {
    const context = getContext();
    try {
      const index = context.pageLinkIndex;
      const markdown = linearizeMarkdownBlocks(
        context.markdownElements ?? context.elements,
        context.sources,
        index === undefined ? undefined : (pageId) => index.linkTarget(pageId),
      );
      downloadExport(
        `page-${context.pageId}.md`,
        context.pageLinkIndex === undefined
          ? markdown
          : exportPageLinks(markdown, context.pageLinkIndex),
        "text/markdown;charset=utf-8",
      );
    } catch (error) {
      context.reportFailure("markdown-export", error, exportMarkdownPage);
    }
  }

  async function exportVisual(format: "svg" | "png") {
    const context = getContext();
    const exported = createVisualExport(context);
    try {
      if (format === "svg") {
        downloadExport(
          `page-${context.pageId}.svg`,
          (await exported).svg,
          "image/svg+xml;charset=utf-8",
        );
      } else {
        const png = await failAs("rendering", exported.then(rasterizeSvgToPng));
        downloadExport(`page-${context.pageId}.png`, png.blob, "image/png");
      }
    } catch (error) {
      context.reportFailure(format === "svg" ? "svg-export" : "png-export", error, () => {
        void exportVisual(format);
      });
    }
  }

  async function exportPdf() {
    const context = getContext();
    const layout = context.pageLayout;
    if (layout?.flow !== "pages") return;
    try {
      const pdf = await failAs(
        "rendering",
        exportRasterPdf(layout.pageCount ?? 1, async (index) => {
          const exported = await createVisualExport({
            ...context,
            selectedIds: undefined,
            region: pageRectangle(layout, index),
          });
          return rasterizeSvgToImageData(exported);
        }),
      );
      downloadExport(`page-${context.pageId}.pdf`, pdf, "application/pdf");
    } catch (error) {
      context.reportFailure("pdf-export", error, () => void exportPdf());
    }
  }

  async function importMarkdown(file: File) {
    const context = getContext();
    if (!context.canImport()) return;
    try {
      const source = await readMarkdownFile(file);
      // Resolve links against the notebook as it is once the file has been read.
      const current = getContext();
      if (!current.canImport()) return;
      current.addMarkdown(
        current.pageLinkIndex === undefined
          ? source
          : importPageLinks(source, current.pageLinkIndex),
        context.position,
      );
    } catch (error) {
      context.reportFailure("markdown-import", error, () => void importMarkdown(file));
    }
  }

  return {
    exportMarkdownPage,
    exportSvg: () => exportVisual("svg"),
    exportPng: () => exportVisual("png"),
    exportPdf,
    importMarkdown,
  };
}

async function createVisualExport(context: FileCommandContext) {
  const { elements, sources, selectedIds, region, loadImage, theme, markdownFontSize } = context;
  const scene = exportSceneElements(elements, selectedIds, region);
  const imageSources =
    loadImage === undefined
      ? {}
      : Object.fromEntries(
          await Promise.all(
            exportImageAssets(scene).map(
              async (asset) =>
                [asset, await failAs("storage", loadImage(asset).then(blobDataUrl))] as const,
            ),
          ),
        );
  const markdownHtml: Record<string, string> = {};
  for (const element of scene) {
    if (element.kind !== "markdown") continue;
    const html = renderMarkdownPreviewHtml(sources[element.id] ?? "");
    if (html !== undefined) markdownHtml[element.id] = html;
  }
  const exported = exportPageToSvg({
    elements,
    imageSources,
    markdownSources: sources,
    markdownHtml,
    markdownFontSize,
    theme,
    pageId: context.pageId,
    ...(context.tagLookup === undefined ? {} : { tagLookup: context.tagLookup }),
    ...(selectedIds === undefined ? {} : { selectedIds }),
    ...(region === undefined ? {} : { region }),
  });
  return failAs("rendering", embedExportTypography(exported));
}
