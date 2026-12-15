import { describe, expect, it } from "vitest";

import {
  DRAWING_PALETTE_DEFAULT_SLOT_COUNT,
  DRAWING_PALETTE_MAX_SLOTS,
  isProfileDrawingPalettes,
  type ProfileDrawingPalettes,
} from "./profile-preferences";

function palettes(): ProfileDrawingPalettes {
  const slots = Array.from({ length: DRAWING_PALETTE_DEFAULT_SLOT_COUNT }, (_, index) => ({
    color: `#${String(index + 1).repeat(6)}`,
    width: index + 1,
    opacity: index / DRAWING_PALETTE_DEFAULT_SLOT_COUNT,
  }));
  return {
    pen: { selectedIndex: 0, slots },
    // Profiles saved before palettes became editable lists still carry the legacy switch.
    highlighter: { custom: true, selectedIndex: 2, slots },
    shape: { selectedIndex: 0, slots: slots.slice(0, 1) },
  };
}

describe("profile drawing palettes", () => {
  it("accepts palettes of one to the maximum number of slots, with or without the legacy switch", () => {
    const value = palettes();
    const full = Array.from({ length: DRAWING_PALETTE_MAX_SLOTS }, () => value.pen.slots[0]!);
    expect(isProfileDrawingPalettes(value)).toBe(true);
    expect(
      isProfileDrawingPalettes({ ...value, pen: { selectedIndex: full.length - 1, slots: full } }),
    ).toBe(true);
  });

  it.each([
    {
      name: "a selected index past the last slot",
      change: (value: ProfileDrawingPalettes) => ({
        ...value,
        pen: { ...value.pen, selectedIndex: value.pen.slots.length },
      }),
    },
    {
      name: "an empty palette",
      change: (value: ProfileDrawingPalettes) => ({
        ...value,
        shape: { ...value.shape, selectedIndex: 0, slots: [] },
      }),
    },
    {
      name: "more slots than the maximum",
      change: (value: ProfileDrawingPalettes) => ({
        ...value,
        pen: {
          ...value.pen,
          slots: Array.from({ length: DRAWING_PALETTE_MAX_SLOTS + 1 }, () => value.pen.slots[0]!),
        },
      }),
    },
    {
      name: "a slot opacity above one",
      change: (value: ProfileDrawingPalettes) => ({
        ...value,
        highlighter: {
          ...value.highlighter,
          slots: value.highlighter.slots.map((slot, index) =>
            index === 0 ? { ...slot, opacity: 1.1 } : slot,
          ),
        },
      }),
    },
  ])("rejects $name", ({ change }) => {
    expect(isProfileDrawingPalettes(change(palettes()))).toBe(false);
  });
});
