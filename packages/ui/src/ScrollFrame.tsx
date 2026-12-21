import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * Width of the strip, starting at the rail's left edge, where resting the pointer reveals the
 * overlay scrollbar. The rail can sit in a gutter beside the frame (`--scroll-rail-offset`).
 */
const SCROLLBAR_ZONE_WIDTH = 12;
const SCROLLBAR_REVEAL_DELAY_MS = 1000;
const SCROLLBAR_HIDE_DELAY_MS = 1000;
const SCROLLBAR_THUMB_MIN_SIZE = 24;
/** Gap between the thumb's travel and the frame's top and bottom edges, matching the CSS. */
const SCROLLBAR_TRACK_INSET = 4;

export interface ScrollFrameProps {
  readonly className?: string;
  /** Adds an overlay scrollbar revealed by resting the pointer at the right edge. */
  readonly scrollbar?: boolean;
  /** The scrolling element. It must be the frame's first element child. */
  readonly children: ReactNode;
}

/**
 * Wraps a vertical scroller whose native scrollbar stays hidden. Content clipped at either end
 * fades out under a small caret; with `scrollbar`, a thin thumb fades in after the pointer rests
 * at the right edge and fades out after it has been away for a moment.
 */
export function ScrollFrame({ className, scrollbar = false, children }: ScrollFrameProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);

  // Children may swap the scrolling element (for example an empty message for a list), so this
  // checks after every render; it only sets state when the element changed, so it settles.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const first = frameRef.current?.firstElementChild;
    const next =
      first instanceof HTMLElement && !first.classList.contains("scroll-frame__chrome")
        ? first
        : null;
    if (next !== scroller) setScroller(next);
  });

  useEffect(() => {
    const frame = frameRef.current;
    if (frame === null || scroller === null) return;

    const measure = () => {
      const { scrollTop, scrollHeight, clientHeight } = scroller;
      const range = scrollHeight - clientHeight;
      const tokens: string[] = [];
      if (range > 1 && scrollTop > 1) tokens.push("before");
      if (range > 1 && scrollTop < range - 1) tokens.push("after");
      const overflow = tokens.join(" ");
      if (frame.dataset.overflow !== overflow) frame.dataset.overflow = overflow;
      if (!scrollbar) return;
      const track = Math.max(0, clientHeight - SCROLLBAR_TRACK_INSET * 2);
      const size =
        range > 1
          ? Math.min(
              track,
              Math.max(SCROLLBAR_THUMB_MIN_SIZE, (track * clientHeight) / scrollHeight),
            )
          : track;
      const offset = range > 1 ? ((track - size) * Math.min(scrollTop, range)) / range : 0;
      frame.style.setProperty("--scroll-thumb-size", `${size}px`);
      frame.style.setProperty("--scroll-thumb-offset", `${offset}px`);
      frame.toggleAttribute("data-scrollable", range > 1);
    };

    let pending = 0;
    const schedule = () => {
      if (pending === 0) {
        pending = requestAnimationFrame(() => {
          pending = 0;
          measure();
        });
      }
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });

    // Content can grow or shrink without the scroller itself changing size.
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
    const observeContent = () => {
      if (resizeObserver === undefined) return;
      resizeObserver.disconnect();
      resizeObserver.observe(scroller);
      for (const child of Array.from(scroller.children)) resizeObserver.observe(child);
    };
    observeContent();
    const mutationObserver =
      typeof MutationObserver === "undefined"
        ? undefined
        : new MutationObserver(() => {
            observeContent();
            schedule();
          });
    mutationObserver?.observe(scroller, { childList: true });

    return () => {
      if (pending !== 0) cancelAnimationFrame(pending);
      scroller.removeEventListener("scroll", measure);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      delete frame.dataset.overflow;
    };
  }, [scroller, scrollbar]);

  useEffect(() => {
    const frame = frameRef.current;
    const rail = railRef.current;
    const thumb = thumbRef.current;
    if (!scrollbar || frame === null || rail === null || thumb === null || scroller === null) {
      return;
    }

    let revealTimer: number | undefined;
    let hideTimer: number | undefined;
    let visible = false;
    let inZone = false;
    let drag: { pointerId: number; startY: number; startScrollTop: number } | undefined;

    const setVisible = (next: boolean) => {
      visible = next;
      frame.toggleAttribute("data-scrollbar-visible", next);
    };
    const clearReveal = () => {
      window.clearTimeout(revealTimer);
      revealTimer = undefined;
    };
    const clearHide = () => {
      window.clearTimeout(hideTimer);
      hideTimer = undefined;
    };
    const enterZone = () => {
      clearHide();
      if (visible || revealTimer !== undefined) return;
      revealTimer = window.setTimeout(() => {
        revealTimer = undefined;
        if (inZone && frame.hasAttribute("data-scrollable")) setVisible(true);
      }, SCROLLBAR_REVEAL_DELAY_MS);
    };
    const leaveZone = () => {
      clearReveal();
      if (!visible || drag !== undefined || hideTimer !== undefined) return;
      hideTimer = window.setTimeout(() => {
        hideTimer = undefined;
        setVisible(false);
      }, SCROLLBAR_HIDE_DELAY_MS);
    };

    const pointerInZone = (event: PointerEvent) => {
      const frameBounds = frame.getBoundingClientRect();
      const railBounds = rail.getBoundingClientRect();
      return (
        event.clientX >= railBounds.left &&
        event.clientX <= railBounds.left + SCROLLBAR_ZONE_WIDTH &&
        event.clientY >= frameBounds.top &&
        event.clientY <= frameBounds.bottom
      );
    };
    // The zone may lie outside the frame, so the pointer is followed across the window.
    const handlePointerMove = (event: PointerEvent) => {
      if (drag !== undefined || event.pointerType === "touch") return;
      // A pressed button means another drag, such as a row reorder, owns the pointer.
      if (event.buttons !== 0 && !visible) return;
      inZone = frame.isConnected && frame.getClientRects().length > 0 && pointerInZone(event);
      if (inZone) enterZone();
      else leaveZone();
    };
    const handlePointerLeave = () => {
      inZone = false;
      leaveZone();
    };

    /** Drag range of the thumb against the scroll range of the content. */
    const scrollPerPixel = () => {
      const range = scroller.scrollHeight - scroller.clientHeight;
      const travel = rail.clientHeight - SCROLLBAR_TRACK_INSET * 2 - thumb.offsetHeight;
      return travel > 0 ? range / travel : 0;
    };
    const handleRailPointerDown = (event: PointerEvent) => {
      if (!visible || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.target === thumb) {
        drag = {
          pointerId: event.pointerId,
          startY: event.clientY,
          startScrollTop: scroller.scrollTop,
        };
        thumb.setPointerCapture(event.pointerId);
        frame.toggleAttribute("data-scrollbar-dragging", true);
        return;
      }
      // A click on the track pages toward it.
      const thumbBounds = thumb.getBoundingClientRect();
      const direction = event.clientY < thumbBounds.top ? -1 : 1;
      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      scroller.scrollBy({
        top: direction * scroller.clientHeight * 0.9,
        behavior: reduceMotion ? "auto" : "smooth",
      });
    };
    const handleThumbPointerMove = (event: PointerEvent) => {
      if (drag === undefined || event.pointerId !== drag.pointerId) return;
      event.preventDefault();
      scroller.scrollTop = drag.startScrollTop + (event.clientY - drag.startY) * scrollPerPixel();
    };
    const finishDrag = (event: PointerEvent) => {
      if (drag === undefined || event.pointerId !== drag.pointerId) return;
      drag = undefined;
      frame.removeAttribute("data-scrollbar-dragging");
      if (thumb.hasPointerCapture(event.pointerId)) thumb.releasePointerCapture(event.pointerId);
      inZone = pointerInZone(event);
      if (!inZone) leaveZone();
    };
    // The rail sits beside the scroller rather than inside it, so wheel input is forwarded.
    const handleRailWheel = (event: WheelEvent) => {
      if (!visible) return;
      event.preventDefault();
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? scroller.clientHeight
            : 1;
      scroller.scrollTop += event.deltaY * unit;
    };

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", handlePointerLeave);
    rail.addEventListener("pointerdown", handleRailPointerDown);
    rail.addEventListener("wheel", handleRailWheel, { passive: false });
    thumb.addEventListener("pointermove", handleThumbPointerMove);
    thumb.addEventListener("pointerup", finishDrag);
    thumb.addEventListener("pointercancel", finishDrag);
    return () => {
      clearReveal();
      clearHide();
      window.removeEventListener("pointermove", handlePointerMove);
      document.documentElement.removeEventListener("pointerleave", handlePointerLeave);
      rail.removeEventListener("pointerdown", handleRailPointerDown);
      rail.removeEventListener("wheel", handleRailWheel);
      thumb.removeEventListener("pointermove", handleThumbPointerMove);
      thumb.removeEventListener("pointerup", finishDrag);
      thumb.removeEventListener("pointercancel", finishDrag);
      frame.removeAttribute("data-scrollbar-visible");
      frame.removeAttribute("data-scrollbar-dragging");
    };
  }, [scroller, scrollbar]);

  return (
    <div
      ref={frameRef}
      className={className === undefined ? "scroll-frame" : `scroll-frame ${className}`}
    >
      {children}
      <span
        className="scroll-frame__chrome scroll-frame__cue scroll-frame__cue--before"
        aria-hidden="true"
      >
        <ScrollCueGlyph />
      </span>
      <span
        className="scroll-frame__chrome scroll-frame__cue scroll-frame__cue--after"
        aria-hidden="true"
      >
        <ScrollCueGlyph />
      </span>
      {scrollbar && (
        <div ref={railRef} className="scroll-frame__chrome scroll-frame__rail" aria-hidden="true">
          <div ref={thumbRef} className="scroll-frame__thumb" />
        </div>
      )}
    </div>
  );
}

function ScrollCueGlyph() {
  return (
    <svg viewBox="0 0 12 7" focusable="false">
      <path
        d="M1 6 6 1l5 5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
