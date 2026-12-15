import {
  ORPHAN_IMAGE_GRACE_MS,
  type ProjectHierarchyService,
  type ProjectSession,
} from "@squillpad/storage";

import type { HostSynchronizationService } from "./host-synchronization.js";
import type { HostServerOptions } from "./http/host-route.js";

type MaintenanceOptions = Pick<
  HostServerOptions,
  | "cleanupRuntimeCache"
  | "storageDiagnostics"
  | "notebookHealth"
  | "cleanupOrphanImages"
  | "retryPageSave"
>;

/**
 * Storage maintenance and the notebook health report for an open project. Live rooms count as
 * image references, so an image placed but not yet saved is never reported or removed as unused.
 */
export function projectMaintenanceOptions(
  session: ProjectSession,
  hierarchy: ProjectHierarchyService | undefined,
  synchronization: HostSynchronizationService | undefined,
): MaintenanceOptions {
  const cleanupOrphanImages = async () =>
    session.cleanupOrphanImageAssets({
      liveImageAssets: await liveImageAssets(synchronization),
      modifiedBefore: Date.now() - ORPHAN_IMAGE_GRACE_MS,
    });
  return {
    cleanupRuntimeCache: async () => {
      await synchronization?.flush();
      return synchronization === undefined
        ? session.cleanupRuntimeCache()
        : synchronization.cleanupRuntimeCache();
    },
    storageDiagnostics: () => session.storageDiagnostics(),
    notebookHealth: async () =>
      session.notebookHealth({
        liveImageAssets: await liveImageAssets(synchronization),
        failedSavePageIds: failedSavePageIds(synchronization),
      }),
    cleanupOrphanImages: async () => {
      if (synchronization === undefined || hierarchy === undefined) return cleanupOrphanImages();
      // Serialized with hierarchy changes so no page moves while its assets are checked.
      let result: Awaited<ReturnType<typeof cleanupOrphanImages>> | undefined;
      await synchronization.runHierarchyMutation(async () => {
        result = await cleanupOrphanImages();
        return hierarchy.load();
      });
      return result!;
    },
    ...(synchronization === undefined
      ? {}
      : { retryPageSave: (pageId: string) => synchronization.flushPage(pageId) }),
  };
}

/** Image assets referenced by loaded live rooms, which canonical files may not show yet. */
async function liveImageAssets(
  synchronization: HostSynchronizationService | undefined,
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const assets = new Map<string, Set<string>>();
  for (const [pageId, content] of (await synchronization?.loadedPageContent()) ?? []) {
    const pageAssets = new Set<string>();
    for (const record of content.canvas) {
      if (record.kind === "image") pageAssets.add(record.asset);
    }
    assets.set(pageId, pageAssets);
  }
  return assets;
}

/** Pages whose most recent canonical save on this host failed. */
function failedSavePageIds(
  synchronization: HostSynchronizationService | undefined,
): ReadonlySet<string> {
  const canonical = synchronization?.status().canonical ?? {};
  return new Set(
    Object.entries(canonical)
      .filter(([, status]) => status.status === "error")
      .map(([key]) => key.slice(key.indexOf(":") + 1)),
  );
}
