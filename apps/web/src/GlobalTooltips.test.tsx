import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  TOOLTIP_SHOW_DELAY_MS,
  installGlobalTooltips,
  splitTooltipShortcut,
} from "./GlobalTooltips";

function pointer(type: "pointerover" | "pointerout", target: Element, related?: Element) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: related ?? null }));
}

describe("splitTooltipShortcut", () => {
  it("moves a trailing key chord into the shortcut and keeps other parentheses", () => {
    expect(splitTooltipShortcut("Undo (Ctrl+Z)")).toEqual({ label: "Undo", shortcut: "Ctrl+Z" });
    expect(splitTooltipShortcut("Redo (Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y)")).toEqual({
      label: "Redo",
      shortcut: "Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y",
    });
    expect(splitTooltipShortcut("Next issue (Alt+F8)").shortcut).toBe("Alt+F8");
    expect(splitTooltipShortcut("Pen (P)").shortcut).toBe("P");
    expect(splitTooltipShortcut("Board (read-only copy)")).toEqual({
      label: "Board (read-only copy)",
    });
    expect(splitTooltipShortcut("Layers")).toEqual({ label: "Layers" });
  });
});

describe("installGlobalTooltips", () => {
  let uninstall: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <button id="icon" title="Undo (Ctrl+Z)"><svg></svg></button>
      <button id="text" title="Bring the selection forward">Bring to front</button>
      <svg><g id="shape" data-tooltip="Pen"></g></svg>`;
    uninstall = installGlobalTooltips(document);
  });

  afterEach(() => {
    uninstall();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("replaces the native title with the styled tooltip and restores it on leave", () => {
    const icon = document.querySelector("#icon")!;
    pointer("pointerover", icon.querySelector("svg")!);

    // The browser sees no title, and an icon-only control keeps its accessible name.
    expect(icon.hasAttribute("title")).toBe(false);
    expect(icon.getAttribute("aria-label")).toBe("Undo (Ctrl+Z)");
    const tooltip = document.querySelector<HTMLElement>(".app-tooltip");
    expect(tooltip?.dataset.state ?? "hidden").toBe("hidden");

    vi.advanceTimersByTime(TOOLTIP_SHOW_DELAY_MS);
    const shown = document.querySelector<HTMLElement>(".app-tooltip")!;
    expect(shown.dataset.state).toBe("open");
    expect(shown.firstChild?.textContent).toBe("Undo");
    expect(shown.querySelector(".app-tooltip__shortcut")?.textContent).toBe("Ctrl+Z");

    pointer("pointerout", icon, document.body);
    expect(shown.dataset.state).toBe("hidden");
    expect(icon.getAttribute("title")).toBe("Undo (Ctrl+Z)");
    expect(icon.hasAttribute("aria-label")).toBe(false);
  });

  it("keeps a labelled control's name, follows title changes and hides on press", async () => {
    const text = document.querySelector("#text")!;
    pointer("pointerover", text);
    expect(text.hasAttribute("aria-label")).toBe(false);

    text.setAttribute("title", "Send the selection back");
    await Promise.resolve(); // Mutation observers report in a microtask.
    vi.advanceTimersByTime(TOOLTIP_SHOW_DELAY_MS);
    const tooltip = document.querySelector<HTMLElement>(".app-tooltip")!;
    // A title React changes while hovered moves aside too, so the browser never shows it.
    expect(text.hasAttribute("title")).toBe(false);
    expect(tooltip.firstChild?.textContent).toBe("Send the selection back");
    expect(tooltip.querySelector<HTMLElement>(".app-tooltip__shortcut")?.hidden).toBe(true);

    text.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(tooltip.dataset.state).toBe("hidden");
    expect(text.hasAttribute("title")).toBe(false);
    pointer("pointerout", text, document.body);
    expect(text.getAttribute("title")).toBe("Send the selection back");
  });

  it("shows data-tooltip text for elements without a title", () => {
    pointer("pointerover", document.querySelector("#shape")!);
    vi.advanceTimersByTime(TOOLTIP_SHOW_DELAY_MS);
    expect(document.querySelector(".app-tooltip")?.firstChild?.textContent).toBe("Pen");
  });
});
