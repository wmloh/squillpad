import type { PagePersistenceSnapshot } from "./page-persistence.js";

/** The local edit version a stage covered and when that was last confirmed. */
export interface SaveStageMark {
  readonly version: number;
  readonly at: number;
}

/**
 * Save confirmations for one page in this browser. Versions count local edits only, so remote
 * updates and offline cache replays never make a page look as if it holds unsent changes.
 */
export interface PageSaveProgress {
  readonly localVersion: number;
  readonly browserStorage: boolean;
  readonly browser?: SaveStageMark;
  readonly host?: SaveStageMark & { readonly revision: number };
  readonly disk?: SaveStageMark;
  readonly error?: string;
}

export type SaveStageState = "reached" | "pending" | "unknown" | "unavailable" | "error";

export interface SaveStage {
  readonly state: SaveStageState;
  /** When the stage last covered every local edit known at the time. */
  readonly at?: number;
}

export interface PageSaveStages {
  readonly browser: SaveStage;
  readonly host: SaveStage;
  readonly disk: SaveStage;
}

export function initialSaveProgress(browserStorage: boolean): PageSaveProgress {
  return { localVersion: 0, browserStorage };
}

export function recordLocalEdit(progress: PageSaveProgress): PageSaveProgress {
  return { ...progress, localVersion: progress.localVersion + 1 };
}

/** Advances a mark, keeping the first time a version was confirmed rather than the latest poll. */
function advance<Mark extends SaveStageMark>(previous: Mark | undefined, next: Mark): Mark {
  return previous !== undefined && previous.version >= next.version ? previous : next;
}

export function recordBrowserRetained(
  progress: PageSaveProgress,
  version: number,
  at: number,
): PageSaveProgress {
  const browser = advance(progress.browser, { version, at });
  return browser === progress.browser ? progress : { ...progress, browser };
}

/**
 * Records a host persistence answer requested when `version` local edits had been sent. The host
 * answers after the preceding updates on the connection, so it acknowledges every one of them.
 */
export function recordHostSnapshot(
  progress: PageSaveProgress,
  version: number,
  snapshot: PagePersistenceSnapshot,
  at: number,
): PageSaveProgress {
  const previous = progress.host;
  let disk = progress.disk;
  // An earlier acknowledgement reaches disk once the host persists the revision it reported.
  if (previous !== undefined && snapshot.persistedRevision >= previous.revision) {
    disk = advance(disk, { version: previous.version, at });
  }
  if (snapshot.persistedRevision >= snapshot.revision && snapshot.status !== "error") {
    disk = advance(disk, { version, at });
  }
  const host = advance(previous, { version, at, revision: snapshot.revision });
  const error = snapshot.status === "error" ? snapshot.error : undefined;
  if (host === previous && disk === progress.disk && error === progress.error) return progress;
  const { error: _previousError, ...rest } = progress;
  return {
    ...rest,
    host,
    ...(disk === undefined ? {} : { disk }),
    ...(error === undefined ? {} : { error }),
  };
}

function stage(mark: SaveStageMark | undefined, localVersion: number): SaveStage {
  if (mark === undefined) return { state: localVersion === 0 ? "unknown" : "pending" };
  return { state: mark.version >= localVersion ? "reached" : "pending", at: mark.at };
}

export function deriveSaveStages(progress: PageSaveProgress): PageSaveStages {
  const disk = stage(progress.disk, progress.localVersion);
  return {
    browser: progress.browserStorage
      ? stage(progress.browser, progress.localVersion)
      : { state: "unavailable" },
    host: stage(progress.host, progress.localVersion),
    disk:
      progress.error !== undefined && disk.state !== "reached" ? { ...disk, state: "error" } : disk,
  };
}

/** Whether some local edits are not yet acknowledged by the host. */
export function hasUnacknowledgedEdits(progress: PageSaveProgress | undefined): boolean {
  return progress !== undefined && progress.localVersion > (progress.host?.version ?? 0);
}
