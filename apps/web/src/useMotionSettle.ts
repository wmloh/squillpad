import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import {
  MOTION_MENU_ENTER_MS,
  MOTION_MENU_EXIT_MS,
  captureMotionProgress,
  prefersReducedMotion,
  resumeReversedMotion,
} from "@squillpad/ui";

export type MotionTransitionPhase = "opening" | "closing";

export interface MotionSettleOptions {
  readonly openDurationMs?: number;
  readonly closeDurationMs?: number;
  /** Restarts the settle timer when the animated surface changes identity mid-phase. */
  readonly identity?: unknown;
}

/**
 * Shared phase timing for custom popovers and dialogs: settles "opening" and "closing" once the
 * element's animation ends (at once with reduced motion), and continues a reversal from where the
 * interrupted animation was. Call the returned function just before switching to the opposite phase.
 */
export function useMotionSettle(
  elementRef: RefObject<Element | null>,
  phase: string | undefined,
  settle: (phase: MotionTransitionPhase) => void,
  {
    openDurationMs = MOTION_MENU_ENTER_MS,
    closeDurationMs = MOTION_MENU_EXIT_MS,
    identity,
  }: MotionSettleOptions = {},
): () => void {
  const reversalRef = useRef<number | undefined>(undefined);
  const settleRef = useRef(settle);
  settleRef.current = settle;

  useLayoutEffect(() => {
    if (phase !== "opening" && phase !== "closing") return;
    const progress = reversalRef.current;
    reversalRef.current = undefined;
    // The CSS animation is the source of truth; the durations only cover environments without it.
    const remaining = prefersReducedMotion()
      ? 0
      : (resumeReversedMotion(elementRef.current, progress) ??
        (phase === "opening" ? openDurationMs : closeDurationMs));
    if (remaining <= 0) {
      settleRef.current(phase);
      return;
    }
    const timer = window.setTimeout(() => settleRef.current(phase), remaining);
    return () => window.clearTimeout(timer);
  }, [closeDurationMs, elementRef, identity, openDurationMs, phase]);

  return useCallback(() => {
    reversalRef.current = captureMotionProgress(elementRef.current);
  }, [elementRef]);
}
