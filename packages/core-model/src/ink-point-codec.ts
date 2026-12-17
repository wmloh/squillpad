import type { InkPoint } from "./canonical-format.js";

/**
 * Packed ink point layout, version 1:
 *
 *   byte 0            format version (1)
 *   varint            point count (at least one)
 *   varint, varint    ZigZag x and y deltas in integer thousandths, per point
 *
 * The first delta is taken from the origin so nonzero starts are explicit. Varints are
 * unsigned little-endian base-128 with no overlong final zero byte, so every point list
 * has exactly one encoding. All arithmetic stays within safe integers rather than 32-bit
 * bitwise operators.
 */
export const INK_POINT_CODEC_VERSION = 1;

/** Largest absolute coordinate, in thousandths, that the packed format accepts. */
export const INK_POINT_CODEC_MAX_UNITS = 2 ** 50;

/** Default point ceiling applied while decoding untrusted payloads. */
export const INK_POINT_CODEC_DEFAULT_MAX_POINTS = 100_000;

export interface InkPointDecodeLimits {
  /** Largest accepted point count. */
  readonly maxPoints?: number;
  /** Largest accepted payload length in bytes, before Base64 expansion. */
  readonly maxBytes?: number;
}

/** A malformed, truncated, overflowing or oversized packed point payload. */
export class InkPointCodecError extends Error {
  override readonly name = "InkPointCodecError";
}

const SCALE = 1000;
// ZigZag of a delta between two in-range values: at most 2 * 2^51, below 2^53.
const MAX_ZIGZAG = 2 ** 53 - 1;
const MAX_VARINT_BYTES = 8;
const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_VALUES = (() => {
  const values = new Int8Array(128).fill(-1);
  for (let index = 0; index < BASE64_CHARS.length; index += 1) {
    values[BASE64_CHARS.charCodeAt(index)] = index;
  }
  return values;
})();

/**
 * Packs canonical points, or returns undefined when any coordinate is not exactly
 * representable (more than three decimals, non-finite or out of range); callers then
 * keep the original pairs. Negative zero decodes as zero, matching its canonical JSON text.
 */
export function packInkPoints(points: readonly InkPoint[]): Uint8Array | undefined {
  if (points.length === 0 || points.length > INK_POINT_CODEC_DEFAULT_MAX_POINTS) return undefined;
  const writer = new ByteWriter(2 + points.length * 4);
  writer.byte(INK_POINT_CODEC_VERSION);
  writer.varint(points.length);
  let previousX = 0;
  let previousY = 0;
  for (const point of points) {
    if (point.length !== 2) return undefined;
    const x = toUnits(point[0]);
    const y = toUnits(point[1]);
    if (x === undefined || y === undefined) return undefined;
    writer.varint(zigZag(x - previousX));
    writer.varint(zigZag(y - previousY));
    previousX = x;
    previousY = y;
  }
  return writer.finish();
}

/** Decodes a packed payload, rejecting anything other than a complete canonical encoding. */
export function unpackInkPoints(bytes: Uint8Array, limits: InkPointDecodeLimits = {}): InkPoint[] {
  const maxPoints = limits.maxPoints ?? INK_POINT_CODEC_DEFAULT_MAX_POINTS;
  const maxBytes = limits.maxBytes ?? maxPayloadBytes(maxPoints);
  if (bytes.length > maxBytes) fail(`payload exceeds ${maxBytes} bytes`);
  const reader = new ByteReader(bytes);
  const version = reader.byte();
  if (version !== INK_POINT_CODEC_VERSION) fail(`unsupported version ${version}`);
  const count = reader.varint();
  if (count === 0) fail("point count must be positive");
  if (count > maxPoints) fail(`point count exceeds ${maxPoints}`);
  // Each coordinate needs at least one byte; check before allocating.
  if (count * 2 > reader.remaining) fail("payload is truncated");
  const points: InkPoint[] = new Array<InkPoint>(count);
  let x = 0;
  let y = 0;
  for (let index = 0; index < count; index += 1) {
    x = inRange(x + unZigZag(reader.varint()));
    y = inRange(y + unZigZag(reader.varint()));
    points[index] = [fromUnits(x), fromUnits(y)];
  }
  if (reader.remaining !== 0) fail("payload has trailing bytes");
  return points;
}

/** Packs points as padded standard Base64, or returns undefined for the pair fallback. */
export function encodeInkPointsBase64(points: readonly InkPoint[]): string | undefined {
  const bytes = packInkPoints(points);
  return bytes === undefined ? undefined : bytesToBase64(bytes);
}

/** Decodes canonical padded Base64 produced by encodeInkPointsBase64. */
export function decodeInkPointsBase64(text: string, limits: InkPointDecodeLimits = {}): InkPoint[] {
  const maxBytes =
    limits.maxBytes ?? maxPayloadBytes(limits.maxPoints ?? INK_POINT_CODEC_DEFAULT_MAX_POINTS);
  if (text.length > Math.ceil(maxBytes / 3) * 4) fail(`payload exceeds ${maxBytes} bytes`);
  return unpackInkPoints(base64ToBytes(text), { ...limits, maxBytes });
}

function maxPayloadBytes(maxPoints: number): number {
  return 1 + MAX_VARINT_BYTES * (1 + 2 * maxPoints);
}

function toUnits(value: number): number | undefined {
  if (!Number.isFinite(value)) return undefined;
  const units = Math.round(value * SCALE);
  if (Math.abs(units) > INK_POINT_CODEC_MAX_UNITS) return undefined;
  // Equality treats negative zero as zero, as canonical JSON serialization does.
  return fromUnits(units) === value ? units : undefined;
}

function fromUnits(units: number): number {
  // Division by a power of ten is correctly rounded, matching how JSON parses the decimal.
  return units / SCALE;
}

function inRange(units: number): number {
  if (Math.abs(units) > INK_POINT_CODEC_MAX_UNITS) fail("coordinate is out of range");
  return units;
}

function zigZag(value: number): number {
  return value >= 0 ? value * 2 : -value * 2 - 1;
}

function unZigZag(value: number): number {
  return value % 2 === 0 ? value / 2 : -(value + 1) / 2;
}

function fail(message: string): never {
  throw new InkPointCodecError(`Invalid packed ink points: ${message}`);
}

class ByteWriter {
  #bytes: Uint8Array;
  #length = 0;

  constructor(capacity: number) {
    this.#bytes = new Uint8Array(capacity);
  }

  byte(value: number): void {
    if (this.#length === this.#bytes.length) {
      const grown = new Uint8Array(this.#bytes.length * 2);
      grown.set(this.#bytes);
      this.#bytes = grown;
    }
    this.#bytes[this.#length] = value;
    this.#length += 1;
  }

  varint(value: number): void {
    let rest = value;
    while (rest >= 0x80) {
      this.byte((rest % 0x80) + 0x80);
      rest = Math.floor(rest / 0x80);
    }
    this.byte(rest);
  }

  finish(): Uint8Array {
    return this.#bytes.slice(0, this.#length);
  }
}

class ByteReader {
  readonly #bytes: Uint8Array;
  #offset = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
  }

  get remaining(): number {
    return this.#bytes.length - this.#offset;
  }

  byte(): number {
    const value = this.#bytes[this.#offset];
    if (value === undefined) fail("payload is truncated");
    this.#offset += 1;
    return value;
  }

  varint(): number {
    let value = 0;
    let scale = 1;
    for (let index = 0; index < MAX_VARINT_BYTES; index += 1) {
      const byte = this.byte();
      value += (byte % 0x80) * scale;
      if (byte < 0x80) {
        if (byte === 0 && index > 0) fail("varint is overlong");
        if (value > MAX_ZIGZAG) fail("varint overflows");
        return value;
      }
      scale *= 0x80;
    }
    fail("varint overflows");
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  let chunk = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index]!;
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    chunk += BASE64_CHARS[a >> 2]! + BASE64_CHARS[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    chunk += b === undefined ? "=" : BASE64_CHARS[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    chunk += c === undefined ? "=" : BASE64_CHARS[c & 63]!;
    if (chunk.length >= 0x4000) {
      chunks.push(chunk);
      chunk = "";
    }
  }
  chunks.push(chunk);
  return chunks.join("");
}

function base64ToBytes(text: string): Uint8Array {
  if (text.length % 4 !== 0) fail("text is not padded Base64");
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const bytes = new Uint8Array((text.length / 4) * 3 - padding);
  let offset = 0;
  for (let index = 0; index < text.length; index += 4) {
    const last = index + 4 === text.length;
    const a = sextet(text, index);
    const b = sextet(text, index + 1);
    const c = last && padding === 2 ? 0 : sextet(text, index + 2);
    const d = last && padding > 0 ? 0 : sextet(text, index + 3);
    // Unused bits must be zero so each payload has one textual form.
    if (last && ((padding === 2 && (b & 15) !== 0) || (padding === 1 && (c & 3) !== 0))) {
      fail("Base64 is not canonical");
    }
    bytes[offset++] = (a << 2) | (b >> 4);
    if (offset < bytes.length) bytes[offset++] = ((b & 15) << 4) | (c >> 2);
    if (offset < bytes.length) bytes[offset++] = ((c & 3) << 6) | d;
  }
  return bytes;
}

function sextet(text: string, index: number): number {
  const value = BASE64_VALUES[text.charCodeAt(index)] ?? -1;
  if (value < 0) fail("text is not padded Base64");
  return value;
}
