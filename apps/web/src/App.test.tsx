import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createRef, type ReactNode } from "react";
import { EditorView } from "@codemirror/view";
import type { ProjectEvent } from "@squillpad/synchronization";

import {
  CANONICAL_SCHEMA_VERSION,
  DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
  DEFAULT_LASER_POINTER_SETTINGS,
  DEFAULT_MARKDOWN_BOX_APPEARANCE,
  MARKDOWN_COLOR_KEYS,
  type CanvasElement,
  type NotebookHierarchy,
} from "@squillpad/core-model";
import {
  CanvasFileMenu,
  CanvasSession,
  countMarkdownMatches,
  DEFAULT_DRAWING_PREFERENCES,
  DEFAULT_PROFILE_DRAWING_PALETTES,
  DRAWING_PREFERENCES_KEY,
  MarkdownBlock,
  MarkdownPreview,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
  SpatialCanvas,
  type SpatialCanvasHandle,
} from "@squillpad/ui";

import {
  App,
  HelpGuides,
  HostStoppedNotification,
  ProjectPresenceAvatars,
  isHostSession,
  moveItem,
  parseLaserPointers,
  parsePageRoute,
  requiresProfileAuthentication,
  resolveSelection,
  saveStatusTooltip,
  synchronizationStatusTooltip,
} from "./App";
import { AppChrome, type AppChromeProps } from "./AppChrome";
import { AppSettings, type AppSettingsProps } from "./AppSettings";
import { ConnectionScreen } from "./ConnectionScreen";
import type { RepositorySynchronizationHandle } from "./RepositorySynchronization";
import {
  buttonWithText,
  click,
  jsonResponse,
  markdownElement,
  mount,
  requestUrl,
  settle,
  staticDom,
  stubResizeObserver,
  typeInto,
  unmountAll,
} from "./test-support/dom";
import mathFixture from "./test-fixtures/math.md?raw";

const PROJECT_ID = "018f1f2e-7c8a-7b1c-8d2e-3f4a5b6c7d8e";
const SECTION_ID = "123e4567-e89b-42d3-a456-426614174000";
const PAGE_ID = "223e4567-e89b-42d3-a456-426614174001";
const GENERATION = "018f1f2e-7c8a-7b1c-8d2e-3f4a5b6c7d8f";
const SNAPSHOT_BUSY = { error: "Repository snapshot operation in progress; retry shortly" };

afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Builds a canonical notebook hierarchy from `[id, title, pageIds]` section entries. */
function notebookHierarchy(
  title: string,
  sections: readonly (readonly [id: string, title: string, pageIds?: readonly string[]])[],
): NotebookHierarchy {
  return {
    notebook: {
      schemaVersion: CANONICAL_SCHEMA_VERSION,
      projectId: PROJECT_ID,
      title,
      sectionIds: sections.map(([id]) => id),
      settings: { defaultZoom: 1, metadata: {} },
    },
    sections: sections.map(([id, sectionTitle, pageIds = []]) => ({
      manifest: {
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        id,
        title: sectionTitle,
        pageIds,
        metadata: {},
      },
      pages: pageIds.map((pageId) => ({
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        id: pageId,
        title: "Page",
        metadata: {},
      })),
    })),
  };
}

const hierarchy = notebookHierarchy("Test", [[SECTION_ID, "Section", [PAGE_ID]]]);

function emptyHealthReport() {
  const usage = { count: 0, bytes: 0 };
  const elements = { strokes: usage, shapes: usage, markdown: usage, boards: usage, images: usage };
  return {
    measuredAt: "2026-12-15T00:00:00.000Z",
    totals: {
      sections: 1,
      pages: 1,
      archivedPages: 0,
      bytes: 0,
      elements,
      sharedImages: 0,
      sharedImageDuplicateBytes: 0,
    },
    storage: {
      canonicalBytes: 0,
      canonicalFileCount: 0,
      runtimeCacheBytes: 0,
      runtimeCacheFileCount: 0,
      trashBytes: 0,
      trashFileCount: 0,
    },
    pages: [],
    issues: [],
  };
}

/** Answers the startup requests of a signed-in host; `routes` override or add endpoints. */
function mockHostApi(routes: Record<string, () => Response | Promise<Response>>): void {
  const defaults: Record<string, () => Response> = {
    "/api/auth/status": () =>
      jsonResponse({ authenticated: true, hostAuthorized: true, username: "owner" }),
    "/api/sync/status": () => jsonResponse({ synchronizationGeneration: GENERATION }),
    "/api/sharing": () => jsonResponse({ enabled: false, connections: [] }),
    "/api/notebook-health": () => jsonResponse({ ...emptyHealthReport(), pages: [] }),
    "/api/notebook-health/summary": () =>
      jsonResponse({ measuredAt: emptyHealthReport().measuredAt, issueCount: 0 }),
    "/api/presence": () => jsonResponse({ participants: [] }),
    "/api/repository-sync/status": () => jsonResponse({ error: "host only" }, 403),
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const route = routes[requestUrl(input)] ?? defaults[requestUrl(input)];
    if (route === undefined) throw new Error(`Unexpected request: ${requestUrl(input)}`);
    return route();
  });
}

async function mountApp(): Promise<HTMLDivElement> {
  vi.useFakeTimers();
  return (await mount(<App />)).container;
}

function advance(ms: number): Promise<void> {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Renders a canvas after storing the drawing tool its toolbar should open with. */
function canvasWithTool(tool: string, node: ReactNode = <SpatialCanvas pageId={PAGE_ID} />) {
  const previous = localStorage.getItem(DRAWING_PREFERENCES_KEY);
  localStorage.setItem(
    DRAWING_PREFERENCES_KEY,
    JSON.stringify({ ...DEFAULT_DRAWING_PREFERENCES, lastTool: tool }),
  );
  try {
    return staticDom(node);
  } finally {
    if (previous === null) localStorage.removeItem(DRAWING_PREFERENCES_KEY);
    else localStorage.setItem(DRAWING_PREFERENCES_KEY, previous);
  }
}

/** Accessible names and visible labels of every interactive control. */
/** A control's text without decorations hidden from assistive technology, such as tooltips. */
function accessibleText(control: Element): string | undefined {
  const copy = control.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent?.trim();
}

function controlNames(root: ParentNode): string[] {
  return [...root.querySelectorAll("button, summary, input, a")].flatMap((control) =>
    [
      control.getAttribute("aria-label"),
      control.getAttribute("title"),
      accessibleText(control),
    ].filter((name): name is string => name !== null && name !== undefined && name !== ""),
  );
}

function appChromeProps(hostSession: boolean): AppChromeProps {
  return {
    theme: "light",
    projectTitle: "Test",
    projectTitleDisabled: false,
    onProjectTitleCommit: () => undefined,
    projectPresence: [],
    currentPresenceId: undefined,
    selectedPageId: undefined,
    busy: false,
    selectedSaveLabel: "Saved",
    selectedSaveStatus: "saved",
    selectedSaveDirty: false,
    saveInProgress: false,
    selectedSyncStatus: "synchronized",
    selectedSaveTooltip: "All changes are saved.",
    selectedSyncTooltip: "This page is synchronized with the host.",
    selectedSectionId: undefined,
    selectedSaveProgress: undefined,
    selectedSaveError: undefined,
    browserOnlyChanges: false,
    saveStagesRef: createRef<HTMLDetailsElement>(),
    snapshotRefreshKey: 0,
    onSnapshotOperationSettled: () => undefined,
    lanSharingEnabled: false,
    hostSession,
    clientReadOnly: false,
    saveCurrentPage: () => undefined,
    lanSharingRef: createRef<HTMLDetailsElement>(),
    onLanSharingEnabledChange: () => undefined,
    notebookHealthRef: createRef<HTMLDetailsElement>(),
    notebookHealthAvailable: false,
    notebookHealthRevision: 0,
    onRevealHealthProblem: () => undefined,
    repositorySynchronizationRef: createRef<RepositorySynchronizationHandle>(),
    authenticatedUsername: undefined,
    onLogout: () => undefined,
    stoppingHost: false,
    onStopHosting: () => undefined,
    onSyncNowBeforeStopping: () => undefined,
    error: undefined,
    onDismissError: () => undefined,
    clientHostingStopped: false,
    hostStoppedNotificationOpen: false,
    onDismissHostStoppedNotification: () => undefined,
    operationFailure: undefined,
    onRetryOperation: () => undefined,
    onDismissOperationFailure: () => undefined,
  };
}

function appSettingsProps(hostSession: boolean): AppSettingsProps {
  return {
    detailsRef: createRef<HTMLDetailsElement>(),
    markdownBoxAppearance: DEFAULT_MARKDOWN_BOX_APPEARANCE,
    laserPointerSettings: DEFAULT_LASER_POINTER_SETTINGS,
    keyboardPanSpeedMultiplier: 1,
    autosaveIntervalSeconds: DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
    efficiencyMode: false,
    drawingPreferences: DEFAULT_DRAWING_PREFERENCES,
    palmRejection: false,
    canvasToolbarHeightDraft: "44",
    authenticatedUsername: "owner",
    applicationTheme: "dark",
    applicationPageBackground: "grid",
    hostSession,
    passwordsRequired: true,
    lanHostingEnabled: true,
    clientReadOnly: false,
    busy: false,
    profileSettingsImportRef: createRef<HTMLInputElement>(),
    projectSettingsImportRef: createRef<HTMLInputElement>(),
    onMarkdownBoxAppearanceChange: () => undefined,
    onLaserPointerSettingsChange: () => undefined,
    onKeyboardPanSpeedMultiplierChange: () => undefined,
    onAutosaveIntervalChange: () => undefined,
    onEfficiencyModeChange: () => undefined,
    onPenDrawsTouchNavigatesChange: () => undefined,
    onRadialToolbarEnabledChange: () => undefined,
    onLeftHandedModeChange: () => undefined,
    onPalmRejectionChange: () => undefined,
    onCanvasToolbarHeightDraftChange: () => undefined,
    onCanvasToolbarHeightCommit: () => undefined,
    onPageBackgroundChange: () => undefined,
    onExportProfileSettings: () => undefined,
    onImportProfileSettings: () => undefined,
    onExportProjectSettings: () => undefined,
    onImportProjectSettings: () => undefined,
    onPasswordsRequiredChange: () => undefined,
    onOpenKeyboardShortcuts: () => undefined,
    onLanHostingEnabledChange: () => undefined,
  };
}

function markdownBlock(props: Partial<Parameters<typeof MarkdownBlock>[0]> = {}): ReactNode {
  return (
    <MarkdownBlock
      boxOpacity={1}
      editing
      source="Initial"
      onChange={() => undefined}
      onCommit={() => undefined}
      onFinishEditing={() => undefined}
      onHeightChange={() => undefined}
      {...props}
    />
  );
}

describe("App session and chrome", () => {
  it.each([
    {
      name: "project-settings transfer",
      render: (host: boolean) => staticDom(<AppSettings {...appSettingsProps(host)} />),
      present: (root: HTMLElement) => [
        root.querySelector('[aria-label="Transfer project settings"]') !== null,
        root.querySelector('button[aria-label="Export project settings"]') !== null,
        root.querySelector('button[aria-label="Import project settings"]') !== null,
      ],
    },
    {
      name: "host stop",
      render: (host: boolean) => staticDom(<AppChrome {...appChromeProps(host)} />),
      present: (root: HTMLElement) => [root.querySelector(".host-stop-control") !== null],
    },
  ])("shows $name controls only to the host", ({ render, present }) => {
    expect(present(render(true)).every(Boolean)).toBe(true);
    expect(present(render(false)).some(Boolean)).toBe(false);
  });

  it("toggles the radial toolbar from the Pen and touch settings", async () => {
    const onRadialToolbarEnabledChange = vi.fn();
    const { container } = await mount(
      <AppSettings
        {...appSettingsProps(true)}
        onRadialToolbarEnabledChange={onRadialToolbarEnabledChange}
      />,
    );
    const group = container.querySelector('[aria-labelledby="settings-profile-input"]');
    const toggle = [...(group?.querySelectorAll<HTMLLabelElement>(".settings-toggle") ?? [])].find(
      (label) => label.textContent === "Radial toolbar",
    );

    expect(toggle?.querySelector("input")?.checked).toBe(true);
    await click(toggle?.querySelector("input"));
    expect(onRadialToolbarEnabledChange).toHaveBeenCalledWith(false);
  });

  it("announces a host stop in a dismissible alert", async () => {
    const onDismiss = vi.fn();
    const { container } = await mount(<HostStoppedNotification onDismiss={onDismiss} />);
    const alert = container.querySelector('[role="alertdialog"]');

    expect(alert?.textContent).toContain("Host stopped hosting");
    await click(
      alert?.querySelector<HTMLButtonElement>('[aria-label="Dismiss host stopped notification"]'),
    );
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("keeps sync, LAN sharing and disk saves distinct in untruncated tooltips", () => {
    const unshared = synchronizationStatusTooltip("synchronized", false);
    expect(unshared).toContain("Connected to the notebook host");
    expect(unshared).toContain("LAN sharing is off");
    expect(synchronizationStatusTooltip("synchronized", true)).not.toContain("LAN sharing");

    const synchronizationTooltip = synchronizationStatusTooltip("offline");
    const saveTooltip = saveStatusTooltip("saving", false, true, false);
    expect(synchronizationTooltip).toContain("sync when the host reconnects");
    expect(saveTooltip).toContain("to disk");
    expect(saveTooltip).toContain("LAN sharing is on");
    expect(`${synchronizationTooltip}\n${saveTooltip}`).not.toMatch(/…|\.\.\./);
    expect(`${synchronizationTooltip}\n${saveTooltip}`).not.toContain("Possible statuses");
  });

  it("renders self and duplicate profile presence avatars with hover details", () => {
    const root = staticDom(
      <ProjectPresenceAvatars
        currentMemberId="second-client"
        members={[
          { id: "first-client", username: "alice", ipAddress: "192.168.1.20" },
          { id: "second-client", username: "alice", ipAddress: "192.168.1.21" },
        ]}
      />,
    );
    const avatars = [...root.querySelectorAll<HTMLElement>(".project-presence-avatar")];

    expect(avatars.map((avatar) => avatar.classList.contains("is-current-user"))).toEqual([
      false,
      true,
    ]);
    expect(avatars.map((avatar) => avatar.textContent)).toEqual(["A", "A"]);
    expect([...root.querySelectorAll("[title]")].map((node) => node.getAttribute("title"))).toEqual(
      expect.arrayContaining(["alice — 192.168.1.20", "alice — 192.168.1.21"]),
    );
  });

  it("waits for a disclosure to open before measuring its menu origin", () => {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    const menu = document.createElement("div");
    menu.dataset.animatedMenu = "";
    details.append(summary, menu);
    document.body.append(details);
    vi.spyOn(summary, "getBoundingClientRect").mockReturnValue({
      left: 10,
      top: 100,
      width: 30,
      height: 30,
    } as DOMRect);
    Object.defineProperties(menu, {
      offsetWidth: { value: 200 },
      offsetHeight: { value: 300 },
    });
    vi.spyOn(menu, "getBoundingClientRect").mockReturnValue({
      left: 10,
      top: -250,
      width: 200,
      height: 300,
    } as DOMRect);

    try {
      prepareAnimatedMenuFromSummary(summary);
      expect(details.dataset.menuPhase).toBe("opening");
      expect(menu.style.getPropertyValue("--menu-origin-y")).toBe("");

      details.open = true;
      prepareAnimatedMenu(details);
      expect(details.dataset.menuPhase).toBe("opening");
      expect(menu.style.getPropertyValue("--menu-origin-y")).toBe("215px");
    } finally {
      details.remove();
    }
  });

  it("offers a host URL form with the reason no notebook is open", () => {
    const root = staticDom(
      <ConnectionScreen error="No project is open." onToggleTheme={() => {}} />,
    );

    expect(root.textContent).toContain("Authorized host URL");
    expect(root.textContent).toContain("No project is open.");
    expect(buttonWithText(root, "Connect")).toBeDefined();
  });

  it("waits for profile choices before displaying credential fields", () => {
    const root = staticDom(<ConnectionScreen authentication onToggleTheme={() => {}} />);

    expect(root.querySelector('label[for="account-profile"]')?.textContent).toBe("Profile");
    expect(root.querySelector('[role="combobox"]:disabled')?.textContent).toBe("Loading profiles…");
    expect(root.querySelector("input")).toBeNull();
  });

  it("only removes a profile after its shared confirmation is accepted", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      switch (requestUrl(input)) {
        case "/api/auth/status":
          return jsonResponse({ authenticated: false, hostAuthorized: true, canRegister: true });
        case "/api/auth/profiles":
          return jsonResponse({ profiles: ["owner"] });
        case "/api/auth/remove-account":
          return jsonResponse({});
        default:
          throw new Error("Unexpected request");
      }
    });
    const { container } = await mount(<ConnectionScreen authentication onToggleTheme={() => {}} />);
    await settle();
    const remove = buttonWithText(container.querySelector(".account-management")!, "Remove");
    await click(remove);
    const dialog = container.querySelector("dialog[role=alertdialog]")!;
    expect(dialog.textContent).toContain("Remove the account “owner”?");
    await click(buttonWithText(dialog, "Cancel"));
    expect(
      fetchMock.mock.calls.some(([input]) => requestUrl(input) === "/api/auth/remove-account"),
    ).toBe(false);
    await click(remove);
    await settle();
    await click(
      buttonWithText(container.querySelector("dialog[role=alertdialog]")!, "Remove account"),
    );
    await settle();
    expect(
      fetchMock.mock.calls.filter(([input]) => requestUrl(input) === "/api/auth/remove-account"),
    ).toHaveLength(1);
    expect(container.querySelector(".account-management")).toBeNull();
  });

  it("keeps a profiled host browser authorized for host-only controls", () => {
    expect(
      requiresProfileAuthentication({
        authenticated: true,
        hostAuthorized: true,
        username: "owner",
      }),
    ).toBe(false);
    expect(requiresProfileAuthentication({ authenticated: true, hostAuthorized: true })).toBe(true);
    expect(
      requiresProfileAuthentication({
        authenticated: true,
        hostAuthorized: false,
        username: "reader",
      }),
    ).toBe(false);
  });

  it("keeps the host-stop control exclusive to the host session", () => {
    expect(isHostSession(undefined, "127.0.0.1")).toBe(true);
    expect(isHostSession({ authenticated: true, hostAuthorized: true }, "localhost")).toBe(true);
    expect(isHostSession({ authenticated: true, hostAuthorized: true }, "192.168.1.20")).toBe(
      false,
    );
    expect(
      isHostSession(
        { authenticated: true, hostAuthorized: false, username: "reader" },
        "localhost",
      ),
    ).toBe(false);
  });

  it("links Guide to the full guide in a new tab without opener access", () => {
    const link = [...staticDom(<HelpGuides theme="dark" />).querySelectorAll("a")].find(
      (anchor) => anchor.textContent === "Guide",
    );

    expect(link?.getAttribute("href")).toBe("./docs.html?theme=dark");
    expect(link?.target).toBe("_blank");
    expect(link?.rel).toBe("noopener noreferrer");
  });

  it("parses stable page routes and ignores unrelated hashes", () => {
    expect(
      parsePageRoute(`#/projects/${PROJECT_ID}/sections/${SECTION_ID}/pages/${PAGE_ID}`),
    ).toEqual({ projectId: PROJECT_ID, sectionId: SECTION_ID, pageId: PAGE_ID });
    expect(parsePageRoute(`#/projects/${PROJECT_ID}/home`)).toEqual({
      projectId: PROJECT_ID,
      home: true,
    });
    expect(parsePageRoute("#/settings")).toEqual({});
  });

  it("opens Home when no route or stored selection names a page", () => {
    history.replaceState(null, "", "#/settings");
    sessionStorage.clear();
    expect(resolveSelection(hierarchy, { sectionId: "missing", pageId: "missing" })).toEqual({
      sectionId: SECTION_ID,
      home: true,
    });
    expect(resolveSelection(hierarchy, { sectionId: SECTION_ID, pageId: "missing" })).toEqual({
      sectionId: SECTION_ID,
      pageId: PAGE_ID,
    });
    history.replaceState(null, "", `#/projects/${PROJECT_ID}/home`);
    expect(resolveSelection(hierarchy, { sectionId: SECTION_ID, pageId: PAGE_ID })).toEqual({
      sectionId: SECTION_ID,
      home: true,
    });
    history.replaceState(null, "", "#/");
  });

  it("moves ordered IDs without mutating the source", () => {
    const source = ["one", "two", "three"];
    expect(moveItem(source, 2, 0)).toEqual(["three", "one", "two"]);
    expect(source).toEqual(["one", "two", "three"]);
  });
});

describe("App notebook loading", () => {
  it("retries a transient repository hierarchy response and opens the notebook", async () => {
    let hierarchyRequests = 0;
    mockHostApi({
      "/api/hierarchy": () => {
        hierarchyRequests += 1;
        return hierarchyRequests === 1
          ? jsonResponse(SNAPSHOT_BUSY, 409)
          : jsonResponse(notebookHierarchy("Recovered notebook", []));
      },
    });
    const container = await mountApp();
    await advance(250);

    expect(container.querySelector<HTMLInputElement>('[aria-label="Project title"]')?.value).toBe(
      "Recovered notebook",
    );
    expect(container.textContent).not.toContain("Connect to a SquillPad notebook");
    expect(hierarchyRequests).toBe(2);
  });

  it("shows a retryable update error after bounded hierarchy retries are exhausted", async () => {
    let hierarchyRequests = 0;
    mockHostApi({
      "/api/hierarchy": () => {
        hierarchyRequests += 1;
        return jsonResponse(SNAPSHOT_BUSY, 409);
      },
    });
    const container = await mountApp();
    await advance(5_000);

    expect(hierarchyRequests).toBe(5);
    expect(container.textContent).toContain("Updating notebook");
    expect(container.textContent).toContain("Retry opening notebook");
    expect(container.textContent).not.toContain("Connect to a SquillPad notebook");
    expect(container.textContent).toContain("still being updated from its repository");
  });

  it("selects the section a command created and ignores an older event refresh delivered last", async () => {
    const PEER_SECTION_ID = "323e4567-e89b-42d3-a456-426614174002";
    const CREATED_SECTION_ID = "423e4567-e89b-42d3-a456-426614174003";
    const empty = notebookHierarchy("Interleaved", []);
    // A peer inserted its section first, so the first unfamiliar entry is not this client's.
    const created = notebookHierarchy("Interleaved", [
      [PEER_SECTION_ID, "Peer section"],
      [CREATED_SECTION_ID, "My section"],
    ]);
    let hierarchyRequests = 0;
    let releaseOldRefresh: (() => void) | undefined;
    let deliverEvent: ((event: ProjectEvent) => void) | undefined;
    vi.stubGlobal(
      "WebSocket",
      class {
        onmessage?: (message: MessageEvent) => void;
        constructor() {
          deliverEvent = (event) =>
            this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(event) }));
        }
        close() {}
      },
    );
    mockHostApi({
      "/api/hierarchy": async () => {
        hierarchyRequests += 1;
        if (hierarchyRequests === 2) {
          await new Promise<void>((resolve) => (releaseOldRefresh = resolve));
          return jsonResponse(empty);
        }
        return jsonResponse(hierarchyRequests === 1 ? empty : created);
      },
      "/api/hierarchy/commands": () => jsonResponse({ ...created, createdId: CREATED_SECTION_ID }),
    });
    const container = await mountApp();
    const sectionTitle = () =>
      container.querySelector<HTMLInputElement>('input[aria-label="Section title"]');

    await act(async () => deliverEvent?.({ revision: 1, initial: true, domains: ["hierarchy"] }));
    expect(releaseOldRefresh).toBeDefined();
    await act(async () => {
      buttonWithText(container, "New section")?.click();
      await vi.advanceTimersByTimeAsync(1);
    });
    // Title focus is deferred until the selected section renders.
    await advance(1);
    expect(sectionTitle()?.value).toBe("My section");
    expect(document.activeElement).toBe(sectionTitle());

    await act(async () => {
      releaseOldRefresh?.();
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(sectionTitle()?.value).toBe("My section");
    expect(container.textContent).toContain("Peer section");
  });
});

describe("App canvas", () => {
  it("restores a cleaned-up image before undo republishes it and keeps a failed undo retryable", async () => {
    const asset = `assets/${"a".repeat(64)}.png`;
    const image: CanvasElement = {
      kind: "image",
      id: "323e4567-e89b-42d3-a456-426614174009",
      position: [0, 0],
      z: 0,
      width: 120,
      height: 80,
      asset,
    };
    const session = new CanvasSession();
    const snapshot = (elements: CanvasElement[]) => ({
      elements,
      sources: {},
      markdownColorStyles: { styles: [] },
      profileDrawingPalettes: DEFAULT_PROFILE_DRAWING_PALETTES,
    });
    // The image was deleted earlier in this session; storage cleanup has since removed its file.
    session.history.record(PAGE_ID, snapshot([image]), snapshot([]));
    const published: (readonly CanvasElement[])[] = [];
    const restores: { asset: string; resolve: () => void; reject: (reason: Error) => void }[] = [];
    const restoreImageAssets = vi.fn(
      (assets: readonly { readonly asset: string }[]) =>
        new Promise<void>((resolve, reject) => {
          restores.push({ asset: assets[0]!.asset, resolve, reject });
        }),
    );
    const undo = () =>
      act(async () => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
            key: "z",
          }),
        );
      });

    await mount(
      <SpatialCanvas
        pageId={PAGE_ID}
        session={session}
        elements={[]}
        loadImageAsset={() => Promise.resolve(new Blob([]))}
        restoreImageAssets={restoreImageAssets}
        onElementsChange={(elements) => published.push(elements)}
      />,
    );

    await undo();
    // A repeated shortcut while the restore is pending must not start a second step.
    await undo();
    expect(restores.map((restore) => restore.asset)).toEqual([asset]);
    expect(published).toEqual([]);
    await act(async () => restores[0]!.reject(new Error("offline")));
    expect(published).toEqual([]);
    expect(session.history.canUndo(PAGE_ID)).toBe(true);

    await undo();
    expect(restores).toHaveLength(2);
    await act(async () => restores[1]!.resolve());
    expect(published).toEqual([[image]]);
    expect(session.history.canRedo(PAGE_ID)).toBe(true);
  });

  it("exports the same scene at any camera position and skips unselected images", async () => {
    const markdown = markdownElement("523e4567-e89b-42d3-a456-426614174010", {
      position: [5_000, 40],
    });
    const ink: CanvasElement = {
      kind: "ink",
      id: "623e4567-e89b-42d3-a456-426614174011",
      position: [20, 20],
      z: 1,
      points: [
        [0, 0],
        [40, 20],
      ],
      style: { color: "#38245f", width: 4, opacity: 1, highlighter: false },
    };
    const missingImage: CanvasElement = {
      kind: "image",
      id: "723e4567-e89b-42d3-a456-426614174012",
      position: [400, 400],
      z: 2,
      width: 60,
      height: 60,
      asset: `assets/${"b".repeat(64)}.png`,
    };
    const downloads: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      downloads.push(blob as Blob);
      return "blob:export";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    stubResizeObserver();
    const loadImageAsset = vi.fn(() => Promise.reject(new Error("Image asset is unavailable")));
    const handle = createRef<SpatialCanvasHandle>();
    const canvas = (
      elements: readonly CanvasElement[],
      camera: { x: number; y: number; zoom: number },
      exportRegionMode: "content" | "selection",
    ) => (
      <SpatialCanvas
        ref={handle}
        pageId={PAGE_ID}
        elements={elements}
        markdownSources={{ [markdown.id]: "# Offscreen heading\n\nSearchable **text**" }}
        markdownSearchQuery="text"
        camera={camera}
        exportRegionMode={exportRegionMode}
        loadImageAsset={loadImageAsset}
      />
    );
    const exportSvg = async () => {
      const count = downloads.length;
      await act(async () => {
        handle.current?.exportSvg();
        // The handle starts the export; let its asynchronous scene capture finish.
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(downloads).toHaveLength(count + 1);
      const reader = new FileReader();
      const text = new Promise<string>((resolve) => {
        reader.onload = () => resolve(reader.result as string);
      });
      reader.readAsText(downloads.at(-1)!);
      return text;
    };

    const { container, render } = await mount(
      canvas([markdown, ink], { x: 0, y: 0, zoom: 1 }, "content"),
    );
    const atOrigin = await exportSvg();
    await render(canvas([markdown, ink], { x: -4_900, y: 0, zoom: 1 }, "content"));
    expect(await exportSvg()).toBe(atOrigin);
    expect(atOrigin).toContain("Offscreen heading</h1>");
    expect(atOrigin).not.toContain('<pre class="markdown-export-source"');
    expect(atOrigin).not.toContain("<mark");

    await act(async () => {
      container.querySelector<HTMLElement>('[aria-label="Infinite page canvas"]')?.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          key: "a",
        }),
      );
    });
    // The image arrives after the selection was made, so it stays unselected.
    await render(canvas([markdown, ink, missingImage], { x: 0, y: 0, zoom: 1 }, "selection"));
    // Only the canvas's own display of the image may request it; the export must not.
    const displayRequests = loadImageAsset.mock.calls.length;
    const selection = await exportSvg();
    expect(loadImageAsset).toHaveBeenCalledTimes(displayRequests);
    expect(selection).toContain('fill="#38245f"');
    expect(selection).not.toContain("<image");
  });

  it("offers drawing, shape and utility tools by accessible name", () => {
    const toolbar = staticDom(<SpatialCanvas pageId={PAGE_ID} />);
    const names = controlNames(toolbar);

    expect(names).toEqual(
      expect.arrayContaining([
        "Select",
        "Layers",
        "Hand",
        "Pen",
        "Highlighter",
        "Erase",
        "Insert space",
        "Laser",
        "Arrow",
        "Rectangle",
        "Line tool",
        "Arrow tool",
        "Rectangle tool",
        "Ellipse tool",
        "More tools",
        "Edit",
        "Picture in picture: draw a region to keep a live, read-only reference view",
        "Enter fullscreen",
        "Copy selected objects",
        "Paste objects",
        "Search Markdown text",
      ]),
    );
    for (const title of [
      "Insert space: drag in any direction to push content away; Alt removes space",
      "Line tool",
      "Arrow tool",
      "Rectangle tool",
      "Ellipse tool",
    ]) {
      expect(toolbar.querySelector(`[title="${title}"] > svg.tool-icon`), title).not.toBeNull();
    }
    expect(toolbar.querySelector(".tool-group.canvas-tool-menu.canvas-shape-menu")).not.toBeNull();
    expect(toolbar.querySelector(".spatial-canvas-frame")).not.toBeNull();
    // Primary tools are docked in order; the rest sit one step away in labeled menus.
    const docked = [
      ...toolbar.querySelectorAll(
        [
          ".canvas-toolbar > [data-toolbar-primary] .canvas-toolbar-button",
          ".canvas-toolbar > [data-toolbar-primary] > details > summary",
        ].join(", "),
      ),
    ].map(accessibleText);
    expect(docked).toEqual([
      "Select",
      "Hand",
      "Layers",
      "Pen",
      "Text",
      "Erase",
      "Highlighter",
      "Shapes",
      "More tools",
      "Edit",
      "Undo",
      "Redo",
    ]);
    // Docked controls are icon-only; a styled tooltip replaces the native title.
    const pen = [...toolbar.querySelectorAll(".canvas-toolbar-button")].find(
      (control) => accessibleText(control) === "Pen",
    );
    expect(pen?.hasAttribute("title")).toBe(false);
    expect(pen?.querySelector(".canvas-toolbar-tooltip")?.firstChild?.textContent).toBe("Pen");
    expect(pen?.querySelector(".canvas-toolbar-tooltip__shortcut")?.textContent).toBe("P");
    const moreTools = toolbar.querySelector(".canvas-more-tools-menu");
    for (const name of ["Laser", "Insert space", "Picture in picture"]) {
      expect(moreTools?.textContent, name).toContain(name);
    }
    expect(moreTools?.textContent).not.toContain("Erase");
  });

  it("keeps retired, fullscreen-only and transient controls out of the windowed toolbar", () => {
    const toolbar = staticDom(<SpatialCanvas pageId={PAGE_ID} />);
    const names = controlNames(toolbar);

    for (const retired of ["Lasso", "Cut", "Shortcuts"]) expect(names).not.toContain(retired);
    expect(toolbar.querySelector('[aria-keyshortcuts="I"]')).toBeNull();
    expect(toolbar.textContent).not.toContain("Pen draws, touch navigates");
    expect(toolbar.textContent).not.toContain("Export block Markdown");
    expect(toolbar.querySelector(".canvas-export-message")).toBeNull();
    expect(toolbar.textContent).not.toContain("Exported PNG");
  });

  it("groups clipboard, arrangement and grouping commands in the Edit menu in fullscreen", () => {
    const fullscreen = staticDom(<SpatialCanvas pageId={PAGE_ID} fullscreen />);
    const edit = fullscreen.querySelector(".canvas-toolbar.is-fullscreen .canvas-edit-menu");
    expect(edit).not.toBeNull();
    const names = controlNames(edit!);

    expect(names).toEqual(
      expect.arrayContaining([
        "Copy selected objects",
        "Paste objects",
        "Delete selected objects",
        "Send to back",
        "Send backward",
        "Bring forward",
        "Bring to front",
        "Group selection",
      ]),
    );
    expect(controlNames(fullscreen)).not.toContain("Duplicate selection");
  });

  it("renders a ruled page background", () => {
    const ruled = staticDom(<SpatialCanvas pageId={PAGE_ID} pageBackground="ruled" />);
    expect(ruled.querySelector(".page-background-ruled")).not.toBeNull();
  });

  it("renders a picture-in-picture view without canvas controls or keyboard focus", () => {
    const presentation = staticDom(<SpatialCanvas pageId={PAGE_ID} presentationOnly readOnly />);

    expect(presentation.querySelector('[aria-label="Canvas controls"]')).toBeNull();
    expect(presentation.querySelector(".canvas-status")).toBeNull();
    expect(
      presentation
        .querySelector('[aria-label="Picture-in-picture canvas view"]')
        ?.getAttribute("tabindex"),
    ).toBe("-1");
  });

  it("shows the Markdown style manager when the Text tool is active", () => {
    const root = canvasWithTool("text");
    const names = controlNames(root);

    expect(names).toEqual(
      expect.arrayContaining([
        "Edit styles",
        "Body text Light mode color",
        "Body text Dark mode color",
      ]),
    );
    expect(root.querySelector('[aria-label="Markdown color styles"]')).not.toBeNull();
    const defaultToggle = root.querySelector(
      ".markdown-style-editor__default-toggle input[type='checkbox']",
    );
    expect(defaultToggle).not.toBeNull();
    for (const label of [
      "Original",
      "Default for new text boxes",
      "Heading 3",
      "Code background",
      "Footnotes",
      "Highlight background",
      "LightDark",
    ]) {
      expect(root.textContent, label).toContain(label);
    }
    for (const retired of [
      "Strikethrough",
      "Ordered lists",
      "Unordered lists",
      "Tables",
      "Highlight text",
    ]) {
      expect(root.textContent, retired).not.toContain(retired);
    }
  });

  it("keeps the laser control available on a read-only canvas when explicitly allowed", () => {
    const root = staticDom(<SpatialCanvas pageId={PAGE_ID} readOnly allowLaserPointer />);

    expect(root.querySelector(".is-read-only-laser")).not.toBeNull();
    expect(root.querySelector<HTMLButtonElement>("[data-layer-trigger]")?.disabled).toBe(false);
    expect(
      root.querySelector<HTMLButtonElement>('.layers-panel button[title="Lock layer"]')?.disabled,
    ).toBe(true);
    expect(root.querySelector('[aria-label="Read-only page canvas"]')).not.toBeNull();
    expect(controlNames(root)).toEqual(expect.arrayContaining(["Laser", "Hand"]));
    expect(
      root.querySelector<HTMLButtonElement>('button[aria-label="Delete selected objects"]')
        ?.disabled,
    ).toBe(true);
  });

  it("renders a selectable reflective frame around a text-box group", () => {
    const element = markdownElement("323e4567-e89b-42d3-a456-426614174002", {
      position: [10, 20],
      width: 280,
      height: 140,
      textGroupId: "723e4567-e89b-42d3-a456-426614174006",
    } as Partial<CanvasElement>);
    const frame = staticDom(
      <SpatialCanvas
        pageId={PAGE_ID}
        elements={[element]}
        markdownSources={{ [element.id]: "A" }}
      />,
    ).querySelector<HTMLElement>(".canvas-text-box-group");

    expect(frame?.querySelector(".canvas-text-box-group-handle")?.getAttribute("aria-label")).toBe(
      "Select and move text box group",
    );
    expect(frame?.style.left).toBe("-2px");
    expect(frame?.style.width).toBe("304px");
  });

  it.each([
    { name: "a standard canvas", fullscreen: false, palmRejection: false, override: false },
    { name: "windowed palm rejection", fullscreen: false, palmRejection: true, override: false },
    { name: "fullscreen palm rejection", fullscreen: true, palmRejection: true, override: true },
  ])("offers the momentary touch control for $name: $override", (row) => {
    const root = staticDom(
      <SpatialCanvas
        pageId={PAGE_ID}
        fullscreen={row.fullscreen}
        palmRejection={row.palmRejection}
      />,
    );
    const override = root.querySelector(".canvas-touch-override");

    expect(override !== null).toBe(row.override);
    expect(root.querySelector(".is-palm-rejection") !== null).toBe(row.override);
    if (row.override) {
      expect(override?.getAttribute("aria-label")).toBe("Hold to enable canvas touch interactions");
      expect(override?.getAttribute("title")).toContain("panning or zooming");
    }
  });

  it.each([false, true])(
    "keeps page exports available when Markdown import is disabled: %s",
    async (importDisabled) => {
      const onExportMarkdown = vi.fn();
      const { container } = await mount(
        <CanvasFileMenu
          importDisabled={importDisabled}
          exportRegionMode="content"
          selectionAvailable={false}
          onImportMarkdown={() => undefined}
          onExportMarkdown={onExportMarkdown}
          onExportRegionModeChange={() => undefined}
          onExportSvg={() => undefined}
          onExportPng={() => undefined}
        />,
      );

      expect(container.querySelector("summary")?.textContent).toBe("Page");
      expect(buttonWithText(container, "Import Markdown")?.disabled).toBe(importDisabled);
      for (const label of ["Export page Markdown", "Export SVG", "Export PNG"]) {
        expect(buttonWithText(container, label)?.disabled, label).toBe(false);
      }
      await click(buttonWithText(container, "Export page Markdown"));
      expect(onExportMarkdown).toHaveBeenCalledOnce();
    },
  );

  it("fades laser traces over the configured decay above every canvas element", () => {
    const pointer = { color: "#ef3e58", id: "laser", points: [{ x: 10, y: 20 }] };
    const fading = staticDom(
      <SpatialCanvas
        pageId={PAGE_ID}
        laserPointerDecaySeconds={2.7}
        remoteLaserPointers={[{ ...pointer, active: false }]}
      />,
    ).querySelector<HTMLElement>(".canvas-laser-trail");
    expect(fading?.classList.contains("is-fading")).toBe(true);
    expect(fading?.style.animationDuration).toBe("2.7s");

    const active = staticDom(
      <SpatialCanvas
        pageId={PAGE_ID}
        elements={[markdownElement("markdown-element", { z: 42, width: 120, height: 80 })]}
        remoteLaserPointers={[{ ...pointer, active: true }]}
      />,
    ).querySelector<HTMLElement>(".canvas-laser-trail");
    expect(active?.style.animationDuration).toBe("1.4s");
    expect(active?.style.zIndex).toBe("44");
  });

  it("parses all laser traces in a presence payload", () => {
    const first = { active: false, color: "#ef3e58", id: "first", points: [{ x: 10, y: 20 }] };
    const second = { active: true, color: "#ef3e58", id: "second", points: [{ x: 30, y: 40 }] };

    expect(parseLaserPointers([first, second])).toEqual([first, second]);
    expect(parseLaserPointers(first)).toEqual([first]);
  });

  it.each([
    { tool: "pen", label: "Ink thickness", min: "2", max: "30", step: "1" },
    { tool: "highlighter", label: "Ink height", min: "10", max: "40", step: "2" },
    { tool: "eraser", label: "Eraser thickness", min: "2", max: "30", step: "1" },
  ])("sizes the $tool with a $label slider", ({ tool, label, min, max, step }) => {
    const slider = canvasWithTool(tool).querySelector<HTMLInputElement>(`[aria-label="${label}"]`);

    expect([slider?.min, slider?.max, slider?.step]).toEqual([min, max, step]);
  });

  it("offers palette shortcuts with the pen and the shared shape palette", () => {
    const pen = canvasWithTool("pen");
    expect(pen.querySelector('[aria-keyshortcuts="1"]')).not.toBeNull();
    expect(controlNames(pen)).toContain("Add ink color");

    expect(controlNames(canvasWithTool("rectangle"))).toEqual(
      expect.arrayContaining(["Use shape color #9ca3af", "Use shape color #c4b5fd"]),
    );
  });

  it("shows every palette color with add and thickness controls, and no mode switch", () => {
    const extra = { color: "#123456", width: 6, opacity: 1 };
    const palettes = {
      ...DEFAULT_PROFILE_DRAWING_PALETTES,
      pen: {
        selectedIndex: 8,
        slots: [...DEFAULT_PROFILE_DRAWING_PALETTES.pen.slots, extra, extra, extra],
      },
    };
    const canvas = (
      <SpatialCanvas pageId={PAGE_ID} profileDrawingPalettes={palettes} elements={[]} />
    );
    const pen = canvasWithTool("pen", canvas);
    const swatches = pen.querySelectorAll(".palette-strip .color-swatch");

    expect(swatches).toHaveLength(9);
    // Only the first six colors have default shortcuts.
    expect(swatches[5]?.getAttribute("aria-keyshortcuts")).toBe("6");
    expect(swatches[6]?.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(swatches[8]?.getAttribute("aria-pressed")).toBe("true");
    expect(pen.querySelector<HTMLInputElement>('[aria-label="Ink thickness"]')?.value).toBe("6");
    expect(controlNames(pen)).not.toContain("Use custom pen colors");
    expect(controlNames(canvasWithTool("rectangle", canvas))).toContain("Shape thickness");
  });
});

describe("Markdown rendering", () => {
  it("renders ordinary and GitHub-Flavored Markdown with source-end markers", () => {
    const root = staticDom(
      <MarkdownPreview
        source={
          "# Heading\n\n*emphasis*\n\n> quote\n\n- item\n\n[link](https://example.com)\n\n```ts\nconst value = 1;\n```\n\n| A | B |\n| - | - |\n| one | two |"
        }
      />,
    );
    const code = root.querySelector("pre code");

    expect(root.querySelector("h1")?.textContent).toBe("Heading");
    expect(root.querySelector("h1")?.getAttribute("data-markdown-source-end")).toBe("9");
    expect(root.querySelector("em")?.textContent).toBe("emphasis");
    expect(root.querySelector("blockquote")?.getAttribute("data-markdown-source-end")).toBe("30");
    expect(root.querySelector("ul")).not.toBeNull();
    expect(root.querySelector("a")?.getAttribute("href")).toBe("https://example.com/");
    expect([...(code?.classList ?? [])]).toEqual(expect.arrayContaining(["hljs", "language-ts"]));
    expect(code?.getAttribute("data-markdown-source-end")).toMatch(/^\d+$/);
    expect(code?.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(root.querySelector("table")).not.toBeNull();
  });

  it("auto-highlights an unlabeled Python code block", () => {
    const root = staticDom(
      <MarkdownPreview source={'```\ndef greet(name):\n    return f"Hello, {name}"\n```'} />,
    );
    expect(root.querySelector(".hljs-keyword")?.textContent).toBe("def");
  });

  it("renders GFM footnotes, explicit heading IDs, and inline highlights", () => {
    const root = staticDom(
      <MarkdownPreview
        source={"# Heading {#custom-id}\n\n==Important== text[^note]\n\n[^note]: Footnote text"}
      />,
    );
    const heading = root.querySelector("h1#custom-id");

    expect(heading?.textContent).toBe("Heading");
    expect(heading?.getAttribute("data-markdown-source-end")).toBe("22");
    expect(root.querySelector("mark.markdown-highlight")?.textContent).toBe("Important");
    expect(root.querySelector(".footnotes")?.textContent).toContain("Footnote text");
  });

  it("highlights Markdown search matches in rendered content", () => {
    const root = staticDom(
      <MarkdownPreview
        source="Alpha alpha"
        searchQuery="alpha"
        searchMatchOffset={0}
        activeSearchMatch={1}
      />,
    );
    const matches = [...root.querySelectorAll("[data-markdown-search-match]")];

    expect(matches.map((mark) => mark.getAttribute("data-markdown-search-match"))).toEqual([
      "0",
      "1",
    ]);
    expect(root.querySelector(".markdown-search-match.is-active")?.textContent).toBe("alpha");
  });

  it("refreshes the Markdown preview when source or active search changes", async () => {
    const { container, render } = await mount(
      <MarkdownPreview source="Alpha alpha" searchQuery="alpha" activeSearchMatch={0} />,
    );
    const active = () => container.querySelector(".markdown-search-match.is-active")?.textContent;
    expect(active()).toBe("Alpha");

    await render(
      <MarkdownPreview source="Alpha alpha" searchQuery="alpha" activeSearchMatch={1} />,
    );
    expect(active()).toBe("alpha");

    await render(<MarkdownPreview source="Beta" searchQuery="alpha" />);
    expect(container.querySelector(".markdown-content")?.textContent).toBe("Beta");
  });

  it("highlights exactly the visible matches that search counts", () => {
    const source = [
      "[Guide](https://example.com/guide) with a **Guide**book",
      "",
      "```python",
      "guide = 'Guide'",
      "```",
      "",
      "$guide$ and İstanbul guide",
    ].join("\n");
    const root = staticDom(
      <MarkdownPreview source={source} searchQuery="guide" searchMatchOffset={3} />,
    );
    const indexes = new Set(
      [...root.querySelectorAll("[data-markdown-search-match]")].map((mark) =>
        mark.getAttribute("data-markdown-search-match"),
      ),
    );

    expect(countMarkdownMatches(source, "guide")).toBe(6);
    expect([...indexes]).toEqual(["3", "4", "5", "6", "7", "8"]);
    expect(root.querySelector(".katex-mathml mark")).toBeNull();
    expect(root.querySelector('a[href="https://example.com/guide"] mark')?.textContent).toBe(
      "Guide",
    );
  });

  it("navigates rendered Markdown matches forward, backward and after edits", async () => {
    stubResizeObserver();
    const first = markdownElement("first");
    const offscreen = markdownElement("second", { position: [4_000, 3_000], z: 1 });
    const canvas = (sources: Record<string, string>) => (
      <SpatialCanvas pageId={PAGE_ID} elements={[first, offscreen]} markdownSources={sources} />
    );
    const second = "Split again and [split](https://split.example)";
    const { container, render } = await mount(canvas({ first: "One **sp**lit term", second }));
    const press = (label: string) =>
      click(container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`));
    const activeMatch = () =>
      [...container.querySelectorAll(".markdown-search-match.is-active")].map(
        (mark) => mark.textContent,
      );
    const status = () => container.querySelector(".markdown-search output")?.textContent;

    await typeInto(container.querySelector<HTMLInputElement>('input[type="search"]'), "split");
    expect(status()).toBe("1 / 3");
    expect(activeMatch()).toEqual(["sp", "lit"]);

    await press("Previous Markdown match");
    expect(status()).toBe("3 / 3");
    expect(activeMatch()).toEqual(["split"]);

    await press("Next Markdown match");
    await press("Next Markdown match");
    expect(status()).toBe("2 / 3");
    expect(activeMatch()).toEqual(["Split"]);

    // Removing earlier text renumbers the remaining offscreen matches without losing navigation.
    await render(canvas({ first: "One term", second }));
    expect(status()).toBe("2 / 2");
    expect(activeMatch()).toEqual(["split"]);
    await press("Next Markdown match");
    expect(status()).toBe("1 / 2");
    expect(activeMatch()).toEqual(["Split"]);
  });

  it("renders each Markdown hard break inserted for blank space", () => {
    const root = staticDom(<MarkdownPreview source={"Start" + "\\\n".repeat(5) + "\nEnd"} />);

    expect(root.querySelectorAll("br")).toHaveLength(5);
    expect(root.textContent).not.toContain("\\");
  });

  it("renders inline and display math from unchanged Markdown source", () => {
    const root = staticDom(<MarkdownPreview source={mathFixture} />);
    const sameLineDisplay = staticDom(
      <MarkdownPreview source={"Inline $x^2$ and display:\n\n$$y = mx + b$$"} />,
    );
    const annotations = [...root.querySelectorAll('annotation[encoding="application/x-tex"]')].map(
      (annotation) => annotation.textContent ?? "",
    );

    expect(root.querySelector(".katex")).not.toBeNull();
    expect(root.querySelector(".katex-display")).not.toBeNull();
    expect(sameLineDisplay.querySelector(".katex-display")).not.toBeNull();
    expect(annotations).toContain("\\alpha^2 + \\beta_i = \\gamma");
    expect(annotations.join("\n")).toContain("\\begin{bmatrix}");
    expect(annotations.join("\n")).toContain("\\begin{aligned}");
    expect(mathFixture).toContain("$\\alpha^2 + \\beta_i = \\gamma$");
    expect(mathFixture).toMatch(/\$\$\r?\n\\int_\{-\\infty\}\^\{\\infty\}/);
  });

  it("marks source ends for headings, paragraphs, and math expressions", () => {
    const sourceEndFor = (root: HTMLElement, selector: string) =>
      root
        .querySelector(selector)
        ?.closest("[data-markdown-source-end]")
        ?.getAttribute("data-markdown-source-end");
    const source = "# First\n\nA $x^2$ tail\n\n$$y = mx + b$$\n\n## Later";
    const root = staticDom(<MarkdownPreview source={source} />);

    expect(sourceEndFor(root, "h1")).toBe(String(source.indexOf("\n\n")));
    expect(sourceEndFor(root, "p")).toBe(String(source.indexOf("\n\n$$")));
    expect(sourceEndFor(root, ".katex:not(.katex-display)")).toBe(
      String(source.indexOf("$ tail") + 1),
    );
    expect(sourceEndFor(root, ".katex-display")).toBe(String(source.indexOf("$$\n\n##") + 2));

    const multilineSource = "$$\ny = mx + b\n$$\n\nAfter";
    expect(
      sourceEndFor(staticDom(<MarkdownPreview source={multilineSource} />), ".katex-display"),
    ).toBe(String(multilineSource.indexOf("\n\nAfter")));
  });

  it("keeps invalid formulas visible instead of throwing", () => {
    const source = "Before $\\notACommand{x}$ after";
    const html = staticDom(<MarkdownPreview source={source} />).innerHTML;

    expect(html).toContain(
      '<annotation encoding="application/x-tex">\\notACommand{x}</annotation>',
    );
    expect(html).toContain('style="color:#a3203e"');
    expect(html).toContain("\\notACommand{x}");
    expect(html).toContain("Before");
    expect(html).toContain("after");
  });

  it("does not trust KaTeX HTML commands or unsafe links", () => {
    const source = String.raw`$\htmlClass{injected}{x} \href{javascript:alert(1)}{click}$`;
    const html = staticDom(<MarkdownPreview source={source} />).innerHTML;

    expect(html).not.toContain('class="injected"');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain("\\htmlClass");
    expect(html).toContain("\\href");
  });

  it("disables raw HTML and gives external Markdown links no renderer privileges", () => {
    const html = staticDom(
      <MarkdownPreview
        source={
          '<script>alert("x")</script>\n\n[remote](https://example.com/note)\n\n[unsafe](javascript:alert(1))'
        }
      />,
    ).innerHTML;

    expect(html).not.toContain("<script>");
    expect(html).toContain('href="https://example.com/note"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
    expect(html).not.toContain('href="javascript:');
  });
});

describe("Markdown editing", () => {
  it("keeps the rendered block visible behind the floating Markdown editor", () => {
    const root = staticDom(markdownBlock({ fontSize: 22, source: "# Active\n\n**Rendered**" }));
    const names = controlNames(root);

    expect(root.querySelector(".markdown-editor-popover .markdown-source-editor")).not.toBeNull();
    expect(root.querySelector(".markdown-inline-editor")).toBeNull();
    expect(root.textContent).not.toContain("Markdown source");
    expect(names).toEqual(
      expect.arrayContaining([
        "Move Markdown editor",
        "Undo Markdown changes",
        "Redo Markdown changes",
        "Close Markdown editor",
        "Create text box group",
      ]),
    );
    expect(names).not.toContain("Add text box below");
    expect(root.querySelectorAll(".markdown-editor-icon")).not.toHaveLength(0);
    expect(root.querySelector(".markdown-editor-close-icon")).not.toBeNull();
    expect(root.querySelector('[style*="--markdown-font-size:22px"]')).not.toBeNull();
    expect(root.querySelector("strong")?.textContent).toBe("Rendered");
    expect(root.textContent).not.toContain("</>");
  });

  it.each(["light", "dark"] as const)(
    "applies a named color style in %s mode without changing Markdown source",
    (theme) => {
      const colors = Object.fromEntries(
        MARKDOWN_COLOR_KEYS.map((key) => [
          key,
          {
            light: key === "bold" ? "#ff0000" : "#123456",
            dark: key === "bold" ? "#00ff00" : "#654321",
          },
        ]),
      ) as Record<(typeof MARKDOWN_COLOR_KEYS)[number], { light: string; dark: string }>;
      const style = { id: SECTION_ID, name: "Lecture", colors };
      const source = "**Unchanged**";
      const root = staticDom(
        markdownBlock({
          source,
          theme,
          colorStyle: style,
          colorStyles: [style],
          markdownStyleId: style.id,
          onMarkdownStyleChange: () => undefined,
        }),
      );
      const styleChoice = root.querySelector(
        '[role="combobox"][aria-label="Markdown color style"]',
      );

      expect(source).toBe("**Unchanged**");
      expect(root.querySelector("strong")?.textContent).toBe("Unchanged");
      expect(
        root.querySelector(`[style*="--markdown-color-bold:${colors.bold[theme]}"]`),
      ).not.toBeNull();
      expect(styleChoice?.getAttribute("data-value")).toBe(SECTION_ID);
      expect(styleChoice?.textContent).toBe("Lecture");
    },
  );

  it("shows add and detach controls for a grouped Markdown editor", () => {
    const names = controlNames(
      staticDom(markdownBlock({ source: "Grouped", textGroupId: SECTION_ID })),
    );

    expect(names).toEqual(expect.arrayContaining(["Add text box below", "Detach"]));
    expect(names).not.toContain("Create text box group");
  });

  it("measures intrinsic Markdown content instead of the self-sized block", async () => {
    const scrollHeightDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight",
    );
    const observed: Element[] = [];
    const heights: number[] = [];
    const updatedHeights: number[] = [];
    let notifyResize: (() => void) | undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          notifyResize = () => callback([], this as unknown as ResizeObserver);
        }

        observe(target: Element) {
          observed.push(target);
        }

        disconnect() {}
      },
    );
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("markdown-content") ? 80 : 100_000;
      },
    });
    const block = (onHeightChange: (height: number) => void) =>
      markdownBlock({ editing: false, source: "- [ ] a\n  \n- [ ] b", onHeightChange });

    try {
      const { container, render } = await mount(block((height) => heights.push(height)));
      const content = container.querySelector<HTMLElement>(".markdown-content");
      expect(content).not.toBeNull();
      expect(heights).toEqual([80]);
      expect(observed).toEqual([content]);

      await render(block((height) => updatedHeights.push(height)));
      expect(observed).toEqual([content]);
      expect(heights).toEqual([80]);
      expect(updatedHeights).toEqual([]);
      act(() => notifyResize?.());
      expect(updatedHeights).toEqual([80]);
    } finally {
      if (scrollHeightDescriptor === undefined) {
        delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
      } else {
        Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollHeightDescriptor);
      }
    }
  });

  it("keeps Markdown history buttons in sync with the CodeMirror history", async () => {
    stubResizeObserver();
    // Saved prototype methods are restored onto the same prototypes below.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const rangeClientRects = Range.prototype.getClientRects;
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const elementClientRects = Element.prototype.getClientRects;
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
    try {
      await editMarkdownWithHistory();
    } finally {
      // CodeMirror measures once more after unmounting, so restore layout stubs afterwards.
      await unmountAll();
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      Range.prototype.getClientRects = rangeClientRects;
      Element.prototype.getClientRects = elementClientRects;
    }
  });
});

async function editMarkdownWithHistory(): Promise<void> {
  const { container } = await mount(markdownBlock());
  const editor = container.querySelector<HTMLElement>(".cm-content");
  const undoButton = container.querySelector<HTMLButtonElement>(
    '[aria-label="Undo Markdown changes"]',
  );
  const redoButton = container.querySelector<HTMLButtonElement>(
    '[aria-label="Redo Markdown changes"]',
  );
  const historyState = () => [undoButton?.disabled, redoButton?.disabled];
  const view = EditorView.findFromDOM(editor!)!;
  const text = () => view.state.doc.toString();
  const press = (key: string, options: Pick<KeyboardEventInit, "ctrlKey" | "shiftKey">) =>
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...options }),
    );

  expect(view).toBeDefined();
  expect(historyState()).toEqual([true, true]);

  await act(async () => {
    view.dispatch({ changes: { from: view.state.doc.length, insert: " changed" } });
  });
  expect(historyState()).toEqual([false, true]);

  await click(undoButton);
  expect(text()).toBe("Initial");
  expect(historyState()).toEqual([true, false]);

  await click(redoButton);
  expect(text()).toBe("Initial changed");
  expect(historyState()).toEqual([false, true]);

  await act(async () => press("z", { ctrlKey: true }));
  expect(text()).toBe("Initial");
  expect(historyState()).toEqual([true, false]);

  await act(async () => {
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    for (let index = 0; index < 5; index += 1) press("Enter", { shiftKey: true });
  });
  expect(text()).toBe("Initial" + "\\\n".repeat(5));

  const applyMarkdownShortcut = async (
    key: string,
    options: Pick<KeyboardEventInit, "ctrlKey" | "shiftKey">,
  ) => {
    await act(async () => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: "Initial" },
        selection: { anchor: 0, head: "Initial".length },
      });
      press(key, options);
    });
    return text();
  };

  expect(await applyMarkdownShortcut("b", { ctrlKey: true })).toBe("**Initial**");
  expect(await applyMarkdownShortcut("i", { ctrlKey: true })).toBe("*Initial*");
  expect(await applyMarkdownShortcut("x", { ctrlKey: true, shiftKey: true })).toBe("~~Initial~~");
  expect(await applyMarkdownShortcut("`", { ctrlKey: true })).toBe("`Initial`");
  expect(await applyMarkdownShortcut("k", { ctrlKey: true })).toBe("[Initial](url)");
}
