import { expect, it } from "vitest";

import { minimalTextChange } from "./text-change.js";

it.each([
  ["same", "same", undefined],
  ["abc", "abXc", { from: 2, to: 2, insert: "X" }],
  ["aaa", "aa", { from: 2, to: 3, insert: "" }],
  ["a😀b", "a😁b", { from: 1, to: 3, insert: "😁" }],
])("finds the smallest change from %j to %j", (before, after, change) => {
  expect(minimalTextChange(before, after)).toEqual(change);
});
