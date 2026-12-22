import { expect, it } from "vitest";
import { withRecentModule, type RecentModules } from "./diagram-recent-modules";

it("keeps nine distinct recent modules, newest first", () => {
  let recent: RecentModules = { ids: [], expanded: true };
  for (let index = 0; index < 11; index++) recent = withRecentModule(recent, `m${index}`);
  expect(recent.ids).toEqual(["m10", "m9", "m8", "m7", "m6", "m5", "m4", "m3", "m2"]);
  recent = withRecentModule(recent, "m5");
  expect(recent.ids).toEqual(["m5", "m10", "m9", "m8", "m7", "m6", "m4", "m3", "m2"]);
});
