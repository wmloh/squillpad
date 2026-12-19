/** Markdown source scanning shared by link and tag token parsers; not part of the public API. */

/** Source ranges of fenced code blocks and inline code spans. */
export function markdownCodeRanges(source: string): readonly (readonly [number, number])[] {
  const ranges: (readonly [number, number])[] = [];
  let fence:
    | { readonly marker: string; readonly length: number; readonly start: number }
    | undefined;
  let textStart = 0;
  let offset = 0;
  for (const line of source.split("\n")) {
    const lineStart = offset;
    offset += line.length + 1;
    if (fence !== undefined) {
      const closing = /^ {0,3}(`+|~+)\s*$/u.exec(line)?.[1];
      if (closing?.[0] === fence.marker && closing.length >= fence.length) {
        ranges.push([fence.start, Math.min(offset, source.length)]);
        fence = undefined;
        textStart = offset;
      }
      continue;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/u.exec(line);
    const marker = opening?.[1];
    if (opening === null || marker === undefined) continue;
    if (marker.startsWith("`") && line.slice(opening[0].length).includes("`")) continue;
    inlineCodeRanges(source, textStart, lineStart, ranges);
    fence = { marker: marker[0] as string, length: marker.length, start: lineStart };
  }
  if (fence !== undefined) ranges.push([fence.start, source.length]);
  else inlineCodeRanges(source, textStart, source.length, ranges);
  return ranges;
}

function inlineCodeRanges(
  source: string,
  from: number,
  to: number,
  ranges: (readonly [number, number])[],
): void {
  const runs: { readonly start: number; readonly length: number }[] = [];
  const pattern = /`+/gu;
  pattern.lastIndex = from;
  for (let match = pattern.exec(source); match !== null && match.index < to; ) {
    if (!isEscaped(source, match.index)) runs.push({ start: match.index, length: match[0].length });
    match = pattern.exec(source);
  }
  for (let index = 0; index < runs.length; index += 1) {
    const open = runs[index] as (typeof runs)[number];
    const closeIndex = runs.findIndex(
      (candidate, candidateIndex) => candidateIndex > index && candidate.length === open.length,
    );
    if (closeIndex === -1) continue;
    const close = runs[closeIndex] as (typeof runs)[number];
    ranges.push([open.start, close.start + close.length]);
    index = closeIndex;
  }
}

export function overlapsRange(
  ranges: readonly (readonly [number, number])[],
  start: number,
  end: number,
): boolean {
  return ranges.some(([from, to]) => start < to && end > from);
}

export function isEscaped(source: string, index: number): boolean {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === "\\"; cursor -= 1) slashes += 1;
  return slashes % 2 === 1;
}
