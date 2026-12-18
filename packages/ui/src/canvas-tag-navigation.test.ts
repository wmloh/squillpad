import { describe, expect, it } from "vitest";

import { cameraCentre, cameraCentredAt, planTagTravel } from "./canvas-tag-navigation";

const viewport = { width: 1600, height: 900 };

describe("tag travel", () => {
  it("starts and ends exactly on the two cameras", () => {
    const from = cameraCentredAt({ x: 0, y: 0 }, 1, viewport);
    const to = cameraCentredAt({ x: 300, y: 120 }, 1, viewport);
    const travel = planTagTravel(from, to, viewport);
    expect(travel.at(0)).toEqual(from);
    expect(travel.at(1)).toBe(to);
    expect(travel.at(2)).toBe(to);
    const middle = cameraCentre(travel.at(0.5), viewport);
    expect(middle.x).toBeCloseTo(150);
    expect(middle.y).toBeCloseTo(60);
  });

  it("keeps the zoom for short trips and dips mid-flight for long ones", () => {
    const from = cameraCentredAt({ x: 0, y: 0 }, 1, viewport);
    const near = planTagTravel(from, cameraCentredAt({ x: 200, y: 0 }, 1, viewport), viewport);
    expect(near.at(0.5).zoom).toBeCloseTo(1);

    const far = planTagTravel(from, cameraCentredAt({ x: 20_000, y: 0 }, 1, viewport), viewport);
    const zooms = [0.25, 0.5, 0.75].map((progress) => far.at(progress).zoom);
    expect(zooms[1]).toBeCloseTo(0.1);
    expect(zooms[0]).toBeGreaterThan(zooms[1]!);
    expect(zooms[2]).toBeGreaterThan(zooms[1]!);
    expect(far.durationMs).toBeGreaterThan(near.durationMs);
    expect(far.durationMs).toBeLessThanOrEqual(950);
  });

  it("settles on the destination zoom", () => {
    const from = cameraCentredAt({ x: 0, y: 0 }, 2, viewport);
    const to = cameraCentredAt({ x: 50, y: 50 }, 0.5, viewport);
    const travel = planTagTravel(from, to, viewport);
    expect(travel.at(0.999).zoom).toBeCloseTo(0.5, 2);
  });
});
