import {
  canonicalCoordinate,
  elementsByZ,
  fitElementsInLayout,
  markdownSourceIds,
  expandGroupedSelection,
  type CanvasElement,
  type CanvasPageLayout,
} from "@squillpad/core-model";

import type { Point } from "./canvas-camera";
import {
  blobDataUrl,
  decodeClipboard,
  encodeClipboard,
  isSupportedClipboardImageType,
  prepareClipboardBatch,
  readClipboardImage,
  type ClipboardBatch,
} from "./canvas-clipboard";
import type { ReportCanvasFailure } from "./canvas-operation-failure";
import type { CanvasSession, PageSnapshot } from "./canvas-history";
import { CanvasOperationError, failAs } from "./canvas-operation-failure";
import { randomId } from "./random-id";

interface ClipboardCommandContext {
  readonly session: CanvasSession;
  readonly isCurrent: () => boolean;
  readonly selectedIds: ReadonlySet<string>;
  readonly effectiveSelectedIds: ReadonlySet<string>;
  readonly elements: readonly CanvasElement[];
  readonly sources: Readonly<Record<string, string>>;
  readonly position: Point;
  readonly pageLayout?: CanvasPageLayout | undefined;
  readonly onOutsidePage?: () => void;
  readonly loadImage: (asset: string) => Promise<Blob>;
  readonly saveImage: ((blob: Blob) => Promise<string>) | undefined;
  readonly insertImage: (element: CanvasElement) => void;
  readonly applyBatch: (batch: ClipboardBatch) => void;
  readonly deleteSelection: (ids: ReadonlySet<string>) => void;
  readonly onCopy: () => void;
  readonly reportFailure: ReportCanvasFailure;
}

export function createCanvasClipboardCommands(getContext: () => ClipboardCommandContext) {
  let pendingCopy: Promise<void> | undefined;
  // When the browser refuses a system clipboard write, the system clipboard still holds older
  // text and the session copy is the newest one. The first paste after that remembers the older
  // text, so pasting keeps using the session copy until different text is copied elsewhere.
  let systemClipboardBehind = false;
  let staleSystemText: string | undefined;

  async function writeSystemClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      systemClipboardBehind = true;
      staleSystemText = undefined;
      throw error;
    }
    systemClipboardBehind = false;
    staleSystemText = undefined;
  }

  async function copySelection(context = getContext()) {
    const copied = await captureSelection(context);
    context.session.clipboard = copied;
    context.onCopy();
    return encodeClipboard(copied);
  }

  async function pasteSnapshot(
    context: ClipboardCommandContext,
    copied: PageSnapshot | undefined,
    operation: "paste" | "duplicate" = "paste",
  ) {
    const { isCurrent, saveImage, reportFailure, applyBatch } = context;
    if (!copied || copied.elements.length === 0 || !isCurrent()) return;
    if (
      context.pageLayout !== undefined &&
      fitElementsInLayout(copied.elements, context.pageLayout) === undefined
    ) {
      context.onOutsidePage?.();
      return;
    }
    let batch: ClipboardBatch | undefined;
    try {
      batch = await prepareClipboardBatch(copied, {
        createId: randomId,
        saveImageAsset: saveImage,
        isCurrent,
      });
    } catch (error) {
      if (isCurrent()) {
        reportFailure(operation, error, () => void pasteSnapshot(context, copied, operation));
      }
      return;
    }
    if (batch !== undefined && isCurrent()) applyBatch(batch);
  }

  function pasteSelection(context = getContext()) {
    return pasteSnapshot(context, context.session.clipboard);
  }

  async function pasteImage(context: ClipboardCommandContext, file: Blob, position: Point) {
    const { isCurrent, saveImage, insertImage, reportFailure } = context;
    if (!isCurrent()) return;
    try {
      const image = await failAs("unsupported", readClipboardImage(file));
      if (!isCurrent()) return;
      const layout = context.pageLayout;
      if (
        layout !== undefined &&
        (image.width > layout.size.width ||
          (layout.flow !== "scroll" && image.height > layout.size.height))
      ) {
        context.onOutsidePage?.();
        return;
      }
      if (saveImage === undefined) {
        throw new CanvasOperationError("upload", "Image asset storage is unavailable");
      }
      const asset = await failAs("upload", saveImage(image.blob));
      if (!isCurrent()) return;
      insertImage({
        id: randomId(),
        kind: "image",
        position: [canonicalCoordinate(position.x), canonicalCoordinate(position.y)],
        z: 0,
        width: canonicalCoordinate(image.width),
        height: canonicalCoordinate(image.height),
        asset,
      });
    } catch (error) {
      reportFailure("image-paste", error, () => void pasteImage(context, file, position));
    }
  }

  function handlePaste(event: ClipboardEvent) {
    const context = getContext();
    if (!context.isCurrent()) return;
    const data = event.clipboardData;
    const pasteAfterCopy = () => {
      event.preventDefault();
      void (pendingCopy ?? Promise.resolve())
        .then(() => pasteSelection(context))
        .catch(() => undefined);
    };

    if (pendingCopy !== undefined) {
      pasteAfterCopy();
      return;
    }
    if (data === null) {
      if (context.session.clipboard !== undefined) pasteAfterCopy();
      return;
    }
    const text = data.getData("text/plain");
    const copied = decodeClipboard(text);
    if (text !== "" && systemClipboardBehind) {
      if (staleSystemText === undefined || staleSystemText === text) {
        if (context.session.clipboard !== undefined) {
          staleSystemText = text;
          pasteAfterCopy();
          return;
        }
      } else {
        // Different text arrived since the refused write: it was copied elsewhere, so it wins.
        systemClipboardBehind = false;
        staleSystemText = undefined;
      }
    }
    if (copied !== undefined) {
      event.preventDefault();
      context.session.clipboard = copied;
      void pasteSnapshot(context, copied).catch(() => undefined);
      return;
    }
    const item = [...data.items].find(
      (candidate) => candidate.kind === "file" && isSupportedClipboardImageType(candidate.type),
    );
    const file =
      item?.getAsFile() ??
      [...data.files].find((candidate) => isSupportedClipboardImageType(candidate.type));
    if (file !== undefined) {
      event.preventDefault();
      void pasteImage(context, file, context.position);
      return;
    }
    if (text !== "") return;
    const unsupportedFile = data.files[0];
    if (unsupportedFile !== undefined) {
      event.preventDefault();
      context.reportFailure(
        "image-paste",
        new CanvasOperationError(
          "unsupported",
          `Unsupported clipboard file type: ${unsupportedFile.type || "unknown"}`,
        ),
      );
    } else if (context.session.clipboard !== undefined) {
      pasteAfterCopy();
    }
  }

  function duplicateSelection() {
    const context = getContext();
    if (!context.isCurrent()) return;
    // The duplicate uses its own capture and leaves the session clipboard alone.
    void captureSelection(context).then(
      (copied) => pasteSnapshot(context, copied, "duplicate"),
      (error: unknown) => context.reportFailure("duplicate", error, duplicateSelection),
    );
  }

  function copyToSystemClipboard() {
    const context = getContext();
    const copy = copySelection(context)
      .then(writeSystemClipboard)
      .catch((error: unknown) => context.reportFailure("copy", error, copyToSystemClipboard));
    pendingCopy = copy;
    void copy.finally(() => {
      if (pendingCopy === copy) pendingCopy = undefined;
    });
  }

  async function cutToSystemClipboard() {
    const context = getContext();
    if (!context.isCurrent()) return;
    try {
      const text = await copySelection(context);
      if (!context.isCurrent()) return;
      context.deleteSelection(context.effectiveSelectedIds);
      await writeSystemClipboard(text);
    } catch (error) {
      context.reportFailure("cut", error);
    }
  }

  return {
    copySelection: () => copySelection(),
    pasteSelection: () => pasteSelection(),
    handlePaste,
    duplicateSelection,
    copyToSystemClipboard,
    cutToSystemClipboard,
  };
}

/** Captures objects with their Markdown sources and image data, ready to paste as new copies. */
export async function captureSelection(
  context: Pick<ClipboardCommandContext, "elements" | "selectedIds" | "sources" | "loadImage">,
): Promise<PageSnapshot> {
  const { elements, selectedIds, sources, loadImage } = context;
  const ids = expandGroupedSelection(elements, selectedIds);
  const copiedElements = elementsByZ(elements).filter((element) => ids.has(element.id));
  const copiedSources = Object.fromEntries(
    markdownSourceIds(copiedElements).map((id) => [id, sources[id] ?? ""]),
  );
  const imageData = Object.fromEntries(
    await Promise.all(
      copiedElements
        .filter((element) => element.kind === "image")
        .map(
          async (element) =>
            [
              element.id,
              await failAs("storage", loadImage(element.asset).then(blobDataUrl)),
            ] as const,
        ),
    ),
  );
  return structuredClone({
    elements: copiedElements,
    sources: copiedSources,
    ...(Object.keys(imageData).length === 0 ? {} : { imageData }),
  });
}
