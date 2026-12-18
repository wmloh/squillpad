import { afterEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import type { NotebookHealthReport } from "@squillpad/core-model";

import { NotebookHealth } from "./NotebookHealth";
import {
  buttonWithText,
  click,
  jsonResponse,
  mount,
  requestUrl,
  settle,
  unmountAll,
} from "./test-support/dom";

const SECTION_ID = "123e4567-e89b-42d3-a456-426614174000";
const SMALL_ID = "223e4567-e89b-42d3-a456-426614174001";
const LARGE_ID = "223e4567-e89b-42d3-a456-426614174002";
const BOARD_ID = "323e4567-e89b-42d3-a456-426614174003";
const CARD_ID = "323e4567-e89b-42d3-a456-426614174004";

function usage(count: number, bytes: number) {
  return { count, bytes };
}

function healthPage(pageId: string, title: string, bytes: number) {
  return {
    sectionId: SECTION_ID,
    pageId,
    title,
    sectionTitle: "Notes",
    location: "live" as const,
    bytes,
    elements: {
      strokes: usage(bytes > 500 ? 4 : 1, bytes / 2),
      shapes: usage(0, 0),
      markdown: usage(1, bytes / 2),
      boards: usage(0, 0),
      images: usage(0, 0),
      tags: usage(0, 0),
    },
    sharedImageCount: 0,
  };
}

const REPORT: NotebookHealthReport = {
  measuredAt: "2026-12-15T00:00:00.000Z",
  totals: {
    sections: 1,
    pages: 2,
    archivedPages: 0,
    bytes: 1100,
    elements: {
      strokes: usage(5, 550),
      shapes: usage(0, 0),
      markdown: usage(2, 550),
      boards: usage(0, 0),
      images: usage(0, 0),
      tags: usage(0, 0),
    },
    sharedImages: 0,
    sharedImageDuplicateBytes: 0,
  },
  storage: {
    canonicalBytes: 2000,
    canonicalFileCount: 6,
    runtimeCacheBytes: 300,
    runtimeCacheFileCount: 2,
    trashBytes: 0,
    trashFileCount: 0,
  },
  pages: [healthPage(SMALL_ID, "Small", 100), healthPage(LARGE_ID, "Large", 1000)],
  issues: [
    {
      kind: "broken-link",
      sectionId: SECTION_ID,
      pageId: SMALL_ID,
      pageTitle: "Small",
      location: "live",
      elementId: BOARD_ID,
      cardId: CARD_ID,
      reason: "missing",
    },
    {
      kind: "orphan-images",
      sectionId: SECTION_ID,
      pageId: LARGE_ID,
      pageTitle: "Large",
      location: "live",
      count: 2,
      bytes: 64,
    },
    {
      kind: "failed-save",
      sectionId: SECTION_ID,
      pageId: LARGE_ID,
      pageTitle: "Large",
      location: "live",
    },
  ],
};

afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
});

/** Waits past the chip's event coalescing delay. */
const EVENT_SETTLE_MS = 300;

async function mountHealth(hostSession: boolean, options: { readonly open?: boolean } = {}) {
  const requests: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    requests.push(`${init?.method ?? "GET"} ${requestUrl(input)}`);
    if (requestUrl(input) === "/api/notebook-health") return jsonResponse(REPORT);
    if (requestUrl(input) === "/api/notebook-health/summary") {
      return jsonResponse({ measuredAt: REPORT.measuredAt, issueCount: REPORT.issues.length });
    }
    return jsonResponse({ removedBytes: 64, removedFileCount: 2 });
  });
  const onReveal = vi.fn();
  const element = (revision: number) => (
    <NotebookHealth
      detailsRef={createRef<HTMLDetailsElement>()}
      hostSession={hostSession}
      clientReadOnly={false}
      revision={revision}
      onReveal={onReveal}
    />
  );
  const { container, render } = await mount(element(0));
  await settle(EVENT_SETTLE_MS);
  if (options.open !== false) await openPanel(container);
  return {
    container,
    requests,
    onReveal,
    rerender: (revision: number) => render(element(revision)),
  };
}

async function openPanel(container: HTMLElement) {
  const details = container.querySelector("details")!;
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
  await settle();
}

function tab(container: HTMLElement, name: string) {
  return [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((element) =>
    element.textContent?.startsWith(name),
  );
}

describe("NotebookHealth", () => {
  it("shows the cached issue count without polling and measures the report only when opened", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    try {
      const { container, requests, rerender } = await mountHealth(false, { open: false });
      expect(container.querySelector("summary")?.getAttribute("aria-label")).toBe(
        "Notebook health: 3 issues",
      );
      expect(requests).toEqual(["GET /api/notebook-health/summary"]);
      vi.advanceTimersByTime(5 * 60_000);
      expect(vi.getTimerCount()).toBe(0);

      // A burst of host health events is coalesced into one request.
      await rerender(1);
      await rerender(2);
      await settle(EVENT_SETTLE_MS);
      expect(requests).toEqual([
        "GET /api/notebook-health/summary",
        "GET /api/notebook-health/summary",
      ]);

      const reports = () => requests.filter((request) => request === "GET /api/notebook-health");
      await openPanel(container);
      expect(reports()).toHaveLength(1);
      await rerender(3);
      await settle(EVENT_SETTLE_MS);
      expect(reports()).toHaveLength(2);
      expect(requests).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the issue count to every profile and repairs only to the host", async () => {
    const client = await mountHealth(false);
    expect(client.container.querySelector("summary")?.getAttribute("aria-label")).toBe(
      "Notebook health: 3 issues",
    );
    await click(tab(client.container, "Issues"));
    expect(buttonWithText(client.container, "Show")).toBeDefined();
    expect(buttonWithText(client.container, "Retry save")).toBeUndefined();
    expect(buttonWithText(client.container, "Remove unused images")).toBeUndefined();
    await click(tab(client.container, "Overview"));
    expect(buttonWithText(client.container, "Clear runtime cache")).toBeUndefined();
    await unmountAll();

    const host = await mountHealth(true);
    expect(buttonWithText(host.container, "Clear runtime cache")).toBeDefined();
    await click(tab(host.container, "Issues"));
    expect(buttonWithText(host.container, "Retry save")).toBeDefined();
    expect(buttonWithText(host.container, "Remove unused images")).toBeDefined();
  });

  it("reveals a broken card link and sorts pages with an expandable breakdown", async () => {
    const { container, onReveal } = await mountHealth(false);
    await click(tab(container, "Issues"));
    await click(buttonWithText(container, "Show"));
    expect(onReveal).toHaveBeenCalledWith({
      sectionId: SECTION_ID,
      pageId: SMALL_ID,
      elementId: BOARD_ID,
      cardId: CARD_ID,
    });

    await click(tab(container, "Pages"));
    const titles = () =>
      [...container.querySelectorAll(".notebook-health__pages tbody th[scope=row]")].map(
        (cell) => cell.textContent,
      );
    expect(titles()).toEqual(["Large", "Small"]);
    await click(buttonWithText(container, "Size"));
    expect(titles()).toEqual(["Small", "Large"]);
    const expand = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Show elements on Small"]',
    );
    await click(expand);
    expect(expand?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector(".notebook-health__breakdown")?.textContent).toContain(
      "Strokes",
    );
  });

  it("confirms before removing unused images and refreshes afterwards", async () => {
    const { container, requests } = await mountHealth(true);
    await click(tab(container, "Issues"));
    await click(buttonWithText(container, "Remove unused images"));
    expect(requests).not.toContain("POST /api/notebook-health/orphan-images/cleanup");
    const dialog = container.querySelector(".confirmation-dialog");
    expect(dialog).not.toBeNull();
    await click(buttonWithText(dialog!, "Remove images"));
    await settle();
    expect(requests).toContain("POST /api/notebook-health/orphan-images/cleanup");
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Removed 2 unused images (64 B).",
    );
    expect(requests.filter((request) => request === "GET /api/notebook-health").length).toBe(2);
  });
});
