import { describe, expect, it } from "vitest";

import {
  CanvasOperationError,
  describeCanvasOperationFailure,
  failAs,
  type CanvasFailureKind,
  type CanvasOperation,
} from "./canvas-operation-failure";

describe("canvas operation failures", () => {
  it("keeps cancellations quiet", () => {
    expect(
      describeCanvasOperationFailure("markdown-import", new DOMException("closed", "AbortError")),
    ).toBeUndefined();
  });

  it.each<[CanvasOperation, unknown, CanvasFailureKind, RegExp]>([
    [
      "image-paste",
      new CanvasOperationError("unsupported", "Unsupported clipboard image"),
      "unsupported",
      /PNG, JPEG, GIF or WebP/u,
    ],
    [
      "markdown-import",
      new CanvasOperationError("unsupported", "binary"),
      "unsupported",
      /Markdown or plain-text/u,
    ],
    [
      "paste",
      new CanvasOperationError("upload", "Disk full"),
      "upload",
      /nothing was added to the page/u,
    ],
    [
      "svg-export",
      new CanvasOperationError("storage", "Could not load image asset (404)"),
      "storage",
      /could not be loaded from the host/u,
    ],
    ["png-export", new Error("PNG export could not decode"), "rendering", /Try SVG export/u],
    [
      "copy",
      new DOMException("Write permission denied", "NotAllowedError"),
      "permission",
      /pasted inside SquillPad/u,
    ],
  ])("explains %s failures by cause", (operation, error, kind, explanation) => {
    const failure = describeCanvasOperationFailure(operation, error);
    expect(failure).toMatchObject({ operation, kind });
    expect(failure?.explanation).toMatch(explanation);
    expect(failure?.detail).toBe((error as Error).message);
  });

  it("uses export size limits as their own explanation", async () => {
    const limit = new RangeError("A 20000×20000 PNG is too large to export.");
    const failure = describeCanvasOperationFailure(
      "png-export",
      await failAs("rendering", Promise.reject(limit)).catch((error: unknown) => error),
    );
    expect(failure).toMatchObject({ kind: "rendering", explanation: limit.message });
    expect(failure?.detail).toBeUndefined();
  });

  it("keeps the first tag when a failure crosses several stages", async () => {
    const tagged = failAs("storage", Promise.reject(new Error("missing")));
    await expect(failAs("rendering", tagged)).rejects.toMatchObject({ kind: "storage" });
    const aborted = new DOMException("stop", "AbortError");
    await expect(failAs("upload", Promise.reject(aborted))).rejects.toBe(aborted);
  });
});
