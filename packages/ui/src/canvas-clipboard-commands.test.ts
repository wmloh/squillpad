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
