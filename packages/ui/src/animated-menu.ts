import { captureMotionProgress, resumeReversedMotion } from "./motion";

export const ANIMATED_MENU_OPEN = "floating-menu-open";
export const ANIMATED_MENU_CLOSE = "floating-menu-close";
export type AnimatedMenuPhase = "opening" | "closing";

interface AnimatedMenuParts {
  readonly menu: HTMLElement;
  readonly summary: HTMLElement;
}

interface AnimatedMenuSummaryEvent {
  preventDefault(): void;
}

function findAnimatedMenuParts(details: HTMLDetailsElement): AnimatedMenuParts | undefined {
  const summary = details.firstElementChild;
  if (!(summary instanceof HTMLElement) || summary.tagName !== "SUMMARY") return undefined;
  const menu = [...details.children].find(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.dataset.animatedMenu !== undefined,
  );
  return menu === undefined ? undefined : { menu, summary };
}

export function updateAnimatedMenuOrigin(parts: AnimatedMenuParts): void {
  const { menu, summary } = parts;
  const previousAnimation = menu.style.animation;
  const previousTransform = menu.style.transform;
  menu.style.animation = "none";
  menu.style.transform = "none";
  const menuRect = menu.getBoundingClientRect();
  const summaryRect = summary.getBoundingClientRect();
  menu.style.animation = previousAnimation;
  menu.style.transform = previousTransform;

  if (menuRect.width > 0 && menuRect.height > 0) {
    const deltaX = summaryRect.left + summaryRect.width / 2 - (menuRect.left + menuRect.width / 2);
    const deltaY = summaryRect.top + summaryRect.height / 2 - (menuRect.top + menuRect.height / 2);
    // Viewport offsets include ancestor scaling, while CSS translations use local pixels.
    menu.style.setProperty("--menu-origin-x", `${(deltaX * menu.offsetWidth) / menuRect.width}px`);
    menu.style.setProperty(
      "--menu-origin-y",
      `${(deltaY * menu.offsetHeight) / menuRect.height}px`,
    );
    menu.style.setProperty("--menu-origin-scale-x", String(summaryRect.width / menuRect.width));
    menu.style.setProperty("--menu-origin-scale-y", String(summaryRect.height / menuRect.height));
  }
}

export function refreshAnimatedMenuOrigin(details: HTMLDetailsElement): void {
  const parts = findAnimatedMenuParts(details);
  if (parts !== undefined) updateAnimatedMenuOrigin(parts);
}

export function prepareAnimatedMenu(details: HTMLDetailsElement, phase?: AnimatedMenuPhase): void {
  const parts = findAnimatedMenuParts(details);
  if (parts === undefined) return;

  const nextPhase = phase ?? (details.open ? "opening" : undefined);
  if (nextPhase === undefined) {
    delete details.dataset.menuPhase;
    return;
  }
  if (details.dataset.menuPhase === nextPhase) {
    if (nextPhase === "opening" && details.open) updateAnimatedMenuOrigin(parts);
    return;
  }
  if (nextPhase === "opening" && !details.open) {
    details.dataset.menuPhase = nextPhase;
    return;
  }

  // A reversal continues from where the running animation is instead of restarting it.
  const reversing =
    details.dataset.menuPhase === "opening" || details.dataset.menuPhase === "closing";
  const progress = reversing ? captureMotionProgress(parts.menu) : undefined;
  updateAnimatedMenuOrigin(parts);
  details.dataset.menuPhase = nextPhase;
  resumeReversedMotion(parts.menu, progress);
}

export function prepareAnimatedMenuFromSummary(
  summary: HTMLElement,
  event?: AnimatedMenuSummaryEvent,
): void {
  const details = summary.parentElement;
  if (!(details instanceof HTMLDetailsElement)) return;
  if (!details.open) {
    prepareAnimatedMenu(details, "opening");
    return;
  }
  if (event === undefined) {
    prepareAnimatedMenu(details, "closing");
    return;
  }
  event.preventDefault();
  if (details.dataset.menuPhase === "closing") prepareAnimatedMenu(details, "opening");
  else closeAnimatedMenu(details);
}

export function closeAnimatedMenu(details: HTMLDetailsElement): void {
  if (!details.open) return;
  prepareAnimatedMenu(details, "closing");
}

/**
 * All animated dropdowns dismiss when pointer or focus interaction moves outside
 * the open menu. App-owned menus use the app-level capture handler; reusable
 * components must apply this same contract locally.
 */
export function dismissAnimatedMenuFromInteraction(
  details: HTMLDetailsElement | null,
  target?: EventTarget | null,
): void {
  if (details === null || !details.open) return;
  if (target instanceof Node && details.contains(target)) return;
  closeAnimatedMenu(details);
}

/**
 * Closes an open menu when Escape is pressed inside it and returns focus to its summary.
 * Returns whether the key was handled, so callers can stop other Escape behavior.
 */
export function closeAnimatedMenuOnEscape(
  details: HTMLDetailsElement | null,
  event: {
    readonly key: string;
    readonly target: EventTarget | null;
    preventDefault(): void;
    stopPropagation(): void;
  },
): boolean {
  if (event.key !== "Escape" || details === null || !details.open) return false;
  if (!(event.target instanceof Node) || !details.contains(event.target)) return false;
  event.preventDefault();
  event.stopPropagation();
  closeAnimatedMenu(details);
  details.querySelector("summary")?.focus();
  return true;
}

export function finishAnimatedMenu(
  details: HTMLDetailsElement,
  animationName: string,
  target: EventTarget | null,
): void {
  const parts = findAnimatedMenuParts(details);
  if (parts === undefined || target !== parts.menu) return;
  if (animationName === ANIMATED_MENU_OPEN && details.open) {
    details.dataset.menuPhase = "open";
  } else if (animationName === ANIMATED_MENU_CLOSE && details.dataset.menuPhase === "closing") {
    details.open = false;
    delete details.dataset.menuPhase;
  }
}
