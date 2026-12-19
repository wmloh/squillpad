import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createTagLookup, type TagLookup, type TagRegistrySnapshot } from "@squillpad/core-model";
import type { TagRegistryServices } from "@squillpad/ui";

import { requestJson } from "./host-api";

/**
 * Loads the host tag registry while a consumer retains it, and again after each `tags` project
 * event. Without consumers it makes no requests, so the host builds its index only when tags are
 * in use.
 */
export function useTagRegistry(
  projectId: string | undefined,
  refreshRevision: number | undefined,
): TagRegistryServices {
  const [lookup, setLookup] = useState<TagLookup>();
  const [retained, setRetained] = useState(0);
  const requestRef = useRef(0);

  const retain = useCallback(() => {
    setRetained((count) => count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      setRetained((count) => count - 1);
    };
  }, []);

  useEffect(() => {
    setLookup(undefined);
  }, [projectId]);

  const active = retained > 0 && projectId !== undefined;
  useEffect(() => {
    if (!active) return;
    const request = ++requestRef.current;
    requestJson<TagRegistrySnapshot>("/api/hierarchy/tags", { method: "GET" })
      .then((snapshot) => {
        if (request !== requestRef.current) return;
        setLookup((current) =>
          current?.revision === snapshot.revision ? current : createTagLookup(snapshot),
        );
      })
      // A failed load keeps the previous registry; the next event or retain tries again.
      .catch(() => undefined);
    return () => {
      requestRef.current += 1;
    };
  }, [active, projectId, refreshRevision]);

  return useMemo(() => ({ lookup, retain }), [lookup, retain]);
}
