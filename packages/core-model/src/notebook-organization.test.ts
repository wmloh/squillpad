import { describe, expect, it } from "vitest";

import {
  ARCHIVED_METADATA_KEY,
  BUILT_IN_NOTEBOOK_ICONS,
  NOTEBOOK_ICON_METADATA_KEY,
  isEmojiIcon,
  isNotebookIconValue,
  readArchived,
  readNotebookIcon,
  withArchived,
  withNotebookIcon,
} from "./notebook-organization";

describe("notebook icons", () => {
  it.each(["📚", "👍🏽", "👩‍💻", "🏳️‍🌈", "🇯🇵", "#️⃣", "❤️"])("accepts the emoji %s", (emoji) => {
    expect(isEmojiIcon(emoji)).toBe(true);
    expect(readNotebookIcon({ [NOTEBOOK_ICON_METADATA_KEY]: emoji })).toEqual({
      kind: "emoji",
      emoji,
    });
  });

  it.each(["", "a", "12", "📚📚", "📚 ", "<svg>", "Star", "x".repeat(40), 7, null])(
    "rejects %j",
    (value) => {
      expect(isNotebookIconValue(value)).toBe(false);
      expect(readNotebookIcon({ [NOTEBOOK_ICON_METADATA_KEY]: value as never })).toBeUndefined();
    },
  );

  it("reads built-in names and assigns or clears an icon without touching other metadata", () => {
    for (const name of BUILT_IN_NOTEBOOK_ICONS) {
      expect(readNotebookIcon({ [NOTEBOOK_ICON_METADATA_KEY]: name })).toEqual({
        kind: "built-in",
        name,
      });
    }
    const assigned = withNotebookIcon({ keep: 1 }, "star");
    expect(assigned).toEqual({ keep: 1, [NOTEBOOK_ICON_METADATA_KEY]: "star" });
    expect(withNotebookIcon(assigned, undefined)).toEqual({ keep: 1 });
    expect(() => withNotebookIcon({}, "rocket-ship")).toThrow(/single emoji or a built-in/u);
  });
});

describe("archived metadata", () => {
  it("treats only true as archived and removes the flag when unarchived", () => {
    expect(readArchived({})).toBe(false);
    expect(readArchived({ [ARCHIVED_METADATA_KEY]: "true" })).toBe(false);
    const archived = withArchived({ keep: 1 }, true);
    expect(readArchived(archived)).toBe(true);
    expect(withArchived(archived, false)).toEqual({ keep: 1 });
  });
});
