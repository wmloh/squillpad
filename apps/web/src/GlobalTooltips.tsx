import { useEffect } from "react";

/** Matches the docked canvas toolbar tooltips, which wait this long before appearing. */
export const TOOLTIP_SHOW_DELAY_MS = 350;

/** A control's own title while the styled tooltip stands in for the browser's. */
const STASHED_TITLE = "data-tooltip-title";
/** Marks an `aria-label` added so a control named only by its title keeps its name. */
const ADDED_LABEL = "data-tooltip-added-label";
const TOOLTIP_SOURCE = `[title], [${STASHED_TITLE}], [data-tooltip]`;
const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 6;

const MODIFIER_OR_KEY =
  /^(?:Ctrl\/Cmd|Ctrl|Cmd|Shift|Alt|Option|Meta|Enter|Return|Escape|Esc|Tab|Space|Delete|Backspace|Home|End|Insert|Page Up|Page Down|F\d{1,2}|\S)$/;

/**
 * A title split into its text and a trailing shortcut hint, such as `Undo (Ctrl+Z)` or
 * `Redo (Ctrl+Shift+Z or Ctrl+Y)`. Parenthesized text that is not a key chord stays in the label.
 */
export function splitTooltipShortcut(title: string): {
  readonly label: string;
  readonly shortcut?: string;
} {
  const match = /^(.*\S)\s+\(([^()]+)\)$/s.exec(title.trim());
  if (match === null) return { label: title.trim() };
  const [, label = "", hint = ""] = match;
  const isChord = hint.split(" or ").every((chord) =>
    chord
      .replace(/\+\+$/, "+Plus")
      .split("+")
      .every((part) => part === "Plus" || MODIFIER_OR_KEY.test(part)),
  );
  return isChord ? { label, shortcut: hint } : { label: title.trim() };
}

type TooltipSource = "pointer" | "focus";

/**
 * Replaces the browser's native `title` tooltips with the styled tooltip used by the canvas
 * toolbar. While a titled control is hovered or keyboard-focused, its title moves to a data
 * attribute so the browser shows nothing, and returns when the control is left. Elements without
 * a title can opt in with `data-tooltip`, such as SVG shapes, which have no title attribute.
 */
export function installGlobalTooltips(doc: Document): () => void {
  const view = doc.defaultView;
  if (view === null) return () => undefined;

  const tooltip = doc.createElement("div");
  tooltip.className = "app-tooltip";
  tooltip.setAttribute("aria-hidden", "true");
  tooltip.dataset.state = "hidden";
  const usesPopover = typeof tooltip.showPopover === "function";
  // The top layer keeps the tooltip above modal dialogs and fullscreen elements.
  if (usesPopover) tooltip.popover = "manual";
  const label = doc.createElement("span");
  const shortcut = doc.createElement("kbd");
  shortcut.className = "app-tooltip__shortcut";
  tooltip.append(label, shortcut);

  let active: Element | undefined;
  let source: TooltipSource = "pointer";
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  // A press hides the tooltip until the pointer leaves, as the browser's own does.
  let suppressed = false;

  const titleObserver = new view.MutationObserver(() => {
    if (active === undefined) return;
    if (active.hasAttribute("title")) stash(active);
    if (tooltip.dataset.state === "open") show();
  });

  function stash(element: Element) {
    const title = element.getAttribute("title");
    if (title === null) return;
    element.setAttribute(STASHED_TITLE, title);
    element.removeAttribute("title");
    if (element.hasAttribute(ADDED_LABEL)) element.setAttribute("aria-label", title);
    else if (needsName(element)) {
      element.setAttribute("aria-label", title);
      element.setAttribute(ADDED_LABEL, "");
    }
  }

  function restore(element: Element) {
    const title = element.getAttribute(STASHED_TITLE);
    if (title === null) return;
    element.removeAttribute(STASHED_TITLE);
    if (!element.hasAttribute("title")) element.setAttribute("title", title);
    if (element.hasAttribute(ADDED_LABEL)) {
      element.removeAttribute(ADDED_LABEL);
      element.removeAttribute("aria-label");
    }
  }

  function text(element: Element): string {
    return (
      element.getAttribute(STASHED_TITLE) ??
      element.getAttribute("title") ??
      element.getAttribute("data-tooltip") ??
      ""
    );
  }

  function activate(element: Element, from: TooltipSource) {
    if (element === active) return;
    deactivate();
    active = element;
    source = from;
    stash(element);
    titleObserver.observe(element, { attributes: true, attributeFilter: ["title"] });
    showTimer = setTimeout(show, TOOLTIP_SHOW_DELAY_MS);
  }

  function deactivate() {
    clearTimeout(showTimer);
    showTimer = undefined;
    titleObserver.disconnect();
    suppressed = false;
    if (active !== undefined) restore(active);
    active = undefined;
    hide();
  }

  function show() {
    showTimer = undefined;
    if (active === undefined || suppressed || !active.isConnected) return;
    const parts = splitTooltipShortcut(text(active));
    if (parts.label === "") {
      hide();
      return;
    }
    label.textContent = parts.label;
    shortcut.textContent = parts.shortcut ?? "";
    shortcut.hidden = parts.shortcut === undefined;
    if (!tooltip.isConnected) doc.body.append(tooltip);
    if (usesPopover && tooltip.dataset.state !== "open") {
      // Reopening moves it above any dialog or fullscreen element opened since.
      if (tooltip.matches(":popover-open")) tooltip.hidePopover();
      tooltip.showPopover();
    }
    position(active);
    // Commit the closed pose first so the opening transition runs.
    void tooltip.offsetWidth;
    tooltip.dataset.state = "open";
  }

  function hide() {
    tooltip.dataset.state = "hidden";
  }

  function position(trigger: Element) {
    const anchor = trigger.getBoundingClientRect();
    // Layout sizes, since the closed pose is scaled down.
    const width = tooltip.offsetWidth;
    const height = tooltip.offsetHeight;
    const fitsBelow = anchor.bottom + TRIGGER_GAP + height <= view!.innerHeight - VIEWPORT_MARGIN;
    const above = !fitsBelow && anchor.top - TRIGGER_GAP - height >= VIEWPORT_MARGIN;
    const center = anchor.left + anchor.width / 2;
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(center - width / 2, view!.innerWidth - VIEWPORT_MARGIN - width),
    );
    const top = above ? anchor.top - TRIGGER_GAP - height : anchor.bottom + TRIGGER_GAP;
    tooltip.dataset.placement = above ? "top" : "bottom";
    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
    tooltip.style.transformOrigin = `${Math.round(center - left)}px ${above ? "bottom" : "top"}`;
  }

  function sourceOf(target: EventTarget | null): Element | undefined {
    if (!(target instanceof view!.Element)) return undefined;
    const element = target.closest(TOOLTIP_SOURCE);
    if (element === null || element.tagName === "IFRAME") return undefined;
    return element;
  }

  function onPointerOver(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    const element = sourceOf(event.target);
    if (element === undefined) {
      if (source === "pointer") deactivate();
      return;
    }
    activate(element, "pointer");
  }

  function onPointerOut(event: PointerEvent) {
    if (active === undefined || source !== "pointer") return;
    const next = event.relatedTarget;
    if (next instanceof view!.Node && active.contains(next)) return;
    deactivate();
  }

  function onFocusIn(event: FocusEvent) {
    const element = sourceOf(event.target);
    if (element === undefined || !isFocusVisible(event.target as Element)) return;
    activate(element, "focus");
  }

  function onFocusOut(event: FocusEvent) {
    if (active === undefined || source !== "focus") return;
    const next = event.relatedTarget;
    if (next instanceof view!.Node && active.contains(next)) return;
    deactivate();
  }

  function onDismiss() {
    if (active === undefined) return;
    suppressed = true;
    clearTimeout(showTimer);
    hide();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") onDismiss();
  }

  const options = { capture: true, passive: true } as const;
  doc.addEventListener("pointerover", onPointerOver, options);
  doc.addEventListener("pointerout", onPointerOut, options);
  doc.addEventListener("focusin", onFocusIn, options);
  doc.addEventListener("focusout", onFocusOut, options);
  doc.addEventListener("pointerdown", onDismiss, options);
  doc.addEventListener("keydown", onKeyDown, options);
  doc.addEventListener("scroll", onDismiss, options);
  view.addEventListener("blur", deactivate);
  view.addEventListener("resize", onDismiss);

  return () => {
    deactivate();
    doc.removeEventListener("pointerover", onPointerOver, options);
    doc.removeEventListener("pointerout", onPointerOut, options);
    doc.removeEventListener("focusin", onFocusIn, options);
    doc.removeEventListener("focusout", onFocusOut, options);
    doc.removeEventListener("pointerdown", onDismiss, options);
    doc.removeEventListener("keydown", onKeyDown, options);
    doc.removeEventListener("scroll", onDismiss, options);
    view.removeEventListener("blur", deactivate);
    view.removeEventListener("resize", onDismiss);
    tooltip.remove();
  };
}

/** Whether removing the title would leave the element without an accessible name. */
function needsName(element: Element): boolean {
  if (element.hasAttribute("aria-label") || element.hasAttribute("aria-labelledby")) return false;
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLTextAreaElement
  ) {
    return (element.labels?.length ?? 0) === 0;
  }
  return (element.textContent?.trim() ?? "") === "";
}

function isFocusVisible(element: Element): boolean {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
}

/** Mounts the shared tooltip behavior for the whole document. */
export function GlobalTooltips() {
  useEffect(() => installGlobalTooltips(document), []);
  return null;
}
