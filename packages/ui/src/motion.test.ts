import { afterEach, describe, expect, it, vi } from "vitest";
import { captureMotionProgress, parseEasing, resumeReversedMotion } from "./motion";

class FakeKeyframeEffect {
  constructor(
    readonly target: object,
    readonly duration: number,
    readonly easing: string,
    readonly pseudoElement: string | null = null,
  ) {}
  getComputedTiming() {
    return { duration: this.duration };
  }
  getKeyframes() {
    return [{ easing: this.easing }];
  }
}

function fakeElement(
  motions: (target: object) => { currentTime: number; effect: FakeKeyframeEffect }[],
) {
  const element = {} as Element;
  const animations = motions(element).map((motion) => ({
    ...motion,
    animationName: "fake",
    playState: "running",
  }));
  element.getAnimations = () => animations as unknown as Animation[];
  return { element, animations };
}

describe("motion reversal", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("parses CSS easings with fixed endpoints", () => {
    for (const easing of ["linear", "ease", "ease-out", "cubic-bezier(0.22, 1, 0.36, 1)"]) {
      const curve = parseEasing(easing);
      expect(curve(0)).toBeCloseTo(0, 3);
      expect(curve(1)).toBeCloseTo(1, 3);
    }
    expect(parseEasing("cubic-bezier(0.22, 1, 0.36, 1)")(0.3)).toBeGreaterThan(0.6);
  });

  it("continues the opposite animation from the mirrored visual point", () => {
    vi.stubGlobal("KeyframeEffect", FakeKeyframeEffect);
    const opening = fakeElement((target) => [
      { currentTime: 60, effect: new FakeKeyframeEffect(target, 150, "linear") },
    ]);
    const progress = captureMotionProgress(opening.element);
    expect(progress).toBeCloseTo(0.4, 3);

    const closing = fakeElement((target) => [
      { currentTime: 0, effect: new FakeKeyframeEffect(target, 120, "linear") },
      { currentTime: 0, effect: new FakeKeyframeEffect(target, 120, "linear", "::backdrop") },
    ]);
    const remaining = resumeReversedMotion(closing.element, progress);
    expect(closing.animations[0]!.currentTime).toBeCloseTo(72, 1);
    expect(closing.animations[1]!.currentTime).toBeCloseTo(72, 1);
    expect(remaining).toBeCloseTo(48, 1);
  });

  it("reports the remaining time without seeking when nothing was interrupted", () => {
    vi.stubGlobal("KeyframeEffect", FakeKeyframeEffect);
    const settled = fakeElement((target) => [
      { currentTime: 20, effect: new FakeKeyframeEffect(target, 220, "ease") },
    ]);
    expect(resumeReversedMotion(settled.element, undefined)).toBe(200);
    expect(settled.animations[0]!.currentTime).toBe(20);
    expect(captureMotionProgress({} as Element)).toBeUndefined();
    expect(resumeReversedMotion(null, 0.5)).toBeUndefined();
  });
});
