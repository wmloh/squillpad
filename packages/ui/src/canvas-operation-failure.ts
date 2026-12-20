/** Canvas file and clipboard commands that can fail after the user starts them. */
export type CanvasOperation =
  | "markdown-import"
  | "image-paste"
  | "paste"
  | "duplicate"
  | "copy"
  | "cut"
  | "markdown-export"
  | "svg-export"
  | "png-export"
  | "pdf-export"
  | "tag-rename";

/**
 * Why an operation failed: input the canvas cannot use, notebook or local data that could not be
 * read, an image that could not be stored on the host, browser rendering limits, or a browser
 * permission refusal.
 */
export type CanvasFailureKind = "unsupported" | "storage" | "upload" | "rendering" | "permission";

export interface CanvasOperationFailure {
  readonly operation: CanvasOperation;
  readonly kind: CanvasFailureKind;
  readonly title: string;
  /** What happened to the page and what the user can do next. */
  readonly explanation: string;
  /** The underlying error message when it adds information beyond the explanation. */
  readonly detail?: string;
  /** Repeats the operation against the page where it failed; absent when retrying is unsafe. */
  readonly retry?: () => void;
}

/** An error tagged with the stage of a canvas operation that produced it. */
export class CanvasOperationError extends Error {
  readonly kind: CanvasFailureKind;

  constructor(kind: CanvasFailureKind, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "CanvasOperationError";
    this.kind = kind;
  }
}

/** Tags a rejection with a failure kind, keeping earlier tags and cancellations unchanged. */
export async function failAs<T>(kind: CanvasFailureKind, work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof CanvasOperationError || isCanvasOperationCancellation(error)) throw error;
    throw new CanvasOperationError(kind, errorText(error), { cause: error });
  }
}

/** Cancellation is the user's choice, so it is never reported as a failure. */
export function isCanvasOperationCancellation(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

const TITLES: Readonly<Record<CanvasOperation, string>> = {
  "markdown-import": "Markdown file was not imported",
  "image-paste": "Image was not pasted",
  paste: "Canvas content was not pasted",
  duplicate: "Selection was not duplicated",
  copy: "Selection was not copied",
  cut: "Selection was not cut",
  "markdown-export": "Markdown export failed",
  "svg-export": "SVG export failed",
  "png-export": "PNG export failed",
  "pdf-export": "PDF export failed",
  "tag-rename": "Some tag references were not updated",
};

/** Describes a failure for people, or returns undefined for a cancellation. */
export function describeCanvasOperationFailure(
  operation: CanvasOperation,
  error: unknown,
): Omit<CanvasOperationFailure, "retry"> | undefined {
  if (isCanvasOperationCancellation(error)) return undefined;
  const kind = failureKind(operation, error);
  const message = errorText(error);
  // Export size limits already explain the remedy in their own message.
  const explanation =
    error instanceof RangeError || (error as { cause?: unknown })?.cause instanceof RangeError
      ? message
      : explain(operation, kind);
  return {
    operation,
    kind,
    title: TITLES[operation],
    explanation,
    ...(message.length === 0 || message === explanation ? {} : { detail: message }),
  };
}

function failureKind(operation: CanvasOperation, error: unknown): CanvasFailureKind {
  if (error instanceof CanvasOperationError) return error.kind;
  if (
    error instanceof DOMException &&
    (error.name === "NotAllowedError" || error.name === "SecurityError")
  ) {
    return "permission";
  }
  if (error instanceof RangeError) return "rendering";
  if (operation.endsWith("-export")) return "rendering";
  if (operation === "image-paste") return "unsupported";
  return "storage";
}

function explain(operation: CanvasOperation, kind: CanvasFailureKind): string {
  const exporting = operation.endsWith("-export");
  switch (kind) {
    case "unsupported":
      if (operation === "markdown-import") {
        return "The file is not readable as text. Choose a Markdown or plain-text file.";
      }
      if (operation === "image-paste") {
        return "The clipboard image uses an unsupported format, could not be decoded or is too large. Paste a PNG, JPEG, GIF or WebP image under 25 MiB.";
      }
      return "The clipboard contains content this canvas cannot use. Copy it again and retry.";
    case "storage":
      if (operation === "markdown-import") {
        return "The browser could not read the selected file. Check that it is still available, then try again.";
      }
      return exporting
        ? operation === "pdf-export"
          ? "An image on this page could not be loaded from the host. Check the connection, then try again."
          : "An image on this page could not be loaded from the host. Check the connection, then try again or export a region without that image."
        : "An image in the selection could not be loaded from the host. Check the connection, then try again. Nothing was changed.";
    case "upload":
      return "An image could not be saved to the notebook host, so nothing was added to the page. Check the connection and available storage, then try again.";
    case "rendering":
      if (operation === "image-paste") {
        return "The browser could not process this image. Try a smaller image or another format.";
      }
      if (operation === "pdf-export") {
        return "The browser could not create the PDF. Try again.";
      }
      return operation === "png-export"
        ? "The browser could not render the PNG. Try SVG export or a smaller region."
        : "The browser could not create the export file. Try again or choose a smaller region.";
    case "permission":
      return operation === "copy" || operation === "cut"
        ? "The browser blocked the system clipboard. The selection can still be pasted inside SquillPad; allow clipboard access to paste it elsewhere."
        : "The browser blocked this action. Allow access for this site, then try again.";
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === "string" ? error : "";
}

export type ReportCanvasFailure = (
  operation: CanvasOperation,
  error: unknown,
  retry?: () => void,
) => void;
