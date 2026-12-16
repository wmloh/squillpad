import { describe, expect, it } from "vitest";

import { contextMenuOffset } from "./CanvasContextMenu";

describe("contextMenuOffset", () => {
  const menu = { width: 200, height: 150 };
  const surface = { width: 1000, height: 600 };

  it("opens down and right of the pointer when it fits", () => {
    expect(contextMenuOffset({ x: 100, y: 100 }, menu, surface)).toEqual({ x: 0, y: 0 });
  });

  it("flips an axis that would overflow the surface", () => {
    expect(contextMenuOffset({ x: 900, y: 500 }, menu, surface)).toEqual({ x: -200, y: -150 });
  });

  it("keeps the default side when neither side fits", () => {
    expect(contextMenuOffset({ x: 50, y: 50 }, menu, { width: 120, height: 100 })).toEqual({
      x: 0,
      y: 0,
    });
  });
});
