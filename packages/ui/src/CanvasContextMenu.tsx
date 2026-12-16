import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import type { Point } from "./canvas-camera";

import {
  closeAnimatedMenu,
  dismissAnimatedMenuFromInteraction,
  finishAnimatedMenu,
  prepareAnimatedMenu,
} from "./animated-menu";

export interface CanvasContextMenuState {
  /** Where the menu opens, in surface coordinates. */
  readonly anchor: Point;
  /** The world point new objects are placed at. */
  readonly world: Point;
}

export interface CanvasContextMenuItem {
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly icon: ReactNode;
  readonly select: () => void;
}

const EDGE_MARGIN_PX = 8;

/**
 * The menu's offset from its anchor: down and right of the pointer, flipped to the other side
 * of the anchor along an axis that would overflow the surface.
 */
export function contextMenuOffset(
  anchor: Point,
  menu: { readonly width: number; readonly height: number },
  surface: { readonly width: number; readonly height: number },
): Point {
  const axis = (start: number, size: number, limit: number) =>
    start + size + EDGE_MARGIN_PX <= limit || start - size < EDGE_MARGIN_PX ? 0 : -size;
  return {
    x: axis(anchor.x, menu.width, surface.width),
    y: axis(anchor.y, menu.height, surface.height),
  };
}

/**
 * The canvas right-click menu. It reuses the animated disclosure protocol with an invisible
 * summary at the pointer, so it grows from and shrinks back to where it was opened.
 */
export function CanvasContextMenu({
  menu,
  surfaceSize,
  zIndex,
  items,
  onClosed,
  onDismissWithKeyboard,
}: {
  readonly menu: CanvasContextMenuState;
  readonly surfaceSize: { readonly width: number; readonly height: number };
  readonly zIndex: number;
  readonly items: readonly CanvasContextMenuItem[];
  readonly onClosed: () => void;
  /** Returns focus to the canvas after Escape. */
  readonly onDismissWithKeyboard: () => void;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  useLayoutEffect(() => {
    const details = detailsRef.current;
    const content = contentRef.current;
    if (details === null || content === null) return;
    details.open = true;
    const offset = contextMenuOffset(
      menu.anchor,
      { width: content.offsetWidth, height: content.offsetHeight },
      surfaceSize,
    );
    content.style.left = `${offset.x}px`;
    content.style.top = `${offset.y}px`;
    prepareAnimatedMenu(details, "opening");
    content.querySelector("button")?.focus({ preventScroll: true });
    // Opened once per menu; a new right-click remounts it at the new anchor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const dismiss = (event: Event) =>
      dismissAnimatedMenuFromInteraction(detailsRef.current, event.target);
    const close = () => {
      if (detailsRef.current !== null) closeAnimatedMenu(detailsRef.current);
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    document.addEventListener("wheel", dismiss, { capture: true, passive: true });
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
      document.removeEventListener("wheel", dismiss, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, []);

  const moveFocus = (step: number | "first" | "last") => {
    const buttons = [...(contentRef.current?.querySelectorAll("button") ?? [])];
    if (buttons.length === 0) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      step === "first"
        ? 0
        : step === "last"
          ? buttons.length - 1
          : (current + step + buttons.length) % buttons.length;
    buttons[next]!.focus();
  };

  return (
    <details
      ref={detailsRef}
      className="canvas-context-menu"
      style={{ left: menu.anchor.x, top: menu.anchor.y, zIndex }}
      data-canvas-editor="active"
      onAnimationEnd={(event) => {
        finishAnimatedMenu(event.currentTarget, event.animationName, event.target);
        if (!event.currentTarget.open) onClosedRef.current();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        const keys: Record<string, () => void> = {
          ArrowDown: () => moveFocus(1),
          ArrowUp: () => moveFocus(-1),
          Home: () => moveFocus("first"),
          End: () => moveFocus("last"),
          Escape: () => {
            closeAnimatedMenu(event.currentTarget);
            onDismissWithKeyboard();
          },
        };
        const handle = keys[event.key];
        event.stopPropagation();
        if (handle === undefined) return;
        event.preventDefault();
        handle();
      }}
    >
      <summary className="canvas-context-menu__origin" tabIndex={-1} aria-hidden="true" />
      <div
        ref={contentRef}
        className="canvas-context-menu__content"
        data-animated-menu
        role="menu"
        aria-label="Add to canvas"
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            title={item.title}
            onClick={(event) => {
              // Close first so the new object's editor can take focus from the menu.
              const details = event.currentTarget.closest("details");
              if (details !== null) closeAnimatedMenu(details);
              item.select();
            }}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </details>
  );
}
