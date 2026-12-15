import { ToolIcon, type ToolIconPlacement } from "./ToolIcon";

/** Drawing tool icons shared by the canvas toolbar and the radial toolbar. */

export function TextToolIcon(placement: ToolIconPlacement) {
  return (
    <ToolIcon {...placement}>
      <path d="M5 6.5V5h14v1.5M12 5v14m-3 0h6" />
    </ToolIcon>
  );
}

export function PenToolIcon(placement: ToolIconPlacement) {
  return (
    <ToolIcon {...placement}>
      <path d="m14.5 5.5 4 4L9 19H5v-4Zm-2 2 4 4" />
    </ToolIcon>
  );
}

export function HighlighterToolIcon(placement: ToolIconPlacement) {
  return (
    <ToolIcon {...placement}>
      <path d="m15 4 5 5-7.5 7.5h-3l-2-2v-3ZM9.5 16.5 7 19H3.5l3-3" />
      <path d="M13 20.5h7.5" />
    </ToolIcon>
  );
}

export function EraserToolIcon(placement: ToolIconPlacement) {
  return (
    <ToolIcon {...placement}>
      <path d="m13.5 4.5 6 6-8.5 8.5H7l-3-3Zm-5 5 6 6M11 19h9" />
    </ToolIcon>
  );
}

export function LaserToolIcon(placement: ToolIconPlacement) {
  return (
    <ToolIcon {...placement}>
      <circle cx="15.5" cy="8.5" r="2" />
      <path d="M4 20 12 12M15.5 3v1.5M21 8.5h-1.5M19.4 4.6l-1 1M19.4 12.4l-1-1" />
    </ToolIcon>
  );
}
