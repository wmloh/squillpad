import { expect, it, vi } from "vitest";

import { canvasToolAction, toolForShortcut } from "./canvas-tool-actions";

it("projects the same active state, shortcut and availability for canvas tool controls", () => {
  const select = vi.fn();
  const editable = canvasToolAction("pen", "pen", false, false, select);
  expect(editable).toMatchObject({ active: true, disabled: false, shortcut: "P" });
  expect(toolForShortcut(editable.shortcut!.toLowerCase())).toBe("pen");
  editable.select();

  const readOnly = canvasToolAction("pen", "pan", true, true, select);
  expect(readOnly).toMatchObject({ active: false, disabled: true });
  readOnly.select();
  canvasToolAction("laser", "pan", true, false, select).select();
  canvasToolAction("laser", "pan", true, true, select).select();
  canvasToolAction("pan", "pan", true, false, select).select();
  expect(select.mock.calls).toEqual([["pen"], ["laser"], ["pan"]]);
});
