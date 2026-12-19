import type { RepositoryCommitSummary } from "@squillpad/core-model";

/** Messages SquillPad writes itself; they carry no information beyond the timestamp. */
const AUTOMATIC_MESSAGE = /^SquillPad snapshot \d{4}-\d{2}-\d{2}T[\d:.]+Z$/;
const RESTORE_MESSAGE = /^Restore snapshot ([0-9a-f]{7,40})$/;

const SYSTEM_TITLES: Readonly<Record<string, string>> = {
  "Resolve synchronization using GitHub snapshot": "Kept the GitHub version",
  "Resolve synchronization using remote snapshot": "Kept the GitHub version",
  "Resolve synchronization using local snapshot": "Kept this host's version",
  "Combine local and GitHub snapshots": "Combined local and GitHub changes",
};

export interface SnapshotLabel {
  /** Readable headline: the host's note, a plain-language system action, or the date. */
  readonly title: string;
  /** True when the title is the date, so callers need not repeat it. */
  readonly titleIsDate: boolean;
}

/** Turns a commit summary into a label people can scan. */
export function snapshotLabel(commit: RepositoryCommitSummary): SnapshotLabel {
  if (commit.note !== undefined && commit.note.length > 0) {
    return { title: commit.note, titleIsDate: false };
  }
  if (AUTOMATIC_MESSAGE.test(commit.message)) {
    return { title: formatShortDate(commit.timestamp), titleIsDate: true };
  }
  const system = SYSTEM_TITLES[commit.message];
  if (system !== undefined) return { title: system, titleIsDate: false };
  const restore = RESTORE_MESSAGE.exec(commit.message);
  if (restore?.[1] !== undefined) {
    return { title: `Restored ${restore[1].slice(0, 7)}`, titleIsDate: false };
  }
  return { title: commit.message, titleIsDate: false };
}

/** "Sep 19, 4:39 PM", adding the year only when it differs from now. */
export function formatShortDate(value: string, now: Date = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

const RELATIVE_UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 60 * 60],
  ["month", 30 * 24 * 60 * 60],
  ["week", 7 * 24 * 60 * 60],
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
];

/** "3 months ago", "yesterday", "just now". */
export function formatRelativeTime(value: string, now: number = Date.now()): string {
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return value;
  const seconds = Math.round((time - now) / 1000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

/** Summarizes what a snapshot touched: page titles, or a file count. */
export function snapshotScope(commit: RepositoryCommitSummary): string {
  if (commit.affectedPages.length === 0) {
    const count = commit.changedPaths.length;
    return count === 0 ? "No file changes" : `${count} project file${count === 1 ? "" : "s"}`;
  }
  const titles = commit.affectedPages.map((page) => page.title);
  return titles.length <= 2
    ? titles.join(", ")
    : `${titles.slice(0, 2).join(", ")} +${titles.length - 2}`;
}
