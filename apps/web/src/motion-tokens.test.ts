import { expect, it } from "vitest";
import {
  MOTION_FEEDBACK_MS,
  MOTION_LAYOUT_MS,
  MOTION_MENU_ENTER_MS,
  MOTION_MENU_EXIT_MS,
} from "@squillpad/ui";
import tokens from "./styles/tokens.css?raw";

it("keeps the CSS motion duration tokens in step with the shared timing constants", () => {
  const token = (name: string) =>
    Number(new RegExp(`--ui-motion-${name}:\\s*(\\d+)ms`).exec(tokens)?.[1]);
  expect(token("feedback")).toBe(MOTION_FEEDBACK_MS);
  expect(token("menu-in")).toBe(MOTION_MENU_ENTER_MS);
  expect(token("menu-out")).toBe(MOTION_MENU_EXIT_MS);
  expect(token("layout")).toBe(MOTION_LAYOUT_MS);
});
