import { useEffect, useRef, useState } from "react";

/** Local inactivity before a browser counts as idle in normal mode. */
export const NORMAL_IDLE_DELAY_MS = 180_000;
/** Local inactivity before a browser counts as idle in Efficiency mode. */
export const EFFICIENCY_IDLE_DELAY_MS = 60_000;

/** Local pointer, pen, touch, keyboard and scroll input. Collaborator changes never count. */
const ACTIVITY_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel",
  "touchstart",
  "scroll",
] as const;

export interface BrowserActivity {
  /** No local input for the mode's idle delay. */
  readonly idle: boolean;
  /** The tab is hidden or minimized. */
  readonly hidden: boolean;
}

/**
 * Tracks whether this browser is idle. Input only records a timestamp; a one-shot timer checks
 * the deadline, and state changes only on idle/active transitions. Input after idle wakes the
 * browser at once. Switching modes, showing the tab or regaining focus recompute idleness from the
 * last input, so they neither reset nor manufacture activity.
 */
export function useBrowserActivity(efficiencyMode: boolean): BrowserActivity {
  const lastInputRef = useRef(Date.now());
  const [idle, setIdle] = useState(false);
  const [hidden, setHidden] = useState(() => document.visibilityState === "hidden");

  useEffect(() => {
    const delay = efficiencyMode ? EFFICIENCY_IDLE_DELAY_MS : NORMAL_IDLE_DELAY_MS;
    let timer: number | undefined;
    let idleNow = false;
    const evaluate = () => {
      window.clearTimeout(timer);
      timer = undefined;
      const remaining = lastInputRef.current + delay - Date.now();
      idleNow = remaining <= 0;
      setIdle(idleNow);
      if (!idleNow) timer = window.setTimeout(evaluate, remaining);
    };
    const input = () => {
      lastInputRef.current = Date.now();
      // While active, the pending deadline check finds the newer input and reschedules itself.
      if (idleNow) evaluate();
    };
    const visibility = () => {
      setHidden(document.visibilityState === "hidden");
      evaluate();
    };
    const options = { capture: true, passive: true } as const;
    for (const type of ACTIVITY_EVENTS) window.addEventListener(type, input, options);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("focus", evaluate);
    window.addEventListener("pageshow", evaluate);
    evaluate();
    return () => {
      window.clearTimeout(timer);
      for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, input, options);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("focus", evaluate);
      window.removeEventListener("pageshow", evaluate);
    };
  }, [efficiencyMode]);

  useEffect(() => {
    // Lets styles pause decorative animation without rerendering the components that use it.
    const root = document.documentElement;
    root.dataset.activity = idle ? "idle" : "active";
    return () => {
      delete root.dataset.activity;
    };
  }, [idle]);

  return { idle, hidden };
}
