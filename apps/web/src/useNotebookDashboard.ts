import { useCallback, useEffect, useRef, useState } from "react";
import { homeBoardPinKey, type HomeBoardPin, type NotebookHierarchy } from "@squillpad/core-model";

import type {
  NotebookPinnedBoard,
  NotebookPinnedBoardsResponse,
  PageActivityEntry,
  PageActivityResponse,
} from "./app-types";
import { errorMessage, requestJson } from "./host-api";

const DASHBOARD_REFRESH_MS = 5_000;

export interface NotebookDashboardData {
  readonly activity: readonly PageActivityEntry[] | undefined;
  readonly boards: readonly NotebookPinnedBoard[] | undefined;
  readonly error: string | undefined;
}

/** Refreshes activity and only the boards the viewer has pinned while Home is visible. */
export function useNotebookDashboard(
  hierarchy: NotebookHierarchy | undefined,
  visible: boolean,
  pins: readonly HomeBoardPin[],
): NotebookDashboardData {
  const [activity, setActivity] = useState<readonly PageActivityEntry[]>();
  const [boards, setBoards] = useState<readonly NotebookPinnedBoard[]>();
  const [error, setError] = useState<string>();
  const requestRef = useRef(0);
  const projectId = hierarchy?.notebook.projectId;
  const query = new URLSearchParams(pins.map((pin) => ["pin", homeBoardPinKey(pin)])).toString();

  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    try {
      const [nextActivity, nextBoards] = await Promise.all([
        requestJson<PageActivityResponse>("/api/hierarchy/activity", { method: "GET" }),
        query.length === 0
          ? Promise.resolve({ boards: [] })
          : requestJson<NotebookPinnedBoardsResponse>(`/api/hierarchy/pinned-boards?${query}`, {
              method: "GET",
            }),
      ]);
      if (request !== requestRef.current) return;
      setActivity((current) => sameValue(current, nextActivity.pages));
      setBoards((current) => sameValue(current, nextBoards.boards));
      setError(undefined);
    } catch (reason) {
      if (request === requestRef.current) setError(errorMessage(reason));
    }
  }, [query]);

  useEffect(() => {
    setActivity(undefined);
    setBoards(undefined);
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

  return { activity, boards, error };
}

function sameValue<T>(current: T | undefined, next: T): T {
  return current !== undefined && JSON.stringify(current) === JSON.stringify(next) ? current : next;
}
