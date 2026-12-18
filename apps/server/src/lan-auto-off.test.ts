import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { LAN_AUTO_OFF_MS, LanAutoOff } from "./lan-auto-off.js";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function controller() {
  const expiries: boolean[] = [];
  let release: (() => void) | undefined;
  let hold = false;
  const autoOff = new LanAutoOff({
    expire: async (stillDue) => {
      if (hold) await new Promise<void>((resolve) => (release = resolve));
      const due = stillDue();
      expiries.push(due);
      if (due) autoOff.update({ sharingEnabled: false });
    },
  });
  return {
    autoOff,
    expiries,
    holdNext: () => {
      hold = true;
    },
    release: async () => {
      hold = false;
      release?.();
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

it("starts only for Efficiency mode with sharing on and no remote browsers", async () => {
  const { autoOff, expiries } = controller();
  autoOff.update({ sharingEnabled: true });
  expect(autoOff.pending).toBe(false);
  autoOff.update({ efficiencyMode: true, remoteBrowsers: 1 });
  expect(autoOff.pending).toBe(false);
  autoOff.update({ remoteBrowsers: 0 });
  expect(autoOff.pending).toBe(true);
  await vi.advanceTimersByTimeAsync(LAN_AUTO_OFF_MS - 1);
  expect(expiries).toEqual([]);
  // Unrelated updates while due keep the original deadline.
  autoOff.update({ efficiencyMode: true });
  await vi.advanceTimersByTimeAsync(1);
  expect(expiries).toEqual([true]);
  expect(autoOff.pending).toBe(false);
});

it("restarts a full countdown after each interruption and cancels on mode or sharing changes", async () => {
  const { autoOff, expiries } = controller();
  autoOff.update({ efficiencyMode: true, sharingEnabled: true });
  await vi.advanceTimersByTimeAsync(LAN_AUTO_OFF_MS - 1_000);
  autoOff.update({ remoteBrowsers: 1 });
  autoOff.update({ remoteBrowsers: 0 });
  await vi.advanceTimersByTimeAsync(LAN_AUTO_OFF_MS - 1);
  expect(expiries).toEqual([]);
  autoOff.update({ efficiencyMode: false });
  expect(autoOff.pending).toBe(false);
  autoOff.update({ efficiencyMode: true });
  autoOff.update({ sharingEnabled: false });
  await vi.advanceTimersByTimeAsync(LAN_AUTO_OFF_MS * 2);
  expect(expiries).toEqual([]);
  // Re-enabling sharing starts again, every time.
  autoOff.update({ sharingEnabled: true });
  await vi.advanceTimersByTimeAsync(LAN_AUTO_OFF_MS);
  autoOff.update({ sharingEnabled: true });
  await vi.advanceTimersByTimeAsync(LAN_AUTO_OFF_MS);
  expect(expiries).toEqual([true, true]);
});

it("treats an in-flight expiry as stale after a connection and then counts afresh", async () => {
  const { autoOff, expiries, holdNext, release } = controller();
  holdNext();
  autoOff.update({ efficiencyMode: true, sharingEnabled: true });
  await vi.advanceTimersByTimeAsync(LAN_AUTO_OFF_MS);
  // A browser arrives and leaves while the expiry waits for earlier sharing transitions.
  autoOff.update({ remoteBrowsers: 1 });
  autoOff.update({ remoteBrowsers: 0 });
  expect(autoOff.pending).toBe(false);
  await release();
  expect(expiries).toEqual([false]);
  expect(autoOff.pending).toBe(true);
  await vi.advanceTimersByTimeAsync(LAN_AUTO_OFF_MS);
  expect(expiries).toEqual([false, true]);
});

it("does not expire after close", async () => {
  const { autoOff, expiries } = controller();
  autoOff.update({ efficiencyMode: true, sharingEnabled: true });
  autoOff.close();
  await vi.advanceTimersByTimeAsync(LAN_AUTO_OFF_MS);
  expect(expiries).toEqual([]);

  const second = controller();
  second.holdNext();
  second.autoOff.update({ efficiencyMode: true, sharingEnabled: true });
  await vi.advanceTimersByTimeAsync(LAN_AUTO_OFF_MS);
  second.autoOff.close();
  await second.release();
  expect(second.expiries).toEqual([false]);
  expect(second.autoOff.pending).toBe(false);
});
