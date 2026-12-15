import {
  elementsByZ,
  expandGroupedSelection,
  layerIdOf,
  markdownSourceIds,
  templateBounds,
  DEFAULT_LAYER,
  type CanvasElement,
  type CanvasLayer,
} from "@squillpad/core-model";

import type { Point } from "./canvas-camera";
import { prepareClipboardBatch, type ClipboardBatch } from "./canvas-clipboard";

/** Page-shaped template content: records, their Markdown sources and the layers they use. */
export interface CanvasTemplateContent {
  readonly layers?: readonly CanvasLayer[];
  readonly elements: readonly CanvasElement[];
  readonly sources: Readonly<Record<string, string>>;
}

/** A chosen template ready to place, with Markdown values already substituted. */
export interface CanvasTemplateInsertion extends CanvasTemplateContent {
  /** Reads one of the template's image assets, such as `assets/<hash>.png`. */
  readonly loadAsset: (asset: string) => Promise<Blob>;
}

/** Host services behind the canvas template commands; the canvas hides them when absent. */
export interface CanvasTemplateServices {
  /** Lets the person pick a template; `insert` places it on the page as one undo step. */
  readonly choose: (insert: (template: CanvasTemplateInsertion) => Promise<void>) => void;
  /** Lets the person save selected objects as a new template or over an existing one. */
  readonly saveSelection: (content: CanvasTemplateContent) => void;
}

/** Where to place a template: its top-left corner at a point, or its center at a point. */
export interface TemplateAnchor {
  readonly point: Point;
  readonly align: "top-left" | "center";
}

/**
 * Captures the selected objects (with their whole groups) as template content, keeping only the
 * layers they use so a template does not carry unrelated empty layers.
 */
export function captureTemplateSelection(
  elements: readonly CanvasElement[],
  selectedIds: ReadonlySet<string>,
  sources: Readonly<Record<string, string>>,
  layers: readonly CanvasLayer[],
): CanvasTemplateContent {
  const ids = expandGroupedSelection(elements, selectedIds);
  const captured = elementsByZ(elements).filter((element) => ids.has(element.id));
  const used = new Set(captured.map(layerIdOf));
  return structuredClone({
    layers: layers.filter((layer) => layer.id === DEFAULT_LAYER.id || used.has(layer.id)),
    elements: captured,
    sources: Object.fromEntries(markdownSourceIds(captured).map((id) => [id, sources[id] ?? ""])),
  });
}

/**
 * Copies a template's records with fresh IDs, remapped groups and card notes, moved to the anchor,
 * and uploads its images to the target page. Locks are kept, unlike a paste, so a template's fixed
 * frame stays fixed. Resolves undefined when the target stops being current.
 */
export async function prepareTemplateBatch(
  template: CanvasTemplateInsertion,
  anchor: TemplateAnchor,
  options: {
    readonly createId: () => string;
    readonly saveImageAsset: ((blob: Blob) => Promise<string>) | undefined;
    readonly isCurrent: () => boolean;
  },
): Promise<ClipboardBatch | undefined> {
  const bounds = templateBounds(template.elements);
  if (bounds === undefined) return { elements: [], sources: {} };
  const origin =
    anchor.align === "center"
      ? { x: anchor.point.x - bounds.width / 2, y: anchor.point.y - bounds.height / 2 }
      : anchor.point;
  const imageData = Object.fromEntries(
    template.elements.flatMap((element) =>
      element.kind === "image" ? [[element.id, element.asset] as const] : [],
    ),
  );
  const batch = await prepareClipboardBatch(
    { elements: template.elements, sources: template.sources, imageData },
    {
      createId: options.createId,
      saveImageAsset: options.saveImageAsset,
      isCurrent: options.isCurrent,
      readImageData: template.loadAsset,
      offset: { x: origin.x - bounds.x, y: origin.y - bounds.y },
    },
  );
  if (batch === undefined) return undefined;
  // The batch lists copies in the originals' z order.
  const originals = elementsByZ(template.elements);
  return {
    ...batch,
    elements: batch.elements.map((copy, index) =>
      originals[index]?.locked === true ? { ...copy, locked: true } : copy,
    ),
  };
}
