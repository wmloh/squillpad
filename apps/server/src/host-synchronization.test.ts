import {
  access,
  mkdir,
  readFile,
  readdir,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { isDeepStrictEqual } from "node:util";
import * as Y from "yjs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { randomUUID } from "node:crypto";

import {
  addBoardCard,
  createBoardRecord,
  orderedBoardColumns,
  serializeCanonicalJson,
  serializeCanvasJsonLines,
  setBoardCardDetail,
  setBoardDoneColumn,
  diagramCatalogEntry,
  DEFAULT_LAYER,
  instantiateDiagramPreset,
  nativeDiagramAdapter,
  materializeNativeDiagram,
  detachNativeDiagramMember,
  projectDiagram,
  reconstructNativeDiagram,
  type ShapeCanvasRecord,
  type BoardCanvasRecord,
} from "@squillpad/core-model";
import {
  HOST_STOPPED_CLOSE_CODE,
  HOST_STOPPED_CLOSE_REASON,
  CLIENT_LIMIT_CLOSE_CODE,
  PAGE_SYNC_SUBPROTOCOL,
  PAGE_UNAVAILABLE_CLOSE_CODE,
  REPOSITORY_OPERATION_CLOSE_CODE,
  REPOSITORY_OPERATION_CLOSE_REASON,
  type PageSyncClient,
  type ProjectEventDomain,
  materializePageDocument,
  replacePageContent,
  updateMarkdownSource,
} from "@squillpad/synchronization";
import {
  openProject,
  ProjectHierarchyService,
  type NotebookHealthChange,
  type StoredPageContent,
  type ProjectSession,
} from "@squillpad/storage";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { createHostServer } from "./app.js";
import {
  HostSynchronizationService,
  type HostSynchronizationOptions,
} from "./host-synchronization.js";
import { NotebookHealthMonitor } from "./notebook-health.js";
import { CanonicalFileWatcher } from "./live/canonical-file-watcher.js";
import {
  disposableProject,
  eventually,
  INK_ID,
  inkRecord,
  liveClient,
  MARKDOWN_ID,
  markdownRecord,
  onTestCleanup,
  rejectedSocket,
  releaseTestResources,
  synced,
} from "./test-support/host-fixtures.js";

const synchronizationGenerations = new Map<string, string>();
const FALLBACK_INK_ID = "823e4567-e89b-42d3-a456-426614174008";

afterEach(async () => {
  vi.useRealTimers();
  synchronizationGenerations.clear();
  vi.restoreAllMocks();
  await releaseTestResources();
});

describe("host synchronization", () => {
  it("admits mixed canvas commands atomically and protects the original diagram during a lease", async () => {
    const fixture = await startHost();
    const first = client(fixture.url, fixture.projectId, fixture.pageId);
    const second = client(fixture.url, fixture.projectId, fixture.pageId);
    await Promise.all([synced(first), synced(second)]);
    const document = {
      version: 1 as const,
      items: instantiateDiagramPreset(diagramCatalogEntry("rectangle")!).items,
    };
    const groupId = randomUUID();
    const records = materializeNativeDiagram(document, [100, 100], {
      groupId,
      revision: randomUUID(),
      z: 0,
      createId: randomUUID,
    });
    const before = materializePageDocument(first.document);
    const note = markdownRecord();
    const after = {
      ...before,
      canvas: [...records, note],
      markdown: { [note.id]: "from clipboard" },
    };
    const inserted = await first.requestDiagram({
      action: "mutate",
      changes: [{ groupId, revision: null, records }],
      page: { before, after },
    });
    expect(inserted.kind).toBe("mutated");
    await eventually(
      () => materializePageDocument(second.document).canvas.length === records.length + 1,
    );
    const committed = materializePageDocument(second.document);
    const original = reconstructNativeDiagram(
      committed.canvas.filter((record) => record.groupId === groupId),
    );
    const lease = await first.requestDiagram({
      action: "acquire",
      groupId,
      revision: original.revision,
    });
    expect(lease.kind).toBe("lease");
    const detached = original.members.map(detachNativeDiagramMember);
    const next = { ...committed, canvas: [...detached, note] };
    const change = { groupId, revision: original.revision, records: detached };
    const request = {
      action: "mutate" as const,
      changes: [change],
      page: { before: committed, after: next },
    };
    await expect(second.requestDiagram(request)).rejects.toThrow(/reserved/);
    expect(materializePageDocument(second.document).markdown[note.id]).toBe("from clipboard");
    if (lease.kind !== "lease") throw new Error("Missing lease");
    await first.requestDiagram({ action: "release", groupId, token: lease.lease.token });
    await second.requestDiagram(request);
    await eventually(() =>
      materializePageDocument(first.document).canvas.every(
        (record) => record.groupId === undefined,
      ),
    );
    const detachedPage = materializePageDocument(first.document);
    await first.requestDiagram({
      action: "mutate",
      changes: [{ groupId, revision: null, records: original.members }],
      page: {
        before: detachedPage,
        after: { ...detachedPage, canvas: [...original.members, note] },
      },
    });
    await eventually(() =>
      materializePageDocument(second.document).canvas.some((record) => record.groupId === groupId),
    );
    expect(
      reconstructNativeDiagram(
        materializePageDocument(second.document).canvas.filter(
          (record) => record.groupId === groupId,
        ),
      ).document,
    ).toEqual(document);
    const restored = materializePageDocument(second.document);
    const current = reconstructNativeDiagram(
      restored.canvas.filter((record) => record.groupId === groupId),
    );
    const layerId = randomUUID();
    const moved = current.members.map((record) => ({
      ...record,
      layerId,
      position: [record.position[0] + 45, record.position[1]] as const,
    }));
    const layers = [DEFAULT_LAYER, { ...DEFAULT_LAYER, id: layerId, name: "Diagrams", order: 1 }];
    await second.requestDiagram({
      action: "mutate",
      changes: [{ groupId, revision: current.revision, records: moved }],
      page: { before: restored, after: { ...restored, layers, canvas: [...moved, note] } },
    });
    await eventually(() =>
      materializePageDocument(first.document).canvas.some((record) => record.layerId === layerId),
    );
    const relocated = materializePageDocument(first.document);
    const newGroup = reconstructNativeDiagram(
      relocated.canvas.filter((record) => record.groupId === groupId),
    );
    expect(newGroup.origin).toEqual([145, 100]);
    const secondLease = await second.requestDiagram({
      action: "acquire",
      groupId,
      revision: newGroup.revision,
    });
    const lockCommand = {
      action: "mutate" as const,
      changes: [{ groupId, revision: newGroup.revision, records: newGroup.members }],
      page: {
        before: relocated,
        after: { ...relocated, layers: [DEFAULT_LAYER, { ...layers[1]!, locked: true }] },
      },
    };
    await expect(first.requestDiagram(lockCommand)).rejects.toThrow(/reserved/);
    if (secondLease.kind !== "lease") throw new Error("Missing lease");
    await second.requestDiagram({ action: "release", groupId, token: secondLease.lease.token });
    await first.requestDiagram(lockCommand);
    await eventually(
      () =>
        materializePageDocument(second.document).layers?.find((layer) => layer.id === layerId)
          ?.locked === true,
    );
  });

  it("fences diagram reservations and repairs raw mixed updates without losing unrelated edits", async () => {
    const realNow = Date.now;
    let clockOffset = 0;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + clockOffset);
    const fixture = await startHost();
    const first = client(fixture.url, fixture.projectId, fixture.pageId);
    const second = client(fixture.url, fixture.projectId, fixture.pageId);
    await Promise.all([synced(first), synced(second)]);
    const groupId = randomUUID();
    const provisionalRevision = randomUUID();
    const graph = {
      version: 1 as const,
      items: instantiateDiagramPreset(diagramCatalogEntry("rectangle")!).items,
    };
    const records: ShapeCanvasRecord[] = projectDiagram(
      graph,
      [100, 100],
      nativeDiagramAdapter(graph),
    ).map((member, z) => ({
      kind: "shape",
      ...member.native,
      id: randomUUID(),
      groupId,
      z,
      diagram: {
        partKey: member.partKey,
        ...(member.source ? { source: member.source, revision: provisionalRevision } : {}),
      },
    }));
    const insertRequest = {
      action: "mutate" as const,
      changes: [{ groupId, revision: null, records }],
    };
    const note = { ...markdownRecord(), z: 100 };
    replacePageContent(first.document, {
      canvas: [...records, note],
      markdown: { [note.id]: "initial unrelated" },
    });
    for (const page of [first, second])
      await eventually(() => {
        const content = materializePageDocument(page.document);
        return (
          content.canvas.length === 1 &&
          content.canvas[0]?.id === note.id &&
          content.markdown[note.id] === "initial unrelated"
        );
      });
    const requestId = randomUUID();
    const inserted = await first.requestDiagram(insertRequest, requestId);
    expect(inserted.kind).toBe("mutated");
    expect(await first.requestDiagram(insertRequest, requestId)).toMatchObject({
      kind: "mutated",
      revisions: inserted.kind === "mutated" ? inserted.revisions : undefined,
    });
    await eventually(
      () => materializePageDocument(second.document).canvas.length === records.length + 1,
    );
    const original = reconstructNativeDiagram(
      materializePageDocument(second.document).canvas.filter(
        (record) => record.groupId === groupId,
      ),
    );
    const acquire = { action: "acquire" as const, groupId, revision: original.revision };
    const attempts = await Promise.allSettled([
      first.requestDiagram(acquire),
      second.requestDiagram(acquire),
    ]);
    expect(attempts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const winner = attempts[0]?.status === "fulfilled" ? first : second;
    const loser = winner === first ? second : first;
    const won = attempts.find((result) => result.status === "fulfilled");
    if (won?.status !== "fulfilled" || won.value.kind !== "lease")
      throw new Error("Missing winning lease");
    const token = won.value.lease.token;
    const moved = original.members.map((record) => ({
      ...record,
      position: [record.position[0] + 50, record.position[1]] as const,
    }));
    await expect(
      loser.requestDiagram({
        action: "mutate",
        changes: [{ groupId, revision: original.revision, records: moved, token }],
      }),
    ).rejects.toThrow(/reserved/);
    replacePageContent(loser.document, {
      canvas: [...moved, note],
      markdown: { [note.id]: "unrelated" },
      layers: [{ ...DEFAULT_LAYER, locked: true }],
    });
    for (const page of [first, second])
      await eventually(() => {
        const content = materializePageDocument(page.document);
        return (
          content.markdown[note.id] === "unrelated" &&
          content.layers?.[0]?.locked !== true &&
          reconstructNativeDiagram(content.canvas.filter((record) => record.groupId === groupId))
            .origin[0] === 100
        );
      });
    const renewed = await winner.requestDiagram({ action: "renew", groupId, token });
    expect(renewed.kind).toBe("lease");
    const badProjection = moved.map((record, index) =>
      index === 0 ? { ...record, style: { ...record.style, strokeColor: "#000000" } } : record,
    );
    await expect(
      winner.requestDiagram({
        action: "mutate",
        changes: [{ groupId, revision: original.revision, records: badProjection, token }],
      }),
    ).rejects.toThrow(/differs from source/);
    const result = await winner.requestDiagram({
      action: "mutate",
      changes: [{ groupId, revision: original.revision, records: moved, token }],
    });
    expect(result.kind).toBe("mutated");
    await expect(loser.requestDiagram(acquire)).rejects.toThrow(/changed/);
    await eventually(
      () =>
        reconstructNativeDiagram(
          materializePageDocument(loser.document).canvas.filter(
            (record) => record.groupId === groupId,
          ),
        ).origin[0] === 150,
    );
    // Replaying an old native group from an ordinary browser replica cannot revert the revision.
    replacePageContent(loser.document, {
      canvas: [...original.members, note],
      markdown: { [note.id]: "unrelated update after Apply" },
    });
    await eventually(() => {
      const content = materializePageDocument(loser.document);
      return (
        content.markdown[note.id] === "unrelated update after Apply" &&
        reconstructNativeDiagram(content.canvas.filter((record) => record.groupId === groupId))
          .origin[0] === 150
      );
    });
    await fixture.synchronization.flush();
    const saved = await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId);
    expect(saved.markdown[note.id]).toBe("unrelated update after Apply");
    expect(
      reconstructNativeDiagram(saved.canvas.filter((record) => record.groupId === groupId)).origin,
    ).toEqual([150, 100]);
    const snapshot = await winner.readPersistence();
    expect(snapshot.persistedRevision).toBe(snapshot.revision);
    const current = reconstructNativeDiagram(
      saved.canvas.filter((record) => record.groupId === groupId),
    );
    const held = await winner.requestDiagram({
      action: "acquire",
      groupId,
      revision: current.revision,
    });
    if (held.kind !== "lease") throw new Error("Missing reservation");
    winner.provider.disconnect();
    await expect(
      winner.requestDiagram({ action: "renew", groupId, token: held.lease.token }),
    ).rejects.toThrow(/offline/);
    await expect(
      loser.requestDiagram({ action: "acquire", groupId, revision: current.revision }),
    ).rejects.toThrow(/reserved/);
    clockOffset += 31_000;
    const reacquired = await loser.requestDiagram({
      action: "acquire",
      groupId,
      revision: current.revision,
    });
    if (reacquired.kind !== "lease") throw new Error("Missing replacement reservation");
    expect(reacquired.lease.token).not.toBe(held.lease.token);
    await expect(
      loser.requestDiagram({
        action: "mutate",
        changes: [{ groupId, revision: current.revision, token: held.lease.token, records: [] }],
      }),
    ).rejects.toThrow(/reserved/);
    await loser.requestDiagram({ action: "release", groupId, token: reacquired.lease.token });
    const status = await loser.requestDiagram({ action: "status", groupId });
    expect(status).toEqual({ kind: "status", revision: current.revision });
    const http = fixture.url.replace("ws:", "http:").replace(/\/sync$/, "");
    const bypass = await fetch(`${http}/api/pages/${fixture.sectionId}/${fixture.pageId}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ canvas: [note], markdown: { [note.id]: "unrelated" } }),
    });
    expect(bypass.status).toBe(400);
    const externalLease = await loser.requestDiagram({
      action: "acquire",
      groupId,
      revision: current.revision,
    });
    if (externalLease.kind !== "lease") throw new Error("Missing external-edit reservation");
    await fixture.hierarchy.savePageContent(
      fixture.sectionId,
      fixture.pageId,
      [
        ...current.members.map((member) => ({
          ...member,
          position: [member.position[0] + 20, member.position[1]] as const,
        })),
        note,
      ],
      saved.markdown,
    );
    await eventually(
      () =>
        reconstructNativeDiagram(
          materializePageDocument(loser.document).canvas.filter(
            (record) => record.groupId === groupId,
          ),
        ).revision !== current.revision,
    );
    await expect(
      loser.requestDiagram({ action: "renew", groupId, token: externalLease.lease.token }),
    ).rejects.toThrow(/expired|lost/);
    const external = reconstructNativeDiagram(
      materializePageDocument(loser.document).canvas.filter((record) => record.groupId === groupId),
    );
    const beforeRestart = await loser.requestDiagram({
      action: "acquire",
      groupId,
      revision: external.revision,
    });
    if (beforeRestart.kind !== "lease") throw new Error("Missing pre-restart reservation");
    await fixture.stop();
    const restarted = await restartHost(fixture);
    const reconnected = client(restarted.url, restarted.projectId, restarted.pageId);
    await synced(reconnected);
    await expect(
      reconnected.requestDiagram({
        action: "mutate",
        changes: [
          { groupId, revision: external.revision, token: beforeRestart.lease.token, records: [] },
        ],
      }),
    ).rejects.toThrow(/expired/);
  });
  it("observes canonical changes through a directory alias", async () => {
    const project = await disposableProject();
    const alias = join(project.directory, "alias");
    await symlink(project.root, alias, process.platform === "win32" ? "junction" : "dir");
    const watcher = new CanonicalFileWatcher({
      projectRoot: alias,
      rescanDelayMs: 20,
      isActive: () => true,
      onEvent: () => undefined,
      onRescanDue: () => undefined,
      onWatchError: (_directory, message) => {
        throw new Error(message);
      },
      onWatchRecovered: () => undefined,
    });
    onTestCleanup(() => watcher.close());
    await watcher.start();
    const notebook = join(project.root, "notebook.json");
    await writeFile(notebook, `${await readFile(notebook, "utf8")}\n`);
    await eventually(() => watcher.busy);
    const scan = await watcher.scan(watcher.beginRescan());
    expect(scan.changed).toContain("notebook.json");
  });

  it("reports a directory that is watched again after a failure", async () => {
    const project = await disposableProject();
    const events: string[] = [];
    const watcher = new CanonicalFileWatcher({
      projectRoot: project.root,
      rescanDelayMs: 20,
      isActive: () => true,
      onEvent: () => undefined,
      onRescanDue: () => undefined,
      onWatchError: (directory, message) => events.push(`${message}: ${directory}`),
      onWatchRecovered: (directory) => events.push(`recovered: ${directory}`),
    });
    onTestCleanup(() => watcher.close());
    const watch = vi.spyOn(fs, "watch").mockImplementationOnce(() => {
      throw new Error("watch limit reached");
    });
    syncBuiltinESMExports();
    try {
      await watcher.start();
    } finally {
      watch.mockRestore();
      syncBuiltinESMExports();
    }
    expect(events).toEqual([`watch limit reached: ${project.root}`]);
    await watcher.scan(watcher.beginRescan());
    expect(events.at(-1)).toBe(`recovered: ${project.root}`);
  });

  it("keeps concurrent moves and resizes on a bounded page after they merge", async () => {
    const fixture = await startHost();
    const size = { width: 794, height: 1123 };
    const { createdId: pageId } = await fixture.hierarchy.createPage(
      fixture.sectionId,
      "Bounded",
      undefined,
      undefined,
      size,
    );
    const initial = { ...markdownRecord(), position: [210, 0] as const, width: 240 };
    const markdown = { [MARKDOWN_ID]: "Keep the source" };
    await fixture.hierarchy.savePageContent(fixture.sectionId, pageId, [initial], markdown);
    const sender = client(fixture.url, fixture.projectId, pageId);
    const observer = client(fixture.url, fixture.projectId, pageId);
    await Promise.all([synced(sender), synced(observer)]);

    const fork = new Y.Doc();
    onTestCleanup(() => fork.destroy());
    Y.applyUpdate(fork, Y.encodeStateAsUpdate(sender.document));
    const base = Y.encodeStateVector(fork);
    replacePageContent(fork, { canvas: [{ ...initial, width: 540 }], markdown });
    const move = { ...initial, position: [550, 0] as const };
    replacePageContent(sender.document, { canvas: [move], markdown });
    await eventually(
      () => materializePageDocument(observer.document).canvas[0]?.position[0] === 550,
    );
    Y.applyUpdate(sender.document, Y.encodeStateAsUpdate(fork, base));

    const fitted = { ...initial, position: [254, 0], width: 540 };
    for (const value of [sender, observer]) {
      await eventually(
        () => materializePageDocument(value.document).canvas[0]?.position[0] === 254,
      );
      expect(materializePageDocument(value.document)).toEqual({ canvas: [fitted], markdown });
    }
    await eventually(async () => {
      const saved = await fixture.hierarchy.loadPage(fixture.sectionId, pageId);
      return saved.canvas[0]?.position[0] === 254;
    });
  });

  it("fits a concurrent insertion into the remaining discrete page and persists its slot", async () => {
    const fixture = await startHost();
    const size = { width: 794, height: 1123 };
    const { createdId: pageId } = await fixture.hierarchy.createPage(
      fixture.sectionId,
      "Discrete",
      undefined,
      undefined,
      size,
      "pages",
    );
    const initial = await fixture.hierarchy.loadPage(fixture.sectionId, pageId);
    const firstSlot = initial.pageSlots![0]!;
    const secondSlot = FALLBACK_INK_ID;
    await fixture.hierarchy.savePageContent(fixture.sectionId, pageId, [], {}, undefined, [
      firstSlot,
      secondSlot,
    ]);
    const sender = client(fixture.url, fixture.projectId, pageId);
    const observer = client(fixture.url, fixture.projectId, pageId);
    await Promise.all([synced(sender), synced(observer)]);

    const fork = new Y.Doc();
    onTestCleanup(() => fork.destroy());
    Y.applyUpdate(fork, Y.encodeStateAsUpdate(sender.document));
    const base = Y.encodeStateVector(fork);
    const record = markdownRecord({ position: [20, size.height + 48 + 10] });
    const markdown = { [MARKDOWN_ID]: "Concurrent note" };
    replacePageContent(fork, { canvas: [record], markdown, pageSlots: [firstSlot, secondSlot] });
    replacePageContent(sender.document, { canvas: [], markdown: {}, pageSlots: [firstSlot] });
    await eventually(() => materializePageDocument(observer.document).pageSlots?.length === 1);
    await eventually(async () => {
      const saved = await fixture.hierarchy.loadPage(fixture.sectionId, pageId);
      return isDeepStrictEqual(saved.pageSlots, [firstSlot]) && saved.canvas.length === 0;
    });
    Y.applyUpdate(sender.document, Y.encodeStateAsUpdate(fork, base));

    const fitted = { ...record, position: [20, size.height - record.height] };
    const expected = { canvas: [fitted], markdown, pageSlots: [firstSlot] };
    for (const value of [sender, observer]) {
      await eventually(() => isDeepStrictEqual(materializePageDocument(value.document), expected));
    }
    await eventually(async () => {
      const { manifest: _manifest, ...saved } = await fixture.hierarchy.loadPage(
        fixture.sectionId,
        pageId,
      );
      return isDeepStrictEqual(saved, expected);
    });
  });

  it("persists the canonical baseline before accepting incremental edits", async () => {
    const fixture = await startHost(undefined, { materializeDelayMs: 60_000 });
    await fixture.hierarchy.savePageContent(fixture.sectionId, fixture.pageId, [markdownRecord()], {
      [MARKDOWN_ID]: "canonical baseline",
    });
    const value = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(value);
    const directory = join(fixture.root, ".squillpad-runtime", "sync");
    const snapshot = (await readdir(directory)).find((name) => name.endsWith(".snapshot"));
    expect(snapshot).toBeDefined();
    const restored = new Y.Doc();
    try {
      Y.applyUpdate(restored, await readFile(join(directory, snapshot!)));
      expect(materializePageDocument(restored).markdown[MARKDOWN_ID]).toBe("canonical baseline");
    } finally {
      restored.destroy();
    }
    const cleanup = await fixture.synchronization.cleanupRuntimeCache();
    expect(cleanup.removedFileCount).toBe(0);
    await access(join(directory, snapshot!));
    updateMarkdownSource(value.document, MARKDOWN_ID, "journal edit");
    const journal = join(directory, snapshot!.replace(/\.snapshot$/, ".updates"));
    await eventually(async () => (await readFile(journal)).length > 0);
    const replay = new Y.Doc();
    try {
      Y.applyUpdate(replay, await readFile(join(directory, snapshot!)));
      const bytes = await readFile(journal);
      for (let offset = 0; offset < bytes.length; ) {
        const length = bytes.readUInt32BE(offset);
        offset += 4;
        Y.applyUpdate(replay, bytes.subarray(offset, offset + length));
        offset += length;
      }
      expect(materializePageDocument(replay).markdown[MARKDOWN_ID]).toBe("journal edit");
    } finally {
      replay.destroy();
    }
  });

  it("broadcasts immediately while merging rapid runtime updates into one journal frame", async () => {
    const fixture = await startHost(undefined, {
      materializeDelayMs: 60_000,
      runtimeFlushDelayMs: 500,
    });
    const sender = client(fixture.url, fixture.projectId, fixture.pageId);
    const receiver = client(fixture.url, fixture.projectId, fixture.pageId);
    await Promise.all([synced(sender), synced(receiver)]);
    const directory = join(fixture.root, ".squillpad-runtime", "sync");
    const snapshot = (await readdir(directory)).find((name) => name.endsWith(".snapshot"));
    if (snapshot === undefined) throw new Error("Missing runtime snapshot");
    const journal = join(directory, snapshot.replace(/\.snapshot$/, ".updates"));

    replacePageContent(sender.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "one" },
    });
    updateMarkdownSource(sender.document, MARKDOWN_ID, "two");
    updateMarkdownSource(sender.document, MARKDOWN_ID, "three");

    await eventually(
      () => materializePageDocument(receiver.document).markdown[MARKDOWN_ID] === "three",
    );
    expect((await readFile(journal)).length).toBe(0);
    await eventually(async () => (await readFile(journal)).length > 0);
    expect(countUpdateFrames(await readFile(journal))).toBe(1);
  });

  it("enforces the client limit, reserves the host slot, and keeps existing clients", async () => {
    const fixture = await startHost(undefined, { clientLimit: 2 });
    expect(fixture.synchronization.status()).toMatchObject({
      clientLimit: 2,
      connectedClients: 0,
      clientSlotsUsed: 1,
    });

    const host = client(fixture.url, fixture.projectId, fixture.pageId);
    const collaborator = client(fixture.url, fixture.projectId, fixture.pageId);
    await Promise.all([synced(host), synced(collaborator)]);
    expect(fixture.synchronization.status()).toMatchObject({
      clientLimit: 2,
      connectedClients: 2,
      clientSlotsUsed: 2,
    });

    const room = `${fixture.url}/${fixture.synchronization.status().synchronizationGeneration}:${fixture.projectId}:${fixture.pageId}`;
    const denied = new WebSocket(room, [PAGE_SYNC_SUBPROTOCOL]);
    expect(await new Promise<number>((resolve) => denied.once("close", resolve))).toBe(
      CLIENT_LIMIT_CLOSE_CODE,
    );

    fixture.synchronization.setClientLimit(1);
    expect(fixture.synchronization.status()).toMatchObject({
      clientLimit: 1,
      connectedClients: 2,
      clientSlotsUsed: 2,
    });
    const deniedAfterReduction = new WebSocket(room, [PAGE_SYNC_SUBPROTOCOL]);
    expect(
      await new Promise<number>((resolve) => deniedAfterReduction.once("close", resolve)),
    ).toBe(CLIENT_LIMIT_CLOSE_CODE);
    expect(host.provider.wsconnected).toBe(true);
    expect(collaborator.provider.wsconnected).toBe(true);
  });

  it("closes rooms from another project without resetting the socket", async () => {
    const fixture = await startHost();
    const socket = new WebSocket(
      `${fixture.url}/${fixture.synchronization.status().synchronizationGeneration}:00000000-0000-4000-8000-000000000000:${fixture.pageId}`,
      [PAGE_SYNC_SUBPROTOCOL],
    );
    const closeCode = await new Promise<number>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for room closure")),
        4_000,
      );
      socket.once("error", () => undefined);
      socket.once("close", (code) => {
        clearTimeout(timeout);
        resolve(code);
      });
    });
    expect(closeCode).toBe(4404);
  });

  it("keeps repository-operation reconnects transient for live clients", async () => {
    const fixture = await startHost();
    const value = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(value);

    const statuses: string[] = [];
    const unsubscribe = value.subscribe((status) => statuses.push(status));
    const closed = new Promise<{
      readonly code: number;
      readonly reason: string;
    }>((resolve) => {
      value.provider.once("closed", resolve);
    });
    const release = await fixture.synchronization.beginRepositoryOperation();
    try {
      await expect(closed).resolves.toEqual({
        code: REPOSITORY_OPERATION_CLOSE_CODE,
        reason: REPOSITORY_OPERATION_CLOSE_REASON,
      });
      expect(value.status).not.toBe("error");
    } finally {
      release();
      unsubscribe();
    }

    await synced(value);
    expect(statuses).not.toContain("error");
  });

  it("handles reset upgrade sockets without crashing the host", async () => {
    const fixture = await startHost();
    const address = fixture.server.address();
    if (address === null || typeof address === "string") throw new Error("Missing host address");
    const socket = new PassThrough();
    fixture.server.emit(
      "upgrade",
      {
        url: "/not-a-sync-route",
        headers: { host: `127.0.0.1:${address.port}` },
        socket: { localPort: address.port, remoteAddress: "127.0.0.1" },
      } as unknown as IncomingMessage,
      socket,
      Buffer.alloc(0),
    );

    expect(() =>
      socket.emit("error", Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })),
    ).not.toThrow();
  });

  it("synchronizes Markdown and ink bidirectionally, including offline edits", async () => {
    const fixture = await startHost();
    const left = client(fixture.url, fixture.projectId, fixture.pageId);
    const right = client(fixture.url, fixture.projectId, fixture.pageId);
    await Promise.all([synced(left), synced(right)]);

    replacePageContent(left.document, {
      canvas: [markdownRecord(), inkRecord({ position: [10, 20] })],
      markdown: { [MARKDOWN_ID]: "shared" },
    });
    await eventually(() => materializePageDocument(right.document).canvas.length === 2);
    expect(materializePageDocument(right.document).markdown[MARKDOWN_ID]).toBe("shared");

    updateMarkdownSource(right.document, MARKDOWN_ID, "shared from right");
    await eventually(
      () => materializePageDocument(left.document).markdown[MARKDOWN_ID] === "shared from right",
    );

    right.provider.disconnect();
    await eventually(() => right.status === "offline");
    const offline = materializePageDocument(right.document);
    replacePageContent(right.document, {
      markdown: { [MARKDOWN_ID]: "offline text" },
      canvas: offline.canvas.map((record) =>
        record.id === INK_ID ? { ...record, position: [80, 90] } : record,
      ),
    });
    right.provider.connect();
    await synced(right);
    await eventually(() => {
      const page = materializePageDocument(left.document);
      return (
        page.markdown[MARKDOWN_ID] === "offline text" &&
        page.canvas.find((record) => record.id === INK_ID)?.position[0] === 80
      );
    });
  });

  it("reports an orderly host shutdown to connected clients", async () => {
    const fixture = await startHost();
    const value = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(value);
    const closed = new Promise<{
      readonly code: number;
      readonly reason: string;
    }>((resolve) => {
      value.provider.on("closed", resolve);
    });

    await fixture.synchronization.close({ notifyClients: true });

    await expect(closed).resolves.toEqual({
      code: HOST_STOPPED_CLOSE_CODE,
      reason: HOST_STOPPED_CLOSE_REASON,
    });
    expect(value.status).toBe("host-stopped");
  });

  it("reports an unannounced host disconnect to connected clients", async () => {
    const fixture = await startHost();
    const value = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(value);

    await fixture.synchronization.close();

    await eventually(() => value.status === "host-disconnected");
  });

  it("confirms manual saves including delete-only edits and retries failed canonical writes", async () => {
    let saves = 0;
    let failSave = false;
    const save = async (sectionId: string, pageId: string, content: StoredPageContent) => {
      if (failSave) throw new Error("Test write failed");
      saves += 1;
      const current = await fixturePromise;
      await current.hierarchy.savePageContent(sectionId, pageId, content.canvas, content.markdown);
    };
    const fixturePromise = startHost(save, {
      sharingEnabled: false,
      autosaveIntervalSeconds: 0,
    });
    const fixture = await fixturePromise;
    const value = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(value);

    replacePageContent(value.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "memory only" },
    });
    await eventually(
      () =>
        fixture.synchronization.status().canonical?.[`${fixture.projectId}:${fixture.pageId}`]
          ?.dirty === true,
    );
    expect(saves).toBe(0);
    expect((await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown).toEqual(
      {},
    );

    const saved = await value.save();
    expect(saved.dirty).toBe(false);
    expect(saved.persistedRevision).toBe(saved.revision);
    expect(saves).toBe(1);
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID],
    ).toBe("memory only");
    const beforeDelete = Y.encodeStateVector(value.document);
    updateMarkdownSource(value.document, MARKDOWN_ID, "");
    expect(Y.encodeStateVector(value.document)).toEqual(beforeDelete);

    failSave = true;
    await expect(value.save()).rejects.toThrow("Canonical save failed: Test write failed");
    expect(await value.readPersistence()).toMatchObject({
      dirty: true,
      persistedRevision: saved.persistedRevision,
      status: "error",
    });
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID],
    ).toBe("memory only");

    failSave = false;
    const retried = await value.save();
    expect(retried.persistedRevision).toBeGreaterThan(saved.persistedRevision);
    expect(retried.dirty).toBe(false);
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID],
    ).toBe("");
  });

  it("duplicates live pages without saving them or changing their dirty state", async () => {
    let saves = 0;
    const fixturePromise = startHost(
      async (sectionId, pageId, content) => {
        saves += 1;
        const current = await fixturePromise;
        await current.hierarchy.savePageContent(
          sectionId,
          pageId,
          content.canvas,
          content.markdown,
        );
      },
      { sharingEnabled: false, autosaveIntervalSeconds: 0 },
    );
    const fixture = await fixturePromise;
    const { sectionId, pageId: livePageId } = fixture;
    await fixture.hierarchy.createPage(sectionId, "Second live");
    const tree = await fixture.hierarchy.createPage(sectionId, "Unloaded");
    const [, secondPageId, unloadedPageId] = tree.sections[0]!.manifest.pageIds as [
      string,
      string,
      string,
    ];
    await fixture.hierarchy.savePageContent(
      sectionId,
      unloadedPageId,
      [inkRecord({ position: [7, 20] })],
      {},
    );
    const requester = client(fixture.url, fixture.projectId, livePageId);
    const peer = client(fixture.url, fixture.projectId, livePageId);
    const second = client(fixture.url, fixture.projectId, secondPageId);
    for (const value of [requester, peer, second]) await synced(value);
    replacePageContent(peer.document, {
      canvas: [inkRecord({ position: [64, 20] })],
      markdown: {},
    });
    await eventually(() => requester.document.getMap("objects").size === 1);
    replacePageContent(second.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "second unsaved" },
    });
    await second.readPersistence();
    // The receipt follows the edit on the same socket, so the host has applied it.
    replacePageContent(requester.document, {
      canvas: [inkRecord({ position: [64, 20] }), markdownRecord()],
      markdown: { [MARKDOWN_ID]: "requester unsaved" },
    });
    const receipt = await requester.readPersistence();
    // Delayed watcher rescans of the setup writes may relabel status, so compare durable state.
    const sourceStatuses = () =>
      [livePageId, secondPageId].map((pageId) => {
        const status =
          fixture.synchronization.status().canonical?.[`${fixture.projectId}:${pageId}`];
        return {
          dirty: status?.dirty,
          revision: status?.revision,
          persistedRevision: status?.persistedRevision,
        };
      });
    const statusesBefore = sourceStatuses();
    expect(statusesBefore.every((status) => status?.dirty === true)).toBe(true);
    const sourceCanvas = await readFile(canvasPath(fixture), "utf8");
    const command = (body: Record<string, unknown>) =>
      fetch(new URL("/api/hierarchy/commands", fixture.url.replace("ws:", "http:")), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const stale = await command({
      action: "duplicate-page",
      sourceSectionId: sectionId,
      sourcePageId: livePageId,
      targetSectionId: sectionId,
      receipts: { [livePageId]: receipt.revision + 1 },
    });
    expect(stale.status).toBe(400);
    expect((await fixture.hierarchy.load()).sections).toHaveLength(1);

    const sectionResponse = await command({
      action: "duplicate-section",
      sourceSectionId: sectionId,
      receipts: { [livePageId]: receipt.revision },
    });
    expect(sectionResponse.ok).toBe(true);
    const copiedSection = (await fixture.hierarchy.load()).sections[1]!;
    expect(((await sectionResponse.json()) as { createdId?: string }).createdId).toBe(
      copiedSection.manifest.id,
    );
    const [liveCopy, secondCopy, unloadedCopy] = await Promise.all(
      copiedSection.manifest.pageIds.map((pageId) =>
        fixture.hierarchy.loadPage(copiedSection.manifest.id, pageId),
      ),
    );
    expect(liveCopy).toMatchObject({
      canvas: [markdownRecord(), expect.objectContaining({ id: INK_ID, position: [64, 20] })],
      markdown: { [MARKDOWN_ID]: "requester unsaved" },
    });
    expect(secondCopy?.markdown).toEqual({ [MARKDOWN_ID]: "second unsaved" });
    expect(unloadedCopy?.canvas).toEqual([inkRecord({ position: [7, 20] })]);

    // A hierarchy paste into another section uses the same live capture.
    const pasteResponse = await command({
      action: "duplicate-page",
      sourceSectionId: sectionId,
      sourcePageId: livePageId,
      targetSectionId: copiedSection.manifest.id,
      targetIndex: 0,
      receipts: { [livePageId]: receipt.revision },
    });
    expect(pasteResponse.ok).toBe(true);
    const pastedId = (await fixture.hierarchy.load()).sections[1]!.manifest.pageIds[0]!;
    expect(((await pasteResponse.json()) as { createdId?: string }).createdId).toBe(pastedId);
    expect(
      (await fixture.hierarchy.loadPage(copiedSection.manifest.id, pastedId)).markdown,
    ).toEqual({ [MARKDOWN_ID]: "requester unsaved" });

    expect(saves).toBe(0);
    expect(await readFile(canvasPath(fixture), "utf8")).toBe(sourceCanvas);
    expect((await fixture.hierarchy.loadPage(sectionId, secondPageId)).markdown).toEqual({});
    expect(sourceStatuses()).toEqual(statusesBefore);
    expect(await requester.readPersistence()).toMatchObject({
      dirty: true,
      revision: receipt.revision,
      persistedRevision: receipt.persistedRevision,
    });
  });

  it("rewrites page links in open and closed pages after renames and moves", async () => {
    const fixture = await startHost(undefined, { sharingEnabled: false });
    const { sectionId, pageId: livePageId } = fixture;
    await fixture.hierarchy.renameSection(sectionId, "Untitled Section");
    await fixture.hierarchy.renamePage(sectionId, livePageId, "Live");
    const withTarget = await fixture.hierarchy.createPage(sectionId, "Target");
    const targetId = withTarget.createdId;
    const closedId = (await fixture.hierarchy.createPage(sectionId, "Closed")).createdId;
    const otherSectionId = (await fixture.hierarchy.createSection("Other")).createdId;
    await fixture.hierarchy.savePageContent(sectionId, closedId, [markdownRecord()], {
      [MARKDOWN_ID]: "Closed links [[Target]] and `[[Target]]`",
    });
    const live = client(fixture.url, fixture.projectId, livePageId);
    await synced(live);
    replacePageContent(live.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "Live links [[target]] and [[Untitled Section/Target]]" },
    });
    await live.readPersistence();
    const command = async (body: Record<string, unknown>) => {
      const response = await fetch(
        new URL("/api/hierarchy/commands", fixture.url.replace("ws:", "http:")),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      expect(response.ok).toBe(true);
    };

    await command({ action: "rename-page", sectionId, pageId: targetId, title: "Goal" });
    await eventually(
      () =>
        materializePageDocument(live.document).markdown[MARKDOWN_ID] ===
        "Live links [[Goal]] and [[Untitled Section/Goal]]",
    );
    expect((await fixture.hierarchy.loadPage(sectionId, closedId)).markdown).toEqual({
      [MARKDOWN_ID]: "Closed links [[Goal]] and `[[Target]]`",
    });

    await command({ action: "rename-section", sectionId, title: "Work" });
    await command({
      action: "move-page",
      sourceSectionId: sectionId,
      targetSectionId: otherSectionId,
      pageId: targetId,
    });
    await eventually(
      () =>
        materializePageDocument(live.document).markdown[MARKDOWN_ID] ===
        "Live links [[Goal]] and [[Other/Goal]]",
    );
    // The host saves its own rewrite of an open page like any other edit.
    await live.save();
    expect((await fixture.hierarchy.loadPage(sectionId, livePageId)).markdown).toEqual({
      [MARKDOWN_ID]: "Live links [[Goal]] and [[Other/Goal]]",
    });
  });

  it("rewrites tag references in open, closed and unreadable pages after tag ID changes", async () => {
    const fixture = await startHost(undefined, { sharingEnabled: false });
    const { sectionId, pageId: liveId } = fixture;
    const targetId = (await fixture.hierarchy.createPage(sectionId, "Target")).createdId;
    const brokenId = (await fixture.hierarchy.createPage(sectionId, "Broken")).createdId;
    await fixture.hierarchy.updatePageKey(sectionId, targetId, "guide");
    const tagElementId = "00000000-0000-4000-8000-0000000000f1";
    const CARD_ID = "00000000-0000-4000-8000-0000000000f4";
    const COMMENT_ID = "00000000-0000-4000-8000-0000000000f5";
    const referenceId = "00000000-0000-4000-8000-0000000000f2";
    const board: BoardCanvasRecord = {
      ...createBoardRecord("00000000-0000-4000-8000-0000000000f3", { x: 0, y: 400 }, () =>
        crypto.randomUUID(),
      ),
      cards: {
        [CARD_ID]: {
          columnId: "",
          order: "a",
          title: "Card",
          comments: {
            [COMMENT_ID]: {
              author: "a",
              authorId: "a",
              createdAt: "2026-12-18T00:00:00.000Z",
              source: "See {{tag:guide/intro}}",
            },
          },
        },
      },
    };
    const [firstColumn] = orderedBoardColumns(board).map(([columnId]) => columnId);
    const targetBoard = {
      ...board,
      cards: { [CARD_ID]: { ...board.cards[CARD_ID]!, columnId: firstColumn! } },
    };
    await fixture.hierarchy.savePageContent(
      sectionId,
      targetId,
      [
        { id: tagElementId, kind: "source-tag", tagId: "intro", position: [0, 0], z: 0 },
        { id: referenceId, kind: "tag-reference", target: "intro", position: [0, 80], z: 1 },
        markdownRecord({ z: 2 }),
        { ...targetBoard, z: 3 },
      ],
      { [MARKDOWN_ID]: "Here: {{tag:intro}}" },
    );
    await writeFile(
      join(fixture.root, "sections", sectionId, "pages", brokenId, "canvas.jsonl"),
      "not canvas records\n",
    );
    const live = client(fixture.url, fixture.projectId, liveId);
    await synced(live);
    replacePageContent(live.document, {
      canvas: [
        markdownRecord(),
        { id: referenceId, kind: "tag-reference", target: "guide/intro", position: [0, 0], z: 1 },
      ],
      markdown: { [MARKDOWN_ID]: "Live {{tag:guide/intro}}, `{{tag:guide/intro}}`, {{tag:intro}}" },
    });
    await live.readPersistence();
    const response = await fetch(
      new URL("/api/hierarchy/commands", fixture.url.replace("ws:", "http:")),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "rename-source-tag",
          sectionId,
          pageId: targetId,
          elementId: tagElementId,
          tagId: "overview",
          header: "Overview",
        }),
      },
    );
    expect(response.status).toBe(200);
    // The unreadable page is reported; the others are rewritten.
    expect(
      ((await response.json()) as { tagRewriteFailures?: unknown }).tagRewriteFailures,
    ).toEqual({ pages: ["Broken"], profiles: 0 });
    await eventually(() => {
      const content = materializePageDocument(live.document);
      return (
        content.markdown[MARKDOWN_ID] ===
          "Live {{tag:guide/overview}}, `{{tag:guide/intro}}`, {{tag:intro}}" &&
        content.canvas.some(
          (record) => record.kind === "tag-reference" && record.target === "guide/overview",
        )
      );
    });
    const target = await fixture.hierarchy.loadPage(sectionId, targetId);
    expect(target.markdown[MARKDOWN_ID]).toBe("Here: {{tag:overview}}");
    expect(target.canvas.find((record) => record.id === tagElementId)).toMatchObject({
      tagId: "overview",
      header: "Overview",
    });
    expect(target.canvas.find((record) => record.id === referenceId)).toMatchObject({
      target: "overview",
    });
    const savedBoard = target.canvas.find((record) => record.kind === "board");
    expect(
      savedBoard?.kind === "board"
        ? savedBoard.cards[CARD_ID]?.comments?.[COMMENT_ID]?.source
        : undefined,
    ).toBe("See {{tag:guide/overview}}");
  });

  it("keeps Markdown edits in page activity without exposing notebook task tracking", async () => {
    const fixture = await startHost(undefined, { materializeDelayMs: 0 });
    const { sectionId, pageId } = fixture;
    const closedId = (await fixture.hierarchy.createPage(sectionId, "Closed")).createdId;
    await fixture.hierarchy.savePageContent(sectionId, closedId, [markdownRecord()], {
      [MARKDOWN_ID]: "- [ ] Closed task",
    });
    const live = client(fixture.url, fixture.projectId, pageId);
    await synced(live);
    replacePageContent(live.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "- [ ] Live task" },
    });
    await live.save();
    const http = (path: string) => new URL(path, fixture.url.replace("ws:", "http:"));
    expect((await fetch(http("/api/hierarchy/tasks"))).status).toBe(404);
    expect((await fetch(http("/api/hierarchy/tasks/check"), { method: "POST" })).status).toBe(404);
    await eventually(async () => {
      const { pages } = (await (await fetch(http("/api/hierarchy/activity"))).json()) as {
        pages: { pageId: string; editor: string | null }[];
      };
      return pages[0]?.pageId === pageId && pages.some((page) => page.pageId === closedId);
    });
    expect((await fixture.hierarchy.loadPage(sectionId, pageId)).markdown[MARKDOWN_ID]).toBe(
      "- [ ] Live task",
    );
  });

  it("lists only requested boards on visible pages, including unsaved live edits", async () => {
    const fixture = await startHost();
    const { sectionId, pageId } = fixture;
    const archivedId = (await fixture.hierarchy.createPage(sectionId, "Archived")).createdId;
    let id = 0;
    const nextId = () => `00000000-0000-4000-8000-${(id++).toString(16).padStart(12, "0")}`;
    const dueBoard = (boardId: string) => {
      let board: BoardCanvasRecord = createBoardRecord(boardId, { x: 0, y: 0 }, nextId);
      const [todo, , done] = orderedBoardColumns(board).map(([columnId]) => columnId);
      board = setBoardDoneColumn(board, done);
      const cards: [string, string, string][] = [
        [todo!, "Soon", "2026-03-11"],
        [todo!, "Later", "2026-03-20"],
        [todo!, "Late", "2026-03-01"],
        [done!, "Finished late", "2026-03-01"],
      ];
      for (const [columnId, title, due] of cards) {
        const cardId = nextId();
        board = setBoardCardDetail(
          addBoardCard(board, columnId, cardId, title),
          cardId,
          "due",
          due,
        );
      }
      return board;
    };
    await fixture.hierarchy.savePageContent(sectionId, pageId, [dueBoard(MARKDOWN_ID)], {});
    await fixture.hierarchy.savePageContent(sectionId, archivedId, [dueBoard(MARKDOWN_ID)], {});
    await fixture.hierarchy.updatePageArchived(sectionId, archivedId, true);
    const http = (path: string) => new URL(path, fixture.url.replace("ws:", "http:"));

    const other = (await fixture.hierarchy.createPage(sectionId, "Unpinned")).createdId;
    await fixture.hierarchy.savePageContent(sectionId, other, [dueBoard(MARKDOWN_ID)], {});
    const live = client(fixture.url, fixture.projectId, pageId);
    await synced(live);
    const changed = { ...dueBoard(MARKDOWN_ID), title: "Live board" };
    replacePageContent(live.document, { canvas: [changed], markdown: {} });
    const list = async () => {
      const response = await fetch(
        http(
          `/api/hierarchy/pinned-boards?pin=${pageId}:${MARKDOWN_ID}&pin=${archivedId}:${MARKDOWN_ID}`,
        ),
      );
      expect(response.ok).toBe(true);
      return (await response.json()) as { boards: { pageId: string; board: BoardCanvasRecord }[] };
    };
    await eventually(async () => (await list()).boards[0]?.board.title === "Live board");
    expect((await list()).boards).toMatchObject([{ pageId, board: changed }]);
    expect((await fetch(http("/api/hierarchy/pinned-boards?pin=invalid"))).ok).toBe(false);
  });

  it("rejects manual saves when the page has no synchronization room", async () => {
    const fixture = await startHost();
    const missing = client(fixture.url, fixture.projectId, MARKDOWN_ID);
    const closed = new Promise<{ readonly code: number }>((resolve) => {
      missing.provider.on("closed", resolve);
    });
    await expect(closed).resolves.toMatchObject({ code: PAGE_UNAVAILABLE_CLOSE_CODE });
    await expect(missing.save()).rejects.toThrow("The page is unavailable");
  });

  it("acknowledges only the submitted revision when a later edit retires a card note", async () => {
    const fixture = await startHost(undefined, {
      sharingEnabled: false,
      autosaveIntervalSeconds: 0,
    });
    const sender = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(sender);
    let id = 0;
    const nextId = () => `00000000-0000-4000-8000-${(++id).toString().padStart(12, "0")}`;
    const initialBoard = createBoardRecord(nextId(), { x: 0, y: 0 }, nextId);
    const columnId = orderedBoardColumns(initialBoard)[0]![0];
    const cardId = nextId();
    const withNotes = setBoardCardDetail(
      addBoardCard(initialBoard, columnId, cardId, "Card"),
      cardId,
      "notes",
      true,
    );
    const withoutNotes = setBoardCardDetail(withNotes, cardId, "notes", undefined);
    const markdown = { [MARKDOWN_ID]: "unchanged", [cardId]: "card note" };
    replacePageContent(sender.document, {
      canvas: [withNotes, markdownRecord(), inkRecord()],
      markdown,
    });
    await sender.save();

    let enter!: () => void;
    const entered = new Promise<void>((resolve) => (enter = resolve));
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => (resume = resolve));
    const originalSave = fixture.hierarchy.saveLivePageContent.bind(fixture.hierarchy);
    vi.spyOn(fixture.hierarchy, "saveLivePageContent").mockImplementationOnce(async (...args) => {
      enter();
      await paused;
      return originalSave(...args);
    });
    const moved = inkRecord({ position: [60, 70] });
    replacePageContent(sender.document, { canvas: [withNotes, markdownRecord(), moved], markdown });
    const firstSave = sender.save();
    let laterRevision: number;
    try {
      await entered;
      replacePageContent(sender.document, {
        canvas: [withoutNotes, markdownRecord(), moved],
        markdown: { [MARKDOWN_ID]: "unchanged" },
      });
      laterRevision = (await sender.readPersistence()).revision;
    } finally {
      resume();
    }

    const first = await firstSave;
    expect(first.persistedRevision).toBeLessThan(laterRevision);
    expect(first.dirty).toBe(true);
    expect(await readFile(markdownPath(fixture, cardId), "utf8")).toBe("card note");
    expect(await sender.save()).toMatchObject({ dirty: false, persistedRevision: laterRevision });
    await expect(access(markdownPath(fixture, cardId))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(markdownPath(fixture, MARKDOWN_ID), "utf8")).toBe("unchanged");
  });

  it("autosaves within the selected interval during continuous editing", async () => {
    let saves = 0;
    let resolveSave: (() => void) | undefined;
    const saveCompleted = new Promise<void>((resolve) => {
      resolveSave = resolve;
    });
    const fixturePromise = startHost(
      async (sectionId, pageId, content) => {
        saves += 1;
        const current = await fixturePromise;
        await current.hierarchy.savePageContent(
          sectionId,
          pageId,
          content.canvas,
          content.markdown,
        );
        resolveSave?.();
      },
      { sharingEnabled: false, autosaveIntervalSeconds: 10 },
    );
    const fixture = await fixturePromise;
    const sender = client(fixture.url, fixture.projectId, fixture.pageId);
    const receiver = client(fixture.url, fixture.projectId, fixture.pageId);
    await Promise.all([synced(sender), synced(receiver)]);
    await new Promise((resolve) => setTimeout(resolve, 150));

    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const receivedFirst = new Promise<void>((resolve) => {
      receiver.document.on("update", () => {
        if (materializePageDocument(receiver.document).markdown[MARKDOWN_ID] === "first") resolve();
      });
    });
    replacePageContent(sender.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "first" },
    });
    await receivedFirst;
    const autosaveCalls = () => timeoutSpy.mock.calls.filter(([, delay]) => delay === 10_000);
    await eventually(() => autosaveCalls().length === 1);
    const statusKey = `${fixture.projectId}:${fixture.pageId}`;
    const firstRevision = fixture.synchronization.status().canonical?.[statusKey]?.revision ?? 0;
    const received = new Promise<void>((resolve) => {
      receiver.document.on("update", () => {
        if (materializePageDocument(receiver.document).markdown[MARKDOWN_ID] === "second")
          resolve();
      });
    });
    updateMarkdownSource(sender.document, MARKDOWN_ID, "second");
    await received;
    await eventually(
      () =>
        (fixture.synchronization.status().canonical?.[statusKey]?.revision ?? 0) > firstRevision,
    );
    expect(autosaveCalls()).toHaveLength(1);

    const autosaveCallIndex = timeoutSpy.mock.calls.findIndex(([, delay]) => delay === 10_000);
    const callback = timeoutSpy.mock.calls[autosaveCallIndex]?.[0];
    const timer = timeoutSpy.mock.results[autosaveCallIndex]?.value as
      | ReturnType<typeof setTimeout>
      | undefined;
    if (typeof callback !== "function" || timer === undefined) {
      throw new Error("Missing autosave timer");
    }
    callback();
    clearTimeout(timer);

    await saveCompleted;
    expect(saves).toBe(1);
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID],
    ).toBe("second");
  });

  it("does not cancel real-time persistence when the disabled-mode interval changes", async () => {
    let saves = 0;
    const fixturePromise = startHost(
      async (sectionId, pageId, content) => {
        saves += 1;
        const current = await fixturePromise;
        await current.hierarchy.savePageContent(
          sectionId,
          pageId,
          content.canvas,
          content.markdown,
        );
      },
      { materializeDelayMs: 80 },
    );
    const fixture = await fixturePromise;
    const value = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(value);

    replacePageContent(value.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "real-time save" },
    });
    await eventually(
      () =>
        fixture.synchronization.status().canonical?.[`${fixture.projectId}:${fixture.pageId}`]
          ?.dirty === true,
    );
    fixture.synchronization.setAutosaveIntervalSeconds(300);

    await eventually(async () => {
      if (saves !== 1) return false;
      return (
        (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[
          MARKDOWN_ID
        ] === "real-time save"
      );
    });
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID],
    ).toBe("real-time save");
  });

  it("broadcasts laser pointer presence without materializing it", async () => {
    const fixture = await startHost();
    const sender = client(fixture.url, fixture.projectId, fixture.pageId);
    const receiver = client(fixture.url, fixture.projectId, fixture.pageId);
    await Promise.all([synced(sender), synced(receiver)]);
    let remotePresence: readonly {
      readonly state: Readonly<Record<string, unknown>>;
    }[] = [];
    const unsubscribe = receiver.subscribePresence((presence) => {
      remotePresence = presence;
    });
    const laser = {
      active: true,
      color: "#ef3e58",
      id: "laser-gesture",
      points: [{ x: 12, y: 34 }],
    };
    sender.setPresence({ laser: [laser] });
    await eventually(() => remotePresence.some((entry) => entry.state.laser !== undefined));
    expect(remotePresence.map((entry) => entry.state.laser)).toContainEqual([laser]);
    const nextLaser = { ...laser, active: false, id: "next-laser" };
    sender.setPresenceField("laser", [laser, nextLaser]);
    await eventually(() =>
      remotePresence.some(
        (entry) => Array.isArray(entry.state.laser) && entry.state.laser.length === 2,
      ),
    );
    expect(remotePresence[0]?.state.laser).toEqual([laser, nextLaser]);
    const geometry = {
      kind: "move",
      elementIds: [INK_ID],
      delta: { x: 5, y: 8 },
    };
    sender.setPresenceField("geometry", geometry);
    await eventually(() => remotePresence.some((entry) => entry.state.geometry !== undefined));
    expect(remotePresence[0]?.state).toMatchObject({ laser: [laser, nextLaser], geometry });
    sender.setPresenceField("geometry", undefined);
    await eventually(() => remotePresence.every((entry) => entry.state.geometry === undefined));
    expect(remotePresence[0]?.state.laser).toEqual([laser, nextLaser]);
    expect(materializePageDocument(receiver.document)).toEqual({ canvas: [], markdown: {} });
    sender.setPresence(null);
    await eventually(() => remotePresence.length === 0);
    unsubscribe();
  });

  it("tracks named project presence independently for each client", async () => {
    const fixture = await startHost();
    expect(
      fixture.synchronization.updateProjectPresence("first-client", "alice", "192.168.1.20"),
    ).toEqual([{ id: "first-client", username: "alice", ipAddress: "192.168.1.20" }]);
    expect(
      fixture.synchronization.updateProjectPresence("second-client", "alice", "192.168.1.21"),
    ).toEqual([
      { id: "first-client", username: "alice", ipAddress: "192.168.1.20" },
      { id: "second-client", username: "alice", ipAddress: "192.168.1.21" },
    ]);
    expect(fixture.synchronization.removeProjectPresence("first-client")).toEqual([
      { id: "second-client", username: "alice", ipAddress: "192.168.1.21" },
    ]);
  });

  it("restores runtime history after host restart and recovers corrupt snapshots", async () => {
    const fixture = await startHost();
    const first = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(first);
    replacePageContent(first.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "survives restart" },
    });
    await eventually(async () => {
      try {
        const canonical = await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId);
        return canonical.markdown[MARKDOWN_ID] === "survives restart";
      } catch {
        return false;
      }
    });
    first.destroy();
    await fixture.stop();

    const restarted = await restartHost(fixture);
    const second = client(restarted.url, fixture.projectId, fixture.pageId);
    await synced(second);
    expect(materializePageDocument(second.document).markdown[MARKDOWN_ID]).toBe("survives restart");

    second.destroy();
    await restarted.stop();
    const syncDirectory = join(fixture.root, ".squillpad-runtime", "sync");
    const snapshot = (await import("node:fs/promises"))
      .readdir(syncDirectory)
      .then((names) => names.find((name) => name.endsWith(".snapshot")));
    const snapshotName = await snapshot;
    if (snapshotName === undefined) throw new Error("Missing runtime snapshot");
    await writeFile(join(syncDirectory, snapshotName), "corrupt");
    const recovered = await restartHost(fixture);
    const third = client(recovered.url, fixture.projectId, fixture.pageId);
    await synced(third);
    expect(materializePageDocument(third.document).markdown[MARKDOWN_ID]).toBe("survives restart");
    await eventually(async () => {
      try {
        const names = await (await import("node:fs/promises")).readdir(syncDirectory);
        return names.some((name) => name.includes(".corrupt-"));
      } catch {
        return false;
      }
    });
    await access(join(fixture.root, ".squillpad-runtime", ".gitignore"));
  });

  it("refuses version 1 clients and recovers packed and fallback runtime ink", async () => {
    const fixture = await startHost();
    const generation = fixture.synchronization.status().synchronizationGeneration;
    const room = `${fixture.url}/${generation}:${fixture.projectId}:${fixture.pageId}`;
    expect(await rejectedSocket(room, {}, ["squillpad"])).toBe(403);

    const first = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(first);
    const packed = inkRecord({
      points: [
        [0, 0],
        [20.125, -10.5],
        [41, 3],
      ],
    });
    replacePageContent(first.document, { canvas: [packed], markdown: {} });
    const objects = first.document.getMap<Y.Map<unknown>>("objects");
    expect(objects.get(INK_ID)!.get("points")).toBeInstanceOf(Uint8Array);
    const fallback = inkRecord({
      id: FALLBACK_INK_ID,
      z: 2,
      points: [
        [1, 1],
        [2 ** 41, 3],
      ],
    });
    const expected = [packed, fallback];
    replacePageContent(first.document, { canvas: expected, markdown: {} });
    expect(objects.get(FALLBACK_INK_ID)!.get("points")).toBeInstanceOf(Y.Array);
    await eventually(async () => {
      try {
        const canonical = await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId);
        return isDeepStrictEqual(canonical.canvas, expected);
      } catch {
        return false;
      }
    });
    first.destroy();
    await fixture.stop();

    const restarted = await restartHost(fixture);
    const second = client(restarted.url, fixture.projectId, fixture.pageId);
    await synced(second);
    expect(materializePageDocument(second.document).canvas).toEqual(expected);
    replacePageContent(second.document, {
      canvas: [packed, { ...fallback, position: [5, 6] }],
      markdown: {},
    });
    await eventually(
      async () =>
        (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).canvas[1]
          ?.position[0] === 5,
    );
    // Moving the fallback stroke leaves its nested points in place.
    expect(
      second.document.getMap<Y.Map<unknown>>("objects").get(FALLBACK_INK_ID)!.get("points"),
    ).toBeInstanceOf(Y.Array);
    second.destroy();
    await restarted.stop();
  });

  it("stops before exchanging state with a host that only speaks version 1", async () => {
    let received = 0;
    const legacyHost = new WebSocketServer({
      port: 0,
      host: "127.0.0.1",
      handleProtocols: (protocols) => (protocols.has("squillpad") ? "squillpad" : false),
    });
    onTestCleanup(() => new Promise<void>((resolve) => legacyHost.close(() => resolve())));
    // The first byte is the message type: 0 carries document state, 1 awareness.
    legacyHost.on("connection", (socket) =>
      socket.on("message", (message: Buffer) => {
        if (message[0] !== 1) received += 1;
      }),
    );
    await new Promise<void>((resolve) => legacyHost.once("listening", () => resolve()));
    const address = legacyHost.address();
    if (address === null || typeof address === "string") throw new Error("Missing legacy host");
    const value = liveClient({
      url: `ws://127.0.0.1:${address.port}`,
      projectId: "018f1f2e-7c8a-7b1c-8d2e-3f4a5b6c7d8e",
      pageId: "223e4567-e89b-42d3-a456-426614174001",
      synchronizationGeneration: "a23e4567-e89b-42d3-a456-426614174009",
    });
    replacePageContent(value.document, { canvas: [inkRecord()], markdown: {} });
    await eventually(() => value.status === "host-disconnected");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toBe(0);
    expect(value.provider.wsconnected).toBe(false);
  });

  it("fences stale host and device CRDT state after a canonical snapshot replacement", async () => {
    const fixture = await startHost();
    const oldGeneration = fixture.synchronization.status().synchronizationGeneration;
    const oldClient = client(fixture.url, fixture.projectId, fixture.pageId, oldGeneration);
    await synced(oldClient);
    replacePageContent(oldClient.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "stale device value" },
    });
    // Wait for the server to acknowledge this edit and persist it before replacing canonical data.
    await oldClient.save();
    await eventually(
      async () =>
        (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[
          MARKDOWN_ID
        ] === "stale device value",
    );
    oldClient.provider.disconnect();

    const release = await fixture.synchronization.beginRepositoryOperation();
    try {
      await fixture.hierarchy.savePageContent(
        fixture.sectionId,
        fixture.pageId,
        [markdownRecord()],
        {
          [MARKDOWN_ID]: "authoritative remote value",
        },
      );
      await fixture.synchronization.reloadCanonicalProject(fixture.projectId);
    } finally {
      release();
    }
    const newGeneration = fixture.synchronization.status().synchronizationGeneration;
    expect(newGeneration).not.toBe(oldGeneration);

    oldClient.provider.connect();
    await eventually(() => oldClient.status === "project-reloaded");
    expect(materializePageDocument(oldClient.document).markdown[MARKDOWN_ID]).toBe(
      "stale device value",
    );

    const currentClient = client(fixture.url, fixture.projectId, fixture.pageId, newGeneration);
    await synced(currentClient);
    expect(materializePageDocument(currentClient.document).markdown[MARKDOWN_ID]).toBe(
      "authoritative remote value",
    );
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID],
    ).toBe("authoritative remote value");
  });

  it("ingests an external Markdown edit without waiting for a page reload", async () => {
    const fixture = await startHost();
    const clientValue = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(clientValue);
    replacePageContent(clientValue.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "before" },
    });
    await eventually(async () => {
      try {
        return (
          (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[
            MARKDOWN_ID
          ] === "before"
        );
      } catch {
        return false;
      }
    });

    await writeFile(markdownPath(fixture, MARKDOWN_ID), "edited outside the app\n", "utf8");
    await eventually(
      () =>
        materializePageDocument(clientValue.document).markdown[MARKDOWN_ID] ===
        "edited outside the app\n",
    );
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID],
    ).toBe("edited outside the app\n");
  });

  it("keeps cached notebook health current from saves and external asset changes", async () => {
    const changes: NotebookHealthChange[] = [];
    const events: ProjectEventDomain[][] = [];
    const monitor: { current?: NotebookHealthMonitor } = {};
    const fixture = await startHost(undefined, {
      onHealthChange: (change) => {
        changes.push(change);
        monitor.current?.invalidate(change);
      },
      onProjectChange: (domains) => events.push([...domains]),
    });
    const published: number[] = [];
    const health = new NotebookHealthMonitor(
      fixture.session,
      () => fixture.synchronization,
      () => published.push(Date.now()),
    );
    monitor.current = health;
    onTestCleanup(() => health.close());
    expect((await health.summary()).issueCount).toBe(0);

    const clientValue = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(clientValue);
    replacePageContent(clientValue.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "See [[Nowhere]]\n" },
    });
    await eventually(async () => (await health.summary()).issueCount === 1);
    expect(changes.some((change) => [...(change.pageIds ?? [])].includes(fixture.pageId))).toBe(
      true,
    );

    // An asset written outside the app is localized to its page and publishes a health event.
    events.length = 0;
    const assets = join(
      fixture.root,
      "sections",
      fixture.sectionId,
      "pages",
      fixture.pageId,
      "assets",
    );
    await mkdir(assets, { recursive: true });
    const orphan = join(assets, `${"a".repeat(64)}.png`);
    await writeFile(orphan, Uint8Array.from([137, 80, 78, 71]));
    const old = new Date(Date.now() - 60 * 60_000);
    await utimes(orphan, old, old);
    await eventually(() => events.some((domains) => domains.includes("health")));
    expect(
      changes.some((change) => [...(change.assetPageIds ?? [])].includes(fixture.pageId)),
    ).toBe(true);
    await eventually(async () => (await health.summary()).issueCount === 2);
    expect(published).toEqual([]);
  });

  it("reconciles an externally edited canvas record by stable object ID", async () => {
    const project = await disposableProject();
    await project.session.close();
    const session = await openProject(project.root);
    onTestCleanup(() => session.close());
    const fixture = await launch({
      ...project,
      session,
      hierarchy: new ProjectHierarchyService(session),
    });
    const clientValue = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(clientValue);
    const initialInk = inkRecord({ position: [10, 20] });
    replacePageContent(clientValue.document, {
      canvas: [markdownRecord(), initialInk],
      markdown: { [MARKDOWN_ID]: "canvas" },
    });
    await eventually(async () => {
      try {
        const page = await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId);
        return page.canvas.some((record) => record.id === INK_ID);
      } catch {
        return false;
      }
    });
    expect(await readFile(canvasPath(fixture), "utf8")).toBe(
      serializeCanvasJsonLines([markdownRecord(), initialInk]),
    );

    const movedInk = { ...initialInk, position: [88, 99] as const };
    await writeFile(
      canvasPath(fixture),
      serializeCanvasJsonLines([movedInk]) + serializeCanvasJsonLines([markdownRecord()]),
      "utf8",
    );
    await eventually(() => {
      const record = materializePageDocument(clientValue.document).canvas.find(
        (candidate) => candidate.id === INK_ID,
      );
      return record?.position[0] === 88 && record.position[1] === 99;
    });

    await writeFile(canvasPath(fixture), serializeCanvasJsonLines([markdownRecord()]), "utf8");
    await eventually(() => materializePageDocument(clientValue.document).canvas.length === 1);
  });

  it("saves a warm live room at the new path after its page moves", async () => {
    const fixture = await startHost(undefined, {
      sharingEnabled: false,
      autosaveIntervalSeconds: 0,
    });
    const { createdId: targetSection } = await fixture.hierarchy.createSection("Target");
    const sender = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(sender);
    replacePageContent(sender.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "before the move" },
    });
    await sender.save();
    await fixture.synchronization.runHierarchyMutation(() =>
      fixture.hierarchy.movePage(fixture.sectionId, targetSection, fixture.pageId),
    );
    updateMarkdownSource(sender.document, MARKDOWN_ID, "saved after the move");
    await expect(sender.save()).resolves.toMatchObject({ dirty: false });
    const moved = await fixture.hierarchy.loadPage(targetSection, fixture.pageId);
    expect(moved.markdown[MARKDOWN_ID]).toBe("saved after the move");
    await expect(access(canvasPath(fixture))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("coalesces a multi-file external rescan and keeps malformed files untouched", async () => {
    const fixture = await startHost();
    const clientValue = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(clientValue);
    const initialInk = inkRecord({ position: [4, 20] });
    replacePageContent(clientValue.document, {
      canvas: [markdownRecord(), initialInk],
      markdown: { [MARKDOWN_ID]: "initial" },
    });
    await eventually(async () => {
      try {
        return (
          (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[
            MARKDOWN_ID
          ] === "initial"
        );
      } catch {
        return false;
      }
    });

    await Promise.all([
      writeFile(markdownPath(fixture, MARKDOWN_ID), "from a branch\n", "utf8"),
      writeFile(
        canvasPath(fixture),
        serializeCanvasJsonLines([markdownRecord(), { ...initialInk, position: [64, 65] }]),
        "utf8",
      ),
    ]);
    await eventually(() => {
      const page = materializePageDocument(clientValue.document);
      const ink = page.canvas.find((record) => record.id === INK_ID);
      return page.markdown[MARKDOWN_ID] === "from a branch\n" && ink?.position[0] === 64;
    });

    const malformed = "{ this is not JSONL }\n";
    await writeFile(canvasPath(fixture), malformed, "utf8");
    await eventually(
      () =>
        fixture.synchronization.status().canonical?.[`${fixture.projectId}:${fixture.pageId}`]
          ?.status === "error",
    );
    expect(await readFile(canvasPath(fixture), "utf8")).toBe(malformed);
    await expect(fixture.stop()).rejects.toThrow();
  });

  it.each(["page", "section"] as const)(
    "saves a surviving page after deleting an open %s",
    async (kind) => {
      const fixture = await startHost(undefined, { materializeDelayMs: 60_000 });
      const created = await fixture.hierarchy.createSection("Surviving section");
      const sectionId = created.sections.at(-1)!.manifest.id;
      const tree = await fixture.hierarchy.createPage(sectionId, "Survivor");
      const section = tree.sections.at(-1)!;
      const survivor = section.pages[0]!;
      const deletedClient = client(fixture.url, fixture.projectId, fixture.pageId);
      const deletedPeer = client(fixture.url, fixture.projectId, fixture.pageId);
      const survivorClient = client(fixture.url, fixture.projectId, survivor.id);
      const clients = [deletedClient, deletedPeer, survivorClient];
      const sectionPageIds = [fixture.pageId];
      if (kind === "section") {
        const hierarchy = await fixture.hierarchy.createPage(fixture.sectionId, "Also deleted");
        const sibling = hierarchy.sections[0]!.pages.at(-1)!;
        sectionPageIds.push(sibling.id);
        clients.push(client(fixture.url, fixture.projectId, sibling.id));
      }
      for (const value of clients) await synced(value);
      const survivorKey = `${fixture.projectId}:${survivor.id}`;
      replacePageContent(survivorClient.document, {
        canvas: [markdownRecord()],
        markdown: { [MARKDOWN_ID]: "pending before deletion" },
      });
      await eventually(
        () => fixture.synchronization.status().canonical?.[survivorKey]?.dirty === true,
      );
      const deletedKey = `${fixture.projectId}:${fixture.pageId}`;
      if (kind === "page") {
        // Unsaved edits on the deleted page are saved into the recycle bin.
        replacePageContent(deletedClient.document, {
          canvas: [markdownRecord()],
          markdown: { [MARKDOWN_ID]: "unsaved when deleted" },
        });
        await eventually(
          () => fixture.synchronization.status().canonical?.[deletedKey]?.dirty === true,
        );
      }
      if (kind === "section") {
        // A confirmed section deletion also clears an existing error within the section.
        await writeFile(canvasPath(fixture), "{ malformed canvas }\n");
        await eventually(() => fixture.synchronization.status().canonicalError !== undefined);
      }
      const { hierarchyRevision = 0 } = fixture.synchronization.status();
      const response = await fetch(
        new URL("/api/hierarchy/commands", fixture.url.replace("ws:", "http:")),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: `delete-${kind}`,
            sectionId: fixture.sectionId,
            pageId: fixture.pageId,
            confirmed: true,
          }),
        },
      );
      expect(response.ok).toBe(true);
      await eventually(
        () => (fixture.synchronization.status().hierarchyRevision ?? 0) > hierarchyRevision,
      );
      await eventually(() =>
        clients
          .filter((value) => value !== survivorClient)
          .every((value) => value.status === "page-deleted" && !value.provider.shouldConnect),
      );
      expect(fixture.synchronization.status()).toMatchObject({
        activeRooms: 1,
        connectedClients: 1,
      });
      expect(fixture.synchronization.status().canonicalError).toBeUndefined();
      expect(survivorClient.status).toBe("synchronized");
      if (kind === "page") {
        expect(
          await readFile(
            join(fixture.root, "trash", "pages", fixture.pageId, "markdown", `${MARKDOWN_ID}.md`),
            "utf8",
          ),
        ).toBe("unsaved when deleted");
      }
      const before = fixture.synchronization.status().canonical?.[survivorKey]?.revision ?? 0;
      updateMarkdownSource(survivorClient.document, MARKDOWN_ID, "saved after deletion");
      await eventually(
        () => (fixture.synchronization.status().canonical?.[survivorKey]?.revision ?? 0) > before,
      );
      await fixture.synchronization.flush();
      expect(
        (await fixture.hierarchy.loadPage(section.manifest.id, survivor.id)).markdown[MARKDOWN_ID],
      ).toBe("saved after deletion");

      // Exercise the canonical flush and reload used by repository snapshot replacement.
      const release = await fixture.synchronization.beginRepositoryOperation();
      try {
        await fixture.synchronization.reloadCanonicalProject(fixture.projectId);
      } finally {
        release();
      }
      for (const value of clients) value.destroy();
      await fixture.stop();
      await fixture.session.close();
      const reopened = await openProject(fixture.root);
      onTestCleanup(() => reopened.close());
      const restarted = await restartHost({
        ...fixture,
        session: reopened,
        hierarchy: new ProjectHierarchyService(reopened),
      });
      const remainingIds = (await restarted.hierarchy.load()).sections.flatMap(
        ({ manifest }) => manifest.pageIds,
      );
      for (const deleted of sectionPageIds) expect(remainingIds).not.toContain(deleted);
      if (kind === "page") {
        await restarted.hierarchy.restoreTrashItem(fixture.pageId);
        expect(
          (await restarted.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[
            MARKDOWN_ID
          ],
        ).toBe("unsaved when deleted");
      }
      expect(
        (await restarted.hierarchy.loadPage(section.manifest.id, survivor.id)).markdown[
          MARKDOWN_ID
        ],
      ).toBe("saved after deletion");
    },
  );

  it("keeps unexpected external page file loss protected", async () => {
    const fixture = await startHost(undefined, { materializeDelayMs: 60_000 });
    const tree = await fixture.hierarchy.createPage(fixture.sectionId, "Survivor");
    const survivor = tree.sections[0]!.pages.at(-1)!;
    const clientValue = client(fixture.url, fixture.projectId, fixture.pageId);
    const other = client(fixture.url, fixture.projectId, survivor.id);
    for (const value of [clientValue, other]) await synced(value);
    const path = canvasPath(fixture);
    const original = await readFile(path);
    await unlink(path);
    try {
      await eventually(() => fixture.synchronization.status().canonicalError !== undefined);
      expect(clientValue.status).toBe("synchronized");
      replacePageContent(other.document, {
        canvas: [markdownRecord()],
        markdown: { [MARKDOWN_ID]: "held until the lost file is restored" },
      });
      const key = `${fixture.projectId}:${survivor.id}`;
      await eventually(() => fixture.synchronization.status().canonical?.[key]?.dirty === true);
      await expect(fixture.synchronization.flushPage(survivor.id)).rejects.toThrow();
      expect((await fixture.hierarchy.loadPage(fixture.sectionId, survivor.id)).canvas).toEqual([]);
      await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await writeFile(path, original);
      await eventually(() => fixture.synchronization.status().canonicalError === undefined);
    }
    await fixture.synchronization.flushPage(survivor.id);
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, survivor.id)).markdown[MARKDOWN_ID],
    ).toBe("held until the lost file is restored");
  });

  it("rescans externally changed hierarchy manifests while the host is open", async () => {
    const fixture = await startHost();
    const tree = await fixture.hierarchy.load();
    const section = tree.sections[0];
    if (section === undefined) throw new Error("Missing fixture section");
    const sectionFile = join(fixture.root, "sections", section.manifest.id, "section.json");
    await writeFile(
      sectionFile,
      serializeCanonicalJson({ ...section.manifest, title: "Edited by Git" }),
      "utf8",
    );
    await eventually(() => (fixture.synchronization.status().hierarchyRevision ?? 0) > 0);
    expect((await fixture.hierarchy.load()).sections[0]?.manifest.title).toBe("Edited by Git");
  });

  it("saves loaded rooms on shutdown while another room fails to load", async () => {
    const fixture = await startHost(undefined, { materializeDelayMs: 60_000 });
    const tree = await fixture.hierarchy.createPage(fixture.sectionId, "Unreadable");
    const unreadable = tree.sections[0]!.pages.at(-1)!;
    const clientValue = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(clientValue);
    replacePageContent(clientValue.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "saved on shutdown" },
    });
    await fixture.synchronization.ready();
    await eventually(
      () =>
        fixture.synchronization.status().canonical?.[`${fixture.projectId}:${fixture.pageId}`]
          ?.dirty === true,
    );
    let failLoad: () => void = () => undefined;
    const loadPage = fixture.hierarchy.loadPage.bind(fixture.hierarchy);
    const loading = vi
      .spyOn(fixture.hierarchy, "loadPage")
      .mockImplementation((sectionId, pageId) =>
        pageId === unreadable.id
          ? new Promise((_resolve, reject) => {
              failLoad = () => reject(new Error("unreadable page"));
            })
          : loadPage(sectionId, pageId),
      );
    client(fixture.url, fixture.projectId, unreadable.id);
    await eventually(() => fixture.synchronization.status().activeRooms === 2);
    await eventually(() => loading.mock.calls.length > 0);
    const stopping = fixture.stop();
    failLoad();
    await stopping;
    expect((await loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID]).toBe(
      "saved on shutdown",
    );
  });

  it("resumes saving once a failed rescan succeeds", async () => {
    const fixture = await startHost();
    const clientValue = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(clientValue);
    vi.spyOn(CanonicalFileWatcher.prototype, "scan").mockRejectedValueOnce(
      new Error("temporary read failure"),
    );
    const manifest = join(fixture.root, "sections", fixture.sectionId, "section.json");
    await utimes(manifest, new Date(), new Date());
    await eventually(
      () => fixture.synchronization.status().canonicalError === "temporary read failure",
    );
    replacePageContent(clientValue.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "saved after recovery" },
    });
    await utimes(manifest, new Date(), new Date());
    await eventually(
      async () =>
        (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[
          MARKDOWN_ID
        ] === "saved after recovery",
    );
    expect(fixture.synchronization.status().canonicalError).toBeUndefined();
  });

  it("debounces rapid synchronized edits and persists the final revision", async () => {
    let calls = 0;
    const save = async (sectionId: string, pageId: string, content: StoredPageContent) => {
      calls += 1;
      const current = await fixturePromise;
      await current.hierarchy.savePageContent(sectionId, pageId, content.canvas, content.markdown);
    };
    const fixturePromise = startHost(save, { materializeDelayMs: 60 });
    const fixture = await fixturePromise;
    const clientValue = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(clientValue);
    replacePageContent(clientValue.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "one" },
    });
    updateMarkdownSource(clientValue.document, MARKDOWN_ID, "two");
    updateMarkdownSource(clientValue.document, MARKDOWN_ID, "three");

    await eventually(async () => {
      try {
        return (
          (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[
            MARKDOWN_ID
          ] === "three"
        );
      } catch {
        return false;
      }
    });
    expect(calls).toBe(1);
  });

  it("reports a failed canonical save instead of claiming the page is saved", async () => {
    let fail = true;
    const save = async (sectionId: string, pageId: string, content: StoredPageContent) => {
      if (fail) throw new Error("injected canonical write failure");
      const current = await fixturePromise;
      await current.hierarchy.savePageContent(sectionId, pageId, content.canvas, content.markdown);
    };
    const fixturePromise = startHost(save);
    const fixture = await fixturePromise;
    const clientValue = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(clientValue);
    replacePageContent(clientValue.document, {
      canvas: [markdownRecord()],
      markdown: { [MARKDOWN_ID]: "unsaved" },
    });
    await eventually(
      () =>
        fixture.synchronization.status().canonical?.[`${fixture.projectId}:${fixture.pageId}`]
          ?.status === "error",
    );
    expect((await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown).toEqual(
      {},
    );
    await expect(fixture.synchronization.flush()).rejects.toThrow(
      "injected canonical write failure",
    );

    fail = false;
    updateMarkdownSource(clientValue.document, MARKDOWN_ID, "saved after retry");
    await eventually(
      () =>
        fixture.synchronization.status().canonical?.[`${fixture.projectId}:${fixture.pageId}`]
          ?.status === "saved",
    );
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID],
    ).toBe("saved after retry");
  });
});

describe("idle host rooms", () => {
  it("releases a clean room after its last client leaves and resumes the same document", async () => {
    const fixture = await startHost(undefined, { idleRoomReleaseMs: 30 });
    await fixture.hierarchy.savePageContent(fixture.sectionId, fixture.pageId, [markdownRecord()], {
      [MARKDOWN_ID]: "first",
    });
    const status = () =>
      fixture.synchronization.status().canonical?.[`${fixture.projectId}:${fixture.pageId}`];
    for (const text of ["second", "third"]) {
      const value = client(fixture.url, fixture.projectId, fixture.pageId);
      await synced(value);
      expect(fixture.synchronization.status().activeRooms).toBe(1);
      updateMarkdownSource(value.document, MARKDOWN_ID, text);
      await eventually(() => status()?.status === "saved" && status()?.dirty === false);
      value.destroy();
      await eventually(() => fixture.synchronization.status().activeRooms === 0);
    }
    const value = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(value);
    expect(materializePageDocument(value.document).markdown[MARKDOWN_ID]).toBe("third");
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID],
    ).toBe("third");
  });

  it("keeps a room with unsaved edits loaded until they are saved", async () => {
    const fixture = await startHost(undefined, {
      idleRoomReleaseMs: 30,
      sharingEnabled: false,
      autosaveIntervalSeconds: 0,
    });
    await fixture.hierarchy.savePageContent(fixture.sectionId, fixture.pageId, [markdownRecord()], {
      [MARKDOWN_ID]: "saved",
    });
    const value = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(value);
    updateMarkdownSource(value.document, MARKDOWN_ID, "unsaved");
    await eventually(
      () =>
        fixture.synchronization.status().canonical?.[`${fixture.projectId}:${fixture.pageId}`]
          ?.dirty === true,
    );
    value.destroy();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(fixture.synchronization.status().activeRooms).toBe(1);
    await fixture.synchronization.flush();
    await eventually(() => fixture.synchronization.status().activeRooms === 0);
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID],
    ).toBe("unsaved");
  });

  it("applies canonical changes made while a room was released", async () => {
    const fixture = await startHost(undefined, { idleRoomReleaseMs: 30 });
    await fixture.hierarchy.savePageContent(fixture.sectionId, fixture.pageId, [markdownRecord()], {
      [MARKDOWN_ID]: "before release",
    });
    const first = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(first);
    first.destroy();
    await eventually(() => fixture.synchronization.status().activeRooms === 0);
    await writeFile(markdownPath(fixture, MARKDOWN_ID), "edited externally");
    await new Promise((resolve) => setTimeout(resolve, 200));

    const second = client(fixture.url, fixture.projectId, fixture.pageId);
    await synced(second);
    expect(materializePageDocument(second.document).markdown[MARKDOWN_ID]).toBe(
      "edited externally",
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      (await fixture.hierarchy.loadPage(fixture.sectionId, fixture.pageId)).markdown[MARKDOWN_ID],
    ).toBe("edited externally");
  });
});

async function startHost(
  materializePage?: (
    sectionId: string,
    pageId: string,
    content: StoredPageContent,
  ) => Promise<void>,
  options: HostTimingOptions = {},
) {
  return launch(await disposableProject(), materializePage, options);
}

async function restartHost(fixture: Awaited<ReturnType<typeof startHost>>) {
  return launch(fixture);
}

async function launch<T extends HostFixtureBase>(
  fixture: T,
  materializePage?: (
    sectionId: string,
    pageId: string,
    content: StoredPageContent,
  ) => Promise<void>,
  options: HostTimingOptions = {},
) {
  const synchronization = new HostSynchronizationService({
    hierarchy: fixture.hierarchy,
    projectId: fixture.projectId,
    projectRoot: fixture.root,
    ...(materializePage === undefined ? {} : { materializePage }),
    ...options,
  });
  await synchronization.ready();
  const server = createHostServer({ hierarchy: fixture.hierarchy, synchronization });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Missing host address");
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    try {
      await synchronization.close();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
  onTestCleanup(stop);
  const url = `ws://127.0.0.1:${address.port}/sync`;
  synchronizationGenerations.set(url, synchronization.status().synchronizationGeneration);
  return {
    ...fixture,
    server,
    synchronization,
    stop,
    url,
  };
}

interface HostFixtureBase {
  readonly root: string;
  readonly session: ProjectSession;
  readonly hierarchy: ProjectHierarchyService;
  readonly sectionId: string;
  readonly pageId: string;
  readonly projectId: string;
}

type HostTimingOptions = Pick<
  HostSynchronizationOptions,
  | "materializeDelayMs"
  | "canonicalRescanDelayMs"
  | "runtimeFlushDelayMs"
  | "runtimeFlushSizeBytes"
  | "sharingEnabled"
  | "clientLimit"
  | "autosaveIntervalSeconds"
  | "idleRoomReleaseMs"
  | "onHealthChange"
  | "onProjectChange"
>;

function client(
  url: string,
  projectId: string,
  pageId: string,
  generation = fixtureSynchronizationGeneration(url),
): PageSyncClient {
  return liveClient({ url, projectId, pageId, synchronizationGeneration: generation });
}

function fixtureSynchronizationGeneration(url: string): string {
  const generation = synchronizationGenerations.get(url);
  if (generation === undefined) throw new Error("Missing fixture synchronization generation");
  return generation;
}

function markdownPath(fixture: HostFixtureBase, objectId: string): string {
  return join(
    fixture.root,
    "sections",
    fixture.sectionId,
    "pages",
    fixture.pageId,
    "markdown",
    `${objectId}.md`,
  );
}

function countUpdateFrames(bytes: Buffer): number {
  let count = 0;
  for (let offset = 0; offset < bytes.length; count += 1) {
    const length = bytes.readUInt32BE(offset);
    offset += 4 + length;
  }
  return count;
}

function canvasPath(fixture: HostFixtureBase): string {
  return join(fixture.root, "sections", fixture.sectionId, "pages", fixture.pageId, "canvas.jsonl");
}
