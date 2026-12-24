/** Line icons shared by the To-Do lists and menus. */
export const todoIcon = (path: string) => (
  <svg className="todo-icon" viewBox="0 0 16 16" aria-hidden="true">
    <path d={path} />
  </svg>
);
export const PLUS = "M8 3.5v9M3.5 8h9";
export const NOTES = "M3 4.5h10M3 8h10M3 11.5h6";
export const FLAG = "M4 14V2.5M4 3h7l-1.5 2.75L11 8.5H4";
export const CHECK = "M4 8.5l2.5 2.5L12 5.5";
export const SPARKLE =
  "M8 1.75l1.5 4.25 4.25 1.5-4.25 1.5L8 13.25 6.5 9 2.25 7.5 6.5 6zM12.75 11v3M11.25 12.5h3";
export const ARCHIVE = "M2.5 3h11v3h-11zM3.5 6v6.5h9V6M6.5 8.5h3";
export const UNARCHIVE = "M2.5 3h11v3h-11zM3.5 6v6.5h9V6M8 11.5V8M6.5 9.25L8 7.75l1.5 1.5";
export const BACK = "M9.5 4L5.5 8l4 4";
export const GRIP = "M6 3h.1M10 3h.1M6 8h.1M10 8h.1M6 13h.1M10 13h.1";
export const GEAR =
  "M8 5.75a2.25 2.25 0 100 4.5 2.25 2.25 0 000-4.5zM8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M3.6 12.4l1.05-1.05M11.35 4.65l1.05-1.05";
export const REOPEN = "M3.5 8a4.5 4.5 0 104.5-4.5H4.5M6.75 1.25L4.5 3.5l2.25 2.25";
export const PENCIL = "M3 13l.75-3L10.5 3.25l2.25 2.25L6 12.25zM9.25 4.5l2.25 2.25";
export const CLOCK = "M8 2.25a5.75 5.75 0 100 11.5 5.75 5.75 0 000-11.5zM8 5v3.25l2 1.25";
export const HISTORY = "M2.75 5.5A5.75 5.75 0 112.25 8M2.5 2.5v3h3M8 5v3.25l2 1.25";
export const CLOSE = "M4.5 4.5l7 7M11.5 4.5l-7 7";
