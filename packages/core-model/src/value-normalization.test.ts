import { describe, expect, it } from "vitest";

import {
  clampInteger,
  isHexColor,
  isIntegerInRange,
  isPositiveFiniteNumber,
  isUnitInterval,
  normalizeHexColor,
} from "./value-normalization.js";

describe("value normalization", () => {
  it("accepts only six-digit hexadecimal colors and lowercases them", () => {
    expect(isHexColor("#A1b2C3")).toBe(true);
    expect(isHexColor("#abc")).toBe(false);
    expect(isHexColor(0xabcdef)).toBe(false);
    expect(normalizeHexColor("#A1B2C3", "#000000")).toBe("#a1b2c3");
    expect(normalizeHexColor("red", "#000000")).toBe("#000000");
  });

  it("checks and clamps numeric ranges", () => {
    expect(isPositiveFiniteNumber(0)).toBe(false);
    expect(isPositiveFiniteNumber(Infinity)).toBe(false);
    expect(isUnitInterval(1)).toBe(true);
    expect(isUnitInterval(1.01)).toBe(false);
    expect(isIntegerInRange(20, 1, 20)).toBe(true);
    expect(isIntegerInRange(2.5, 1, 20)).toBe(false);
    expect(clampInteger(12.6, 0, 64, 0)).toBe(13);
    expect(clampInteger(99, 1, 20, 3)).toBe(20);
    expect(clampInteger(Number.NaN, 1, 20, 3)).toBe(3);
    expect(clampInteger("4", 1, 20, 3)).toBe(3);
  });
});
