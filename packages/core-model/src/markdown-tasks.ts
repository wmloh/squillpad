/** An unchecked GitHub-flavored task list item in one Markdown source. */
export interface MarkdownTask {
  /** Zero-based line index in the source. */
  readonly line: number;
  /** The item text after the checkbox, trimmed. */
  readonly text: string;
}

// A list marker (optionally inside block quotes), an unchecked box, then the item text.
const OPEN_TASK_PATTERN = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[ \]([ \t]+\S.*)$/;
const FENCE_PATTERN = /^(?:[ \t]*>)*[ \t]{0,3}(`{3,}|~{3,})/;

/** Returns the unchecked task items in a Markdown source, skipping fenced code. */
export function findOpenTasks(source: string): readonly MarkdownTask[] {
  const tasks: MarkdownTask[] = [];
  forEachProseLine(source, (text, line) => {
    const match = OPEN_TASK_PATTERN.exec(text);
    if (match !== null) tasks.push({ line, text: (match[2] as string).trim() });
  });
  return tasks;
}

/**
 * Checks the unchecked task at `line` if it still reads `text`, and returns the new source.
 * Returns undefined when that line is no longer the same open task.
 */
export function checkMarkdownTask(source: string, line: number, text: string): string | undefined {
  if (!findOpenTasks(source).some((task) => task.line === line && task.text === text)) {
    return undefined;
  }
  const lines = source.split("\n");
  const current = lines[line] as string;
  const match = OPEN_TASK_PATTERN.exec(current.replace(/\r$/, "")) as RegExpExecArray;
  const prefix = match[1] as string;
  lines[line] = `${prefix}[x]${current.slice(prefix.length + 3)}`;
  return lines.join("\n");
}

function forEachProseLine(source: string, visit: (text: string, line: number) => void): void {
  let fence: { readonly marker: string; readonly length: number } | undefined;
  for (const [index, raw] of source.split("\n").entries()) {
    const text = raw.replace(/\r$/, "");
    const opening = FENCE_PATTERN.exec(text);
    if (fence !== undefined) {
      const marker = opening?.[1];
      if (
        marker !== undefined &&
        marker[0] === fence.marker &&
        marker.length >= fence.length &&
        text.slice(text.indexOf(marker) + marker.length).trim() === ""
      ) {
        fence = undefined;
      }
      continue;
    }
    if (opening !== null) {
      const marker = opening[1] as string;
      fence = { marker: marker[0] as string, length: marker.length };
      continue;
    }
    visit(text, index);
  }
}
