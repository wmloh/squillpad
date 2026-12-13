import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import {
  MOTION_FEEDBACK_MS,
  MOTION_LAYOUT_MS,
  MOTION_MENU_ENTER_MS,
  MOTION_MENU_EXIT_MS,
} from "@squillpad/ui";

it("keeps the CSS motion duration tokens in step with the shared timing constants", () => {
  // Vitest runs from the web package root.
  const tokens = readFileSync(resolve(process.cwd(), "src/styles/tokens.css"), "utf8");
  const token = (name: string) =>
    Number(new RegExp(`--ui-motion-${name}:\\s*(\\d+)ms`).exec(tokens)?.[1]);
  expect(token("feedback")).toBe(MOTION_FEEDBACK_MS);
  expect(token("menu-in")).toBe(MOTION_MENU_ENTER_MS);
  expect(token("menu-out")).toBe(MOTION_MENU_EXIT_MS);
  expect(token("layout")).toBe(MOTION_LAYOUT_MS);
});
