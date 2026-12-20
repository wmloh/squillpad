import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RepositorySynchronization } from "./RepositorySynchronization";
import { RepositorySnapshotReview } from "./RepositorySnapshotReview";
import {
  buttonWithText,
  click,
  jsonResponse,
  mount,
  requestText,
  requestUrl,
  settle,
  typeInto,
  unmountAll,
} from "./test-support/dom";
import {
  changeComparison,
  divergentCommits,
  LOCAL_COMMIT,
  repositoryStatus,
  snapshotCommit,
  snapshotHierarchy,
  snapshotPage,
  snapshotShape,
  upToDateCheck,
} from "./test-support/snapshot-responses";

afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
});

let view: HTMLDivElement;

async function renderSynchronization(
  theme: "light" | "dark" = "light",
  onProjectReload?: () => void,
): Promise<void> {
  ({ container: view } = await mount(
    <RepositorySynchronization
      theme={theme}
      {...(onProjectReload === undefined ? {} : { onProjectReload })}
    />,
  ));
}

async function renderReview(review: Parameters<typeof RepositorySnapshotReview>[0]["review"]) {
  ({ container: view } = await mount(
    <RepositorySnapshotReview
      busy={false}
      onResult={() => undefined}
      review={review}
      theme="light"
    />,
  ));
  await settle(10);
}

const confirmButton = () =>
  view.querySelector<HTMLButtonElement>(".confirmation-dialog .confirmation-dialog__confirm");
const openDialog = () => click(view.querySelector<HTMLButtonElement>(".repository-sync-button"));
const requestedPaths = (fetchMock: { mock: { calls: unknown[][] } }) =>
  fetchMock.mock.calls.map(([input]) => String(input));

describe("RepositorySynchronization", () => {
  it("shows host setup instructions in an accessible hover tooltip", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ available: true, configured: false }),
    );
    await renderSynchronization();

    expect(view.querySelector(".repository-sync-button")?.textContent).toContain(
      "GitHub snapshots",
    );
    await openDialog();
    expect(view.querySelector("dialog")?.textContent).toContain("GitHub snapshots");
    expect(view.querySelector('[aria-label="Connect GitHub repository"]')).not.toBeNull();
    expect(buttonWithText(view, "Connect")?.disabled).toBe(true);
    const help = view.querySelector<HTMLButtonElement>(".repository-sync-help");
    expect(help?.getAttribute("aria-describedby")).toBe("repository-sync-instructions");
    expect(view.querySelector('[role="tooltip"]')?.textContent).toContain(
      "Use an SSH URL such as git@github.com:owner/repository.git or, for GitHub Enterprise, git@github.company.com:owner/repository.git; HTTPS URLs are not supported.",
    );
    expect(view.querySelector(".repository-sync-instructions")).toBeNull();
    expect(view.querySelector('input[type="text"]')?.getAttribute("placeholder")).toBe(
      "git@github.com:owner/project.git",
    );
  });

  it("lets the host edit the SSH repository link and inspect the new remote", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse(repositoryStatus({ remoteUrl: "git@github.com:example/notebook.git" })),
      )
      .mockResolvedValueOnce(jsonResponse(upToDateCheck()))
      .mockResolvedValueOnce(jsonResponse(upToDateCheck("The replacement repository is ready.")))
      .mockResolvedValueOnce(
        jsonResponse(repositoryStatus({ remoteUrl: "git@github.com:other/notebook.git" })),
      );
    await renderSynchronization();
    await settle(10);
    await openDialog();

    const input = view.querySelector<HTMLInputElement>(".repository-sync-repository input");
    expect(input?.value).toBe("git@github.com:example/notebook.git");
    const save = buttonWithText(view, "Save link");
    expect(save?.disabled).toBe(true);

    await typeInto(input, "git@github.com:other/notebook.git");
    expect(save?.disabled).toBe(false);

    await click(save);
    await settle();
    const configureCall = fetchMock.mock.calls.find(
      ([request]) => requestUrl(request) === "/api/repository-sync/configure",
    );
    expect(JSON.parse(requestText(configureCall?.[1]))).toEqual({
      url: "git@github.com:other/notebook.git",
      note: "",
    });
    expect(view.querySelector<HTMLInputElement>(".repository-sync-repository input")?.value).toBe(
      "git@github.com:other/notebook.git",
    );
  });

  it("does not expose the button when the host rejects the capability request", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({ error: "host only" }, 403));
    await renderSynchronization();
    expect(view.querySelector(".repository-sync-button")).toBeNull();
  });

  it("marks the sync action with the active theme", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ available: true, configured: true }))
      .mockResolvedValueOnce(jsonResponse(upToDateCheck()));
    await renderSynchronization("dark");
    await openDialog();

    expect(view.querySelector(".repository-sync-run-button--dark")).not.toBeNull();
  });

  it.each([
    {
      name: "prompts for review when GitHub has a newer snapshot",
      check: {
        outcome: "sync-needed",
        message: "GitHub has a newer project snapshot ready for review.",
        remoteUpdateAvailable: true,
      },
      prompts: true,
    },
    {
      name: "does not prompt when the automatic check finds no pending changes",
      check: upToDateCheck(),
      prompts: false,
    },
    {
      name: "does not prompt for host-local changes when GitHub has no newer snapshot",
      check: {
        outcome: "sync-needed",
        message: "This host has local project changes ready for synchronization review.",
        remoteUpdateAvailable: false,
      },
      prompts: false,
    },
  ])("checks configured repositories on launch and $name", async ({ check, prompts }) => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(repositoryStatus()))
      .mockResolvedValueOnce(jsonResponse(check));
    await renderSynchronization();
    await settle();

    expect(view.querySelector("dialog") !== null).toBe(prompts);
    if (prompts) expect(view.textContent).toContain(check.message);
    // An automatic check never starts synchronization without approval.
    expect(requestedPaths(fetchMock)).not.toContain("/api/repository-sync/run");
  });

  it("offers a confirmed force push only when the GitHub snapshot alone has an invalid format", async () => {
    const remoteCommit = "b".repeat(40);
    const forcePushBodies: unknown[] = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const path = requestUrl(input);
      if (path === "/api/repository-sync/status") return jsonResponse(repositoryStatus());
      if (path === "/api/repository-sync/check") {
        return jsonResponse(
          {
            error: "The GitHub snapshot is not in the current project format.",
            remoteSnapshotInvalid: { remoteCommit },
          },
          400,
        );
      }
      if (path === "/api/repository-sync/force-push") {
        const body = JSON.parse(requestText(init)) as Record<string, unknown>;
        forcePushBodies.push(body);
        return jsonResponse(
          body.confirmation === "FORCE PUSH"
            ? { outcome: "synced", message: "Replaced the GitHub snapshot." }
            : {
                outcome: "confirmation-required",
                message: "Type FORCE PUSH to replace the GitHub snapshot.",
                confirmation: { phrase: "FORCE PUSH", deletedPaths: [] },
              },
        );
      }
      return jsonResponse({ configured: false });
    });
    await renderSynchronization();
    await settle(10);
    await openDialog();

    const force = view.querySelector<HTMLButtonElement>(".repository-sync-force-push-button");
    expect(force?.textContent).toBe("Force push to GitHub");
    expect(force?.previousElementSibling?.textContent).toBe("Snapshot history");
    await click(force);
    await settle();
    expect(forcePushBodies).toEqual([{ remoteCommit }]);
    await click(buttonWithText(view.querySelector("dialog[role=alertdialog]")!, "Cancel"));
    await settle();
    expect(forcePushBodies).toEqual([{ remoteCommit }]);
    await click(force);
    await settle();
    expect(view.querySelector("dialog[role=alertdialog]")?.textContent).toContain(
      "replaces the project on GitHub",
    );

    expect(view.querySelector("dialog[role=alertdialog] input")).toBeNull();
    await click(confirmButton());
    await settle();
    expect(forcePushBodies.at(-1)).toEqual({ remoteCommit, confirmation: "FORCE PUSH" });
    expect(view.querySelector(".repository-sync-force-push-button")).toBeNull();
    expect(view.querySelector(".repository-sync-message")?.textContent).toBe(
      "Replaced the GitHub snapshot.",
    );
    expect(requestedPaths(fetchMock)).toContain("/api/repository-sync/check");
  });

  it("shows both snapshots and all three conflict choices in the sync view", async () => {
    const { local, remote } = divergentCommits(
      { message: "Add text box" },
      { message: "Add line" },
    );
    const page = snapshotPage([
      snapshotShape("323e4567-e89b-42d3-a456-426614174002", {
        geometry: { kind: "line", start: [0, 0], end: [100, 80] },
      }),
    ]);
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(repositoryStatus()))
      .mockResolvedValueOnce(jsonResponse(upToDateCheck()))
      .mockResolvedValueOnce(jsonResponse(changeComparison()))
      .mockResolvedValueOnce(
        jsonResponse({
          outcome: "conflict",
          message: "Local and GitHub both changed.",
          conflict: {
            local,
            remote,
            publishLocal: { insertions: 3, deletions: 1 },
            applyRemote: { insertions: 1, deletions: 3 },
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ hierarchy: snapshotHierarchy() }))
      .mockResolvedValueOnce(jsonResponse({ hierarchy: snapshotHierarchy() }))
      .mockResolvedValueOnce(jsonResponse(page))
      .mockResolvedValueOnce(jsonResponse(page));
    await renderSynchronization();
    await settle(10);
    expect(requestedPaths(fetchMock)).toContain("/api/repository-sync/check");
    await openDialog();
    await settle();
    await click(
      view.querySelector<HTMLButtonElement>(".repository-sync-actions .repository-sync-run-button"),
    );
    for (let turn = 0; turn < 3; turn += 1) await settle();
    expect(requestedPaths(fetchMock)).toContain("/api/repository-sync/run");

    expect(view.querySelector('[aria-label="Snapshot review"]')).not.toBeNull();
    expect(view.querySelector('[aria-label="Snapshot changes"]')).not.toBeNull();
    expect(
      [
        ...view.querySelectorAll<HTMLElement>(
          ".repository-sync-review-diff .repository-change-chips__track > span",
        ),
      ].map((segment) => segment.style.width),
    ).toEqual(["75%", "25%", "25%", "75%"]);
    expect(view.querySelectorAll(".repository-sync-preview-canvases .spatial-canvas")).toHaveLength(
      2,
    );
    expect(
      [...view.querySelectorAll<HTMLButtonElement>(".repository-sync-review-actions button")].map(
        (button) => button.textContent?.trim(),
      ),
    ).toEqual(["Combine both", "Keep GitHub version", "Keep this host's version"]);

    // Cancelling a choice's confirmation returns to the review, not the main page. The
    // confirmation is nested in the sync dialog, so its native close event must not dismiss it.
    await click(buttonWithText(view, "Keep this host's version"));
    const confirmation = view.querySelector<HTMLDialogElement>(".confirmation-dialog");
    expect(confirmation).not.toBeNull();
    // Browsers fire these on the confirmation itself as it closes; jsdom does not.
    await act(async () => {
      confirmation?.dispatchEvent(new Event("cancel", { cancelable: true }));
      confirmation?.dispatchEvent(new Event("close"));
      await Promise.resolve();
    });
    expect(view.querySelector('[aria-label="Snapshot review"]')).not.toBeNull();
    await click(buttonWithText(confirmation!, "Cancel"));
    await settle(400);
    expect(view.querySelector(".confirmation-dialog")).toBeNull();
    expect(view.querySelector(".repository-sync-dialog")).not.toBeNull();
    expect(view.querySelector('[aria-label="Snapshot review"]')).not.toBeNull();
    expect(requestedPaths(fetchMock)).not.toContain("/api/repository-sync/resolve");
  });

  it("keeps the GitHub review pane on the fetched GitHub page when local IDs differ", async () => {
    const { local, remote } = divergentCommits(
      {
        message: "Local project",
        changedPaths: ["notebook.json"],
        affectedPages: [{ sectionId: "local-section", pageId: "local-page", title: "Page" }],
      },
      { message: "GitHub project", affectedPages: [] },
    );
    const hierarchies = {
      [local.commit]: snapshotHierarchy({
        sectionId: "local-section",
        pageId: "local-page",
        sectionTitle: "Section 1",
      }),
      [remote.commit]: snapshotHierarchy({
        sectionId: "remote-section",
        pageId: "remote-page",
        sectionTitle: "Section 1",
      }),
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const path = requestUrl(input);
      if (path === "/api/repository-sync/history/snapshot") {
        const body = JSON.parse(requestText(init)) as { commit: string };
        return jsonResponse({ hierarchy: hierarchies[body.commit] });
      }
      if (path === "/api/repository-sync/history/page") {
        const body = JSON.parse(requestText(init)) as { commit: string };
        expect(body.commit).toBe(remote.commit);
        return jsonResponse(snapshotPage([], "remote-page"));
      }
      throw new Error(`Unexpected request: ${path}`);
    });

    await renderReview({ kind: "conflict", local, remote });

    const panes = view.querySelectorAll<HTMLElement>(".repository-sync-preview-canvas");
    expect(panes[0]?.textContent).toContain("This page doesn't exist in this version.");
    expect(panes[1]?.querySelector(".spatial-canvas")).not.toBeNull();
    expect(view.querySelector('[aria-label="Review section"]')?.getAttribute("data-value")).toBe(
      "remote-section",
    );
    expect(view.querySelector('[aria-label="Review page"]')?.getAttribute("data-value")).toBe(
      "remote-page",
    );
    expect(view.querySelector('[aria-label="Local-only page"]')).not.toBeNull();
    expect(
      requestedPaths(fetchMock).filter((path) => path === "/api/repository-sync/history/page"),
    ).toHaveLength(1);
  });

  it("shows a side-by-side review before applying a newer GitHub snapshot", async () => {
    const { local, remote } = divergentCommits(
      { message: "Current snapshot" },
      { message: "Newer GitHub snapshot" },
    );
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(repositoryStatus()))
      .mockResolvedValueOnce(
        jsonResponse({
          outcome: "sync-needed",
          message: "GitHub has a newer project snapshot ready for visual review.",
          remoteUpdateAvailable: true,
          review: {
            kind: "remote-update",
            local,
            remote,
            publishLocal: { insertions: 2, deletions: 1 },
            applyRemote: { insertions: 1, deletions: 2 },
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ hierarchy: snapshotHierarchy() }))
      .mockResolvedValueOnce(jsonResponse({ hierarchy: snapshotHierarchy() }))
      .mockResolvedValueOnce(jsonResponse(snapshotPage()))
      .mockResolvedValueOnce(jsonResponse(snapshotPage()));
    await renderSynchronization();
    await settle(10);

    expect(view.querySelector('[aria-label="Snapshot review"]')).not.toBeNull();
    expect(view.textContent).toContain("Review GitHub's version");
    expect(view.querySelectorAll(".repository-sync-preview-canvases .spatial-canvas")).toHaveLength(
      2,
    );
    expect(
      [...view.querySelectorAll<HTMLButtonElement>(".repository-sync-review-actions button")].map(
        (button) => button.textContent?.trim(),
      ),
    ).toEqual(["Apply GitHub version"]);
    // Other synchronization actions are hidden until the review is finished or closed.
    for (const selector of [
      ".repository-sync-actions",
      ".repository-sync-repository",
      '[aria-label="Refresh change comparison"]',
    ]) {
      expect(view.querySelector(selector), selector).toBeNull();
    }
    expect(view.querySelector<HTMLButtonElement>('[aria-label="GitHub snapshots"]')?.disabled).toBe(
      true,
    );

    await click(view.querySelector<HTMLButtonElement>('[aria-label="Close GitHub snapshots"]'));
    const sync = view.querySelector<HTMLButtonElement>('[aria-label="GitHub snapshots"]');
    expect(sync?.disabled).toBe(false);
    expect(sync?.title).toBe("Reopen the snapshot review to finish or close it");
    await click(sync);
    expect(view.querySelector('[aria-label="Snapshot review"]')).not.toBeNull();
  });

  it("locks parent and sibling actions while a review mutation is running", async () => {
    const { local, remote } = divergentCommits({
      changedPaths: ["notebook.json"],
      affectedPages: [],
    });
    let resolveMutation: ((response: Response) => void) | undefined;
    const mutation = new Promise<Response>((resolve) => {
      resolveMutation = resolve;
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      switch (requestUrl(input)) {
        case "/api/repository-sync/status":
          return jsonResponse(repositoryStatus());
        case "/api/repository-sync/check":
          return jsonResponse({
            outcome: "conflict",
            message: "Local and GitHub both changed.",
            remoteUpdateAvailable: true,
            review: { kind: "conflict", local, remote },
          });
        case "/api/repository-sync/history/snapshot":
          return jsonResponse({ hierarchy: snapshotHierarchy() });
        case "/api/repository-sync/history/page":
        case "/api/pages/section/page":
          return jsonResponse(snapshotPage());
        case "/api/repository-sync/resolve":
          return mutation;
        case "/api/repository-sync/comparison":
          return jsonResponse(changeComparison());
        default:
          throw new Error(`Unexpected request: ${requestUrl(input)}`);
      }
    });
    const resolveRequests = () =>
      requestedPaths(fetchMock).filter((path) => path === "/api/repository-sync/resolve");

    await renderSynchronization();
    await settle(10);

    const overwrite = buttonWithText(view, "Keep GitHub version");
    expect(overwrite?.disabled).toBe(false);
    await click(overwrite);
    // Whole-version choices explain their effect on each copy before anything runs.
    expect(resolveRequests()).toHaveLength(0);
    const confirmation = view.querySelector(".confirmation-dialog");
    expect(confirmation?.textContent).toContain("Keep the GitHub version?");
    expect(confirmation?.textContent).toContain("This hostReplaced with GitHub's version");
    expect(confirmation?.textContent).toContain("GitHubUnchanged");
    await click(confirmButton());

    expect(view.querySelector(".repository-sync-actions")).toBeNull();
    expect(
      view.querySelector<HTMLButtonElement>('[aria-label="Close GitHub snapshots"]')?.disabled,
    ).toBe(true);
    expect(
      [...view.querySelectorAll<HTMLButtonElement>(".repository-sync-review-actions button")].every(
        (button) => button.disabled,
      ),
    ).toBe(true);
    expect(resolveRequests()).toHaveLength(1);
    buttonWithText(view, "Keep this host's version")?.click();
    expect(resolveRequests()).toHaveLength(1);

    resolveMutation?.(jsonResponse({ outcome: "synced", message: "Resolution committed." }));
    await settle();
  });

  it("does not refresh comparison before reloading a replaced project", async () => {
    const { local, remote } = divergentCommits(
      { message: "Current snapshot", changedPaths: ["notebook.json"], affectedPages: [] },
      { message: "Newer GitHub snapshot" },
    );
    let resolveMutation: ((response: Response) => void) | undefined;
    const mutation = new Promise<Response>((resolve) => {
      resolveMutation = resolve;
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      switch (requestUrl(input)) {
        case "/api/repository-sync/status":
          return jsonResponse({ available: true, configured: true });
        case "/api/repository-sync/check":
          return jsonResponse({
            outcome: "sync-needed",
            message: "GitHub has a newer project snapshot ready for review.",
            remoteUpdateAvailable: true,
            review: { kind: "remote-update", local, remote },
          });
        case "/api/repository-sync/history/snapshot":
          return jsonResponse({ hierarchy: { notebook: {}, sections: [] } });
        case "/api/repository-sync/apply-remote":
          return mutation;
        default:
          throw new Error(`Unexpected request: ${requestUrl(input)}`);
      }
    });
    let reloads = 0;
    await renderSynchronization("light", () => {
      reloads += 1;
    });
    await settle(10);
    await act(async () => {
      buttonWithText(view, "Apply GitHub version")?.click();
      await Promise.resolve();
      confirmButton()?.click();
      resolveMutation?.(
        jsonResponse({
          outcome: "synced",
          message: "Applied the reviewed GitHub project snapshot.",
          projectReloaded: true,
        }),
      );
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(requestedPaths(fetchMock)).not.toContain("/api/repository-sync/comparison");
    expect(reloads).toBe(1);
  });

  it("requires an explicit per-element choice and keeps the candidate editor toolbar visible", async () => {
    const conflictPath = "sections/section/pages/page/canvas.jsonl#element";
    const { local, remote } = divergentCommits(
      { message: "Move locally" },
      { message: "Move remotely" },
    );
    const element = snapshotShape("element", {
      geometry: { kind: "line", start: [0, 0], end: [100, 80] },
    });
    const localPage = snapshotPage([element]);
    const remotePage = snapshotPage([{ ...element, position: [180, 30], z: 5 }]);
    const hierarchy = snapshotHierarchy();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ hierarchy }))
      .mockResolvedValueOnce(jsonResponse({ hierarchy }))
      .mockResolvedValueOnce(jsonResponse(localPage))
      .mockResolvedValueOnce(jsonResponse(remotePage))
      .mockResolvedValueOnce(
        jsonResponse({
          candidateId: "candidate",
          baseCommit: "fedcbafedcbafedcbafedcbafedcbafedcbafedc",
          local,
          remote,
          hierarchy,
          mergeable: true,
          conflicts: [
            {
              kind: "canvas-record",
              path: conflictPath,
              message: `Both snapshots changed ${conflictPath}.`,
              editable: true,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(jsonResponse(localPage))
      .mockResolvedValueOnce(jsonResponse({ outcome: "synced", message: "Combined snapshots." }));

    await renderReview({ kind: "conflict", local, remote });
    await click(buttonWithText(view, "Combine both"));
    await click(confirmButton());
    await settle(10);

    const apply = buttonWithText(view, "Apply combined snapshot");
    expect(view.querySelector(".repository-sync-candidate-canvas .canvas-toolbar")).not.toBeNull();
    expect(apply?.disabled).toBe(true);

    await click(
      view.querySelector<HTMLButtonElement>(
        `[aria-label="Resolve ${conflictPath}"] button:last-child`,
      ),
    );
    expect(apply?.disabled).toBe(false);

    await click(apply);
    expect(view.querySelector(".confirmation-dialog")?.textContent).toContain(
      "Replaced with the combined result",
    );
    await click(confirmButton());
    const requestBody = fetchMock.mock.calls.at(-1)?.[1]?.body;
    if (typeof requestBody !== "string") throw new Error("Expected a JSON request body");
    const request = JSON.parse(requestBody) as {
      resolvedConflictPaths: string[];
      pages: Array<{ page: { canvas: Array<{ position: number[]; z: number }> } }>;
    };
    expect(request.resolvedConflictPaths).toEqual([conflictPath]);
    expect(request.pages[0]?.page.canvas[0]?.position[0]).toBe(180);
    expect(request.pages[0]?.page.canvas[0]?.z).toBe(5);
  });

  it("opens history in a larger nested dialog with linked read-only comparison canvases", async () => {
    const commit = snapshotCommit({ author: "Example Author", message: "Add comparison fixture" });
    const common = snapshotShape("common-element");
    const currentPage = snapshotPage([
      common,
      { ...common, id: "changed-element", position: [120, 30] },
      { ...common, id: "current-only", position: [220, 30] },
    ]);
    const historicalPage = snapshotPage([
      common,
      { ...common, id: "changed-element", position: [160, 30] },
      { ...common, id: "historical-only", position: [220, 30] },
    ]);
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(repositoryStatus()))
      .mockResolvedValueOnce(jsonResponse(upToDateCheck()))
      .mockResolvedValueOnce(jsonResponse(changeComparison()))
      .mockResolvedValueOnce(jsonResponse({ commits: [commit] }))
      .mockResolvedValueOnce(
        jsonResponse({
          commit: commit.commit,
          changes: { insertions: 4, deletions: 2 },
          hierarchy: snapshotHierarchy(),
        }),
      )
      .mockResolvedValueOnce(jsonResponse(snapshotHierarchy()))
      .mockResolvedValueOnce(jsonResponse(historicalPage))
      .mockResolvedValueOnce(jsonResponse(currentPage));
    await renderSynchronization();
    await settle(10);
    await openDialog();
    await click(view.querySelector<HTMLButtonElement>(".repository-sync-history-button"));
    await settle();
    await settle();

    expect(requestedPaths(fetchMock)).toContain("/api/repository-sync/history");
    expect(view.querySelector(".repository-sync-history-dialog")).not.toBeNull();
    expect(view.querySelectorAll("dialog")).toHaveLength(2);
    expect(view.querySelectorAll(".spatial-canvas.read-only")).toHaveLength(2);
    expect(view.querySelector(".repository-sync-preview-canvases")).not.toBeNull();
    const changeChips = view.querySelector(".snapshot-compare .repository-change-chips");
    expect(changeChips?.textContent).toContain("+4");
    expect(changeChips?.getAttribute("title")).toBe(
      "4 lines added, 2 lines removed from Before to After",
    );

    const viewModes = view.querySelectorAll<HTMLButtonElement>(
      '[aria-label="View"] [role="radio"]',
    );
    expect([...viewModes].map((mode) => mode.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
      "false",
    ]);
    const toggles = view.querySelectorAll<HTMLButtonElement>(".snapshot-compare__toggles button");
    expect([...toggles].map((toggle) => toggle.getAttribute("aria-pressed"))).toEqual([
      "true",
      "false",
    ]);

    await act(async () => {
      view.querySelectorAll<HTMLElement>(".spatial-canvas")[0]?.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          clientX: 80,
          clientY: 60,
          deltaY: -120,
        }),
      );
      await Promise.resolve();
    });
    const worldTransforms = [...view.querySelectorAll<HTMLElement>(".canvas-world")].map(
      (world) => world.style.transform,
    );
    expect(worldTransforms[0]).toBe(worldTransforms[1]);

    // Dimming unchanged elements leaves changed and one-sided elements fully visible.
    await click(toggles[1]);
    const opacities = (id: string) =>
      [...view.querySelectorAll<HTMLElement>(`[data-canvas-element-id="${id}"]`)].map(
        (element) => element.style.opacity,
      );
    expect(opacities("common-element")).toEqual(["0.25", "0.25"]);
    expect(opacities("changed-element")).toEqual(["", ""]);
    expect(opacities("current-only")).toEqual([""]);
    expect(opacities("historical-only")).toEqual([""]);

    await click(viewModes[1]);
    expect(view.querySelectorAll(".snapshot-pane")).toHaveLength(1);
    expect(view.querySelector(".snapshot-pane__role")?.textContent).toBe("Before");
    expect(view.querySelectorAll(".spatial-canvas.read-only")).toHaveLength(1);

    await click(
      view.querySelector<HTMLButtonElement>(
        ".repository-sync-history-dialog .repository-sync-close",
      ),
    );
    expect(view.querySelector(".repository-sync-history-dialog")).toBeNull();
    expect(view.querySelector(".repository-sync-dialog")).not.toBeNull();
  });

  it("compares two selected historical snapshots in older-to-newer order", async () => {
    const { remote: newerCommit, local: olderCommit } = divergentCommits(
      { author: "Older Author", message: "Older snapshot" },
      { timestamp: "2026-09-09T12:00:00.000Z", author: "Newer Author", message: "Newer snapshot" },
    );
    const hierarchy = snapshotHierarchy();
    const historySnapshot = (commit: string, insertions: number, deletions: number) =>
      jsonResponse({
        commit,
        changes: { insertions, deletions },
        pageChanges: insertions === 0 ? {} : { "section/page": { insertions, deletions } },
        hierarchy,
      });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ available: true, configured: true }))
      .mockResolvedValueOnce(jsonResponse(upToDateCheck()))
      .mockResolvedValueOnce(jsonResponse(changeComparison()))
      .mockResolvedValueOnce(jsonResponse({ commits: [newerCommit, olderCommit] }))
      .mockResolvedValueOnce(historySnapshot(newerCommit.commit, 4, 2))
      .mockResolvedValueOnce(jsonResponse(hierarchy))
      .mockResolvedValueOnce(jsonResponse(snapshotPage()))
      .mockResolvedValueOnce(jsonResponse(snapshotPage()))
      .mockResolvedValueOnce(historySnapshot(olderCommit.commit, 0, 0))
      .mockResolvedValueOnce(historySnapshot(newerCommit.commit, 8, 3))
      .mockResolvedValueOnce(jsonResponse(snapshotPage()))
      .mockResolvedValueOnce(jsonResponse(snapshotPage()));

    await renderSynchronization();
    await settle(10);
    await openDialog();
    await click(view.querySelector<HTMLButtonElement>(".repository-sync-history-button"));
    await settle(10);

    const entries = [...view.querySelectorAll<HTMLElement>(".snapshot-timeline__item")];
    expect(
      entries.map((entry) => entry.querySelector(".snapshot-timeline__title")?.textContent),
    ).toEqual(["Current version", "Newer snapshot", "Older snapshot"]);

    // Shift+click sets After; picking an older snapshot than Before swaps the pair into order.
    await act(async () => {
      entries[2]
        ?.querySelector<HTMLButtonElement>(".snapshot-timeline__entry")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      await Promise.resolve();
    });
    await settle(10);

    expect(view.querySelector(".snapshot-timeline__item.is-before")?.textContent).toContain(
      "Older snapshot",
    );
    expect(view.querySelector(".snapshot-timeline__item.is-after")?.textContent).toContain(
      "Newer snapshot",
    );
    expect(view.querySelector(".snapshot-compare .repository-change-chips")?.textContent).toContain(
      "+8",
    );

    // The page picker is a themed dropdown that shows each page's line changes.
    expect(view.querySelector(".snapshot-compare select")).toBeNull();
    await click(view.querySelector<HTMLButtonElement>('[aria-label="Comparison page"]'));
    expect(
      view.querySelector('[role="listbox"][aria-label="Comparison page"] [role="option"]')
        ?.textContent,
    ).toBe("Page+8−3");

    // Right-clicking an entry opens the same actions as its ⋮ button.
    await act(async () => {
      view.querySelectorAll<HTMLButtonElement>(".snapshot-timeline__entry")[1]?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 40,
          clientY: 20,
        }),
      );
      await Promise.resolve();
    });
    const menu = view.querySelector<HTMLElement>('.snapshot-timeline__item [role="menu"]');
    expect(
      [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((item) => item.textContent),
    ).toEqual(["Set as Before", "Set as After", "Restore this version…"]);
    expect(
      fetchMock.mock.calls
        .filter(([input]) => requestUrl(input) === "/api/repository-sync/history/snapshot")
        .map(([, init]) => JSON.parse(requestText(init)) as unknown),
    ).toContainEqual({ commit: newerCommit.commit, compareTo: olderCommit.commit });
  });

  it("offers a confirmed deletion of invalid snapshots after one fails to load", async () => {
    const commit = snapshotCommit({ message: "Outdated snapshot" });
    const pruneBodies: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const path = requestUrl(input);
      if (path === "/api/repository-sync/status") return jsonResponse(repositoryStatus());
      if (path === "/api/repository-sync/check") return jsonResponse(upToDateCheck());
      if (path === "/api/repository-sync/comparison") return jsonResponse(changeComparison());
      if (path === "/api/repository-sync/history") return jsonResponse({ commits: [commit] });
      if (path === "/api/hierarchy") return jsonResponse(snapshotHierarchy());
      if (path === "/api/repository-sync/history/snapshot") {
        return jsonResponse(
          {
            error: "This snapshot is not in the current project format.",
            invalidSnapshot: { commit: commit.commit },
          },
          400,
        );
      }
      if (path === "/api/repository-sync/history/prune") {
        const body = JSON.parse(requestText(init)) as Record<string, unknown>;
        pruneBodies.push(body);
        return jsonResponse(
          body.confirmation === "DELETE INVALID"
            ? { outcome: "synced", message: "Deleted 1 snapshot that failed validation." }
            : {
                outcome: "confirmation-required",
                message: "Type DELETE INVALID to delete 1 snapshot.",
                confirmation: { phrase: "DELETE INVALID", deletedPaths: [] },
              },
        );
      }
      return jsonResponse(snapshotPage());
    });
    await renderSynchronization();
    await settle(10);
    await openDialog();
    await click(view.querySelector<HTMLButtonElement>(".repository-sync-history-button"));
    await settle(10);

    const prune = view.querySelector<HTMLButtonElement>(
      ".repository-sync-history-dialog .repository-sync-force-push-button",
    );
    expect(prune?.textContent).toBe("Delete invalid snapshots");
    await click(prune);
    await settle(10);
    expect(pruneBodies).toEqual([{}]);
    expect(view.querySelector("dialog[role=alertdialog]")?.textContent).toContain(
      "rewrites snapshot history",
    );

    expect(view.querySelector("dialog[role=alertdialog] input")).toBeNull();
    await click(confirmButton());
    await settle();
    expect(pruneBodies.at(-1)).toEqual({ confirmation: "DELETE INVALID" });
    expect(view.querySelector(".repository-sync-message")?.textContent).toBe(
      "Deleted 1 snapshot that failed validation.",
    );
  });

  it("allows restoring the newest Git snapshot when live current content has drifted", async () => {
    const commit = snapshotCommit({
      author: "Example Author",
      message: "Authoritative Git snapshot",
    });
    const phrase = `RESTORE ${LOCAL_COMMIT.slice(0, 7)}`;
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(repositoryStatus()))
      .mockResolvedValueOnce(jsonResponse(upToDateCheck()))
      .mockResolvedValueOnce(jsonResponse(changeComparison()))
      .mockResolvedValueOnce(jsonResponse({ commits: [commit] }))
      .mockResolvedValueOnce(
        jsonResponse({
          commit: commit.commit,
          changes: { insertions: 0, deletions: 0 },
          hierarchy: snapshotHierarchy(),
        }),
      )
      .mockResolvedValueOnce(jsonResponse(snapshotHierarchy()))
      .mockResolvedValueOnce(jsonResponse(snapshotPage()))
      .mockResolvedValueOnce(
        jsonResponse(snapshotPage([snapshotShape("523e4567-e89b-42d3-a456-426614174004")])),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          outcome: "confirmation-required",
          message: `Type ${phrase} to restore this snapshot.`,
          confirmation: { phrase, deletedPaths: [] },
        }),
      );
    await renderSynchronization();
    await settle(10);
    await act(async () => {
      view.querySelector<HTMLButtonElement>(".repository-sync-button")?.click();
      await Promise.resolve();
      view.querySelector<HTMLButtonElement>(".repository-sync-history-button")?.click();
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    await click(
      view.querySelectorAll<HTMLButtonElement>(
        ".snapshot-timeline__item .snapshot-menu__trigger",
      )[1],
    );
    const restore = view.querySelector<HTMLButtonElement>(".snapshot-menu__popover button.danger");
    expect(restore?.disabled).toBe(false);
    await click(restore);
    await settle();

    const restoreCall = fetchMock.mock.calls.find(
      ([input]) => requestUrl(input) === "/api/repository-sync/history/restore",
    );
    expect(JSON.parse(requestText(restoreCall?.[1]))).toEqual({
      commit: commit.commit,
      head: commit.commit,
    });
    expect(view.querySelector("dialog[role=alertdialog]")?.textContent).toContain(
      "Restore snapshot?",
    );
    expect(view.querySelector("dialog[role=alertdialog] input")).toBeNull();
  });
});
