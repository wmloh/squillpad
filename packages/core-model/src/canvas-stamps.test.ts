import { expect, test } from "vitest";
import {
  captureCanvasStamp,
  isCanvasStamp,
  readCanvasStamps,
  stampElementsAt,
  templateBounds,
  withCanvasStamp,
  withoutCanvasStamp,
  type CanvasElement,
} from "./index";

const id = (index: number) => `123e4567-e89b-42d3-a456-${String(index).padStart(12, "0")}`;

const ink: CanvasElement = {
  kind: "ink",
  id: id(1),
  position: [10, 20],
  z: 2,
  groupId: id(4),
  layerId: id(5),
  locked: true,
  inkReplaySourceId: id(6),
  points: [
    [0, 0],
    [20, 10],
  ],
  style: { color: "#112233", width: 8, opacity: 0.4, highlighter: true },
};
const shape: CanvasElement = {
  kind: "shape",
  id: id(2),
  position: [40, 50],
  z: 1,
  groupId: id(4),
  layerId: id(7),
  geometry: { kind: "rectangle", width: 60, height: 30 },
  style: { strokeColor: "#334455", strokeWidth: 2, fillColor: "#ddeeff", opacity: 0.6 },
};
const markdown: CanvasElement = {
  kind: "markdown",
  id: id(3),
  position: [0, 0],
  z: 0,
  width: 100,
  height: 100,
  source: `markdown/${id(3)}.md`,
};

test("captures only drawing records, detaches them from layers and groups, and places fresh copies", () => {
  const stamp = captureCanvasStamp([ink, shape, markdown], new Set([ink.id, markdown.id]), id(8))!;
  expect(isCanvasStamp(stamp)).toBe(true);
  expect(stamp.elements.map(({ id }) => id)).toEqual([shape.id, ink.id]);
  expect(stamp.elements.map(({ style }) => style)).toEqual([shape.style, ink.style]);
  expect(
    stamp.elements.every(
      (record) =>
        record.layerId === undefined && record.groupId === undefined && record.locked === undefined,
    ),
  ).toBe(true);
  expect(stamp.elements[1]).not.toHaveProperty("inkReplaySourceId");
  expect(stamp.elements[1]).not.toBe(ink);
  const bounds = templateBounds([ink, shape])!;
  let next = 9;
  const createId = () => id(next++);
  const first = stampElementsAt(stamp, { x: 300, y: 200 }, true, createId);
  const second = stampElementsAt(stamp, { x: 500, y: 400 }, true, createId);
  const third = stampElementsAt(stamp, { x: 700, y: 600 }, false, createId);
  expect(templateBounds(first)).toEqual({
    x: 300 - bounds.width / 2,
    y: 200 - bounds.height / 2,
    width: bounds.width,
    height: bounds.height,
  });
  expect(first[0]!.groupId).toBe(first[1]!.groupId);
  expect(first[0]!.groupId).not.toBe(second[0]!.groupId);
  expect(third.every((record) => record.groupId === undefined)).toBe(true);
  expect(new Set([...first, ...second, ...third].map(({ id }) => id)).size).toBe(6);
  expect(captureCanvasStamp([markdown], new Set([markdown.id]), id(8))).toBeUndefined();
});

test("persists independent project stamps by ID and validates their contents", () => {
  const stamp = captureCanvasStamp([ink, shape], new Set([ink.id, shape.id]), id(8))!;
  const another = { ...stamp, id: id(9) };
  const metadata = withCanvasStamp(withCanvasStamp({ existing: true }, stamp), another);
  expect(readCanvasStamps(metadata)).toEqual([stamp, another]);
  expect(readCanvasStamps(withCanvasStamp(metadata, stamp))).toHaveLength(2);
  expect(readCanvasStamps(withoutCanvasStamp(metadata, stamp.id))).toEqual([another]);
  expect(withoutCanvasStamp(metadata, stamp.id).existing).toBe(true);
  expect(isCanvasStamp({ id: stamp.id, elements: [markdown] })).toBe(false);
  expect(isCanvasStamp({ id: "invalid", elements: stamp.elements })).toBe(false);
});
