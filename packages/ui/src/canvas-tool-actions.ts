import type { DrawingTool } from "./drawing-preferences";

export type CanvasTool = DrawingTool | "picture-in-picture";

const toolShortcuts = {
  select: "S",
  pan: "M",
  text: "T",
  pen: "P",
  highlighter: "H",
  eraser: "E",
  laser: "L",
} satisfies Partial<Record<CanvasTool, string>>;

export function toolForShortcut(key: string): DrawingTool | undefined {
  for (const tool of Object.keys(toolShortcuts) as (keyof typeof toolShortcuts)[]) {
    if (toolShortcuts[tool].toLowerCase() === key) return tool;
  }
  return undefined;
}

export function canUseCanvasTool(
  tool: CanvasTool,
  readOnly: boolean,
  allowLaser: boolean,
): boolean {
  return (
    !readOnly || tool === "pan" || tool === "picture-in-picture" || (tool === "laser" && allowLaser)
  );
}

export function canvasToolAction<Tool extends CanvasTool>(
  tool: Tool,
  activeTool: CanvasTool,
  readOnly: boolean,
  allowLaser: boolean,
  selectTool: (tool: Tool) => void,
) {
  const disabled = !canUseCanvasTool(tool, readOnly, allowLaser);
  return {
    active: tool === activeTool,
    disabled,
    shortcut: (toolShortcuts as Partial<Record<CanvasTool, string>>)[tool],
    select: () => {
      if (!disabled) selectTool(tool);
    },
  };
}
