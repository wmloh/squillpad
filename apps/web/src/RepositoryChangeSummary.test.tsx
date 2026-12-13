import { afterEach, describe, expect, it, vi } from "vitest";

import { RepositoryChangeSummary } from "./RepositoryChangeSummary";
import { click, jsonResponse, mount, settle, unmountAll } from "./test-support/dom";
import { changeComparison, divergentCommits } from "./test-support/snapshot-responses";

afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
});

const segmentWidths = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>(".repository-change-bar__segment")].map(
    (segment) => segment.style.width,
  );

describe("RepositoryChangeSummary", () => {
  it("shows both directional ratios and exact counts for a conflict", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")

      .mockImplementation(() =>
        Promise.resolve(jsonResponse(changeComparison("conflict", [3, 1]))),
      );
    const { container } = await mount(<RepositoryChangeSummary />);
    await settle();

    expect(container.textContent).toContain("Publish local+3 insertions · −1 deletion");
    expect(container.textContent).toContain("Apply remote+1 insertion · −3 deletions");
    expect(segmentWidths(container).slice(0, 2)).toEqual(["75%", "25%"]);

    await click(
      container.querySelector<HTMLButtonElement>('[aria-label="Refresh change comparison"]'),
    );
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("leaves the track neutral when both counts are zero", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(changeComparison()));
    const { container } = await mount(<RepositoryChangeSummary />);
    await settle();

    expect(container.textContent).toContain("Up to date+0 insertions · −0 deletions");
    expect(segmentWidths(container)).toEqual(["0%", "0%"]);
  });

  it("forwards a fetched conflict review to the synchronization dialog", async () => {
    const { local, remote } = divergentCommits(
      { author: "Local", changedPaths: [], affectedPages: [] },
      { author: "GitHub" },
    );
    const review = { kind: "conflict" as const, local, remote };
    const onReview = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ ...changeComparison("conflict", [1, 0]), review }),
    );
    await mount(<RepositoryChangeSummary onReview={onReview} />);
    await settle();

    expect(onReview).toHaveBeenCalledWith(review);
  });
});
