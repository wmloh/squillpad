import {
  duplicateElements,
  elementsByZ,
  markdownSourceIds,
  insertElement,
  validateCanvasRecords,
  withUniqueSourceTagIds,
  type CanvasElement,
} from "@squillpad/core-model";
import type { PageSnapshot } from "./canvas-history";
import { CanvasOperationError, failAs } from "./canvas-operation-failure";

const FORMAT = "squillpad/canvas-v2";
const IMAGE_MIME_PATTERN = /^image\/(?:png|jpe?g|gif|webp)$/i;

export interface ClipboardImage {
  readonly blob: Blob;
  readonly height: number;
  readonly width: number;
}

export function encodeClipboard(snapshot: PageSnapshot): string {
  return JSON.stringify({ format: FORMAT, ...snapshot });
}

/** Reports whether a clipboard image uses a supported embedded raster format. */
export function isSupportedClipboardImageType(type: string): boolean {
  return IMAGE_MIME_PATTERN.test(type);
}

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/** Decodes a raster and downscales oversized non-GIF data before upload. */
export async function readClipboardImage(file: Blob): Promise<ClipboardImage> {
  if (!isSupportedClipboardImageType(file.type)) throw new Error("Unsupported clipboard image");
  if (file.size > MAX_IMAGE_BYTES && /image\/gif/i.test(file.type)) {
    throw new Error("Animated GIF exceeds the 25 MiB limit");
  }
  const image = await decodeImage(file);
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (width <= 0 || height <= 0) throw new Error("Clipboard image has no intrinsic dimensions");
  if (file.size <= MAX_IMAGE_BYTES) return { blob: file, height, width };
  let scale = Math.min(0.95, Math.sqrt(MAX_IMAGE_BYTES / file.size) * 0.95);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    const context = canvas.getContext("2d");
    if (context === null) {
      throw new CanvasOperationError("rendering", "Browser image compression is unavailable");
    }
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await failAs("rendering", canvasBlob(canvas, file.type));
    if (blob.size <= MAX_IMAGE_BYTES) return { blob, height, width };
    scale *= 0.8;
  }
  throw new Error("Compressed image still exceeds the 25 MiB limit");
}

function decodeImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Clipboard image could not be decoded"));
    };
    image.src = url;
  });
}

function canvasBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob === null ? reject(new Error("Image compression failed")) : resolve(blob)),
      type,
      0.92,
    ),
  );
}

/** Accepts only canonical objects and their corresponding Markdown sources. */
export function decodeClipboard(text: string): PageSnapshot | undefined {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (value === null || value.format !== FORMAT) return;
    const result = validateCanvasRecords(value.elements);
    if (!result.success || value.sources === null || typeof value.sources !== "object") return;
    const sources = value.sources as Record<string, unknown>;
    const entries: [string, string][] = [];
    const imageData = value.imageData as Record<string, unknown> | undefined;
    const imageEntries: [string, string][] = [];
    for (const id of markdownSourceIds(result.data)) {
      const source = sources[id];
      if (typeof source !== "string") return;
      entries.push([id, source]);
    }
    for (const element of result.data) {
      if (element.kind === "image") {
        const data = imageData?.[element.id];
        if (typeof data !== "string" || !/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(data))
          return;
        imageEntries.push([element.id, data]);
      }
    }
    return {
      elements: result.data,
      sources: Object.fromEntries(entries),
      ...(imageEntries.length === 0 ? {} : { imageData: Object.fromEntries(imageEntries) }),
    };
  } catch {
    return;
  }
}

/** Pasted objects and Markdown prepared privately before any canvas change is emitted. */
export interface ClipboardBatch {
  /** New objects in z order, with group references remapped among the copies. */
  readonly elements: readonly CanvasElement[];
  /** Markdown sources keyed by the new object IDs. */
  readonly sources: Readonly<Record<string, string>>;
}

export interface ClipboardBatchOptions {
  readonly createId: () => string;
  readonly saveImageAsset?: ((blob: Blob) => Promise<string>) | undefined;
  /** Reports whether the paste target is still current after asynchronous work. */
  readonly isCurrent?: () => boolean;
  readonly readImageData?: (data: string) => Promise<Blob>;
  /** World-space shift applied to the copies; a paste uses a small diagonal step. */
  readonly offset?: { readonly x: number; readonly y: number };
}

const readDataUrl = async (data: string): Promise<Blob> => (await fetch(data)).blob();

/**
 * Copies clipboard objects with fresh IDs and stores embedded images as page assets.
 * Resolves undefined when the target stops being current; rejects when an upload fails.
 */
export async function prepareClipboardBatch(
  clipboard: PageSnapshot,
  options: ClipboardBatchOptions,
): Promise<ClipboardBatch | undefined> {
  const isCurrent = options.isCurrent ?? (() => true);
  const readImageData = options.readImageData ?? readDataUrl;
  const result = duplicateElements(
    clipboard.elements,
    new Set(clipboard.elements.map((element) => element.id)),
    options.createId,
    options.offset,
  );
  const copies = new Map(result.elements.map((element) => [element.id, element]));
  // duplicateElements visits sources in z order and records copy IDs in the same order.
  const originals = elementsByZ(clipboard.elements);
  const copyIds = [...result.duplicatedIds];
  const elements: CanvasElement[] = [];
  const sources: Record<string, string> = {};
  for (let index = 0; index < copyIds.length; index += 1) {
    const original = originals[index]!;
    let copy = copies.get(copyIds[index]!)!;
    const data = original.kind === "image" ? clipboard.imageData?.[original.id] : undefined;
    if (data !== undefined && copy.kind === "image") {
      if (options.saveImageAsset === undefined) {
        throw new CanvasOperationError("upload", "Image asset storage is unavailable");
      }
      const blob = await failAs("unsupported", readImageData(data));
      if (!isCurrent()) return;
      const asset = await failAs("upload", options.saveImageAsset(blob));
      if (!isCurrent()) return;
      copy = { ...copy, asset };
    }
    elements.push(copy);
  }
  for (const [copyId, originalId] of result.sourceIds) {
    sources[copyId] = clipboard.sources[originalId] ?? "";
  }
  return { elements, sources };
}

/** Adds a prepared batch on top of the latest page content without replacing other edits. */
export function applyClipboardBatch(
  current: PageSnapshot,
  batch: ClipboardBatch,
): { readonly elements: readonly CanvasElement[]; readonly sources: Record<string, string> } {
  let elements = current.elements;
  // Tag IDs are unique per page, so copies of existing source tags get suffixed IDs.
  for (const copy of withUniqueSourceTagIds(current.elements, batch.elements)) {
    elements = insertElement(elements, copy);
  }
  return { elements, sources: { ...current.sources, ...batch.sources } };
}

export function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Could not read image asset"));
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("Image asset did not produce a data URL"));
    reader.readAsDataURL(blob);
  });
}
