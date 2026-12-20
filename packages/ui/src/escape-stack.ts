import { useEffect, useRef } from "react";
import { closeAnimatedMenu } from "./animated-menu";

/**
 * Escape closes the top-most open surface first, in the reverse of the order surfaces opened.
 *
 * Surfaces register a layer while they are open. One window capture listener routes each Escape:
 *
 * 1. Interceptors for held gestures (a radial menu, an ink stroke) take it first.
 * 2. A press inside an element marked `data-escape-local` belongs to that docked panel alone.
 * 3. When focus is inside the top layer's element, the layer's own handlers run first so its
 *    sub-steps (suggestions, an in-progress cell edit) close before it does. A handler that acts
 *    must call `preventDefault()`; otherwise the top layer is closed after the event finishes.
 * 4. Otherwise the top layer closes directly and the key reaches nothing else.
 *
 * Open native disclosure menus (`<details>` holding `[data-animated-menu]`) register themselves.
 */
export interface EscapeLayer {
  /** The surface's root; presses inside it reach its own handlers before the layer closes. */
  readonly element?: () => Element | null | undefined;
  /** Closes the surface, or its innermost open step. */
  readonly onEscape: () => void;
  /** A surface that is already closing no longer takes Escape. */
  readonly active?: () => boolean;
}

interface Entry {
  readonly layer: EscapeLayer;
  readonly order: number;
}

const ESCAPE_LOCAL_SELECTOR = "[data-escape-local]";

let entries: Entry[] = [];
let interceptors: (() => boolean)[] = [];
let nextOrder = 0;
let installedOn: Window | undefined;
const menuLayers = new Map<HTMLDetailsElement, () => void>();

/** Registers an open surface; returns the function that removes it. */
export function pushEscapeLayer(layer: EscapeLayer): () => void {
  install();
  const entry = { layer, order: nextOrder++ };
  entries.push(entry);
  return () => {
    entries = entries.filter((candidate) => candidate !== entry);
  };
}

/**
 * Registers a check that runs ahead of every layer, for transient states held by the pointer.
 * It returns true when it cancelled something.
 */
export function registerEscapeInterceptor(intercept: () => boolean): () => void {
  install();
  interceptors.push(intercept);
  return () => {
    interceptors = interceptors.filter((candidate) => candidate !== intercept);
  };
}

/** Keeps a layer registered while `open` is true; the latest callbacks are always used. */
export function useEscapeLayer(open: boolean, layer: EscapeLayer): void {
  const latest = useRef(layer);
  latest.current = layer;
  useEffect(() => {
    if (!open) return;
    return pushEscapeLayer({
      element: () => latest.current.element?.(),
      onEscape: () => latest.current.onEscape(),
      active: () => latest.current.active?.() ?? true,
    });
  }, [open]);
}

/** Closes the top-most layer, for handlers that own Escape inside a surface, such as a dialog. */
export function dispatchEscape(): boolean {
  const top = topEscapeLayer();
  if (top === undefined) return false;
  top.onEscape();
  return true;
}

/** Reports whether any surface currently takes Escape. */
export function hasEscapeLayer(): boolean {
  return topEscapeLayer() !== undefined;
}

function topEscapeLayer(): EscapeLayer | undefined {
  const open = entries.filter((entry) => entry.layer.active?.() ?? true);
  let top = open.reduce<Entry | undefined>(
    (latest, entry) => (latest === undefined || entry.order > latest.order ? entry : latest),
    undefined,
  );
  // A surface and the one nested inside it can register in the same render, child first; the
  // nested one is still on top.
  for (let guard = 0; top !== undefined && guard < open.length; guard += 1) {
    const root = top.layer.element?.();
    if (root === null || root === undefined) break;
    const inner = open
      .filter((entry) => {
        const element = entry.layer.element?.();
        return entry !== top && element != null && element !== root && root.contains(element);
      })
      .sort((a, b) => b.order - a.order)[0];
    if (inner === undefined) break;
    top = inner;
  }
  return top?.layer;
}

function handleKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
  for (const intercept of [...interceptors].reverse()) {
    if (!intercept()) continue;
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  const target = event.target instanceof Node ? event.target : null;
  const targetElement = target instanceof Element ? target : (target?.parentElement ?? null);
  if (targetElement?.closest(ESCAPE_LOCAL_SELECTOR) != null) return;
  const top = topEscapeLayer();
  if (top === undefined) return;
  const root = top.element?.();
  if (root != null && target !== null && root.contains(target)) {
    // Let the surface's own handlers close an inner step first.
    window.setTimeout(() => {
      if (event.defaultPrevented || topEscapeLayer() !== top) return;
      top.onEscape();
    }, 0);
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  top.onEscape();
}

function handleToggle(event: Event): void {
  const details = event.target;
  if (!(details instanceof HTMLDetailsElement)) return;
  if (details.querySelector(":scope > [data-animated-menu]") === null) return;
  if (!details.open) {
    menuLayers.get(details)?.();
    menuLayers.delete(details);
    return;
  }
  if (menuLayers.has(details)) return;
  const remove = pushEscapeLayer({
    element: () => details,
    active: () => details.isConnected && details.open && details.dataset.menuPhase !== "closing",
    onEscape: () => {
      closeAnimatedMenu(details);
      const summary = details.querySelector<HTMLElement>(":scope > summary");
      if (summary !== null && summary.tabIndex >= 0) summary.focus({ preventScroll: true });
    },
  });
  menuLayers.set(details, remove);
}

function install(): void {
  if (typeof window === "undefined" || installedOn === window) return;
  installedOn = window;
  window.addEventListener("keydown", handleKeyDown, { capture: true });
  // Toggle events do not bubble, but a capturing document listener still sees them.
  document.addEventListener("toggle", handleToggle, { capture: true });
}

// Menus can open before any surface registers, so the listeners are in place from the start.
install();

/** Clears all layers; for tests. */
export function resetEscapeStackForTests(): void {
  entries = [];
  interceptors = [];
  for (const remove of menuLayers.values()) remove();
  menuLayers.clear();
}
