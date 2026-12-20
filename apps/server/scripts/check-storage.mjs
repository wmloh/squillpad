import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { DEFAULT_PROFILE_SETTINGS } from "@squillpad/core-model";
import {
  createProject,
  openProject,
  FileSystemProjectStorage,
  ProfileSettingsStore,
} from "@squillpad/storage";
import { AuthenticationService } from "../dist/authentication.js";
import { CanonicalFileWatcher } from "../dist/live/canonical-file-watcher.js";

async function interrupt(root, action, targetId, objectId) {
  const session = await openProject(root);
  const [sourceId] = (await session.loadNotebook()).sectionIds;
  const source = await session.loadSection(sourceId);
  const [pageId] = source.pageIds;
  let applied = 0;
  const storage = new FileSystemProjectStorage(root, {
    beforeOperationStep({ phase }) {
      // Exit with one replacement on disk, a committed journal and a held project lock.
      if (phase === "apply" && ++applied === 2) process.exit(73);
    },
  });
  if (action === "move") {
    const target = await session.loadSection(targetId);
    await storage.movePage({ ...source, pageIds: [] }, { ...target, pageIds: [pageId] }, pageId);
  } else {
    const page = await session.loadPage(sourceId, pageId);
    await storage.savePage(sourceId, {
      manifest: { ...page.manifest, title: "Recovered" },
      canvas: [
        {
          kind: "markdown",
          id: objectId,
          position: [1, 2],
          z: 1,
          width: 400,
          height: 200,
          source: `markdown/${objectId}.md`,
        },
      ],
      markdown: { [objectId]: "Preserved\n" },
    });
  }
  assert.fail("Missing interruption");
}

async function check(directory) {
  const root = join(directory, "Café & notes");
  let session = await createProject(root);
  const notebook = await session.loadNotebook();
  const [sourceId] = notebook.sectionIds;
  const source = await session.loadSection(sourceId);
  const [pageId] = source.pageIds;
  const targetId = randomUUID();
  const objectId = randomUUID();
  await session.saveSection({ ...source, id: targetId, title: "Target", pageIds: [] });
  await session.saveNotebook({ ...notebook, sectionIds: [sourceId, targetId] });
  const alias = process.platform === "win32" ? join(directory, "CAFÉ & NOTES") : root;
  await assert.rejects(openProject(alias), { code: "project-locked" });
  await session.close();

  const events = [];
  const watcher = new CanonicalFileWatcher({
    projectRoot: root,
    rescanDelayMs: 10,
    isActive: () => true,
    onEvent: () => {},
    onRescanDue: () => events.push(true),
    onWatchError: (_directory, message) => {
      throw new Error(message);
    },
  });
  async function scan(path) {
    for (let i = 0; i < 100; i++) {
      await delay(25);
      if (!events.length) continue;
      events.length = 0;
      const result = await watcher.scan(watcher.beginRescan());
      watcher.accept(result.current);
      watcher.finishRescan();
      if (result.changed.includes(path)) return;
    }
    assert.fail("No watcher invalidation for " + path);
  }
  await watcher.start();
  try {
    for (const action of ["save", "move"]) {
      const child = spawnSync(
        process.execPath,
        [...process.execArgv, import.meta.filename, "interrupt", root, action, targetId, objectId],
        { encoding: "utf8", timeout: 15000 },
      );
      assert.equal(child.status, 73, child.stderr || child.error?.message);
      const attempts = await Promise.allSettled([
        openProject(root),
        openProject(alias),
        openProject(root),
      ]);
      const winners = attempts.filter((result) => result.status === "fulfilled");
      assert.equal(winners.length, 1, attempts.map((result) => result.reason).join("\n"));
      session = winners[0].value;
      const id = action === "save" ? sourceId : targetId;
      const page = await session.loadPage(id, pageId);
      assert.equal(page.manifest.title, "Recovered");
      assert.equal(page.markdown[objectId], "Preserved\n");
      assert.deepEqual(
        (await session.loadSection(sourceId)).pageIds,
        action === "save" ? [pageId] : [],
      );
      assert.deepEqual(
        (await session.loadSection(targetId)).pageIds,
        action === "move" ? [pageId] : [],
      );
      await session.close();
      await scan(`sections/${id}/pages/${pageId}/page.json`);
    }
    const path = `sections/${targetId}/pages/${pageId}/markdown/${objectId}.md`;
    await writeFile(join(root, path), "External\n");
    await scan(path);
    await writeFile(join(root, "replacement.tmp"), "Replaced\n");
    await rename(join(root, "replacement.tmp"), join(root, path));
    await scan(path);
    if (process.platform === "win32") {
      const upper = join(root, path.toUpperCase());
      await rename(join(root, path), upper);
      await writeFile(upper, "Case alias\n");
      await scan(path);
      await rename(upper, join(root, path));
    }
  } finally {
    watcher.close();
  }

  const profiles = await ProfileSettingsStore.open(root);
  const auth = await AuthenticationService.open(root, undefined, profiles);
  await assert.rejects(auth.register("AUX.work", "test"), /Windows reserves/);
  const token = await auth.register("alice", "test");
  await profiles.save("alice", { ...DEFAULT_PROFILE_SETTINGS, toolbarHeight: 72 });
  const reopened = await ProfileSettingsStore.open(root);
  assert.equal(reopened.get("alice").toolbarHeight, 72);
  const next = await AuthenticationService.open(root, undefined, reopened);
  assert.ok(next.acceptsCredential(token));
  await next.login("alice", "test");
  const runtime = join(root, ".squillpad-runtime");
  const credentials = join(runtime, "auth", "credentials.json");
  const original = await readFile(credentials);
  await link(credentials, join(directory, "copy"));
  await assert.rejects(next.register("other", "test"), /without links/);
  assert.deepEqual(await readFile(credentials), original);
  await mkdir(join(directory, "outside"));
  await rename(join(runtime, "auth"), join(runtime, "old"));
  await symlink(
    join(directory, "outside"),
    join(runtime, "auth"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(AuthenticationService.open(root), /real directory/);
}

if (process.argv[2] === "interrupt") await interrupt(...process.argv.slice(3));
else {
  const directory = await mkdtemp(join(tmpdir(), "squillpad-check-"));
  try {
    await check(directory);
    console.log("Storage and authentication checks passed on", process.platform, process.version);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
