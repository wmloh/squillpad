// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { toggleDocumentPane } from "./MarkdownDocumentView";
import { renderMarkdownPreviewHtml } from "./MarkdownPreview";
import {
  markdownPassageAround,
  markdownPassageAt,
  markdownPassageElements,
} from "./markdown-passages";

function render(source: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdownPreviewHtml(source)!;
  return root;
}

describe("markdown passages", () => {
  const source = [
    "# Title",
    "",
    "Some text with $x^2$ inside.",
    "",
    "- outer",
    "  - inner",
    "",
    "| a | b |",
    "| - | - |",
    "| one | two |",
    "",
    "$$",
    "y = 1",
    "$$",
  ].join("\n");
  const root = render(source);
  const textAt = (needle: string) => {
    const passage = markdownPassageAt(root, source.indexOf(needle))!;
    return source.slice(passage.from, passage.to);
  };

  it("finds the innermost passage at a source offset", () => {
    expect(textAt("Title")).toBe("# Title");
    expect(textAt("Some")).toBe("Some text with $x^2$ inside.");
    expect(textAt("x^2")).toBe("$x^2$");
    expect(textAt("inner")).toContain("inner");
    expect(textAt("inner")).not.toContain("outer");
    expect(textAt("two")).toContain("two");
    expect(textAt("two")).not.toContain("one");
    expect(textAt("y = 1")).toBe("$$\ny = 1\n$$");
  });

  it("uses the nearest passage where the source renders nothing itself", () => {
    expect(textAt("| - |")).toMatch(/[ab]/u);
    expect(markdownPassageAt(document.createElement("div"), 0)).toBeUndefined();
  });

  it("maps a rendered element back to its source and a passage to visible elements", () => {
    const heading = markdownPassageAround(root.querySelector("h1")!, root)!;
    expect(source.slice(heading.from, heading.to)).toBe("# Title");
    const math = markdownPassageAround(root.querySelector(".katex")!, root)!;
    expect(source.slice(math.from, math.to)).toBe("$x^2$");
    // The math wrapper has no box of its own, so its content is marked.
    const [element] = markdownPassageElements(root, math);
    expect(element!.classList).not.toContain("markdown-math-source-position");
  });
});

describe("toggleDocumentPane", () => {
  it("shows both panes together and never hides the last one", () => {
    expect(toggleDocumentPane({ read: true, edit: false }, "edit")).toEqual({
      read: true,
      edit: true,
    });
    expect(toggleDocumentPane({ read: true, edit: true }, "read")).toEqual({
      read: false,
      edit: true,
    });
    expect(toggleDocumentPane({ read: true, edit: false }, "read")).toEqual({
      read: false,
      edit: true,
    });
  });
});
