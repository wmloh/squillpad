import { useCallback, useState } from "react";
import {
  EMPTY_BOARD_FILTER,
  HOME_BOARD_PINS_MAX,
  homeBoardPinKey,
  readHomeBoardPins,
  type HomeBoardPin,
  type BoardFilter,
} from "@squillpad/core-model";

const NO_PINS: readonly HomeBoardPin[] = [];

export function useHomeBoardPins({
  projectId,
  username,
  profileAvailable,
  profilePins,
  saveProfilePins,
  readOnly,
}: {
  readonly projectId: string | undefined;
  readonly username: string | undefined;
  readonly profileAvailable: boolean;
  readonly profilePins: readonly HomeBoardPin[];
  readonly saveProfilePins: (pins: readonly HomeBoardPin[]) => void;
  readonly readOnly: boolean;
}) {
  const key =
    projectId === undefined
      ? undefined
      : `squillpad:home-boards:v1:${projectId}:${encodeURIComponent(username ?? "")}`;
  const [stored, setStored] = useState<{
    key: string | undefined;
    pins: readonly HomeBoardPin[];
  }>();
  let local = stored;
  if (stored?.key !== key) {
    let pins = NO_PINS;
    try {
      if (key !== undefined)
        pins = readHomeBoardPins(JSON.parse(window.localStorage.getItem(key) ?? "null"));
    } catch {
      // Restricted storage must not prevent notebook editing.
    }
    local = { key, pins };
    setStored(local);
  }
  const pins = profileAvailable ? profilePins : (local?.pins ?? NO_PINS);
  const save = useCallback(
    (next: readonly HomeBoardPin[]) => {
      if (readOnly || key === undefined) return;
      if (profileAvailable) {
        saveProfilePins(next);
      } else {
        setStored({ key, pins: next });
        try {
          window.localStorage.setItem(key, JSON.stringify(next));
        } catch {
          // Keep the pins usable for this session.
        }
      }
    },
    [key, profileAvailable, readOnly, saveProfilePins],
  );
  const toggle = useCallback(
    (pageId: string, boardId: string) => {
      const pin = { pageId, boardId, filter: EMPTY_BOARD_FILTER };
      const key = homeBoardPinKey(pin);
      if (pins.some((entry) => homeBoardPinKey(entry) === key)) {
        save(pins.filter((entry) => homeBoardPinKey(entry) !== key));
      } else if (pins.length < HOME_BOARD_PINS_MAX) {
        save([...pins, pin]);
      }
    },
    [pins, save],
  );
  const setFilter = useCallback(
    (key: string, filter: BoardFilter) => {
      save(pins.map((pin) => (homeBoardPinKey(pin) === key ? { ...pin, filter } : pin)));
    },
    [pins, save],
  );
  return { pins, toggle, setFilter, readOnly, full: pins.length >= HOME_BOARD_PINS_MAX };
}
