import { describe, expect, it } from "vitest";

import { checkMarkdownTask, findOpenTasks } from "./markdown-tasks";

describe("Markdown tasks", () => {
  const source = [
    "# Plan",
    "- [ ] Write the outline",
    "- [x] Pick a title",
    "  * [ ] Nested **item**",
    "3. [ ] Numbered",
    "> - [ ] Quoted",
    "- [ ]",
    "- [ ]   ",
    "-[ ] No space",
    "```md",
    "- [ ] In code",
    "```",
    "~~~~",
    "- [ ] Still code",
    "~~~",
    "~~~~",
    "+ [ ] After code",
  ].join("\n");

  it("finds unchecked items outside fenced code", () => {
    expect(findOpenTasks(source)).toEqual([
      { line: 1, text: "Write the outline" },
      { line: 3, text: "Nested **item**" },
      { line: 4, text: "Numbered" },
      { line: 5, text: "Quoted" },
      { line: 16, text: "After code" },
    ]);
  });

  it("checks only the same open item and keeps the rest of the source", () => {
    const crlf = "- [ ] One\r\n  - [ ]  Two  \r\n";
    expect(checkMarkdownTask(crlf, 1, "Two")).toBe("- [ ] One\r\n  - [x]  Two  \r\n");
    expect(checkMarkdownTask(source, 5, "Quoted")?.split("\n")[5]).toBe("> - [x] Quoted");
    expect(checkMarkdownTask(source, 1, "Something else")).toBeUndefined();
    expect(checkMarkdownTask(source, 2, "Pick a title")).toBeUndefined();
    expect(checkMarkdownTask(source, 10, "In code")).toBeUndefined();
    expect(checkMarkdownTask(source, 99, "Missing")).toBeUndefined();
  });
});
