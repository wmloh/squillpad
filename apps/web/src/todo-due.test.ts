// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEADLINE_MAX_WAIT_MS, onDeadline } from "./deadline";
import { fromLocalInput, snoozeTime, SNOOZE_OPTIONS, toLocalInput } from "./todo-due";

describe("snoozeTime", () => {
  const reminder = new Date(2026, 0, 5, 9, 0);
  const at = (label: string, now: Date) =>
    snoozeTime(
      reminder.toISOString(),
      SNOOZE_OPTIONS.find((option) => option.label === label)!,
      now.valueOf(),
    );

  it("counts from the click, except Tomorrow, which keeps the reminder time", () => {
    const late = new Date(2026, 0, 5, 9, 40);
    expect(at("5 minutes", late)).toEqual(new Date(2026, 0, 5, 9, 45));
    expect(at("3 hours", late)).toEqual(new Date(2026, 0, 5, 12, 40));
    expect(at("Tomorrow", late)).toEqual(new Date(2026, 0, 6, 9, 0));
  });

  it("moves Tomorrow to the next future day for a reminder missed by days", () => {
    expect(at("Tomorrow", new Date(2026, 0, 8, 8, 0))).toEqual(new Date(2026, 0, 8, 9, 0));
    expect(at("Tomorrow", new Date(2026, 0, 8, 9, 0))).toEqual(new Date(2026, 0, 9, 9, 0));
  });

  it("round-trips local input values", () => {
    expect(fromLocalInput(toLocalInput(reminder))).toBe(reminder.toISOString());
    expect(fromLocalInput("")).toBeUndefined();
  });
});

describe("onDeadline", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("waits on one timer, fires once and stops when cancelled", () => {
    const reached = vi.fn();
    onDeadline(Date.now() + 40 * 24 * 60 * 60_000, reached);
    const cancelled = vi.fn();
    onDeadline(Date.now() + 1_000, cancelled)();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(40 * 24 * 60 * 60_000 - 1);
    expect(reached).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reached).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    window.dispatchEvent(new Event("focus"));
    expect(reached).toHaveBeenCalledTimes(1);
    expect(cancelled).not.toHaveBeenCalled();
  });

  it("catches up on focus after the computer slept through the deadline", () => {
    const reached = vi.fn();
    onDeadline(Date.now() + DEADLINE_MAX_WAIT_MS, reached);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    expect(reached).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("focus"));
    expect(reached).toHaveBeenCalledTimes(1);
  });
});
