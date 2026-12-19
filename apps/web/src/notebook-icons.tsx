import type { CSSProperties } from "react";
import type { BuiltInNotebookIcon, NotebookIcon } from "@squillpad/core-model";

interface BuiltInIconDefinition {
  readonly label: string;
  readonly keywords: string;
  readonly path: string;
}

/** Outline paths on the 24-unit grid and 1.6 stroke shared by the navigation icons. */
export const BUILT_IN_ICON_DEFINITIONS: Readonly<
  Record<BuiltInNotebookIcon, BuiltInIconDefinition>
> = {
  bookmark: {
    label: "Bookmark",
    keywords: "saved ribbon",
    path: "M7.25 3.75h9.5a1.5 1.5 0 0 1 1.5 1.5v15l-6.25-4.25-6.25 4.25v-15a1.5 1.5 0 0 1 1.5-1.5Z",
  },
  book: {
    label: "Book",
    keywords: "read notes chapter course",
    path: "M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5zM20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z",
  },
  file: {
    label: "Document",
    keywords: "file page paper notes",
    path: "M6.5 3.5h7l4 4v13h-11zM13.5 3.5v4h4M9 12h6M9 16h6",
  },
  folder: {
    label: "Folder",
    keywords: "directory group collection",
    path: "M3.5 7.5A1.5 1.5 0 0 1 5 6h4.5l2 2H19a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z",
  },
  star: {
    label: "Star",
    keywords: "favorite important highlight",
    path: "M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.7l5.9-.9z",
  },
  heart: {
    label: "Heart",
    keywords: "love like personal",
    path: "M12 19.5s-7.5-4.5-7.5-9.75A4.25 4.25 0 0 1 12 7.3a4.25 4.25 0 0 1 7.5 2.45c0 5.25-7.5 9.75-7.5 9.75z",
  },
  flag: {
    label: "Flag",
    keywords: "milestone goal marker",
    path: "M5.5 21V4M5.5 4.5h11l-2.25 4 2.25 4h-11",
  },
  pin: {
    label: "Location",
    keywords: "pin place map travel",
    path: "M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11zM12 7.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  },
  lightbulb: {
    label: "Idea",
    keywords: "lightbulb brainstorm insight",
    path: "M9.5 18h5M10.5 21h3M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z",
  },
  check: {
    label: "Done",
    keywords: "check complete tasks todo",
    path: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM8.5 12.25l2.5 2.5 4.5-5",
  },
  calendar: {
    label: "Calendar",
    keywords: "date schedule meeting plan",
    path: "M4.5 6.5h15v13h-15zM4.5 10.5h15M8.5 4v4M15.5 4v4",
  },
  clock: {
    label: "Clock",
    keywords: "time deadline history",
    path: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2",
  },
  home: {
    label: "Home",
    keywords: "house personal start",
    path: "M4 11l8-7 8 7M6.5 9v11h11V9M10 20v-6h4v6",
  },
  briefcase: {
    label: "Work",
    keywords: "briefcase job business office",
    path: "M4 8h16v11H4zM9 8V5.5h6V8M4 13h16",
  },
  graduation: {
    label: "School",
    keywords: "graduation study class lecture university",
    path: "M2.5 9.5 12 5l9.5 4.5L12 14zM6.5 11.5V16c1.5 1.45 3.5 2.2 5.5 2.2s4-.75 5.5-2.2v-4.5M21.5 9.5v5",
  },
  users: {
    label: "People",
    keywords: "users team group meeting",
    path: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20a6 6 0 0 1 12 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5a6 6 0 0 1 3 5.5",
  },
  code: {
    label: "Code",
    keywords: "programming software developer",
    path: "M8.5 8 4.5 12l4 4M15.5 8l4 4-4 4M13.5 5l-3 14",
  },
  flask: {
    label: "Science",
    keywords: "flask lab experiment research chemistry",
    path: "M9.5 3.5h5M10.5 3.5v6L5 19a1 1 0 0 0 .9 1.5h12.2A1 1 0 0 0 19 19l-5.5-9.5v-6M7.5 15h9",
  },
  chart: {
    label: "Chart",
    keywords: "graph data statistics report",
    path: "M4 20h16M7 16v-5M12 16V7M17 16v-8",
  },
  globe: {
    label: "Globe",
    keywords: "world web language travel",
    path: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.3 2.4 3.5 5.2 3.5 8.5s-1.2 6.1-3.5 8.5c-2.3-2.4-3.5-5.2-3.5-8.5s1.2-6.1 3.5-8.5z",
  },
  image: {
    label: "Image",
    keywords: "picture photo drawing art",
    path: "M4 5h16v14H4zM4 16l5-5 4 4 2.5-2.5L20 17M15 8.5h.01",
  },
  music: {
    label: "Music",
    keywords: "song audio note",
    path: "M9 18V5.5l10-2V16M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z",
  },
  tag: {
    label: "Tag",
    keywords: "label category topic",
    path: "M3.5 12.5v-8h8l9 9-8 8zM8 8.5h.01",
  },
  lock: {
    label: "Private",
    keywords: "lock secure secret",
    path: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  },
  bell: {
    label: "Reminder",
    keywords: "bell alert notification",
    path: "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 21h4",
  },
  pencil: {
    label: "Draft",
    keywords: "pencil write edit sketch",
    path: "M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5zM13.5 7l3 3",
  },
};

/** Renders a section or page icon: an outline glyph or an emoji. */
export function NotebookIconGlyph({
  icon,
  className,
  style,
}: {
  readonly icon: NotebookIcon;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  const classes = ["notebook-icon", className].filter(Boolean).join(" ");
  if (icon.kind === "emoji") {
    return (
      <span className={`${classes} notebook-icon--emoji`} style={style} aria-hidden="true">
        {icon.emoji}
      </span>
    );
  }
  return (
    <svg
      className={classes}
      style={style}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-notebook-icon={icon.name}
    >
      <path d={BUILT_IN_ICON_DEFINITIONS[icon.name].path} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A readable name for an icon, used in accessible labels. */
export function notebookIconLabel(icon: NotebookIcon): string {
  return icon.kind === "emoji" ? icon.emoji : BUILT_IN_ICON_DEFINITIONS[icon.name].label;
}
