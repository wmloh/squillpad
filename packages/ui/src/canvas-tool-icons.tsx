import { ToolIcon, type ToolIconPlacement } from "./ToolIcon";

/** Tool icons shared by the canvas toolbar, the radial toolbar and the canvas context menu. */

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

export function BoardToolIcon() {
  return (
    <ToolIcon>
      <rect x="3.5" y="4.5" width="17" height="15" rx="1.5" />
      <path d="M9.2 4.5v15M14.8 4.5v15M5.5 8h2M11 8h2M16.5 8h2M5.5 11h2M11 11h2" />
    </ToolIcon>
  );
}

export function TemplateIcon() {
  return (
    <ToolIcon>
      <rect x="3.5" y="3.5" width="12" height="14" rx="1.5" strokeDasharray="2.4 1.8" />
      <rect x="8.5" y="7" width="12" height="13.5" rx="1.5" />
      <path d="M11.5 11h6M11.5 14h6M11.5 17h3.5" />
    </ToolIcon>
  );
}

export function TableToolIcon() {
  return (
    <ToolIcon>
      <rect x="3.5" y="4.5" width="17" height="15" rx="1.25" />
      <path d="M3.5 9.5h17M3.5 14.5h17M9.2 4.5v15M14.8 4.5v15" />
    </ToolIcon>
  );
}

export function SourceTagIcon() {
  return (
    <ToolIcon>
      <path d="M6 20.5V3.5" />
      <path d="M6 4.5h11.5l-2.5 4 2.5 4H6" />
    </ToolIcon>
  );
}

export function TagReferenceIcon() {
  return (
    <ToolIcon>
      <rect x="2.5" y="7.5" width="19" height="9" rx="4.5" />
      <path d="M12.5 12h5M15.5 10l2 2-2 2" />
      <circle cx="7.5" cy="12" r="1.25" />
    </ToolIcon>
  );
}
