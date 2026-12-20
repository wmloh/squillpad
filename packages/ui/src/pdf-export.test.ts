import { describe, expect, it } from "vitest";

import { exportRasterPdf } from "./pdf-export";

describe("raster PDF export", () => {
  it("writes ordered pages, correct physical dimensions, lossless images and byte offsets", async () => {
    const images = [
      { width: 2, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]) },
      { width: 1, height: 2, data: new Uint8ClampedArray([0, 255, 0, 255, 0, 0, 0, 0]) },
    ];
    const order: number[] = [];
    const pdf = await exportRasterPdf(images.length, async (index) => {
      order.push(index);
      return images[index]!;
    });
    expect(order).toEqual([0, 1]);
    expect(pdf.type).toBe("application/pdf");
    const bytes = await pdf.arrayBuffer();
    const text = new TextDecoder("latin1").decode(bytes);
    expect(text).toMatch(/^%PDF-1\.4/u);
    expect(text).toContain("/Count 2 /Kids [3 0 R 6 0 R]");
    expect([...text.matchAll(/\/MediaBox \[([^\]]+)\]/gu)].map((match) => match[1])).toEqual([
      "0 0 1.5 0.75",
      "0 0 0.75 1.5",
    ]);
    const streams = [...text.matchAll(/\/Subtype \/Image.*?\/Length (\d+) >>\nstream\n/gu)];
    expect(streams).toHaveLength(2);
    const pixels = [];
    for (const stream of streams) {
      const start = stream.index + stream[0].length;
      const compressed = new Blob([bytes.slice(start, start + Number(stream[1]))]);
      const decompressed = compressed.stream().pipeThrough(new DecompressionStream("deflate"));
      pixels.push([...new Uint8Array(await new Response(decompressed).arrayBuffer())]);
    }
    expect(pixels).toEqual([
      [255, 0, 0, 0, 0, 255],
      [0, 255, 0, 255, 255, 255],
    ]);
    const xref = Number(/startxref\n(\d+)/u.exec(text)?.[1]);
    expect(text.slice(xref)).toMatch(/^xref\n0 9\n/u);
    const references = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n /gmu)];
    expect(references).toHaveLength(8);
    references.forEach((reference, index) => {
      expect(text.slice(Number(reference[1]))).toMatch(new RegExp(`^${index + 1} 0 obj\\n`, "u"));
    });
  });

  it("rejects an empty PDF", async () => {
    await expect(
      exportRasterPdf(0, async () => {
        throw new Error("Unexpected render");
      }),
    ).rejects.toThrow("A PDF needs at least one page");
  });
});
