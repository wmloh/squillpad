import { afterEach, describe, expect, it } from "vitest";

import {
  dispatchEscape,
  hasEscapeLayer,
  pushEscapeLayer,
  resetEscapeStackForTests,
} from "./escape-stack";

function fakeElement(children: readonly object[] = []): Element {
  return { contains: (node: object) => node === children[0] || children.includes(node) } as never;
}

describe("escape stack", () => {
  afterEach(resetEscapeStackForTests);

  it("closes surfaces in the reverse of the order they opened", () => {
    const closed: string[] = [];
    const removers = new Map<string, () => void>();
    for (const name of ["fullscreen", "markdown", "table"]) {
      removers.set(
        name,
        pushEscapeLayer({
          onEscape: () => {
            closed.push(name);
            removers.get(name)?.();
          },
        }),
      );
    }
    while (dispatchEscape());
    expect(closed).toEqual(["table", "markdown", "fullscreen"]);
    expect(hasEscapeLayer()).toBe(false);
  });

  it("skips a closing surface and prefers a nested one registered in the same render", () => {
    const closed: string[] = [];
    const inner = fakeElement();
    const outer = fakeElement([inner]);
    pushEscapeLayer({ element: () => inner, onEscape: () => closed.push("menu") });
    pushEscapeLayer({ element: () => outer, onEscape: () => closed.push("dialog") });
    pushEscapeLayer({ active: () => false, onEscape: () => closed.push("closing") });
    dispatchEscape();
    expect(closed).toEqual(["menu"]);
  });
});
