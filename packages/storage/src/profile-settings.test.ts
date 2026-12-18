import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_PROFILE_SETTINGS } from "@squillpad/core-model";

import { ProfileSettingsStore } from "./profile-settings.js";
import { removeTemporaryDirectories, temporaryDirectory } from "./test-support.js";

afterEach(removeTemporaryDirectories);

describe("profile settings store", () => {
  it("persists one validated settings-only file per profile and reloads it", async () => {
    const root = await temporaryDirectory("squillpad-profile-settings-");
    const store = await ProfileSettingsStore.open(root);
    const settings = {
      ...DEFAULT_PROFILE_SETTINGS,
      application: { theme: "dark" as const, pageBackground: "ruled" as const },
      toolbarHeight: 72,
    };

    await expect(store.save("alice", settings)).resolves.toEqual(settings);
    const source = await readFile(join(root, "profiles", "alice.json"), "utf8");
    expect(source).toContain('"username": "alice"');
    expect(source).not.toContain("password");
    expect(source).not.toContain("session");

    const reopened = await ProfileSettingsStore.open(root);
    expect(reopened.get("alice")).toEqual(settings);
    expect(reopened.list()).toMatchObject([{ username: "alice", settings }]);
  });

  it("persists favorite pages and keeps them when profile settings are imported", async () => {
    const root = await temporaryDirectory("squillpad-profile-settings-");
    const store = await ProfileSettingsStore.open(root);
    const favoritePageIds = ["7d9b3c2e-4f1a-4b6c-8d2e-1a2b3c4d5e6f"];
    const homeBoardPins = [
      {
        pageId: favoritePageIds[0]!,
        boardId: "0f1e2d3c-4b5a-4968-8776-655443322110",
        filter: { text: "", priority: "5" as const },
      },
    ];
    await store.save("alice", { ...DEFAULT_PROFILE_SETTINGS, favoritePageIds, homeBoardPins });

    const merged = await store.merge("alice", {
      ...DEFAULT_PROFILE_SETTINGS,
      toolbarHeight: 60,
      favoritePageIds: ["0f1e2d3c-4b5a-4968-8776-655443322110"],
      homeBoardPins: [],
    });

    expect(merged).toMatchObject({ toolbarHeight: 60, favoritePageIds, homeBoardPins });
    expect((await ProfileSettingsStore.open(root)).get("alice")).toMatchObject({
      favoritePageIds,
      homeBoardPins,
    });
  });

  it("keeps profile updates out while a repository snapshot owns the store", async () => {
    const root = await temporaryDirectory("squillpad-profile-settings-");
    const store = await ProfileSettingsStore.open(root);
    const release = await store.beginRepositoryOperation();
    await expect(store.save("alice", DEFAULT_PROFILE_SETTINGS)).rejects.toThrow(
      "Repository snapshot operation in progress",
    );
    release();
    await expect(store.save("alice", DEFAULT_PROFILE_SETTINGS)).resolves.toEqual(
      DEFAULT_PROFILE_SETTINGS,
    );
  });

  it("preserves private tasks across preference writes, imports and reopening", async () => {
    const root = await temporaryDirectory("squillpad-profile-settings-");
    const store = await ProfileSettingsStore.open(root);
    const groupId = "00000000-0000-4000-8000-000000000001";
    await store.updateTodo("alice", { action: "create-group", id: groupId, name: "Private" });
    const tasks = await store.updateTodo("alice", {
      action: "create-task",
      groupId,
      id: "00000000-0000-4000-8000-000000000002",
      title: "Task",
      description: "",
    });
    await store.save("alice", { ...DEFAULT_PROFILE_SETTINGS, toolbarHeight: 56 });
    await store.merge("alice", DEFAULT_PROFILE_SETTINGS);
    expect(await store.updateTodo("bob")).toEqual({ groups: {} });
    const reopened = await ProfileSettingsStore.open(root);
    expect(await reopened.updateTodo("alice")).toEqual(tasks);
  });

  it("rewrites task descriptions in every profile and announces only changed ones", async () => {
    const root = await temporaryDirectory("squillpad-profile-settings-");
    const store = await ProfileSettingsStore.open(root);
    const groupId = "00000000-0000-4000-8000-000000000001";
    for (const [username, description] of [
      ["alice", "See {{tag:guide/intro}}"],
      ["bob", "Nothing to change"],
    ] as const) {
      await store.updateTodo(username, { action: "create-group", id: groupId, name: "Tasks" });
      await store.updateTodo(username, {
        action: "create-task",
        groupId,
        id: "00000000-0000-4000-8000-000000000002",
        title: "Task",
        description,
      });
    }
    const changed: string[] = [];
    store.onChange((username, domain) => changed.push(`${username}:${domain}`));
    const failed = await store.rewriteTodoDescriptions((description) =>
      description.includes("guide/") ? description.replace("guide/", "handbook/") : undefined,
    );
    expect(failed).toEqual([]);
    expect(changed).toEqual(["alice:todo"]);
    const reopened = await ProfileSettingsStore.open(root);
    const task = (username: string) =>
      reopened.get(username)?.todo?.groups[groupId]?.tasks["00000000-0000-4000-8000-000000000002"];
    expect(task("alice")?.description).toBe("See {{tag:handbook/intro}}");
    expect(task("bob")?.description).toBe("Nothing to change");
  });

  it("loads legacy profile files with the default arrow-key pan speed", async () => {
    const root = await temporaryDirectory("squillpad-profile-settings-");
    await mkdir(join(root, "profiles"));
    const legacySettings = { ...DEFAULT_PROFILE_SETTINGS };
    delete legacySettings.keyboardPanSpeedMultiplier;
    await writeFile(
      join(root, "profiles", "alice.json"),
      JSON.stringify({ schemaVersion: 1, username: "alice", settings: legacySettings }),
      "utf8",
    );

    const store = await ProfileSettingsStore.open(root);

    expect(store.get("alice")).toEqual(DEFAULT_PROFILE_SETTINGS);
  });
});
