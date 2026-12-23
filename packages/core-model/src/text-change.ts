/** One contiguous replacement in UTF-16 offsets of the original text. */
export interface TextChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** The smallest single replacement turning one text into another, never splitting a character. */
export function minimalTextChange(before: string, after: string): TextChange | undefined {
  if (before === after) return undefined;
  const limit = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < limit && before[prefix] === after[prefix]) prefix += 1;
  if (isHighSurrogate(before, prefix - 1)) prefix -= 1;
  let suffix = 0;
  while (
    suffix < limit - prefix &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]
  ) {
    suffix += 1;
  }
  if (suffix > 0 && isLowSurrogate(before, before.length - suffix)) suffix -= 1;
  return {
    from: prefix,
    to: before.length - suffix,
    insert: after.slice(prefix, after.length - suffix),
  };
}

function isHighSurrogate(value: string, index: number): boolean {
  return (value.charCodeAt(index) & 0xfc00) === 0xd800;
}

function isLowSurrogate(value: string, index: number): boolean {
  return (value.charCodeAt(index) & 0xfc00) === 0xdc00;
}
