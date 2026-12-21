import { describe, expect, it } from "vitest";

import type { TodoData, TodoTask } from "@squillpad/core-model";

import { plainTodoTitle, summarizeTodo } from "./HomeTodoSummary";

const task = (
  id: string,
  createdAt: string,
  extra: Partial<TodoTask> & { readonly last?: TodoTask["history"][number]["kind"] } = {},
): TodoTask => {
  const { last, ...rest } = extra;
  return {
    id,
    title: `Task ${id}`,
    description: "",
    attention: false,
    createdAt,
    history: last === undefined ? [] : [{ kind: last, at: createdAt }],
    ...rest,
  };
};

describe("summarizeTodo", () => {
  it("counts groups in creation order and lists working, then attention, pending tasks", () => {
    const data: TodoData = {
      groups: {
        b: {
          id: "b",
          name: "Later group",
          createdAt: "2026-02-01T00:00:00.000Z",
          tasks: {
            w: task("w", "2026-02-03T00:00:00.000Z", { working: true }),
            flaggedDone: task("flaggedDone", "2026-02-02T00:00:00.000Z", {
              attention: true,
              last: "done",
            }),
          },
        },
        a: {
          id: "a",
          name: "First group",
          createdAt: "2026-01-01T00:00:00.000Z",
          tasks: {
            p: task("p", "2026-01-02T00:00:00.000Z"),
            f: task("f", "2026-01-03T00:00:00.000Z", { attention: true }),
            d: task("d", "2026-01-04T00:00:00.000Z", { last: "done" }),
            x: task("x", "2026-01-05T00:00:00.000Z", { attention: true, last: "cleared" }),
          },
        },
      },
    };
    const summary = summarizeTodo(data);
    expect(summary.groups).toEqual([
      { id: "a", name: "First group", pending: 2, done: 1 },
      { id: "b", name: "Later group", pending: 1, done: 1 },
    ]);
    expect(summary.focus.map(({ id }) => id)).toEqual(["w", "f"]);
    expect(summary.focus[0]).toMatchObject({ groupId: "b", working: true, attention: false });
    expect(summary.moreFocus).toBe(0);
  });

  it("limits the focus list and counts the rest", () => {
    const tasks = Object.fromEntries(
      Array.from({ length: 8 }, (_, index) => [
        `t${index}`,
        task(`t${index}`, `2026-01-0${index + 1}T00:00:00.000Z`, { attention: true }),
      ]),
    );
    const summary = summarizeTodo({
      groups: { g: { id: "g", name: "G", createdAt: "2026-01-01T00:00:00.000Z", tasks } },
    });
    expect(summary.focus).toHaveLength(6);
    expect(summary.moreFocus).toBe(2);
  });
});

describe("plainTodoTitle", () => {
  it("shows tag tokens as plain references", () => {
    expect(plainTodoTitle("Review {{tag:notes/intro}} today")).toBe("Review #notes/intro today");
    expect(plainTodoTitle("No tags")).toBe("No tags");
  });
});
