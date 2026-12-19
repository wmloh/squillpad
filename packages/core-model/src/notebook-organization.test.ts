import { describe, expect, it } from "vitest";

import { parseTrashManifest } from "./recycle-bin";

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

describe("recycle bin manifest", () => {
  const section = "123e4567-e89b-42d3-a456-426614174000";
  const page = "223e4567-e89b-42d3-a456-426614174001";
  const pageItem = {
    kind: "page",
    id: page,
    title: "Plans",
    icon: "star",
    sectionId: section,
    sectionTitle: "Work",
    index: 2,
    deletedAt: "2026-12-14T10:00:00.000Z",
    deletedBy: null,
  };
  const sectionItem = { ...pageItem, kind: "section", id: section, icon: undefined, pageCount: 3 };

  it("accepts page and section items and rejects inconsistent ones", () => {
    const manifest = { schemaVersion: 1, items: [pageItem, sectionItem] };
    expect(parseTrashManifest(manifest)).toBe(manifest);
    for (const items of [
      [pageItem, pageItem],
      [{ ...pageItem, sectionId: page }],
      [{ ...pageItem, pageCount: 1 }],
      [{ ...sectionItem, pageCount: undefined }],
      [{ ...pageItem, index: -1 }],
      [{ ...pageItem, deletedAt: "yesterday" }],
      [{ ...pageItem, icon: "not-an-icon" }],
    ]) {
      expect(parseTrashManifest({ schemaVersion: 1, items })).toBeUndefined();
    }
    expect(parseTrashManifest({ schemaVersion: 2, items: [] })).toBeUndefined();
  });
});
