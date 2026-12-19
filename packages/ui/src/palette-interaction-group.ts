import { useRef } from "react";

let nextPaletteGroupId = 0;

/**
 * Groups the many change events of one slider drag or key hold into a single undo step. Call
 * `begin` on pointer or key down and `end` on release; `group` names the step for a change.
 */
export function usePaletteInteractionGroup(prefix: string) {
  const groupRef = useRef<string | undefined>(undefined);
  const begin = () => {
    groupRef.current ??= `${prefix}-${++nextPaletteGroupId}`;
    return groupRef.current;
  };
  const end = () => {
    groupRef.current = undefined;
  };
  /** The group for one change; a change outside a drag or key hold gets its own step. */
  const group = () => {
    const started = groupRef.current === undefined;
    const id = begin();
    if (started) end();
    return id;
  };
  return { begin, end, group };
}
