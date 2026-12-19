import { describe, expect, it } from "vitest";
import {
  addBoardCard,
  createBoardRecord,
  orderedBoardColumns,
  setBoardCardDetail,
  type BoardCanvasRecord,
  type CanvasElement,
} from "@squillpad/core-model";
import {
  applyClipboardBatch,
  decodeClipboard,
  encodeClipboard,
  prepareClipboardBatch,
  readClipboardImage,
} from "./canvas-clipboard";
import type { PageSnapshot } from "./canvas-history";

const id = "323e4567-e89b-42d3-a456-426614174002";
const snapshot: PageSnapshot = {
  elements: [
    {
      id,
      kind: "markdown",
      position: [-25, 40],
      width: 300,
      height: 72,
      z: 0,
      source: `markdown/${id}.md`,
    },
  ],
  sources: { [id]: "# Portable $x^2$" },
};
const imageSnapshot: PageSnapshot = {
  elements: [
    {
      id: "423e4567-e89b-42d3-a456-426614174003",
      kind: "image",
      position: [12, 18],
      width: 64,
      height: 48,
      z: 0,
      asset: `assets/${"a".repeat(64)}.png`,
    },
  ],
  sources: {},
  imageData: { "423e4567-e89b-42d3-a456-426614174003": "data:image/png;base64,AAAA" },
};
describe("canvas clipboard", () => {
  it("round trips canonical objects and exact Markdown", () => {
    expect(decodeClipboard(encodeClipboard(snapshot))).toEqual(snapshot);
  });
  it("round trips image objects and transient image bytes without Markdown sources", () => {
    expect(decodeClipboard(encodeClipboard(imageSnapshot))).toEqual(imageSnapshot);
  });
  it("ignores plain text, malformed records and missing sources", () => {
    for (const text of [
      "hello",
      "null",
      "{}",
      encodeClipboard({ ...snapshot, sources: {} }),
      encodeClipboard({ ...snapshot, elements: [{ ...snapshot.elements[0]!, id: "invalid" }] }),
    ]) {
      expect(decodeClipboard(text)).toBeUndefined();
    }
  });
  it("pastes board cards with their notes under the new card IDs", async () => {
    let counter = 0;
    const nextId = () => `00000000-0000-4000-8000-${(counter++).toString(16).padStart(12, "0")}`;
    const card = "00000000-0000-4000-8000-0000000000aa";
    let board = createBoardRecord("523e4567-e89b-42d3-a456-426614174004", { x: 0, y: 0 }, nextId);
    board = addBoardCard(board, orderedBoardColumns(board)[0]![0], card, "Card");
    board = setBoardCardDetail(board, card, "notes", true);
    const copied: PageSnapshot = { elements: [board], sources: { [card]: "Card notes" } };
    expect(decodeClipboard(encodeClipboard(copied))).toEqual(copied);
    expect(decodeClipboard(encodeClipboard({ ...copied, sources: {} }))).toBeUndefined();

    const batch = await prepareClipboardBatch(copied, { createId: nextId });
    const pasted = batch!.elements[0] as BoardCanvasRecord;
    const [pastedCard] = Object.keys(pasted.cards);
    expect(pastedCard).not.toBe(card);
    expect(batch!.sources).toEqual({ [pastedCard!]: "Card notes" });
  });
  it("rejects oversized GIFs without stripping their animation", async () => {
    const oversized = new Blob([new Uint8Array(25 * 1024 * 1024 + 1)], { type: "image/gif" });
    await expect(readClipboardImage(oversized)).rejects.toThrow(
      "Animated GIF exceeds the 25 MiB limit",
    );
  });
  describe("paste batches", () => {
    const uuid = (n: number) => `${String(n).padStart(8, "0")}-e89b-42d3-a456-426614174000`;
    const ids = () => {
      let next = 100;
      return () => uuid((next += 1));
    };
    const deferred = <T>() => {
      let resolve!: (value: T) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
    const readImageData = () => Promise.resolve(new Blob(["png"], { type: "image/png" }));
    const asset = (letter: string) => `assets/${letter.repeat(64)}.png`;
    // Image above Markdown in z order, listed out of order, sharing one group.
    const grouped: CanvasElement[] = [
      { ...imageSnapshot.elements[0]!, z: 1, groupId: uuid(9) },
      { ...snapshot.elements[0]!, z: 0, groupId: uuid(9) },
    ];
    const clipboard = { ...imageSnapshot, elements: grouped, sources: snapshot.sources };

    it("keeps sources and assets with their copies and remaps groups", async () => {
      const batch = (await prepareClipboardBatch(clipboard, {
        createId: ids(),
        readImageData,
        saveImageAsset: () => Promise.resolve(asset("b")),
      }))!;
      const [markdown, image] = batch.elements;
      expect(markdown?.kind).toBe("markdown");
      expect(image).toMatchObject({ kind: "image", asset: asset("b") });
      expect(batch.sources).toEqual({ [markdown!.id]: "# Portable $x^2$" });
      expect(markdown?.groupId).toBe(image?.groupId);
      expect(markdown?.groupId).not.toBe(uuid(9));
      expect(new Set(batch.elements.map((element) => element.id)).has(id)).toBe(false);
    });

    it("adds a delayed batch on top of edits made while it was prepared", async () => {
      const upload = deferred<string>();
      const pending = prepareClipboardBatch(clipboard, {
        createId: ids(),
        readImageData,
        saveImageAsset: () => upload.promise,
      });
      const drawn: CanvasElement = { ...imageSnapshot.elements[0]!, id: uuid(1), z: 0 };
      const remote: CanvasElement = { ...snapshot.elements[0]!, id: uuid(2), z: 1 };
      upload.resolve(asset("c"));
      const batch = (await pending)!;
      const latest = { elements: [drawn, remote], sources: { [uuid(2)]: "remote" } };
      const next = applyClipboardBatch(latest, batch);
      expect(next.elements.map((element) => element.id)).toEqual([
        uuid(1),
        uuid(2),
        ...batch.elements.map((element) => element.id),
      ]);
      expect(next.elements.map((element) => element.z)).toEqual([0, 1, 2, 3]);
      expect(next.sources).toEqual({ [uuid(2)]: "remote", ...batch.sources });
    });

    it("abandons the batch when the target changes during an upload", async () => {
      const upload = deferred<string>();
      let current = true;
      const pending = prepareClipboardBatch(
        { ...clipboard, elements: [...grouped, { ...grouped[0]!, id: uuid(3), z: 2 }] },
        {
          createId: ids(),
          readImageData,
          isCurrent: () => current,
          saveImageAsset: () => upload.promise,
        },
      );
      current = false;
      upload.resolve(asset("d"));
      await expect(pending).resolves.toBeUndefined();
    });

    it("rejects without a partial batch when an upload fails", async () => {
      const upload = deferred<string>();
      const pending = prepareClipboardBatch(clipboard, {
        createId: ids(),
        readImageData,
        saveImageAsset: () => upload.promise,
      });
      upload.reject(new Error("Could not store image asset"));
      await expect(pending).rejects.toThrow("Could not store image asset");
      await expect(pending).rejects.toMatchObject({ kind: "upload" });
    });
  });
});
