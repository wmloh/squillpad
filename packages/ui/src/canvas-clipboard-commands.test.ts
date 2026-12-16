import { expect, it, vi } from "vitest";

import { CanvasSession } from "./canvas-history";
import { createCanvasClipboardCommands } from "./canvas-clipboard-commands";

it("keeps a copied snapshot but abandons a cut after its editable page changes", async () => {
  const session = new CanvasSession();
  const remove = vi.fn();
  const report = vi.fn();
  let isCurrent = true;
  const ids = new Set(["note"]);
  const clipboard = createCanvasClipboardCommands(() => ({
    session,
    isCurrent: () => isCurrent,
    selectedIds: ids,
    effectiveSelectedIds: ids,
    elements: [
      {
        id: "note",
        kind: "markdown",
        position: [0, 0],
        z: 0,
        width: 100,
        height: 80,
        source: "markdown/note.md",
      },
    ],
    sources: { note: "# Original page" },
    position: { x: 0, y: 0 },
    loadImage: vi.fn(),
    saveImage: undefined,
    insertImage: vi.fn(),
    applyBatch: vi.fn(),
    deleteSelection: remove,
    onCopy: vi.fn(),
    reportFailure: report,
  }));

  const cut = clipboard.cutToSystemClipboard();
  isCurrent = false;
  await cut;

  expect(session.clipboard?.sources).toEqual({ note: "# Original page" });
  expect(remove).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});

it("pastes the session copy when the system clipboard refused it, until other text is copied", async () => {
  const session = new CanvasSession();
  const applyBatch = vi.fn();
  const report = vi.fn();
  const ids = new Set(["note"]);
  const clipboard = createCanvasClipboardCommands(() => ({
    session,
    isCurrent: () => true,
    selectedIds: ids,
    effectiveSelectedIds: ids,
    elements: [
      {
        id: "note",
        kind: "markdown",
        position: [0, 0],
        z: 0,
        width: 100,
        height: 80,
        source: "markdown/note.md",
      },
    ],
    sources: { note: "# Copied" },
    position: { x: 0, y: 0 },
    loadImage: vi.fn(),
    saveImage: undefined,
    insertImage: vi.fn(),
    applyBatch,
    deleteSelection: vi.fn(),
    onCopy: vi.fn(),
    reportFailure: report,
  }));
  const writeText = vi.fn().mockRejectedValue(new Error("Write permission denied."));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const paste = (text: string) => {
    const event = {
      clipboardData: { getData: () => text, items: [], files: [] },
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    clipboard.handlePaste(event as unknown as ClipboardEvent);
    return event.defaultPrevented;
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  try {
    clipboard.copyToSystemClipboard();
    await settle();
    expect(report).toHaveBeenCalledWith("copy", expect.any(Error), expect.any(Function));

    // Older text on the system clipboard does not hide the refused copy, on any paste.
    expect(paste("older text")).toBe(true);
    await settle();
    expect(paste("older text")).toBe(true);
    await settle();
    expect(applyBatch).toHaveBeenCalledTimes(2);

    // Text copied elsewhere afterwards is the user's newest copy and is left to the page.
    expect(paste("copied in another app")).toBe(false);
    await settle();
    expect(applyBatch).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
