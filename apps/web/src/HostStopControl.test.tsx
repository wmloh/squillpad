import { afterEach, describe, expect, it, vi } from "vitest";

import { HostStopControl } from "./HostStopControl";
import { buttonWithText, click, jsonResponse, mount, settle, unmountAll } from "./test-support/dom";
import { changeComparison } from "./test-support/snapshot-responses";

afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
});

describe("HostStopControl", () => {
  it("measures repository changes when the stop-hosting confirmation opens", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse(changeComparison("publish-local", [8, 2])));
    const stopHosting = vi.fn();
    const { container } = await mount(
      <HostStopControl onStopHosting={stopHosting} onSyncNow={() => undefined} stopping={false} />,
    );
    const power = container.querySelector<HTMLButtonElement>(".host-stop-control");
    await click(power);
    await settle();
    const dialog = container.querySelector("dialog[role=alertdialog]")!;
    expect(dialog.textContent).toContain("Stop hosting?");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/repository-sync/comparison",
      expect.objectContaining({ method: "GET" }),
    );
    expect(container.textContent).toContain("Send to GitHub+8−2");
    await click(buttonWithText(dialog, "Cancel"));
    expect(stopHosting).not.toHaveBeenCalled();
    await click(power);
    await settle();
    await click(
      buttonWithText(container.querySelector("dialog[role=alertdialog]")!, "Stop hosting"),
    );
    expect(stopHosting).toHaveBeenCalledTimes(1);
  });
});
