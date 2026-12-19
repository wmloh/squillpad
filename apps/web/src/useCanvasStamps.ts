import { useEffect, useMemo, useRef, useState } from "react";
import {
  isCanvasStamp,
  readCanvasStamps,
  type CanvasStamp,
  type NotebookHierarchy,
} from "@squillpad/core-model";
import type { CanvasStampServices } from "@squillpad/ui";
import type { HierarchyCommand } from "./app-types";

function loadTemporary(key: string): readonly CanvasStamp[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value.filter(isCanvasStamp) : [];
  } catch {
    return [];
  }
}

export function useCanvasStamps(
  hierarchy: NotebookHierarchy | undefined,
  command: (value: HierarchyCommand) => Promise<void>,
  reportError: (message: string) => void,
): CanvasStampServices {
  const key = `squillpad:canvas-stamps:${hierarchy?.notebook.projectId ?? ""}`;
  const metadata = hierarchy?.notebook.settings.metadata;
  const permanent = useMemo(() => readCanvasStamps(metadata ?? {}), [metadata]);
  const loaded = useMemo(() => ({ key, temporary: loadTemporary(key) }), [key]);
  const [state, setState] = useState(loaded);
  const current = state.key === key ? state : loaded;
  const currentRef = useRef(current);
  currentRef.current = current;
  const [open, setOpen] = useState(false);
  const [grouped, setGrouped] = useState(false);
  const [pending, setPending] = useState(false);

  const update = (temporary: readonly CanvasStamp[]) => {
    if (currentRef.current.key !== key) return;
    const next = { key, temporary };
    currentRef.current = next;
    setState(next);
    try {
      sessionStorage.setItem(key, JSON.stringify(temporary));
    } catch {
      reportError(
        "Temporary stamps could not be saved for reload. They are still available in this tab.",
      );
    }
  };

  // Remove the temporary copy only when the host confirms the permanent record.
  useEffect(() => {
    const temporary = currentRef.current.temporary;
    const remaining = temporary.filter((stamp) => !permanent.some(({ id }) => id === stamp.id));
    if (remaining.length !== temporary.length) update(remaining);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, permanent]);

  const mutate = async (value: HierarchyCommand) => {
    setPending(true);
    try {
      await command(value);
    } finally {
      setPending(false);
    }
  };

  return {
    permanent,
    temporary: current.temporary.filter((stamp) => !permanent.some(({ id }) => id === stamp.id)),
    open,
    setOpen,
    grouped,
    setGrouped,
    pending,
    capture: (stamp) => {
      update([...currentRef.current.temporary, stamp]);
      setOpen(true);
    },
    promote: (stamp) => void mutate({ action: "save-canvas-stamp", stamp }),
    remove: (id, temporary) => {
      if (temporary) update(currentRef.current.temporary.filter((stamp) => stamp.id !== id));
      else void mutate({ action: "delete-canvas-stamp", stampId: id });
    },
  };
}
