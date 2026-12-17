import { describe, expect, it } from "vitest";

import { canonicalCoordinate, type InkPoint } from "./canonical-format.js";
import {
  INK_POINT_CODEC_MAX_UNITS,
  InkPointCodecError,
  decodeInkPointsBase64,
  encodeInkPointsBase64,
  packInkPoints,
  unpackInkPoints,
} from "./ink-point-codec.js";

const roundTrip = (points: readonly InkPoint[]) => {
  const bytes = packInkPoints(points);
  expect(bytes).toBeDefined();
  const decoded = unpackInkPoints(bytes!);
  expect(JSON.stringify(decoded)).toBe(JSON.stringify(points));
  decoded
    .flat()
    .forEach((value, index) => expect(Object.is(value, points.flat()[index])).toBe(true));
  return bytes!;
};

const bytes = (...values: number[]) => Uint8Array.from(values);
const varint = (value: number): number[] =>
  value < 0x80 ? [value] : [(value % 0x80) + 0x80, ...varint(Math.floor(value / 0x80))];

describe("ink point codec", () => {
  it("round-trips canonical coordinates exactly from nonzero starts with negative deltas", () => {
    let seed = 7;
    const random = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31) * 2 - 1;
    for (let stroke = 0; stroke < 200; stroke += 1) {
      const origin = random() * 10 ** (stroke % 9);
      const points: InkPoint[] = [];
      for (let index = 0; index < 1 + (stroke % 40); index += 1) {
        points.push([
          canonicalCoordinate(origin + random() * 500),
          canonicalCoordinate(-origin + random() * 0.01),
        ]);
      }
      roundTrip(points);
    }
    roundTrip([
      [-123.456, 0.001],
      [-0.001, -987654.321],
      [5, 5],
      [5, 5],
    ]);
  });

  it("encodes deterministically with an explicit first point", () => {
    expect([
      ...roundTrip([
        [1.5, -0.002],
        [1.501, -0.002],
      ]),
    ]).toEqual([1, 2, 0xb8, 0x17, 3, 2, 0]);
    expect(encodeInkPointsBase64([[0, 0]])).toBe("AQEAAA==");
  });

  it("stores negative zero as its canonical JSON value", () => {
    expect(unpackInkPoints(packInkPoints([[-0, 1]])!)).toEqual([[0, 1]]);
  });

  it("round-trips extreme in-range coordinates without 32-bit truncation", () => {
    const edge = INK_POINT_CODEC_MAX_UNITS / 1000;
    roundTrip([
      [edge, -edge],
      [-edge, edge],
      [2 ** 31 / 1000, -(2 ** 32) / 1000 - 0.001],
    ]);
  });

  it("falls back for coordinates it cannot reproduce exactly", () => {
    const edge = INK_POINT_CODEC_MAX_UNITS / 1000;
    for (const value of [0.0001, 1 / 3, Number.NaN, Infinity, edge + 0.001, 1e300]) {
      expect(
        packInkPoints([
          [0, 0],
          [value, 1],
        ]),
      ).toBeUndefined();
    }
    expect(packInkPoints([])).toBeUndefined();
    expect(packInkPoints([[1, 2, 3] as unknown as InkPoint])).toBeUndefined();
  });

  it("rejects malformed, truncated, overflowing and oversized payloads", () => {
    const valid = packInkPoints([
      [1, 2],
      [3, 4],
    ])!;
    const malformed = [
      bytes(),
      bytes(2, 1, 0, 0),
      bytes(1, 0),
      valid.subarray(0, valid.length - 1),
      bytes(...valid, 0),
      bytes(1, 1, 0x80, 0, 0),
      bytes(1, 1, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01, 0),
      bytes(1, 1, 0xfe, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f, 0),
      bytes(1, 0xff, 0xff, 0xff, 0x7f, 0, 0),
      bytes(1, 2, ...varint(2 * INK_POINT_CODEC_MAX_UNITS), 0, 2, 0),
    ];
    for (const payload of malformed) {
      expect(() => unpackInkPoints(payload)).toThrow(InkPointCodecError);
    }
    expect(() => unpackInkPoints(valid, { maxPoints: 1 })).toThrow(/point count/);
    expect(() => unpackInkPoints(valid, { maxBytes: valid.length - 1 })).toThrow(/exceeds/);
  });

  it("accepts only canonical padded Base64", () => {
    const text = encodeInkPointsBase64([
      [1, 2],
      [3, 4],
    ])!;
    expect(decodeInkPointsBase64(text)).toEqual([
      [1, 2],
      [3, 4],
    ]);
    for (let count = 1; count <= 12; count += 1) {
      const points = Array.from(
        { length: count },
        (_, index): InkPoint => [canonicalCoordinate(index * 7.3), -index],
      );
      expect(encodeInkPointsBase64(points)).toBe(
        btoa(String.fromCharCode(...packInkPoints(points)!)),
      );
    }
    for (const invalid of [text.replace(/=+$/, ""), ` ${text}`, "AQEAAB==", "*AAA"]) {
      expect(() => decodeInkPointsBase64(invalid)).toThrow(InkPointCodecError);
    }
    expect(() => decodeInkPointsBase64("A".repeat(4000), { maxBytes: 100 })).toThrow(/exceeds/);
  });
});
