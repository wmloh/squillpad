import type { RestorableImageAsset } from "@squillpad/ui";
import { accessHeaders } from "./host-access";
import { activePageContentCache } from "./page-content-cache";

const imageAssetCache = new Map<string, Promise<Blob>>();

/** Drops cached image bytes for a page whose live view was released or deleted. */
export function forgetPageImageAssets(pageId: string): void {
  for (const path of imageAssetCache.keys()) {
    // Paths have the form /api/pages/<section>/<page>/assets/<file>.
    if (path.split("/")[4] === pageId) imageAssetCache.delete(path);
  }
}

export function fetchImageAsset(sectionId: string, pageId: string, asset: string): Promise<Blob> {
  const filename = asset.replace(/^assets\//, "");
  const path = `/api/pages/${sectionId}/${pageId}/assets/${filename}`;
  const cached = imageAssetCache.get(path);
  if (cached !== undefined) return cached;
  const cache = activePageContentCache();
  const pending = fetch(path, { headers: accessHeaders() }).then(
    async (response) => {
      if (!response.ok) throw new Error(`Could not load image asset (${response.status})`);
      const blob = await response.blob();
      void cache?.writeAsset(pageId, asset, blob);
      return blob;
    },
    // Without the host, show the bytes stored when this page was last viewed, if any.
    async (reason: unknown) => {
      const stored = await cache?.readAsset(pageId, asset);
      if (stored === undefined) throw reason;
      return stored;
    },
  );
  imageAssetCache.set(path, pending);
  void pending.catch(() => {
    if (imageAssetCache.get(path) === pending) imageAssetCache.delete(path);
  });
  return pending;
}

export async function uploadImageAsset(
  sectionId: string,
  pageId: string,
  blob: Blob,
): Promise<string> {
  const response = await fetch(`/api/pages/${sectionId}/${pageId}/assets`, {
    method: "PUT",
    headers: { ...accessHeaders(), "content-type": blob.type },
    body: blob,
  });
  const result = (await response.json()) as {
    readonly asset?: unknown;
    readonly error?: unknown;
  };
  if (!response.ok || typeof result.asset !== "string") {
    throw new Error(
      typeof result.error === "string" ? result.error : "Could not store image asset",
    );
  }
  imageAssetCache.set(`/api/pages/${sectionId}/${pageId}/${result.asset}`, Promise.resolve(blob));
  void activePageContentCache()?.writeAsset(pageId, result.asset, blob);
  return result.asset;
}

/**
 * Re-uploads retained bytes for any asset storage cleanup removed from the host. Content-addressed
 * uploads recreate the same asset name, so restored references resolve again.
 */
export async function restoreImageAssets(
  sectionId: string,
  pageId: string,
  assets: readonly RestorableImageAsset[],
): Promise<void> {
  await Promise.all(
    assets.map(async ({ asset, blob }) => {
      const path = `/api/pages/${sectionId}/${pageId}/assets/${asset.replace(/^assets\//, "")}`;
      // Bypass the browser cache: a cached response does not show whether the file still exists.
      const present = await fetch(path, {
        method: "HEAD",
        cache: "no-store",
        headers: accessHeaders(),
      }).then(
        (response) => response.ok,
        () => false,
      );
      if (present) return;
      const bytes = blob ?? (await imageAssetCache.get(path)?.catch(() => undefined));
      if (bytes === undefined) {
        throw new Error("An image needed to undo this change is unavailable");
      }
      if ((await uploadImageAsset(sectionId, pageId, bytes)) !== asset) {
        throw new Error("A restored image does not match its original contents");
      }
    }),
  );
}
