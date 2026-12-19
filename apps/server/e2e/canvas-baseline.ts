import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { ProjectSession } from "@squillpad/storage";
import { ProjectHierarchyService } from "@squillpad/storage";

import {
  createSyntheticStressPage,
  type SyntheticStressPageOptions,
} from "../../../packages/ui/src/performance-fixture.js";

interface SeedOptions {
  readonly fixture: Omit<SyntheticStressPageOptions, "imageAssets">;
  readonly assets?: "repeated" | "unique";
}

export async function seedCanvasBaseline(session: ProjectSession, options: SeedOptions) {
  const hierarchy = new ProjectHierarchyService(session);
  const section = (await hierarchy.load()).sections[0]!;
  const sectionId = section.manifest.id;
  const pageIds = [section.pages[0]!.id];
  if (options.assets !== undefined) {
    for (const title of ["Fixture sibling A", "Fixture sibling B"]) {
      pageIds.push((await hierarchy.createPage(sectionId, title)).createdId);
    }
  }
  for (const [pageIndex, pageId] of pageIds.entries()) {
    const imageAssets = [];
    if (options.assets !== undefined) {
      for (let image = 0; image < 8; image += 1) {
        const assetIndex = options.assets === "repeated" ? image % 2 : pageIndex * 8 + image;
        imageAssets.push(await hierarchy.saveImageAsset(sectionId, pageId, imagePng(assetIndex)));
      }
    }
    const fixture = createSyntheticStressPage({ ...options.fixture, imageAssets });
    await hierarchy.savePageContent(
      sectionId,
      pageId,
      fixture.elements,
      fixture.markdownSources,
      fixture.layers,
    );
  }
  return { sectionId, pageIds };
}

export async function canvasBaselineStorage(
  session: ProjectSession,
  { sectionId, pageIds }: Awaited<ReturnType<typeof seedCanvasBaseline>>,
) {
  const health = await session.notebookHealth();
  const pages = await Promise.all(
    pageIds.map(async (pageId) => {
      const directory = join(session.projectRoot, "sections", sectionId, "pages", pageId);
      const manifest = (await stat(join(directory, "page.json"))).size;
      const canvas = (await stat(join(directory, "canvas.jsonl"))).size;
      const markdown = await sizes(join(directory, "markdown"));
      const assets = await sizes(join(directory, "assets"));
      const attribution = health.pages.find((page) => page.pageId === pageId)!;
      if (attribution.unreadable || attribution.bytes !== manifest + canvas + markdown + assets) {
        throw new Error(`Canonical attribution does not match files for ${pageId}`);
      }
      return { manifest, canvas, markdown, assets, attribution };
    }),
  );
  const sync = join(session.projectRoot, ".squillpad-runtime", "sync");
  return {
    pages,
    canonicalProject: health.storage.canonicalBytes,
    crossPageDuplicateAssetBytes: health.totals.sharedImageDuplicateBytes,
    hostRuntime: {
      snapshot: await sizes(sync, ".snapshot"),
      uncompactJournal: await sizes(sync, ".updates"),
    },
  };
}

async function sizes(directory: string, suffix = ""): Promise<number> {
  const files = await readdir(directory, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const filesSizes = await Promise.all(
    files
      .filter((file) => file.isFile() && file.name.endsWith(suffix))
      .map(async (file) => (await stat(join(directory, file.name))).size),
  );
  return filesSizes.reduce((total, size) => total + size, 0);
}

function imagePng(seed: number): Uint8Array {
  const width = 128;
  const height = 96;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rowBytes = width * 3 + 1;
  const pixels = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * rowBytes + 1 + x * 3;
      pixels[i] = (x * 3 + seed * 19) % 256;
      pixels[i + 1] = (y * 5 + seed * 7) % 256;
      pixels[i + 2] = ((x ^ y) + seed * 13) % 256;
    }
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([prefix, body, checksum]);
}
