import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  EFFICIENCY_IDLE_DELAY_MS,
  NORMAL_IDLE_DELAY_MS,
  useBrowserActivity,
  type BrowserActivity,
} from "./useBrowserActivity";

let activity!: BrowserActivity;
function Harness({ efficiencyMode }: { efficiencyMode: boolean }) {
  activity = useBrowserActivity(efficiencyMode);
  return null;
}

const root = () => createRoot(document.createElement("div"));
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("goes idle after each mode's delay, wakes on local input and keeps the input time across mode changes", async () => {
  const view = root();
  await act(async () => view.render(<Harness efficiencyMode={false} />));
  await advance(NORMAL_IDLE_DELAY_MS - 1_000);
  expect(activity.idle).toBe(false);
  // Pointer movement while active only moves the deadline.
  await act(async () => window.dispatchEvent(new Event("pointermove")));
  await advance(2_000);
  expect(activity.idle).toBe(false);
  await advance(NORMAL_IDLE_DELAY_MS);
  expect(activity.idle).toBe(true);
  expect(document.documentElement.dataset.activity).toBe("idle");

  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown")));
  expect(activity.idle).toBe(false);
  expect(document.documentElement.dataset.activity).toBe("active");

  // Switching to Efficiency mode measures from the last input rather than restarting.
  await advance(EFFICIENCY_IDLE_DELAY_MS + 1_000);
  expect(activity.idle).toBe(false);
  await act(async () => view.render(<Harness efficiencyMode />));
  expect(activity.idle).toBe(true);
  await act(async () => view.unmount());
  expect(document.documentElement.dataset.activity).toBeUndefined();
});

it("reports hidden tabs without treating visibility or focus as activity", async () => {
  let visibility: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  const view = root();
  await act(async () => view.render(<Harness efficiencyMode />));
  visibility = "hidden";
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(activity).toEqual({ idle: false, hidden: true });
  await advance(EFFICIENCY_IDLE_DELAY_MS);
  expect(activity).toEqual({ idle: true, hidden: true });

  visibility = "visible";
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  expect(activity).toEqual({ idle: true, hidden: false });
  await act(async () => view.unmount());
  vi.restoreAllMocks();
});
