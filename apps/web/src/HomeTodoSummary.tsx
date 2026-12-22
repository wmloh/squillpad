import { useEffect, useRef, useState } from "react";
import {
  findTagTokens,
  orderedTodoGroups,
  todoStatus,
  type TodoData,
  type TodoTask,
} from "@squillpad/core-model";

import { errorMessage, requestJson } from "./host-api";

/** Pending tasks marked working or needing attention that Home lists. */
const FOCUS_MAX = 6;

export interface TodoGroupSummary {
  readonly id: string;
  readonly name: string;
  readonly pending: number;
  readonly done: number;
}

export interface TodoFocusTask {
  readonly groupId: string;
  readonly groupName: string;
  readonly id: string;
  readonly title: string;
  readonly attention: boolean;
  readonly working: boolean;
}

export interface TodoSummary {
  readonly groups: readonly TodoGroupSummary[];
  /** Working tasks first, then those needing attention, oldest first within each. */
  readonly focus: readonly TodoFocusTask[];
  /** Focus tasks beyond the listed ones. */
  readonly moreFocus: number;
}

const byCreation = (
  a: { readonly createdAt: string; readonly id: string },
  b: { readonly createdAt: string; readonly id: string },
) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/** Counts and focus tasks in the To-Do workspace's group order; archived tasks are left out. */
export function summarizeTodo(data: TodoData): TodoSummary {
  const groups: TodoGroupSummary[] = [];
  const focus: (TodoFocusTask & { readonly task: TodoTask })[] = [];
  for (const group of orderedTodoGroups(data)) {
    let pending = 0;
    let done = 0;
    for (const task of Object.values(group.tasks)) {
      const status = todoStatus(task);
      if (status === "done") done += 1;
      if (status !== "pending") continue;
      pending += 1;
      if (task.working === true || task.attention) {
        focus.push({
          groupId: group.id,
          groupName: group.name,
          id: task.id,
          title: task.title,
          attention: task.attention,
          working: task.working === true,
          task,
        });
      }
    }
    groups.push({ id: group.id, name: group.name, pending, done });
  }
  focus.sort((a, b) => Number(b.working) - Number(a.working) || byCreation(a.task, b.task));
  return {
    groups,
    focus: focus.slice(0, FOCUS_MAX).map(({ task: _task, ...item }) => item),
    moreFocus: Math.max(0, focus.length - FOCUS_MAX),
  };
}

/** Task text with `{{tag:target}}` tokens shown as `#target`, since Home renders no chips. */
export function plainTodoTitle(title: string): string {
  const tokens = findTagTokens(title);
  let result = "";
  let cursor = 0;
  for (const token of tokens) {
    result += `${title.slice(cursor, token.start)}#${title.slice(token.start + "{{tag:".length, token.end - 2)}`;
    cursor = token.end;
  }
  return result + title.slice(cursor);
}

export interface HomeTodoData {
  readonly todo: TodoData | undefined;
  readonly error: string | undefined;
}

/** Loads the profile's tasks while Home shows them, again after each To-Do event. */
export function useHomeTodo(
  username: string | undefined,
  enabled: boolean,
  refreshRevision?: number,
): HomeTodoData {
  const [todo, setTodo] = useState<TodoData>();
  const [error, setError] = useState<string>();
  const requestRef = useRef(0);

  useEffect(() => {
    setTodo(undefined);
    setError(undefined);
  }, [username]);

  useEffect(() => {
    if (!enabled || username === undefined) return;
    const request = ++requestRef.current;
    void requestJson<{ todo: TodoData }>(
      `/api/profile/todo?username=${encodeURIComponent(username)}`,
      { method: "GET" },
    ).then(
      (result) => {
        if (request !== requestRef.current) return;
        setTodo((current) =>
          JSON.stringify(current) === JSON.stringify(result.todo) ? current : result.todo,
        );
        setError(undefined);
      },
      (reason: unknown) => {
        if (request === requestRef.current) setError(errorMessage(reason));
      },
    );
    return () => {
      requestRef.current += 1;
    };
  }, [enabled, refreshRevision, username]);

  return { todo, error };
}

export function HomeTodoSummary({
  data,
  disabled,
  onOpenTodo,
}: {
  readonly data: HomeTodoData;
  readonly disabled: boolean;
  /** Opens the To-Do workspace, on `groupId` when given. */
  readonly onOpenTodo: (groupId?: string) => void;
}) {
  const summary = data.todo === undefined ? undefined : summarizeTodo(data.todo);
  const pending = summary?.groups.reduce((total, group) => total + group.pending, 0) ?? 0;
  return (
    <section className="notebook-home__panel notebook-home__todo" aria-label="To-Do summary">
      <h2 className="notebook-home__panel-heading">
        <button
          type="button"
          className="notebook-home__todo-heading"
          disabled={disabled}
          aria-label="Open To-Do"
          title="Open To-Do"
          onClick={() => onOpenTodo()}
        >
          To-Do
        </button>
        {pending > 0 && (
          <span className="notebook-home__count" aria-label={`${pending} pending`}>
            {pending}
          </span>
        )}
      </h2>
      {summary === undefined ? (
        <p className="notebook-home__empty" role={data.error === undefined ? undefined : "status"}>
          {data.error ?? "Loading tasks…"}
        </p>
      ) : summary.groups.length === 0 ? (
        <p className="notebook-home__empty">Task groups you create in To-Do appear here.</p>
      ) : (
        <>
          <ul className="notebook-home__list" aria-label="Task groups">
            {summary.groups.map((group) => (
              <li key={group.id}>
                <button
                  type="button"
                  className="notebook-home__page"
                  disabled={disabled}
                  title={`Open ${group.name} in To-Do`}
                  onClick={() => onOpenTodo(group.id)}
                >
                  <span className="notebook-home__page-title">{group.name}</span>
                  <span className="notebook-home__page-detail">
                    {group.pending} pending · {group.done} done
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {summary.focus.length > 0 && (
            <>
              <h3 className="notebook-home__todo-subheading">In focus</h3>
              <ul className="notebook-home__list" aria-label="Tasks in focus">
                {summary.focus.map((task) => {
                  const title = plainTodoTitle(task.title);
                  return (
                    <li key={`${task.groupId}:${task.id}`}>
                      <button
                        type="button"
                        className="notebook-home__page"
                        disabled={disabled}
                        title={`${title} in ${task.groupName}`}
                        onClick={() => onOpenTodo(task.groupId)}
                      >
                        <span className="notebook-home__page-title">{title}</span>
                        <span className="notebook-home__todo-marks">
                          {task.working && (
                            <span className="notebook-home__todo-mark is-working">Working</span>
                          )}
                          {task.attention && (
                            <span className="notebook-home__todo-mark is-attention">Attention</span>
                          )}
                        </span>
                        <span className="notebook-home__page-detail">{task.groupName}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {summary.moreFocus > 0 && (
                <p className="notebook-home__empty">{summary.moreFocus} more in To-Do</p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
