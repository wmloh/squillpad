import { useCallback, useEffect, useRef, useState } from "react";
import { localIsoDate, type NotebookHierarchy } from "@squillpad/core-model";

import type {
  NotebookDueCard,
  NotebookDueCardsResponse,
  NotebookTask,
  NotebookTasksResponse,
  PageActivityEntry,
  PageActivityResponse,
} from "./app-types";
import { errorMessage, requestJson } from "./host-api";

/** How often an open Home view rechecks page activity and tasks. */
const DASHBOARD_REFRESH_MS = 5_000;

export interface NotebookDashboardData {
  readonly activity: readonly PageActivityEntry[] | undefined;
  readonly tasks: readonly NotebookTask[] | undefined;
  readonly tasksTruncated: boolean;
  /** Overdue and due-soon board cards, judged by this browser's date. */
  readonly dueCards: readonly NotebookDueCard[] | undefined;
  readonly dueCardsTruncated: boolean;
  readonly error: string | undefined;
  /** Tasks being ticked, keyed by `taskKey`. */
  readonly checking: ReadonlySet<string>;
  readonly checkTask: (task: NotebookTask) => Promise<void>;
}

export function taskKey(task: NotebookTask): string {
  return `${task.pageId}:${task.objectId}:${task.line}`;
}

/**
 * Loads page activity and open tasks for the Home view while it is visible, refreshing when the
 * hierarchy changes and on a short interval for edits made elsewhere.
 */
export function useNotebookDashboard(
  hierarchy: NotebookHierarchy | undefined,
  visible: boolean,
): NotebookDashboardData {
  const [activity, setActivity] = useState<readonly PageActivityEntry[]>();
  const [tasks, setTasks] = useState<NotebookTasksResponse>();
  const [dueCards, setDueCards] = useState<NotebookDueCardsResponse>();
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState<ReadonlySet<string>>(new Set());
  const requestRef = useRef(0);
  const projectId = hierarchy?.notebook.projectId;

  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    try {
      const [nextActivity, nextTasks, nextDueCards] = await Promise.all([
        requestJson<PageActivityResponse>("/api/hierarchy/activity", { method: "GET" }),
        requestJson<NotebookTasksResponse>("/api/hierarchy/tasks", { method: "GET" }),
        requestJson<NotebookDueCardsResponse>(`/api/hierarchy/due-cards?today=${localIsoDate()}`, {
          method: "GET",
        }),
      ]);
      if (request !== requestRef.current) return;
      setActivity((current) => sameValue(current, nextActivity.pages) ?? nextActivity.pages);
      setTasks((current) => sameValue(current, nextTasks) ?? nextTasks);
      setDueCards((current) => sameValue(current, nextDueCards) ?? nextDueCards);
      setError(undefined);
    } catch (reason) {
      if (request === requestRef.current) setError(errorMessage(reason));
    }
  }, []);

  useEffect(() => {
    // Another notebook's entries must not linger.
    setActivity(undefined);
    setTasks(undefined);
    setDueCards(undefined);
  }, [projectId]);

  useEffect(() => {
    if (!visible || hierarchy === undefined) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), DASHBOARD_REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      requestRef.current += 1;
    };
  }, [hierarchy, refresh, visible]);

  const checkTask = useCallback(
    async (task: NotebookTask) => {
      const key = taskKey(task);
      setChecking((current) => new Set(current).add(key));
      try {
        const result = await requestJson<{ readonly checked: boolean }>(
          "/api/hierarchy/tasks/check",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(task),
          },
        );
        // Either way the listing is stale: the task is now checked or was changed elsewhere.
        await refresh();
        if (!result.checked) setError("That task changed on its page. The list has been updated.");
      } catch (reason) {
        setError(errorMessage(reason));
      } finally {
        setChecking((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    },
    [refresh],
  );

  return {
    activity,
    tasks: tasks?.tasks,
    tasksTruncated: tasks?.truncated ?? false,
    dueCards: dueCards?.cards,
    dueCardsTruncated: dueCards?.truncated ?? false,
    error,
    checking,
    checkTask,
  };
}

/** Returns `current` when it equals `next`, so unchanged refreshes keep their identity. */
function sameValue<T>(current: T | undefined, next: T): T | undefined {
  return current !== undefined && JSON.stringify(current) === JSON.stringify(next)
    ? current
    : undefined;
}
