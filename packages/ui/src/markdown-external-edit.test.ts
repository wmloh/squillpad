import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";

import { externalSourceEdit, isExternalEdit } from "./markdown-external-edit";

describe("external Markdown edits", () => {
  it("keeps the caret beside its text and leaves undo to local typing", () => {
    let state = EditorState.create({ doc: "one\ntwo", extensions: history() });
    state = state.update({
      changes: { from: 7, insert: "!" },
      selection: { anchor: 8 },
      userEvent: "input",
    }).state;

    const transaction = state.update(externalSourceEdit(state, "one 😀\ntwo!")!);
    expect(isExternalEdit([transaction])).toBe(true);
    state = transaction.state;
    expect(state.doc.toString()).toBe("one 😀\ntwo!");
    expect(state.selection.main.head).toBe(state.doc.length);

    undo({ state, dispatch: (next) => (state = next.state) });
    expect(state.doc.toString()).toBe("one 😀\ntwo");
  });

  it("does nothing when the source already matches", () => {
    expect(externalSourceEdit(EditorState.create({ doc: "same" }), "same")).toBeUndefined();
  });
});
