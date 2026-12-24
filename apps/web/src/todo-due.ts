const MINUTE_MS = 60_000;

export const SNOOZE_OPTIONS = [
  { label: "5 minutes", minutes: 5 },
  { label: "15 minutes", minutes: 15 },
  { label: "30 minutes", minutes: 30 },
  { label: "1 hour", minutes: 60 },
  { label: "3 hours", minutes: 180 },
  { label: "Tomorrow", minutes: undefined },
] as const;
export type SnoozeOption = (typeof SNOOZE_OPTIONS)[number];

/**
 * The time a snooze chosen at `now` leads to. Minutes and hours count from `now`; Tomorrow is the
 * day after the due time at the same local clock time, however often the reminder was snoozed, or
 * the next such time once that has passed.
 */
export function snoozeTime(dueAt: string, option: SnoozeOption, now: number): Date {
  if (option.minutes !== undefined) return new Date(now + option.minutes * MINUTE_MS);
  const time = new Date(dueAt);
  const [year, month, day] = [time.getFullYear(), time.getMonth(), time.getDate()];
  const inDays = (days: number) =>
    new Date(year, month, day + days, time.getHours(), time.getMinutes(), time.getSeconds());
  let days = Math.max(1, Math.floor((now - time.valueOf()) / (24 * 60 * MINUTE_MS)));
  while (inDays(days).valueOf() <= now) days += 1;
  return inDays(days);
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** A local due time such as "Today, 3:00 PM" or "Jan 4, 2027, 3:00 PM". */
export function formatDue(value: string | Date, now = new Date()): string {
  const date = new Date(value);
  const time = date.toLocaleTimeString(undefined, { timeStyle: "short" });
  for (const [offset, name] of [
    [-1, "Yesterday"],
    [0, "Today"],
    [1, "Tomorrow"],
  ] as const) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    if (sameDay(date, day)) return `${name}, ${time}`;
  }
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** The local `YYYY-MM-DDTHH:mm` value a `datetime-local` input takes. */
export function toLocalInput(value: string | Date): string {
  const date = new Date(value);
  const pad = (part: number, length = 2) => String(part).padStart(length, "0");
  return (
    `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/** The instant a filled `datetime-local` value names, or undefined when it is empty. */
export function fromLocalInput(value: string): string | undefined {
  const date = new Date(value);
  return value === "" || Number.isNaN(date.valueOf()) ? undefined : date.toISOString();
}
