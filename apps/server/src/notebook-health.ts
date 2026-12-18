import type { NotebookHealthSummary } from "@squillpad/core-model";
import {
  NotebookHealthCache,
  ORPHAN_IMAGE_GRACE_MS,
  type NotebookHealthChange,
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
  | "notebookHealthSummary"
  | "invalidateNotebookHealth"
  | "cleanupOrphanImages"
  | "retryPageSave"
>;

/** Timers longer than this overflow; the deadline is checked again when it fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Keeps the notebook health report current from cached page summaries. Changes are reported
 * through `invalidate`; issues that appear only with elapsed time, such as orphan images leaving
 * their grace period, publish one health event when they become due instead of a recurring scan.
 */
export class NotebookHealthMonitor {
  readonly #cache: NotebookHealthCache;
  readonly #publish: () => void;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #deadline: number | undefined;
  #closed = false;

  constructor(
    session: ProjectSession,
    synchronization: () => HostSynchronizationService | undefined,
    publish: () => void,
  ) {
    this.#publish = publish;
    this.#cache = new NotebookHealthCache(session, {
      liveImageAssets: (pageIds) => liveImageAssets(synchronization(), pageIds),
      failedSavePageIds: () => failedSavePageIds(synchronization()),
    });
  }

  invalidate(change: NotebookHealthChange): void {
    this.#cache.invalidate(change);
  }

  async summary(): Promise<NotebookHealthSummary> {
    const result = await this.#cache.summary();
    this.#schedule(result.nextDeadline);
    return result.value;
  }

  async report() {
    const result = await this.#cache.report();
    this.#schedule(result.nextDeadline);
    return result.value;
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #schedule(deadline: number | undefined): void {
    if (this.#closed || deadline === this.#deadline) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#deadline = deadline;
    if (deadline === undefined) return;
    const fire = () => {
      this.#timer = undefined;
      const remaining = deadline - Date.now();
      if (remaining > 0) {
        this.#timer = setTimeout(fire, Math.min(remaining, MAX_TIMER_MS));
        this.#timer.unref();
        return;
      }
      // The next request measures the due issue and schedules any later deadline.
      this.#deadline = undefined;
      if (!this.#closed) this.#publish();
    };
    this.#timer = setTimeout(fire, Math.min(Math.max(0, deadline - Date.now()), MAX_TIMER_MS));
    this.#timer.unref();
  }
}

/**
 * Storage maintenance and the notebook health report for an open project. Live rooms count as
 * image references, so an image placed but not yet saved is never reported or removed as unused.
 */
export function projectMaintenanceOptions(
  session: ProjectSession,
  hierarchy: ProjectHierarchyService | undefined,
  synchronization: HostSynchronizationService | undefined,
  health: NotebookHealthMonitor = new NotebookHealthMonitor(
    session,
    () => synchronization,
    () => undefined,
  ),
): MaintenanceOptions {
  const cleanupOrphanImages = async () => {
    try {
      return await session.cleanupOrphanImageAssets({
        liveImageAssets: await liveImageAssets(synchronization),
        modifiedBefore: Date.now() - ORPHAN_IMAGE_GRACE_MS,
      });
    } finally {
      health.invalidate({ allAssets: true });
    }
  };
  return {
    cleanupRuntimeCache: async () => {
      await synchronization?.flush();
      return synchronization === undefined
        ? session.cleanupRuntimeCache()
        : synchronization.cleanupRuntimeCache();
    },
    storageDiagnostics: () => session.storageDiagnostics(),
    notebookHealth: () => health.report(),
    notebookHealthSummary: () => health.summary(),
    invalidateNotebookHealth: (change) => health.invalidate(change),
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
  pageIds?: ReadonlySet<string>,
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const assets = new Map<string, Set<string>>();
  for (const [pageId, content] of (await synchronization?.loadedPageContent(pageIds)) ?? []) {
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
