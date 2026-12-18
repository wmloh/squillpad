import { describe, expect, it } from "vitest";
import {
  applyTodoCommand,
  clearScheduledTodo,
  nextScheduledTodoClear,
  EMPTY_TODO,
  isTodoData,
  todoArchiveBatches,
  todoStatus,
  todoUndoGroup,
  type TodoCommand,
  type TodoGroup,
} from "./todo.js";

const groupId = "00000000-0000-4000-8000-000000000001";
const id = "00000000-0000-4000-8000-000000000002";
const second = "00000000-0000-4000-8000-000000000003";
const start = "2026-01-01T00:00:00.000Z";
const group = applyTodoCommand(
  EMPTY_TODO,
  { action: "create-group", id: groupId, name: "Personal" },
  start,
);
const created = applyTodoCommand(
  group,
  { action: "create-task", groupId, id, title: "Task", description: "" },
  start,
);

describe("personal task lifecycle", () => {
  it("archives selected tasks and preserves their original identity, attention, and history on reopening", () => {
    const flagged = applyTodoCommand(
      created,
      { action: "attention", groupId, id, attention: true },
      start,
    );
    const done = applyTodoCommand(
      flagged,
      { action: "status", groupId, id, status: "done" },
      start,
    );
    const archived = applyTodoCommand(done, { action: "clear", groupId, ids: [id] }, start);
    const reopened = applyTodoCommand(
      archived,
      { action: "status", groupId, id, status: "pending" },
      start,
    );
    const task = reopened.groups[groupId]!.tasks[id]!;
    expect(todoStatus(task)).toBe("pending");
    expect(task).toMatchObject({
      id,
      createdAt: start,
      attention: true,
      history: [{ kind: "done" }, { kind: "cleared", reason: "manual" }, { kind: "reopened" }],
    });
    expect(isTodoData(reopened)).toBe(true);
    expect(applyTodoCommand(archived, { action: "clear", groupId, ids: [id] }, start)).toBe(
      archived,
    );
  });

  it("groups archived tasks by archive action and names batches by the group's setting", () => {
    let data = applyTodoCommand(
      created,
      { action: "create-task", groupId, id: second, title: "Other", description: "" },
      start,
    );
    for (const [taskId, at] of [
      [id, "2026-12-14T10:00:00.000Z"],
      [second, "2026-12-16T10:00:00.000Z"],
    ] as const) {
      data = applyTodoCommand(data, { action: "status", groupId, id: taskId, status: "done" }, at);
      data = applyTodoCommand(data, { action: "clear", groupId, ids: [taskId] }, at);
    }
    const batches = () => todoArchiveBatches(data.groups[groupId]!, "en-US");
    expect(batches().map((batch) => [batch.number, batch.tasks.map((task) => task.id)])).toEqual([
      [2, [second]],
      [1, [id]],
    ]);
    data = applyTodoCommand(data, { action: "archive-naming", groupId, naming: "week" }, start);
    expect(batches().map((batch) => batch.label)).toEqual([
      "Week 51, 2026 · 2",
      "Week 51, 2026 · 1",
    ]);
    data = applyTodoCommand(data, { action: "archive-naming", groupId, naming: "count" }, start);
    expect(batches().map((batch) => batch.label)).toEqual(["Batch 2", "Batch 1"]);
    expect(isTodoData(data)).toBe(true);
  });

  it("unarchives a batch back to Done without the schedule archiving it again at once", () => {
    let data = applyTodoCommand(
      created,
      {
        action: "schedule",
        groupId,
        schedule: { frequency: "daily", time: "00:00", day: 0, timezone: "UTC" },
      },
      start,
    );
    data = applyTodoCommand(data, { action: "status", groupId, id, status: "done" }, start);
    data = clearScheduledTodo(data, "2026-01-02T01:00:00.000Z");
    expect(todoStatus(data.groups[groupId]!.tasks[id]!)).toBe("archived");
    data = applyTodoCommand(
      data,
      { action: "unarchive", groupId, ids: [id] },
      "2026-01-02T02:00:00.000Z",
    );
    expect(todoStatus(data.groups[groupId]!.tasks[id]!)).toBe("done");
    expect(isTodoData(data)).toBe(true);
    expect(clearScheduledTodo(data, "2026-01-02T03:00:00.000Z")).toBe(data);
    expect(
      todoStatus(clearScheduledTodo(data, "2026-01-03T00:01:00.000Z").groups[groupId]!.tasks[id]!),
    ).toBe("archived");
    expect(applyTodoCommand(data, { action: "unarchive", groupId, ids: [id] }, start)).toBe(data);
  });

  it("keeps in-progress marks on pending tasks only", () => {
    const working = applyTodoCommand(
      created,
      { action: "working", groupId, id, working: true },
      start,
    );
    expect(working.groups[groupId]!.tasks[id]!.working).toBe(true);
    expect(isTodoData(working)).toBe(true);
    const done = applyTodoCommand(
      working,
      { action: "status", groupId, id, status: "done" },
      start,
    );
    expect(done.groups[groupId]!.tasks[id]).not.toHaveProperty("working");
    expect(() =>
      applyTodoCommand(done, { action: "working", groupId, id, working: true }, start),
    ).toThrow(/pending/);
  });

  it("undoes and redoes a command only while the group still matches the expected state", () => {
    const command: TodoCommand = { action: "status", groupId, id, status: "done" };
    const done = applyTodoCommand(created, command, start);
    const target = todoUndoGroup(command, created.groups[groupId], done.groups[groupId]);
    const restore = (group: TodoGroup | undefined, expected: TodoGroup | undefined) =>
      ({
        action: "restore-group",
        groupId,
        group: group ?? null,
        expected: expected ?? null,
      }) as const;
    const undone = applyTodoCommand(done, restore(target, done.groups[groupId]), start);
    expect(undone).toEqual(created);
    expect(
      applyTodoCommand(undone, restore(done.groups[groupId], target), start).groups[groupId],
    ).toEqual(done.groups[groupId]);
    expect(() => applyTodoCommand(created, restore(target, done.groups[groupId]), start)).toThrow(
      /changed elsewhere/,
    );
    const removed = applyTodoCommand(group, restore(undefined, group.groups[groupId]), start);
    expect(removed.groups).toEqual({});
    expect(() =>
      applyTodoCommand(removed, restore({ ...target!, id: second }, undefined), start),
    ).toThrow(/Invalid/);
  });

  it("catches up a monthly timezone schedule and leaves tasks completed after the boundary", () => {
    const scheduled = applyTodoCommand(
      created,
      {
        action: "schedule",
        groupId,
        schedule: { frequency: "monthly", day: 31, time: "08:00", timezone: "Asia/Kuala_Lumpur" },
      },
      start,
    );
    const done = applyTodoCommand(
      scheduled,
      { action: "status", groupId, id, status: "done" },
      "2026-01-25T00:00:00.000Z",
    );
    const another = applyTodoCommand(
      done,
      { action: "create-task", groupId, id: second, title: "Second", description: "" },
      "2026-02-28T01:00:00.000Z",
    );
    const both = applyTodoCommand(
      another,
      { action: "status", groupId, id: second, status: "done" },
      "2026-02-28T01:00:00.000Z",
    );
    expect(nextScheduledTodoClear(done, Date.parse("2026-01-30T23:00:00.000Z"))).toBe(
      Date.parse("2026-01-31T00:00:00.000Z"),
    );
    expect(nextScheduledTodoClear(both, Date.parse("2026-03-01T00:00:00.000Z"))).toBe(
      Date.parse("2026-03-01T00:00:00.000Z"),
    );
    const cleared = clearScheduledTodo(both, "2026-03-01T00:00:00.000Z");
    expect(nextScheduledTodoClear(cleared, Date.parse("2026-03-01T00:00:00.000Z"))).toBe(
      Date.parse("2026-03-31T00:00:00.000Z"),
    );
    expect(todoStatus(cleared.groups[groupId]!.tasks[id]!)).toBe("archived");
    expect(todoStatus(cleared.groups[groupId]!.tasks[second]!)).toBe("done");
    expect(clearScheduledTodo(cleared, "2026-03-01T00:01:00.000Z")).toBe(cleared);
  });

  it("uses real instants around a repeated daylight saving hour", () => {
    const scheduled = applyTodoCommand(
      created,
      {
        action: "schedule",
        groupId,
        schedule: { frequency: "daily", day: 0, time: "01:30", timezone: "America/New_York" },
      },
      "2026-11-01T04:00:00.000Z",
    );
    const done = applyTodoCommand(
      scheduled,
      { action: "status", groupId, id, status: "done" },
      "2026-11-01T05:15:00.000Z",
    );
    expect(
      nextScheduledTodoClear(scheduled, Date.parse("2026-11-01T04:00:00.000Z")),
    ).toBeUndefined();
    expect(nextScheduledTodoClear(done, Date.parse("2026-11-01T05:29:00.000Z"))).toBe(
      Date.parse("2026-11-01T05:30:00.000Z"),
    );
    const before = clearScheduledTodo(done, "2026-11-01T05:29:00.000Z");
    expect(todoStatus(before.groups[groupId]!.tasks[id]!)).toBe("done");
    const caughtUp = clearScheduledTodo(done, "2026-11-01T06:15:00.000Z");
    expect(todoStatus(caughtUp.groups[groupId]!.tasks[id]!)).toBe("archived");
  });
});
