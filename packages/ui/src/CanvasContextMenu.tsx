import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { Point } from "./canvas-camera";

import {
  closeAnimatedMenu,
  dismissAnimatedMenuFromInteraction,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  refreshAnimatedMenuOrigin,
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
  readonly select?: () => void;
  readonly disabled?: boolean;
  readonly color?: { readonly colors: readonly string[]; readonly apply: (color: string) => void };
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
  label = "Add to canvas",
}: {
  readonly menu: CanvasContextMenuState;
  readonly surfaceSize: { readonly width: number; readonly height: number };
  readonly zIndex: number;
  readonly items: readonly CanvasContextMenuItem[];
  readonly label?: string;
  readonly onClosed: () => void;
  /** Returns focus to the canvas after Escape. */
  readonly onDismissWithKeyboard: () => void;
}) {
  const [expandedPalette, setExpandedPalette] = useState<string>();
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
    (content.querySelector<HTMLElement>("button:not(:disabled)") ?? content).focus({
      preventScroll: true,
    });
    // Opened once per menu; a new right-click remounts it at the new anchor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const details = detailsRef.current;
    const content = contentRef.current;
    if (details === null || content === null || !details.open) return;
    const offset = contextMenuOffset(
      menu.anchor,
      { width: content.offsetWidth, height: content.offsetHeight },
      surfaceSize,
    );
    content.style.left = `${offset.x}px`;
    content.style.top = `${offset.y}px`;
    refreshAnimatedMenuOrigin(details);
    if (expandedPalette !== undefined) {
      content
        .querySelector<HTMLElement>(".canvas-context-menu__palette button")
        ?.focus({ preventScroll: true });
    }
  }, [expandedPalette, menu.anchor, surfaceSize]);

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
    const buttons = [
      ...(contentRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? []),
    ];
    if (buttons.length === 0) return;
    const current = buttons.indexOf(document.activeElement as HTMLElement);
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
          ...(expandedPalette === undefined
            ? {}
            : { ArrowRight: () => moveFocus(1), ArrowLeft: () => moveFocus(-1) }),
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
        aria-label={label}
        tabIndex={-1}
      >
        {items.map((item) => (
          <div key={item.id} role="none">
            <button
              type="button"
              role="menuitem"
              title={item.title}
              disabled={item.disabled}
              aria-expanded={item.color === undefined ? undefined : expandedPalette === item.id}
              onClick={(event) => {
                if (item.color !== undefined) {
                  setExpandedPalette((current) => (current === item.id ? undefined : item.id));
                  return;
                }
                const details = event.currentTarget.closest("details");
                if (details !== null) closeAnimatedMenu(details);
                item.select?.();
              }}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.color !== undefined && (
                <span className="canvas-context-menu__chevron" aria-hidden="true">
                  {expandedPalette === item.id ? "▴" : "▾"}
                </span>
              )}
            </button>
            {item.color !== undefined && expandedPalette === item.id && (
              <div
                className="canvas-context-menu__palette"
                role="group"
                aria-label="Palette colors"
              >
                {item.color.colors.map((color) => (
                  <button
                    key={color}
                    type="button"
                    role="menuitem"
                    className="canvas-context-menu__swatch"
                    aria-label={`Change color to ${color}`}
                    title={color}
                    style={{ backgroundColor: color }}
                    onClick={() => {
                      item.color?.apply(color);
                      if (detailsRef.current !== null) closeAnimatedMenu(detailsRef.current);
                      onDismissWithKeyboard();
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}
