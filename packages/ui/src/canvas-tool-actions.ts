import {
  DEFAULT_SHORTCUT_BINDINGS,
  ariaKeyShortcuts,
  type ShortcutBindings,
  type ShortcutCommandId,
} from "@squillpad/core-model";
import type { DrawingTool } from "./drawing-preferences";

export type CanvasTool = DrawingTool | "picture-in-picture";

const TOOL_COMMANDS = {
  select: "tool.select",
  pan: "tool.pan",
  text: "tool.text",
  pen: "tool.pen",
  highlighter: "tool.highlighter",
  eraser: "tool.eraser",
  laser: "tool.laser",
  "curved-arrow": "tool.curvedArrow",
} as const satisfies Partial<Record<CanvasTool, ShortcutCommandId>>;

/** The tool a shortcut command selects. */
export function toolForCommand(command: ShortcutCommandId): DrawingTool | undefined {
  for (const tool of Object.keys(TOOL_COMMANDS) as (keyof typeof TOOL_COMMANDS)[]) {
    if (TOOL_COMMANDS[tool] === command) return tool;
  }
  return undefined;
}

/** The shortcut command that selects a tool, if it has one. */
export function toolCommand(tool: CanvasTool): ShortcutCommandId | undefined {
  return (TOOL_COMMANDS as Partial<Record<CanvasTool, ShortcutCommandId>>)[tool];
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
  bindings: ShortcutBindings = DEFAULT_SHORTCUT_BINDINGS,
) {
  const disabled = !canUseCanvasTool(tool, readOnly, allowLaser);
  const command = toolCommand(tool);
  return {
    active: tool === activeTool,
    disabled,
    /** The `aria-keyshortcuts` value for the tool's chords. */
    shortcut: command === undefined ? undefined : ariaKeyShortcuts(bindings[command]),
    select: () => {
      if (!disabled) selectTool(tool);
    },
  };
}
