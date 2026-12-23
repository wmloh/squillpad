import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { join } from "node:path";

import { ProfileSettingsStore } from "@squillpad/storage";
import {
  DEFAULT_PROFILE_SETTINGS,
  LASER_POINTER_SETTINGS_METADATA_KEY,
  MARKDOWN_BOX_APPEARANCE_METADATA_KEY,
  MARKDOWN_COLOR_KEYS,
  CARD_TEMPLATES_METADATA_KEY,
  MARKDOWN_TEMPLATES_METADATA_KEY,
  MARKDOWN_COLOR_STYLES_METADATA_KEY,
  SECTION_COLOR_METADATA_KEY,
  SYNCHRONIZED_INK_COLORS_METADATA_KEY,
  AUTOSAVE_INTERVAL_SECONDS_METADATA_KEY,
  EFFICIENCY_MODE_METADATA_KEY,
  LAN_SHARING_DEFAULT_METADATA_KEY,
  type MarkdownColors,
  type NotebookHealthReport,
} from "@squillpad/core-model";

import { createHostServer } from "./app.js";
import { AuthenticationService } from "./authentication.js";
import type { RepositorySynchronizationService } from "./repository-synchronization.js";
import {
  disposableProject,
  hostSynchronization,
  liveClient,
  markdownRecord,
  MARKDOWN_ID,
  onTestCleanup,
  PASSPHRASE,
  postJson,
  registerProfile,
  releaseTestResources,
  startServer,
  temporaryDirectory,
  type DisposableProject,
} from "./test-support/host-fixtures.js";

afterEach(releaseTestResources);

const HEALTH_PAGE_ID = "c23e4567-e89b-42d3-a456-426614174001";
const FAILING_PAGE_ID = "c23e4567-e89b-42d3-a456-426614174002";
const EMPTY_USAGE = { count: 0, bytes: 0 };
const EMPTY_ELEMENTS = {
  strokes: EMPTY_USAGE,
  shapes: EMPTY_USAGE,
  markdown: EMPTY_USAGE,
  boards: EMPTY_USAGE,
  images: EMPTY_USAGE,
  tags: EMPTY_USAGE,
};
const EMPTY_HEALTH_REPORT: NotebookHealthReport = {
  measuredAt: "2026-12-15T00:00:00.000Z",
  totals: {
    sections: 0,
    pages: 0,
    archivedPages: 0,
    bytes: 0,
    elements: EMPTY_ELEMENTS,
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

function markdownColors(light: string, dark: string): MarkdownColors {
  return Object.fromEntries(
    MARKDOWN_COLOR_KEYS.map((key) => [key, { light, dark }]),
  ) as MarkdownColors;
}

/** Hierarchy commands that store one validated preference in canonical metadata. */
const metadataCommands: readonly {
  readonly name: string;
  readonly command: (project: DisposableProject) => Record<string, unknown>;
  readonly expected: (project: DisposableProject) => Record<string, unknown>;
}[] = [
  {
    name: "LAN sharing default",
    command: () => ({ action: "update-lan-sharing-default", enabled: false }),
    expected: () => notebookMetadata({ [LAN_SHARING_DEFAULT_METADATA_KEY]: false }),
  },
  {
    name: "autosave frequency",
    command: () => ({ action: "update-autosave-frequency", intervalSeconds: 300 }),
    expected: () => notebookMetadata({ [AUTOSAVE_INTERVAL_SECONDS_METADATA_KEY]: 300 }),
  },
  {
    name: "Efficiency mode",
    command: () => ({ action: "update-efficiency-mode", enabled: true }),
    expected: () => notebookMetadata({ [EFFICIENCY_MODE_METADATA_KEY]: true }),
  },
  {
    name: "synchronized ink colors",
    command: () => ({ action: "update-ink-colors", pen: "#fb923c", highlighter: "#c4b5fd" }),
    expected: () =>
      notebookMetadata({
        [SYNCHRONIZED_INK_COLORS_METADATA_KEY]: { pen: "#fb923c", highlighter: "#c4b5fd" },
      }),
  },
  {
    name: "section color",
    command: ({ sectionId }) => ({ action: "update-section-color", sectionId, color: "#ef4444" }),
    expected: ({ sectionId }) => ({
      sections: [
        { manifest: { id: sectionId, metadata: { [SECTION_COLOR_METADATA_KEY]: "#ef4444" } } },
      ],
    }),
  },
  {
    name: "section icon and archive",
    command: ({ sectionId }) => ({ action: "set-icon", sectionId, icon: "📚" }),
    expected: ({ sectionId }) => ({
      sections: [{ manifest: { id: sectionId, metadata: { "squillpad:icon": "📚" } } }],
    }),
  },
  {
    name: "page archive",
    command: ({ sectionId, pageId }) => ({
      action: "set-archived",
      sectionId,
      pageId,
      archived: true,
    }),
    expected: ({ pageId }) => ({
      sections: [{ pages: [{ id: pageId, metadata: { "squillpad:archived": true } }] }],
    }),
  },
  {
    name: "Markdown appearance",
    command: () => ({ action: "update-markdown-box-appearance", opacity: 0, fontSize: 22 }),
    expected: () =>
      notebookMetadata({ [MARKDOWN_BOX_APPEARANCE_METADATA_KEY]: { opacity: 0, fontSize: 22 } }),
  },
  {
    name: "Markdown color styles",
    command: () => ({
      action: "update-markdown-color-styles",
      library: {
        styles: [
          { id: MARKDOWN_ID, name: "Lecture", colors: markdownColors("#123456", "#654321") },
        ],
      },
    }),
    expected: () =>
      notebookMetadata({
        [MARKDOWN_COLOR_STYLES_METADATA_KEY]: { styles: [{ id: MARKDOWN_ID, name: "Lecture" }] },
      }),
  },
  {
    name: "card template",
    command: () => ({
      action: "save-card-template",
      template: {
        id: MARKDOWN_ID,
        name: "Bug",
        builtins: { priority: { requirement: "required" } },
        fields: [],
        rules: [],
      },
    }),
    expected: () =>
      notebookMetadata({
        [CARD_TEMPLATES_METADATA_KEY]: { templates: [{ id: MARKDOWN_ID, name: "Bug" }] },
      }),
  },
  {
    name: "Markdown template",
    command: () => ({
      action: "save-markdown-template",
      template: { id: MARKDOWN_ID, name: "Standup", body: "## {{date}}" },
    }),
    expected: () =>
      notebookMetadata({
        [MARKDOWN_TEMPLATES_METADATA_KEY]: { templates: [{ id: MARKDOWN_ID, name: "Standup" }] },
      }),
  },
  {
    name: "laser pointer decay",
    command: () => ({ action: "update-laser-pointer-settings", decaySeconds: 2.7 }),
    expected: () =>
      notebookMetadata({ [LASER_POINTER_SETTINGS_METADATA_KEY]: { decaySeconds: 2.7 } }),
  },
];

function notebookMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  return { notebook: { settings: { metadata } } };
}

describe("host server", () => {
  it("can be constructed without listening", () => {
    const server = createHostServer();
    onTestCleanup(() => server.close());
    expect(server.listening).toBe(false);
  });

  it("exposes storage diagnostics and a runtime-only cleanup operation", async () => {
    let cleaned = false;
    const base = await startServer({
      storageDiagnostics: () =>
        Promise.resolve({
          canonicalBytes: 120,
          canonicalFileCount: 3,
          runtimeCacheBytes: cleaned ? 4 : 40,
          runtimeCacheFileCount: cleaned ? 1 : 2,
          trashBytes: 16,
          trashFileCount: 1,
          measuredAt: "2026-09-06T00:00:00.000Z",
        }),
      cleanupRuntimeCache: () => {
        cleaned = true;
        return Promise.resolve({ removedBytes: 36, removedFileCount: 1 });
      },
    });

    expect(await (await fetch(`${base}/api/storage/diagnostics`)).json()).toMatchObject({
      canonicalBytes: 120,
      runtimeCacheBytes: 40,
      trashBytes: 16,
    });
    expect(
      await (await fetch(`${base}/api/storage/runtime-cache/cleanup`, { method: "POST" })).json(),
    ).toEqual({ removedBytes: 36, removedFileCount: 1 });
    expect(cleaned).toBe(true);
  });

  it("serves the notebook health report and runs its repairs", async () => {
    const retried: string[] = [];
    const base = await startServer({
      notebookHealth: () => Promise.resolve(EMPTY_HEALTH_REPORT),
      notebookHealthSummary: () =>
        Promise.resolve({ measuredAt: EMPTY_HEALTH_REPORT.measuredAt, issueCount: 0 }),
      cleanupOrphanImages: () => Promise.resolve({ removedBytes: 9, removedFileCount: 1 }),
      retryPageSave: async (pageId) => {
        if (pageId === FAILING_PAGE_ID) throw new Error("Canonical save failed");
        retried.push(pageId);
      },
    });

    expect(await (await fetch(`${base}/api/notebook-health`)).json()).toEqual(EMPTY_HEALTH_REPORT);
    expect(await (await fetch(`${base}/api/notebook-health/summary`)).json()).toEqual({
      measuredAt: EMPTY_HEALTH_REPORT.measuredAt,
      issueCount: 0,
    });
    expect(
      await (
        await fetch(`${base}/api/notebook-health/orphan-images/cleanup`, { method: "POST" })
      ).json(),
    ).toEqual({ removedBytes: 9, removedFileCount: 1 });
    const retry = (pageId: unknown) =>
      postJson(`${base}/api/notebook-health/retry-save`, { pageId });
    expect((await retry(HEALTH_PAGE_ID)).status).toBe(200);
    expect((await retry("../page")).status).toBe(400);
    expect((await retry(FAILING_PAGE_ID)).status).toBe(409);
    expect(retried).toEqual([HEALTH_PAGE_ID]);
  });

  it("acknowledges a host stop request before running the shutdown callback", async () => {
    let stopped = false;
    const base = await startServer({
      stopHosting: async () => {
        stopped = true;
      },
    });

    const response = await fetch(`${base}/api/host/stop`, { method: "POST" });
    expect(response.status).toBe(202);
    expect(response.headers.get("connection")).toBe("close");
    expect(await response.json()).toEqual({ stopping: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stopped).toBe(true);
  });

  it("serves the production web build and exposes synchronization status", async () => {
    const webRoot = await temporaryDirectory("squillpad-web-");
    await mkdir(join(webRoot, "assets"));
    await writeFile(join(webRoot, "index.html"), "<!doctype html><title>SquillPad</title>");
    await writeFile(join(webRoot, "assets", "app.js"), "export const ready = true;");
    await writeFile(join(webRoot, "assets", "index-Ab3_x-9Z.js"), "export {};");
    await writeFile(join(webRoot, "manifest.webmanifest"), '{"name":"SquillPad"}');
    const base = await startServer({ webRoot });

    const rootResponse = await fetch(`${base}/`);
    expect(await rootResponse.text()).toContain("SquillPad");
    expect(rootResponse.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(rootResponse.headers.get("x-frame-options")).toBe("DENY");
    expect(await (await fetch(`${base}/projects/example`)).text()).toContain("SquillPad");
    expect(await (await fetch(`${base}/assets/app.js`)).text()).toContain("ready = true");
    const cachePolicy = async (path: string) =>
      (await fetch(`${base}${path}`)).headers.get("cache-control");
    expect(await cachePolicy("/assets/index-Ab3_x-9Z.js")).toContain("immutable");
    expect(await cachePolicy("/assets/app.js")).toBe("no-store");
    expect(await cachePolicy("/")).toBe("no-store");
    expect((await fetch(`${base}/manifest.webmanifest`)).headers.get("content-type")).toContain(
      "application/manifest+json",
    );
    expect(await (await fetch(`${base}/api/sync/status`)).json()).toEqual({
      activeRooms: 0,
      connectedClients: 0,
    });
  });

  it("answers an oversized request body instead of resetting the connection", async () => {
    const project = await disposableProject();
    const base = await startServer({ hierarchy: project.hierarchy });
    const response = await postJson(`${base}/api/hierarchy/commands`, {
      action: "create-section",
      title: "x".repeat(9 * 1024 * 1024),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Request body is too large" });
  });

  it("serves canonical hierarchy queries and commands", async () => {
    const project = await disposableProject();
    const base = await startServer({ hierarchy: project.hierarchy });

    const initial = await fetch(`${base}/api/hierarchy`);
    expect(initial.status).toBe(200);
    expect(((await initial.json()) as { sections: readonly unknown[] }).sections).toHaveLength(1);

    const created = await postJson(`${base}/api/hierarchy/commands`, {
      action: "create-section",
      title: "Research",
    });
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as {
      sections: readonly { manifest: { title: string } }[];
    };
    expect(createdBody.sections.map((section) => section.manifest.title)).toEqual([
      "Section 1",
      "Research",
    ]);

    const renamed = await postJson(`${base}/api/hierarchy/commands`, {
      action: "rename-project",
      title: "Research notebook",
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ notebook: { title: "Research notebook" } });
  });

  it("creates bounded pages with optional vertical flow through the hierarchy API", async () => {
    const project = await disposableProject();
    const base = await startServer({ hierarchy: project.hierarchy });
    const command = {
      action: "create-page",
      sectionId: project.sectionId,
      canvasPreset: "a4-portrait",
    };
    for (const canvasFlow of [undefined, "scroll", "pages"]) {
      const response = await postJson(`${base}/api/hierarchy/commands`, { ...command, canvasFlow });
      expect(response.status).toBe(200);
      const { createdId } = (await response.json()) as { createdId: string };
      const page = await project.hierarchy.loadPage(project.sectionId, createdId);
      expect(page.manifest.canvasSize).toEqual({ width: 794, height: 1123 });
      expect(page.manifest.canvasFlow).toBe(canvasFlow);
      expect(page.pageSlots?.length).toBe(canvasFlow === "pages" ? 1 : undefined);
    }
    for (const invalid of [
      { ...command, canvasFlow: "unknown" },
      { ...command, canvasPreset: undefined, canvasFlow: "scroll" },
    ]) {
      expect((await postJson(`${base}/api/hierarchy/commands`, invalid)).status).toBe(400);
    }
  });

  it("creates, recolors and duplicates a page from an uploaded PDF", async () => {
    const project = await disposableProject();
    const base = await startServer({ hierarchy: project.hierarchy });
    const bytes = new TextEncoder().encode("%PDF-1.4 test");
    const upload = (changes: Record<string, string> = {}, body: Uint8Array = bytes) =>
      fetch(
        `${base}/api/hierarchy/pdf-pages?${String(
          new URLSearchParams({
            sectionId: project.sectionId,
            title: "Paper",
            pages: "2-3, 7",
            colorMode: "inverted",
            contentWidth: "600",
            contentHeight: "800",
            marginPercent: "10",
            ...changes,
          }),
        )}`,
        { method: "POST", body: Buffer.from(body) },
      );
    const before = await project.hierarchy.load();
    for (const response of [
      await upload({ pages: "3-1" }),
      await upload({ marginPercent: "-5" }),
      await upload({ colorMode: "sepia" }),
      await upload({}, new TextEncoder().encode("not a document")),
      await upload({}, new Uint8Array()),
    ]) {
      expect(response.status).toBe(400);
    }
    expect(await project.hierarchy.load()).toEqual(before);

    const response = await upload();
    expect(response.status).toBe(200);
    const { createdId } = (await response.json()) as { createdId: string };
    const page = await project.hierarchy.loadPage(project.sectionId, createdId);
    const pdf = page.manifest.pdf!;
    expect(page.manifest).toMatchObject({
      title: "Paper",
      canvasSize: { width: 720, height: 800 },
      canvasFlow: "pages",
      pdf: { colorMode: "inverted", marginLeft: 60, contentWidth: 600 },
    });
    expect(page.pageSlots?.map((slot) => pdf.sheets[slot])).toEqual([2, 3, 7]);

    const recolored = await postJson(`${base}/api/hierarchy/commands`, {
      action: "set-pdf-color-mode",
      sectionId: project.sectionId,
      pageId: createdId,
      colorMode: "original",
    });
    expect(recolored.status).toBe(200);
    const newSlotId = randomUUID();
    const duplicateSheet = (slotId: string, target: string = newSlotId) =>
      postJson(`${base}/api/hierarchy/commands`, {
        action: "duplicate-pdf-sheet",
        sectionId: project.sectionId,
        pageId: createdId,
        slotId,
        newSlotId: target,
      });
    const [first, second] = page.pageSlots!;
    // A retried request succeeds; reusing the slot for another PDF page does not.
    expect((await duplicateSheet(first!)).status).toBe(200);
    expect((await duplicateSheet(first!)).status).toBe(200);
    expect((await duplicateSheet(second!)).ok).toBe(false);
    expect((await duplicateSheet(randomUUID())).ok).toBe(false);
    expect((await duplicateSheet(first!, "not-a-slot")).ok).toBe(false);
    const sheets = { ...pdf.sheets, [newSlotId]: 2 };
    const copy = await project.hierarchy.duplicatePage(
      project.sectionId,
      createdId,
      project.sectionId,
    );
    const copied = await project.hierarchy.loadPage(project.sectionId, copy.createdId);
    expect(copied.manifest.pdf).toEqual({ ...pdf, colorMode: "original", sheets });
    for (const pageId of [createdId, copy.createdId]) {
      const file = await fetch(`${base}/api/pages/${project.sectionId}/${pageId}/${pdf.asset}`);
      expect(file.headers.get("content-type")).toBe("application/pdf");
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
    }
  });

  it.each(metadataCommands)("persists the $name through the hierarchy command API", async (row) => {
    const project = await disposableProject();
    const base = await startServer({ hierarchy: project.hierarchy });

    const response = await postJson(`${base}/api/hierarchy/commands`, row.command(project));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject(row.expected(project));
    expect(await project.hierarchy.load()).toMatchObject(row.expected(project));
  });

  it("rejects invalid icons and archive flags without changing metadata", async () => {
    const project = await disposableProject();
    const base = await startServer({ hierarchy: project.hierarchy });
    const before = await project.hierarchy.load();

    for (const command of [
      { action: "set-icon", sectionId: project.sectionId, icon: "<svg/>" },
      { action: "set-archived", sectionId: project.sectionId, archived: "yes" },
    ]) {
      const response = await postJson(`${base}/api/hierarchy/commands`, command);
      expect(response.status).toBe(400);
    }
    expect(await project.hierarchy.load()).toEqual(before);
  });

  it("returns a transient conflict when repository work owns mutable project data", async () => {
    const project = await disposableProject();
    const repositorySynchronization = { mutationActive: true } as RepositorySynchronizationService;
    const base = await startServer({ hierarchy: project.hierarchy, repositorySynchronization });
    const conflict = { error: "Repository snapshot operation in progress; retry shortly" };

    const response = await fetch(`${base}/api/hierarchy`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(conflict);
    const profilePreferences = await fetch(`${base}/api/profile/settings`, { method: "PUT" });
    expect(profilePreferences.status).toBe(409);
    expect(await profilePreferences.json()).toEqual(conflict);
  });

  it("authorizes a manual save only for the local host connection", async () => {
    const project = await disposableProject();
    const token = "t".repeat(43);
    const authentication = await AuthenticationService.open(project.root, token);
    const sessionToken = await authentication.register("reader", PASSPHRASE);
    const synchronization = await hostSynchronization(project);
    const base = await startServer({
      hierarchy: project.hierarchy,
      synchronization,
      authentication,
      token,
    });
    const connect = (accessToken: string) =>
      liveClient({
        accessToken,
        projectId: project.projectId,
        pageId: project.pageId,
        url: `${base.replace("http:", "ws:")}/sync`,
        synchronizationGeneration: synchronization.status().synchronizationGeneration,
      });
    const host = connect(token);
    const peer = connect(sessionToken);

    await expect.poll(() => [host.status, peer.status]).toEqual(["synchronized", "synchronized"]);
    await expect(peer.save()).rejects.toThrow("local host access token");
    await expect(host.save()).resolves.toMatchObject({ dirty: false, status: "saved" });
  });

  it("registers with the host token and later authenticates with username and password", async () => {
    const project = await disposableProject();
    const token = "t".repeat(43);
    const authentication = await AuthenticationService.open(
      project.root,
      token,
      await ProfileSettingsStore.open(project.root),
    );
    const base = await startServer({
      authentication,
      authenticate: (credential) => authentication.acceptsCredential(credential),
      hierarchy: project.hierarchy,
      sharing: () => ({ enabled: true, connections: [{ url: "secret" }] }),
      notebookHealth: () => Promise.resolve(EMPTY_HEALTH_REPORT),
      notebookHealthSummary: () =>
        Promise.resolve({ measuredAt: EMPTY_HEALTH_REPORT.measuredAt, issueCount: 0 }),
      cleanupOrphanImages: () => Promise.resolve({ removedBytes: 0, removedFileCount: 0 }),
      retryPageSave: () => Promise.resolve(),
      token,
    });

    const remoteSharing = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        `${base}/api/sharing`,
        { localAddress: "127.0.0.2", headers: { authorization: `Bearer ${token}` } },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      request.on("error", reject);
      request.end();
    });
    expect(remoteSharing).toBe(401);

    const cookie = await registerProfile(base, token, "reader");
    expect(cookie).toMatch(/^squillpad_session=/);
    const profile = { cookie };
    const slots = (widths: readonly number[], opacities: readonly number[]) =>
      widths.map((width, index) => ({
        color: `#${String(index + 1).repeat(6)}`,
        width,
        opacity: opacities[index]!,
      }));
    const drawingPalettes = {
      pen: {
        selectedIndex: 1,
        slots: slots([2, 3, 4, 5, 6, 7], [1, 0.9, 0.8, 0.7, 0.6, 0.5]),
      },
      highlighter: {
        selectedIndex: 0,
        slots: slots([10, 10, 10, 10, 10, 10], Array<number>(6).fill(0.35)),
      },
      shape: {
        selectedIndex: 0,
        slots: slots([3, 3, 3, 3, 3, 3], Array<number>(6).fill(1)),
      },
    };
    const settings = {
      ...DEFAULT_PROFILE_SETTINGS,
      toolbarHeight: 68,
      palmRejection: true,
      drawingPalettes,
    };
    const response = await fetch(`${base}/api/profile/settings`, {
      method: "PUT",
      headers: { ...profile, "content-type": "application/json" },
      body: JSON.stringify({ settings }),
    });
    expect(response.status).toBe(200);
    expect(
      await (await fetch(`${base}/api/auth/status`, { headers: profile })).json(),
    ).toMatchObject({
      username: "reader",
      profileSettings: settings,
    });
    expect((await fetch(`${base}/api/hierarchy`, { headers: profile })).status).toBe(200);
    expect(await (await fetch(`${base}/api/notebook-health`, { headers: profile })).json()).toEqual(
      EMPTY_HEALTH_REPORT,
    );
    expect((await fetch(`${base}/api/notebook-health/summary`, { headers: profile })).status).toBe(
      200,
    );

    // A profile cookie reads the notebook but never reaches host-only controls.
    const hostOnly = [
      fetch(`${base}/api/sharing`, { headers: profile }),
      postJson(`${base}/api/sharing`, { enabled: false }, profile),
      postJson(`${base}/api/sharing`, { clientLimit: 12 }, profile),
      postJson(
        `${base}/api/hierarchy/commands`,
        { action: "update-autosave-frequency", intervalSeconds: 0 },
        profile,
      ),
      postJson(
        `${base}/api/hierarchy/commands`,
        { action: "update-efficiency-mode", enabled: true },
        profile,
      ),
      fetch(`${base}/api/repository-sync/status`, { headers: profile }),
      fetch(`${base}/api/storage/diagnostics`, { headers: profile }),
      fetch(`${base}/api/storage/runtime-cache/cleanup`, { method: "POST", headers: profile }),
      fetch(`${base}/api/notebook-health/orphan-images/cleanup`, {
        method: "POST",
        headers: profile,
      }),
      postJson(`${base}/api/notebook-health/retry-save`, { pageId: HEALTH_PAGE_ID }, profile),
    ];
    expect((await Promise.all(hostOnly)).map((response) => response.status)).toEqual(
      Array<number>(hostOnly.length).fill(403),
    );

    const loggedIn = await postJson(`${base}/api/auth/login`, {
      username: "reader",
      password: PASSPHRASE,
    });
    expect(loggedIn.status).toBe(200);
    expect(loggedIn.headers.get("set-cookie")).toContain("HttpOnly");
    expect(
      await postJson(
        `${base}/api/auth/register`,
        { username: "other", password: "another secure passphrase" },
        profile,
      ),
    ).toMatchObject({ status: 403 });
  });

  it("serves settings-only profile records and portable imports", async () => {
    const project = await disposableProject();
    const token = "p".repeat(43);
    const profileStore = await ProfileSettingsStore.open(project.root);
    const authentication = await AuthenticationService.open(project.root, token, profileStore);
    const base = await startServer({
      authentication,
      authenticate: (credential) => authentication.acceptsCredential(credential),
      token,
    });
    const profile = { cookie: await registerProfile(base, token, "profile-reader") };

    const settings = {
      ...DEFAULT_PROFILE_SETTINGS,
      application: { theme: "dark" as const, pageBackground: "ruled" as const },
      keyboardPanSpeedMultiplier: 2.5,
      keyboardShortcuts: { "tool.pen": ["Alt+P"], "navigation.home": ["Alt+Shift+H"] },
    };
    const saved = await fetch(`${base}/api/profile/settings`, {
      method: "PUT",
      headers: { ...profile, "content-type": "application/json" },
      body: JSON.stringify({ settings }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ settings });

    const mismatchedSave = await fetch(`${base}/api/profile/settings`, {
      method: "PUT",
      headers: { ...profile, "content-type": "application/json" },
      body: JSON.stringify({
        settings: DEFAULT_PROFILE_SETTINGS,
        expectedUsername: "previous-profile",
      }),
    });
    expect(mismatchedSave.status).toBe(409);
    expect(await mismatchedSave.json()).toEqual({
      error: "The signed-in profile changed. Reopen the notebook.",
    });

    const exportedResponse = await fetch(`${base}/api/profile/settings/export`, {
      headers: profile,
    });
    const exported = (await exportedResponse.json()) as Record<string, unknown>;
    expect(exported).toMatchObject({
      format: "squillpad-profile-settings",
      schemaVersion: 1,
      settings: { keyboardShortcuts: settings.keyboardShortcuts },
    });
    expect(exported).not.toHaveProperty("username");
    expect(exported).not.toHaveProperty("password");

    const imported = {
      ...exported,
      settings: {
        ...settings,
        application: { theme: "light" as const, pageBackground: "blank" as const },
      },
    };
    const mismatchedImport = await postJson(
      `${base}/api/profile/settings/import`,
      { export: imported, expectedUsername: "previous-profile" },
      profile,
    );
    expect(mismatchedImport.status).toBe(409);
    expect(profileStore.get("profile-reader")).toEqual(settings);

    const importedResponse = await postJson(
      `${base}/api/profile/settings/import`,
      { export: imported, expectedUsername: "profile-reader" },
      profile,
    );
    expect(importedResponse.status).toBe(200);
    expect(await importedResponse.json()).toEqual({ settings: imported.settings });

    const allProfiles = await fetch(`${base}/api/profile/settings/all`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(allProfiles.status).toBe(200);
    expect(await allProfiles.json()).toMatchObject({
      profiles: [{ username: "profile-reader", settings: imported.settings }],
    });
    expect((await fetch(`${base}/api/profile/settings/all`, { headers: profile })).status).toBe(
      403,
    );
  });

  it("persists independent diagram library states across profile sessions and settings updates", async () => {
    const project = await disposableProject();
    const token = "p".repeat(43);
    const profileStore = await ProfileSettingsStore.open(project.root);
    const authentication = await AuthenticationService.open(project.root, token, profileStore, {
      projectId: project.projectId,
    });
    const base = await startServer({
      authentication,
      authenticate: (credential) => authentication.acceptsCredential(credential),
      token,
    });
    const profile = { cookie: await registerProfile(base, token, "diagram-reader") };
    const other = { cookie: await registerProfile(base, token, "other-reader") };
    const diagramId = "7d9b3c2e-4f1a-4b6c-8d2e-1a2b3c4d5e6f";
    const anotherId = "0f1e2d3c-4b5a-4968-8776-655443322110";
    const endpoint = `${base}/api/profile/diagram-library`;
    const state = { open: false, expandedCategories: ["general", "data"] };
    const defaults = { open: true, expandedCategories: [] };
    const update = {
      expectedUsername: "diagram-reader",
      expectedProjectId: project.projectId,
      diagramId,
      state,
    };

    expect(await (await postJson(endpoint, update, profile)).json()).toEqual({ state });
    expect(
      await (await postJson(endpoint, { ...update, state: undefined }, profile)).json(),
    ).toEqual({ state });
    expect(
      await (
        await postJson(endpoint, { ...update, diagramId: anotherId, state: undefined }, profile)
      ).json(),
    ).toEqual({ state: defaults });
    expect(
      await (
        await postJson(endpoint, { diagramId, expectedUsername: "other-reader" }, other)
      ).json(),
    ).toEqual({ state: defaults });
    expect((await postJson(endpoint, update, other)).status).toBe(409);
    expect(
      (await postJson(endpoint, { ...update, expectedProjectId: anotherId }, profile)).status,
    ).toBe(409);
    expect(
      (
        await postJson(
          endpoint,
          { ...update, state: { open: true, expandedCategories: ["invalid"] } },
          profile,
        )
      ).status,
    ).toBe(400);

    const saved = await fetch(`${base}/api/profile/settings`, {
      method: "PUT",
      headers: { ...profile, "content-type": "application/json" },
      body: JSON.stringify({ settings: { ...DEFAULT_PROFILE_SETTINGS, toolbarHeight: 72 } }),
    });
    expect(saved.status).toBe(200);
    expect(
      (await ProfileSettingsStore.open(project.root)).get("diagram-reader")?.diagramLibraryStates,
    ).toEqual({
      [diagramId]: state,
    });
    const exported = (await (
      await fetch(`${base}/api/profile/settings/export`, { headers: profile })
    ).json()) as { settings: unknown };
    expect(exported.settings).not.toHaveProperty("diagramLibraryStates");
    expect(
      (await postJson(`${base}/api/profile/settings/import`, { export: exported }, profile)).status,
    ).toBe(200);
    expect(profileStore.get("diagram-reader")?.diagramLibraryStates).toEqual({
      [diagramId]: state,
    });
  });

  it("exports and imports project settings only for the host without hierarchy data", async () => {
    const project = await disposableProject();
    await project.hierarchy.updateMarkdownColorStyles({
      styles: [{ id: MARKDOWN_ID, name: "Lecture", colors: markdownColors("#123456", "#654321") }],
    });
    const token = "q".repeat(43);
    const authentication = await AuthenticationService.open(project.root, token);
    const mutations: string[] = [];
    const base = await startServer({
      authentication,
      hierarchy: project.hierarchy,
      onHierarchyMutation: (action) => {
        mutations.push(action);
      },
    });
    const cookie = await registerProfile(base, token, "project-reader");
    const host = { authorization: `Bearer ${token}` };

    expect(
      (await fetch(`${base}/api/project/settings/export`, { headers: { cookie } })).status,
    ).toBe(403);

    const exportedResponse = await fetch(`${base}/api/project/settings/export`, { headers: host });
    expect(exportedResponse.status).toBe(200);
    const exported = (await exportedResponse.json()) as Record<string, unknown>;
    expect(exported).toMatchObject({
      format: "squillpad-project-settings",
      schemaVersion: 1,
      settings: { markdownColorStyles: { styles: [{ id: MARKDOWN_ID, name: "Lecture" }] } },
    });
    expect(exported).not.toHaveProperty("projectId");
    expect(exported).not.toHaveProperty("title");
    expect(JSON.stringify(exported)).not.toContain("sectionIds");

    const importedColors = markdownColors("#abcdef", "#fedcba");
    const importedId = "423e4567-e89b-42d3-a456-426614174003";
    const imported = structuredClone(exported) as { settings: Record<string, unknown> };
    imported.settings.defaultZoom = 1.5;
    imported.settings.markdownColorStyles = {
      defaultStyleId: importedId,
      styles: [{ id: importedId, name: "Lecture", colors: importedColors }],
    };
    const importedResponse = await postJson(
      `${base}/api/project/settings/import`,
      { export: imported },
      host,
    );
    expect(importedResponse.status).toBe(200);
    // A same-named imported style keeps the existing ID while taking the imported colors.
    expect(await importedResponse.json()).toMatchObject({
      notebook: {
        settings: {
          defaultZoom: 1.5,
          metadata: {
            [MARKDOWN_COLOR_STYLES_METADATA_KEY]: {
              defaultStyleId: MARKDOWN_ID,
              styles: [{ id: MARKDOWN_ID, name: "Lecture", colors: importedColors }],
            },
          },
        },
      },
    });
    expect(mutations).toContain("import-project-settings");
  });

  it("returns authenticated project presence with observed addresses and explicit removal", async () => {
    const project = await disposableProject();
    const synchronization = await hostSynchronization(project);
    const token = "t".repeat(43);
    const authentication = await AuthenticationService.open(project.root, token);
    const base = await startServer({
      authentication,
      authenticate: (credential) => authentication.acceptsCredential(credential),
      hierarchy: project.hierarchy,
      synchronization,
      token,
    });
    const cookie = await registerProfile(base, token, "reader");
    const participant = (id: string) => ({ id, username: "reader", ipAddress: "127.0.0.1" });
    const firstHeaders = { cookie, "x-squillpad-presence-id": "reader-client-one" };

    const first = await fetch(`${base}/api/presence`, { headers: firstHeaders });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ participants: [participant("reader-client-one")] });

    const second = await fetch(`${base}/api/presence`, {
      headers: { ...firstHeaders, "x-squillpad-presence-id": "reader-client-two" },
    });
    expect(await second.json()).toEqual({
      participants: [participant("reader-client-one"), participant("reader-client-two")],
    });

    const left = await fetch(`${base}/api/presence`, { method: "POST", headers: firstHeaders });
    expect(await left.json()).toEqual({ participants: [participant("reader-client-two")] });
  });

  it("lets profiles delete and restore but keeps permanent deletion on the host", async () => {
    const project = await disposableProject();
    const token = "r".repeat(43);
    const authentication = await AuthenticationService.open(project.root, token);
    const base = await startServer({
      authentication,
      authenticate: (credential) => authentication.acceptsCredential(credential),
      hierarchy: project.hierarchy,
      token,
    });
    const host = { authorization: `Bearer ${token}` };
    const profile = { cookie: await registerProfile(base, token, "editor") };
    const command = (body: Record<string, unknown>, headers: Record<string, string>) =>
      postJson(`${base}/api/hierarchy/commands`, body, headers);
    const trash = async (headers: Record<string, string>) =>
      (await fetch(`${base}/api/hierarchy/trash`, { headers })).json();

    const { pageId, sectionId } = project;
    const deletion = { action: "delete-page", sectionId, pageId, confirmed: true };
    expect((await command(deletion, profile)).status).toBe(200);
    expect(await trash(profile)).toMatchObject({
      canPurge: false,
      items: [{ id: pageId, deletedBy: "editor" }],
    });
    for (const action of [
      { action: "purge-trash-item", itemId: pageId },
      { action: "empty-trash" },
    ]) {
      expect((await command(action, profile)).status).toBe(403);
    }
    expect((await command({ action: "restore-trash-item", itemId: pageId }, profile)).status).toBe(
      200,
    );
    expect((await project.hierarchy.load()).sections[0]?.manifest.pageIds).toEqual([pageId]);

    expect((await command(deletion, host)).status).toBe(200);
    expect(await trash(host)).toMatchObject({ canPurge: true, items: [{ id: pageId }] });
    expect((await command({ action: "purge-trash-item", itemId: pageId }, host)).status).toBe(200);
    expect(await trash(host)).toMatchObject({ items: [] });
  });

  it("rejects hierarchy deletion commands without explicit confirmation", async () => {
    const project = await disposableProject();
    const base = await startServer({ hierarchy: project.hierarchy });

    const response = await postJson(`${base}/api/hierarchy/commands`, {
      action: "delete-section",
      sectionId: project.sectionId,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Deleting a section requires explicit confirmation",
    });
    expect((await project.hierarchy.load()).sections).toHaveLength(1);
  });

  it("loads and persists native Markdown page content without HTML conversion", async () => {
    const project = await disposableProject();
    const base = await startServer({ hierarchy: project.hierarchy });
    const url = `${base}/api/pages/${project.sectionId}/${project.pageId}`;
    const source = "# Native source\n\n| A | B |\n| - | - |\n| *one* | <future-syntax> |\n";

    const saved = await fetch(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        canvas: [markdownRecord({ position: [-25, 40], width: 420 })],
        markdown: { [MARKDOWN_ID]: source },
      }),
    });
    expect(saved.status).toBe(200);

    const loaded = await fetch(url);
    expect(loaded.status).toBe(200);
    expect(await loaded.json()).toMatchObject({
      canvas: [{ id: MARKDOWN_ID, position: [-25, 40] }],
      markdown: { [MARKDOWN_ID]: source },
    });
  });

  it("stores and serves page-local image assets through the guarded API", async () => {
    const project = await disposableProject();
    const base = `${await startServer({ hierarchy: project.hierarchy })}/api/pages/${project.sectionId}/${project.pageId}`;
    const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);

    const stored = await fetch(`${base}/assets`, { method: "PUT", body: bytes });
    expect(stored.status).toBe(201);
    const { asset } = (await stored.json()) as { asset: string };
    expect(asset).toMatch(/^assets\/[0-9a-f]{64}\.png$/);

    const loaded = await fetch(`${base}/${asset}`);
    expect(loaded.status).toBe(200);
    expect(loaded.headers.get("cache-control")).toContain("immutable");
    expect(loaded.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await loaded.arrayBuffer())).toEqual(bytes);

    const head = await fetch(`${base}/${asset}`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(bytes.byteLength));
  });
});
