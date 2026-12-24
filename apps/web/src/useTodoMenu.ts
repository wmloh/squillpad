import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { useEscapeLayer, useMotionSettle } from "@squillpad/ui";

/** Where a To-Do context menu opens, relative to the element it follows. */
export interface TodoMenuAnchor {
  readonly trigger: HTMLElement;
  readonly x: number;
  readonly y: number;
  /** Takes focus back when the menu is dismissed; the trigger otherwise. */
  readonly focus?: HTMLElement;
}

/** Placement, motion, dismissal and focus shared by the To-Do group and task menus. */
export function useTodoMenu(
  anchor: TodoMenuAnchor,
  view: string,
  arrowKeys: boolean,
  onClose: () => void,
) {
  const [phase, setPhase] = useState<"opening" | "open" | "closing">("opening");
  const [style, setStyle] = useState<CSSProperties>({ left: 0, top: 0, visibility: "hidden" });
  const menu = useRef<HTMLDivElement>(null);
  const capture = useMotionSettle(menu, phase, (settled) => {
    if (settled === "opening") setPhase("open");
    else onClose();
  });
  const close = useCallback(() => {
    if (phase === "closing") return;
    capture();
    setPhase("closing");
  }, [capture, phase]);
  const restoreFocus = () => {
    if (!menu.current) return;
    const focus = anchor.focus?.isConnected ? anchor.focus : anchor.trigger;
    if (focus.isConnected) focus.focus({ preventScroll: true });
    close();
  };
  useEscapeLayer(phase !== "closing", { element: () => menu.current, onEscape: restoreFocus });
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const position = () => {
      if (!anchor.trigger.isConnected) return;
      const rect = anchor.trigger.getBoundingClientRect();
      const x = rect.left + anchor.x;
      const y = rect.top + anchor.y;
      const left = Math.max(8, Math.min(x, window.innerWidth - element.offsetWidth - 8));
      const top = Math.max(8, Math.min(y, window.innerHeight - element.offsetHeight - 8));
      setStyle({
        left,
        top,
        "--context-menu-origin-x": `${x - left}px`,
        "--context-menu-origin-y": `${y - top}px`,
      } as CSSProperties);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    observer.observe(anchor.trigger);
    document.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      document.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [anchor, view]);
  useLayoutEffect(() => {
    if (phase === "open") {
      const focus =
        menu.current?.querySelector<HTMLElement>("[data-todo-menu-focus]") ??
        menu.current?.querySelector<HTMLElement>("input:not(:disabled)") ??
        (arrowKeys
          ? menu.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')
          : undefined) ??
        menu.current?.querySelector<HTMLElement>("button:not(:disabled)");
      focus?.focus({ preventScroll: true });
    }
  }, [phase, view, arrowKeys]);
  useEffect(() => {
    const outside = (event: Event) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [close]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (!arrowKeys) return;
    const items = [
      ...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []),
    ];
    const current = items.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: current + 1,
      ArrowRight: current + 1,
      ArrowUp: current - 1,
      ArrowLeft: current - 1,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined) return;
    items[(next + items.length) % items.length]?.focus();
    event.preventDefault();
  };
  return {
    close,
    restoreFocus,
    surface: {
      ref: menu,
      style,
      "data-context-menu-phase": phase,
      inert: phase !== "open",
      onContextMenu: (event: MouseEvent) => event.preventDefault(),
      onKeyDown,
    },
  };
}
