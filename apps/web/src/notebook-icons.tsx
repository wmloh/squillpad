import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  BUILT_IN_NOTEBOOK_ICONS,
  isEmojiIcon,
  type BuiltInNotebookIcon,
  type NotebookIcon,
} from "@squillpad/core-model";
import { ScrollFrame } from "./ScrollFrame";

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

const SUGGESTED_EMOJI_ICONS = [
  "📚",
  "📝",
  "💡",
  "✅",
  "📌",
  "🎯",
  "🧪",
  "🎨",
  "💼",
  "🏠",
  "⭐",
  "🔒",
];

/** Searchable built-in icons, emoji entry and clearing, shown in place of the menu actions. */
export function NotebookIconPicker({
  icon,
  disabled,
  onChoose,
  onBack,
}: {
  readonly icon: NotebookIcon | undefined;
  readonly disabled: boolean;
  readonly onChoose: (icon: string | undefined) => void;
  readonly onBack?: (() => void) | undefined;
}) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  // Focus before paint: the trigger that opened the picker is gone, and focus must stay inside.
  useLayoutEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);
  const trimmed = query.trim();
  const terms = trimmed.toLowerCase().split(/\s+/u).filter(Boolean);
  const matches = BUILT_IN_NOTEBOOK_ICONS.filter((name) => {
    const definition = BUILT_IN_ICON_DEFINITIONS[name];
    const haystack = `${name} ${definition.label} ${definition.keywords}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  const typedEmoji = isEmojiIcon(trimmed) ? trimmed : undefined;
  const emojiChoices =
    typedEmoji !== undefined ? [typedEmoji] : trimmed === "" ? SUGGESTED_EMOJI_ICONS : [];
  const current = icon === undefined ? undefined : icon.kind === "emoji" ? icon.emoji : icon.name;
  return (
    <div
      className="notebook-icon-picker"
      role="group"
      aria-label="Choose icon"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || onBack === undefined) return;
        // Escape returns to the actions instead of closing the whole menu.
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
    >
      {onBack !== undefined && (
        <button type="button" role="menuitem" onClick={onBack}>
          <PickerActionIcon path="M20 12H4m6-6-6 6 6 6" /> Back to actions
        </button>
      )}
      <input
        ref={searchRef}
        className="notebook-icon-picker__search"
        type="search"
        aria-label="Search icons or enter an emoji"
        placeholder="Search icons or enter an emoji"
        value={query}
        disabled={disabled}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          const first = typedEmoji ?? matches[0];
          if (first !== undefined && !disabled) onChoose(first);
        }}
      />
      <ScrollFrame className="notebook-icon-picker__grid-frame">
        <div className="notebook-icon-picker__grid">
          {matches.map((name) => (
            <button
              key={name}
              type="button"
              role="menuitemradio"
              aria-checked={current === name}
              aria-label={BUILT_IN_ICON_DEFINITIONS[name].label}
              title={BUILT_IN_ICON_DEFINITIONS[name].label}
              disabled={disabled}
              onClick={() => onChoose(name)}
            >
              <NotebookIconGlyph icon={{ kind: "built-in", name }} />
            </button>
          ))}
          {emojiChoices.map((emoji) => (
            <button
              key={emoji}
              type="button"
              role="menuitemradio"
              aria-checked={current === emoji}
              aria-label={`Emoji ${emoji}`}
              title={emoji}
              disabled={disabled}
              onClick={() => onChoose(emoji)}
            >
              <NotebookIconGlyph icon={{ kind: "emoji", emoji }} />
            </button>
          ))}
        </div>
      </ScrollFrame>
      {matches.length === 0 && emojiChoices.length === 0 && (
        <p className="notebook-icon-picker__empty">No matching icons. Enter a single emoji.</p>
      )}
      <button
        type="button"
        role="menuitem"
        disabled={disabled || icon === undefined}
        onClick={() => onChoose(undefined)}
      >
        <PickerActionIcon path="M4 5v6h6M4 11a8 8 0 1 1 2 7" /> Remove icon
      </button>
    </div>
  );
}

function PickerActionIcon({ path }: { readonly path: string }) {
  return (
    <svg
      className="navigation-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}
