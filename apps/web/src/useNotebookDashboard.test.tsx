import { afterEach, describe, expect, it, vi } from "vitest";

import type { NotebookHierarchy } from "@squillpad/core-model";

import { jsonResponse, mount, requestUrl, settle, unmountAll } from "./test-support/dom";
import { useNotebookDashboard, type NotebookDashboardData } from "./useNotebookDashboard";

afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
});

const hierarchy = {
  notebook: { projectId: "project" },
  sections: [],
} as unknown as NotebookHierarchy;

describe("useNotebookDashboard", () => {
  it("retries quietly while a snapshot operation pauses notebook requests", async () => {
    let busy = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      expect(requestUrl(input)).toBe("/api/hierarchy/activity");
      return busy
        ? jsonResponse({ error: "Repository snapshot operation in progress; retry shortly" }, 409)
        : jsonResponse({ pages: [] });
    });
    let latest: NotebookDashboardData | undefined;
    function Probe() {
      latest = useNotebookDashboard(hierarchy, true, []);
      return null;
    }
    await mount(<Probe />);
    await settle(150);
    expect(latest?.error).toBeUndefined();
    expect(latest?.activity).toBeUndefined();

    busy = false;
    await settle(1_100);
    expect(latest).toEqual({ activity: [], boards: [], error: undefined });
  });
});
