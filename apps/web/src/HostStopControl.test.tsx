import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HostStopControl } from "./HostStopControl";
import { jsonResponse, mount, unmountAll } from "./test-support/dom";
import { changeComparison } from "./test-support/snapshot-responses";

afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
});

describe("HostStopControl", () => {
  it("measures repository changes when the stop-hosting menu opens", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse(changeComparison("publish-local", [8, 2])));
    const { container } = await mount(
      <HostStopControl
        onStopHosting={() => undefined}
        onSyncNow={() => undefined}
        stopping={false}
        theme="light"
      />,
    );
    const details = container.querySelector("details")!;
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle", { bubbles: false }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/repository-sync/comparison",
      expect.objectContaining({ method: "GET" }),
    );
    expect(container.textContent).toContain("Publish local+8 insertions · −2 deletions");
  });
});
