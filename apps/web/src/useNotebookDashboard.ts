import { useCallback, useEffect, useRef, useState } from "react";
import { homeBoardPinKey, type HomeBoardPin, type NotebookHierarchy } from "@squillpad/core-model";

import type {
  NotebookPinnedBoard,
  NotebookPinnedBoardsResponse,
  PageActivityEntry,
  PageActivityResponse,
} from "./app-types";
import { errorMessage, isRepositoryOperationInProgress, requestJson } from "./host-api";

/** Delay before Home retries while a snapshot operation pauses notebook requests. */
const SNAPSHOT_RETRY_MS = 1_000;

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
  refreshRevision?: number,
): NotebookDashboardData {
  const [activity, setActivity] = useState<readonly PageActivityEntry[]>();
  const [boards, setBoards] = useState<readonly NotebookPinnedBoard[]>();
  const [error, setError] = useState<string>();
  const requestRef = useRef(0);
  const retryTimerRef = useRef<number | undefined>(undefined);
  const projectId = hierarchy?.notebook.projectId;
  const query = new URLSearchParams(pins.map((pin) => ["pin", homeBoardPinKey(pin)])).toString();

  const refresh = useCallback(async (): Promise<void> => {
    const request = ++requestRef.current;
    window.clearTimeout(retryTimerRef.current);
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
      if (request !== requestRef.current) return;
      // Keep the current dashboard while snapshot work briefly pauses notebook requests.
      if (isRepositoryOperationInProgress(reason)) {
        retryTimerRef.current = window.setTimeout(() => void refresh(), SNAPSHOT_RETRY_MS);
        return;
      }
      setError(errorMessage(reason));
    }
  }, [query]);

  useEffect(() => {
    setActivity(undefined);
    setBoards(undefined);
  }, [projectId]);

  useEffect(() => {
    if (!visible || projectId === undefined) return;
    const timer = window.setTimeout(() => void refresh(), 75);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(retryTimerRef.current);
      requestRef.current += 1;
    };
  }, [projectId, refresh, refreshRevision, visible]);

  return { activity, boards, error };
}

function sameValue<T>(current: T | undefined, next: T): T {
  return current !== undefined && JSON.stringify(current) === JSON.stringify(next) ? current : next;
}
