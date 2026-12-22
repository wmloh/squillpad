/**
 * Longest single wait. Timers stop while a computer sleeps, so a long wait is split to bound how
 * late a deadline can be after waking; each split only compares two numbers. It also keeps waits
 * below the 24.8-day `setTimeout` limit.
 */
export const DEADLINE_MAX_WAIT_MS = 5 * 60_000;

/**
 * Runs `reached` once when the clock passes `at`, at once if it already has. It sleeps on one
 * timer rather than polling, and rechecks when the tab is shown, focused or back online.
 */
export function onDeadline(at: number, reached: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("focus", check);
    window.removeEventListener("online", check);
  };
  const check = () => {
    clearTimeout(timer);
    const remaining = at - Date.now();
    if (remaining > 0) {
      timer = setTimeout(check, Math.min(remaining, DEADLINE_MAX_WAIT_MS));
      return;
    }
    stop();
    reached();
  };
  document.addEventListener("visibilitychange", check);
  window.addEventListener("focus", check);
  window.addEventListener("online", check);
  check();
  return stop;
}
