import { isFormula, shiftFormula } from "./table-grid-formula";

/**
 * Fill-handle series in the spreadsheet style. Given the source cells along the fill direction,
 * numbers and dates continue their step, text ending in a number counts on, weekday and month
 * names cycle, and anything else repeats. A single number repeats; `alternate` (Ctrl while
 * dragging) swaps series and copying.
 */
export function fillValues(
  source: readonly string[],
  count: number,
  options: {
    /** 1 fills after the source (down or right), -1 before it (up or left). */
    readonly direction: 1 | -1;
    readonly alternate?: boolean;
    /** Moves a formula copied `offset` cells along the fill axis. */
    readonly shift: (input: string, offset: number) => string;
  },
): string[] {
  const { direction, alternate = false, shift } = options;
  const length = source.length;
  if (length === 0 || count <= 0) return [];
  // Positions relative to the source: k, k+1… forwards, or -1, -2… backwards (nearest first).
  const positions = Array.from({ length: count }, (_value, index) =>
    direction === 1 ? length + index : -1 - index,
  );
  const copy = () =>
    positions.map((position) => {
      const sourceIndex = ((position % length) + length) % length;
      const input = source[sourceIndex]!;
      return isFormula(input) ? shift(input, position - sourceIndex) : input;
    });
  if (source.some(isFormula)) return copy();
  const series = seriesFor(source, alternate);
  if (series === undefined) return copy();
  return positions.map(series);
}

type Series = (position: number) => string;

function seriesFor(source: readonly string[], alternate: boolean): Series | undefined {
  const trimmed = source.map((value) => value.trim());
  const single = trimmed.length === 1;

  const numbers = trimmed.map(parseNumber);
  if (numbers.every((value) => value !== undefined)) {
    // A lone number repeats unless Ctrl asks for a series; a run continues unless Ctrl copies.
    if (single ? !alternate : alternate) return undefined;
    const values = numbers;
    if (single) return (position) => formatNumber(values[0]! + position);
    const { slope, intercept } = linearFit(values);
    const decimals = Math.max(...trimmed.map(decimalPlaces));
    return (position) => formatNumber(intercept + slope * position, decimals);
  }
  if (alternate) return undefined;

  const dates = trimmed.map(parseIsoDate);
  if (dates.every((value) => value !== undefined)) return dateSeries(dates);

  for (const names of NAME_CYCLES) {
    const indexes = trimmed.map((value) => names.indexOf(value.toLowerCase()));
    if (indexes.every((index) => index >= 0)) {
      const cycle = names.length;
      const first = indexes[0]!;
      // Unwrap past the end of the cycle (Sat, Sun, Mon), which is equivalent modulo its length.
      const unwrapped: number[] = [];
      for (const index of indexes) {
        const previous = unwrapped[unwrapped.length - 1];
        unwrapped.push(previous !== undefined && index <= previous ? index + cycle : index);
      }
      const step = single ? 1 : stepOf(unwrapped);
      if (step === undefined) return undefined;
      const style = trimmed[0]!;
      return (position) => {
        const index = (((first + step * position) % cycle) + cycle) % cycle;
        return matchCase(names[index]!, style);
      };
    }
  }

  const counted = trimmed.map((value) => /^(.*?)(\d+)$/su.exec(value));
  if (counted.every((match) => match !== null)) {
    const matches = counted;
    const prefix = matches[0]![1]!;
    if (matches.every((match) => match[1] === prefix) && !/^\s*$/u.test(prefix)) {
      const values = matches.map((match) => Number(match[2]));
      const width = matches[0]![2]!.length;
      const step = single ? 1 : stepOf(values);
      if (step === undefined) return undefined;
      return (position) => {
        const value = Math.abs(values[0]! + step * position);
        return `${prefix}${String(value).padStart(width, "0")}`;
      };
    }
  }
  return undefined;
}

/** The common difference of a run, or undefined when the steps differ. */
function stepOf(values: readonly number[]): number | undefined {
  if (values.length < 2) return 1;
  const step = values[1]! - values[0]!;
  for (let index = 2; index < values.length; index += 1) {
    if (values[index]! - values[index - 1]! !== step) return undefined;
  }
  return step;
}

function linearFit(values: readonly number[]): { slope: number; intercept: number } {
  const count = values.length;
  const meanX = (count - 1) / 2;
  const meanY = values.reduce((sum, value) => sum + value, 0) / count;
  let numerator = 0;
  let denominator = 0;
  values.forEach((value, index) => {
    numerator += (index - meanX) * (value - meanY);
    denominator += (index - meanX) ** 2;
  });
  const slope = denominator === 0 ? 0 : numerator / denominator;
  return { slope, intercept: meanY - slope * meanX };
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/u;

function parseNumber(value: string): number | undefined {
  return NUMBER.test(value) ? Number(value) : undefined;
}

function decimalPlaces(value: string): number {
  return /\.(\d+)$/u.exec(value)?.[1]!.length ?? 0;
}

function formatNumber(value: number, decimals = 0): string {
  const rounded = Number(value.toFixed(Math.min(10, Math.max(decimals, 0))));
  const clean = Number(rounded.toPrecision(12));
  return String(Object.is(clean, -0) ? 0 : clean);
}

// ---------------------------------------------------------------------------------------------
// Dates

interface IsoDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function parseIsoDate(value: string): IsoDate | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return undefined;
  const date = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  const check = new Date(Date.UTC(date.year, date.month - 1, date.day));
  return check.getUTCFullYear() === date.year &&
    check.getUTCMonth() === date.month - 1 &&
    check.getUTCDate() === date.day
    ? date
    : undefined;
}

const DAY_MS = 86_400_000;

function dayNumber(date: IsoDate): number {
  return Date.UTC(date.year, date.month - 1, date.day) / DAY_MS;
}

function isoFromDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function isoFromMonth(monthIndex: number, day: number): string {
  const year = Math.floor(monthIndex / 12);
  const month = monthIndex - year * 12;
  // Clamp to the month's length, so Jan 31 steps to Feb 28 or 29.
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-${String(
    Math.min(day, last),
  ).padStart(2, "0")}`;
}

function dateSeries(dates: readonly IsoDate[]): Series | undefined {
  const first = dates[0]!;
  if (dates.length === 1) return (position) => isoFromDay(dayNumber(first) + position);
  // Same day of the month throughout: step by months (or years).
  if (dates.every((date) => date.day === first.day)) {
    const months = dates.map((date) => date.year * 12 + date.month - 1);
    const step = stepOf(months);
    if (step !== undefined && step !== 0) {
      return (position) => isoFromMonth(months[0]! + step * position, first.day);
    }
  }
  const step = stepOf(dates.map(dayNumber));
  if (step === undefined) return undefined;
  return (position) => isoFromDay(dayNumber(first) + step * position);
}

// ---------------------------------------------------------------------------------------------
// Names

const NAME_CYCLES: readonly (readonly string[])[] = [
  ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"],
  ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
  [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
  ],
  ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"],
];

function matchCase(name: string, style: string): string {
  if (style === style.toUpperCase()) return name.toUpperCase();
  if (style[0] === style[0]!.toUpperCase()) return name[0]!.toUpperCase() + name.slice(1);
  return name;
}

/** Shifts a formula along one axis of a fill. */
export function fillShift(axis: "row" | "column"): (input: string, offset: number) => string {
  return (input, offset) =>
    axis === "row" ? shiftFormula(input, offset, 0) : shiftFormula(input, 0, offset);
}
