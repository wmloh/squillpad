import { linearizeMarkdownBlocks, type CanvasElement } from "@squillpad/core-model";

import { blobDataUrl } from "./canvas-clipboard";
import type { Bounds, Point } from "./canvas-camera";
import { failAs, type ReportCanvasFailure } from "./canvas-operation-failure";
import { renderMarkdownPreviewHtml } from "./MarkdownPreview";
import {
  downloadExport,
  exportImageAssets,
  exportPageToSvg,
  exportSceneElements,
  rasterizeSvgToPng,
  readMarkdownFile,
} from "./visual-export";

interface FileCommandContext {
  readonly pageId: string;
  readonly elements: readonly CanvasElement[];
  readonly sources: Readonly<Record<string, string>>;
  readonly selectedIds: ReadonlySet<string> | undefined;
  readonly region: Bounds | undefined;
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
      downloadExport(
        `page-${context.pageId}.md`,
        linearizeMarkdownBlocks(context.elements, context.sources),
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

  async function importMarkdown(file: File) {
    const context = getContext();
    if (!context.canImport()) return;
    try {
      const source = await readMarkdownFile(file);
      if (context.canImport()) context.addMarkdown(source, context.position);
    } catch (error) {
      context.reportFailure("markdown-import", error, () => void importMarkdown(file));
    }
  }

  return {
    exportMarkdownPage,
    exportSvg: () => exportVisual("svg"),
    exportPng: () => exportVisual("png"),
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
  return exportPageToSvg({
    elements,
    imageSources,
    markdownSources: sources,
    markdownHtml,
    markdownFontSize,
    theme,
    ...(selectedIds === undefined ? {} : { selectedIds }),
    ...(region === undefined ? {} : { region }),
  });
}
