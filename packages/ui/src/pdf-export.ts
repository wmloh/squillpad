type RasterPage = Pick<ImageData, "width" | "height" | "data">;

/** Creates a lossless, image-only PDF, rendering and compressing one page at a time. */
export async function exportRasterPdf(
  pageCount: number,
  renderPage: (index: number) => Promise<RasterPage>,
): Promise<Blob> {
  if (!Number.isSafeInteger(pageCount) || pageCount < 1) {
    throw new RangeError("A PDF needs at least one page");
  }

  const parts: BlobPart[] = [];
  const offsets = [0];
  let length = 0;
  // All PDF syntax is ASCII; binary image streams are counted by their actual byte length.
  function append(part: string | Blob) {
    parts.push(part);
    length += typeof part === "string" ? part.length : part.size;
  }
  function object(body: string, stream?: Blob) {
    offsets.push(length);
    append(`${offsets.length - 1} 0 obj\n${body}\n`);
    if (stream !== undefined) {
      append("stream\n");
      append(stream);
      append("\nendstream\n");
    }
    append("endobj\n");
  }

  append("%PDF-1.4\n");
  append(new Blob([new Uint8Array([37, 226, 227, 207, 211, 10])]));
  object("<< /Type /Catalog /Pages 2 0 R >>");
  const kids = Array.from({ length: pageCount }, (_, i) => `${3 + 3 * i} 0 R`).join(" ");
  object(`<< /Type /Pages /Count ${pageCount} /Kids [${kids}] >>`);

  for (let index = 0; index < pageCount; index++) {
    const page = await renderPage(index);
    const image = await compressRgb(page);
    const pageId = 3 + 3 * index;
    // Canvas presets are sized at 96 pixels per inch; PDF uses 72 points per inch.
    const width = (page.width * 72) / 96;
    const height = (page.height * 72) / 96;
    object(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 ${pageId + 2} 0 R >> >> /Contents ${pageId + 1} 0 R >>`,
    );
    const drawing = new Blob([`q\n${width} 0 0 ${height} 0 0 cm\n/Im0 Do\nQ\n`]);
    object(`<< /Length ${drawing.size} >>`, drawing);
    object(
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.size} >>`,
      image,
    );
  }

  const xref = length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1)) {
    append(`${String(offset).padStart(10, "0")} 00000 n \n`);
  }
  append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}

async function compressRgb({ width, height, data }: RasterPage): Promise<Blob> {
  // The SVG exporter supplies an opaque background. Flatten any remaining transparency to white.
  const rgb = new Uint8Array(width * height * 3);
  for (let source = 0, target = 0; source < data.length; source += 4, target += 3) {
    const alpha = data[source + 3]! / 255;
    for (let channel = 0; channel < 3; channel++) {
      rgb[target + channel] = Math.round(data[source + channel]! * alpha + 255 * (1 - alpha));
    }
  }
  const compressed = new Blob([rgb]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Response(compressed).blob();
}
