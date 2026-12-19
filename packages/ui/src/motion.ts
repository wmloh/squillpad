/** Durations mirrored by the `--ui-motion-*` duration tokens in the web stylesheet. */
export const MOTION_FEEDBACK_MS = 100;
export const MOTION_MENU_ENTER_MS = 150;
export const MOTION_MENU_EXIT_MS = 120;
export const MOTION_LAYOUT_MS = 220;

/** Without a media query API (as in tests), motion is treated as reduced so phases settle at once. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type Easing = (time: number) => number;

const NAMED_EASINGS: Readonly<Record<string, readonly [number, number, number, number]>> = {
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
};

function cubicBezier(x1: number, y1: number, x2: number, y2: number): Easing {
  const axis = (a: number, b: number, t: number) =>
    3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3;
  return (time) => {
    let low = 0;
    let high = 1;
    for (let step = 0; step < 24; step += 1) {
      const middle = (low + high) / 2;
      if (axis(x1, x2, middle) < time) low = middle;
      else high = middle;
    }
    return axis(y1, y2, (low + high) / 2);
  };
}

export function parseEasing(value: string | undefined): Easing {
  const text = value?.trim() ?? "linear";
  const named = NAMED_EASINGS[text];
  if (named !== undefined) return cubicBezier(...named);
  const match = /^cubic-bezier\(([^)]+)\)$/.exec(text);
  const points = match?.[1]?.split(",").map(Number);
  if (points?.length === 4 && points.every(Number.isFinite)) {
    return cubicBezier(points[0]!, points[1]!, points[2]!, points[3]!);
  }
  return (time) => time;
}

function invertEasing(easing: Easing, value: number): number {
  let low = 0;
  let high = 1;
  for (let step = 0; step < 24; step += 1) {
    const middle = (low + high) / 2;
    if (easing(middle) < value) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

interface RunningMotion {
  readonly animation: Animation;
  readonly duration: number;
  readonly easing: Easing;
}

/** CSS animations on the element itself or, with pseudo-elements, on its own pseudo-elements. */
function runningMotions(element: Element, pseudoElements: boolean): RunningMotion[] {
  if (typeof element.getAnimations !== "function" || typeof KeyframeEffect === "undefined") {
    return [];
  }
  const motions: RunningMotion[] = [];
  for (const animation of element.getAnimations({ subtree: pseudoElements })) {
    const effect = animation.effect;
    if (!("animationName" in animation) || animation.playState === "idle") continue;
    if (!(effect instanceof KeyframeEffect) || effect.target !== element) continue;
    if (!pseudoElements && effect.pseudoElement !== null) continue;
    const duration = Number(effect.getComputedTiming().duration);
    if (!Number.isFinite(duration) || duration <= 0) continue;
    motions.push({ animation, duration, easing: parseEasing(effect.getKeyframes()[0]?.easing) });
  }
  return motions;
}

/**
 * Returns how far, visually, the element's current CSS animation has travelled (0 at its start,
 * 1 at its end), or undefined when nothing is animating. Read it before switching to the
 * opposite phase.
 */
export function captureMotionProgress(element: Element | null | undefined): number | undefined {
  if (element === null || element === undefined) return undefined;
  const motion = runningMotions(element, false).at(-1);
  if (motion === undefined) return undefined;
  const time = Number(motion.animation.currentTime ?? 0);
  const fraction = Math.min(1, Math.max(0, time / motion.duration));
  return motion.easing(fraction);
}

/**
 * Moves the element's newly started opposite animations (including its backdrop) to the point
 * that mirrors `progress`, so a reversal turns around without a jump. Without a progress the
 * animations are left alone. Returns the time left in milliseconds for the element's own
 * animation, or undefined when it is not animating.
 */
export function resumeReversedMotion(
  element: Element | null | undefined,
  progress: number | undefined,
): number | undefined {
  if (element === null || element === undefined) return undefined;
  let remaining: number | undefined;
  for (const motion of runningMotions(element, true)) {
    const elapsed =
      progress === undefined
        ? Math.min(motion.duration, Number(motion.animation.currentTime ?? 0))
        : invertEasing(motion.easing, 1 - progress) * motion.duration;
    if (progress !== undefined) motion.animation.currentTime = elapsed;
    const effect = motion.animation.effect as KeyframeEffect;
    if (effect.pseudoElement === null) remaining = Math.max(0, motion.duration - elapsed);
  }
  return remaining;
}
