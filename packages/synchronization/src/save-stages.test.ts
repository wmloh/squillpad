import { describe, expect, it } from "vitest";

import {
  deriveSaveStages,
  hasUnacknowledgedEdits,
  initialSaveProgress,
  recordBrowserRetained,
  recordHostSnapshot,
  recordLocalEdit,
} from "./save-stages.js";

const saved = (revision: number) =>
  ({ status: "saved", revision, persistedRevision: revision, dirty: false }) as const;
const saving = (revision: number, persistedRevision: number) =>
  ({ status: "saving", revision, persistedRevision, dirty: true }) as const;

describe("page save stages", () => {
  it("starts unknown and marks every stage pending after an unconfirmed local edit", () => {
    const initial = initialSaveProgress(true);
    expect(deriveSaveStages(initial)).toEqual({
      browser: { state: "unknown" },
      host: { state: "unknown" },
      disk: { state: "unknown" },
    });
    expect(hasUnacknowledgedEdits(initial)).toBe(false);

    const edited = recordLocalEdit(recordBrowserRetained(initial, 0, 10));
    expect(deriveSaveStages(edited)).toEqual({
      browser: { state: "pending", at: 10 },
      host: { state: "pending" },
      disk: { state: "pending" },
    });
    expect(hasUnacknowledgedEdits(edited)).toBe(true);
  });

  it("progresses from browser storage to host acknowledgement to disk", () => {
    let progress = recordLocalEdit(recordLocalEdit(initialSaveProgress(true)));
    progress = recordBrowserRetained(progress, 2, 100);
    progress = recordHostSnapshot(progress, 2, saving(7, 5), 200);
    expect(deriveSaveStages(progress)).toEqual({
      browser: { state: "reached", at: 100 },
      host: { state: "reached", at: 200 },
      disk: { state: "pending" },
    });
    expect(hasUnacknowledgedEdits(progress)).toBe(false);

    // A later answer covering the earlier revision completes the disk stage for those edits.
    progress = recordLocalEdit(progress);
    progress = recordHostSnapshot(progress, 3, saving(9, 7), 300);
    expect(progress.disk).toEqual({ version: 2, at: 300 });
    expect(deriveSaveStages(progress).disk.state).toBe("pending");

    progress = recordHostSnapshot(progress, 3, saved(9), 400);
    expect(deriveSaveStages(progress)).toMatchObject({
      host: { state: "reached", at: 300 },
      disk: { state: "reached", at: 400 },
    });
  });

  it("keeps the first confirmation time for unchanged edits and returns the same state", () => {
    let progress = recordLocalEdit(initialSaveProgress(true));
    progress = recordHostSnapshot(progress, 1, saved(2), 100);
    const repeated = recordHostSnapshot(progress, 1, saved(2), 900);
    expect(repeated).toBe(progress);
    expect(deriveSaveStages(repeated)).toMatchObject({
      host: { at: 100 },
      disk: { at: 100 },
    });
  });

  it("keeps the newest confirmation when answers arrive out of order", () => {
    let progress = recordLocalEdit(recordLocalEdit(initialSaveProgress(true)));
    progress = recordBrowserRetained(progress, 2, 50);
    progress = recordBrowserRetained(progress, 1, 60);
    expect(progress.browser).toEqual({ version: 2, at: 50 });
    progress = recordHostSnapshot(progress, 2, saving(4, 0), 70);
    progress = recordHostSnapshot(progress, 1, saving(3, 0), 80);
    expect(progress.host).toEqual({ version: 2, at: 70, revision: 4 });
  });

  it("reports save failures and pages without browser storage", () => {
    let progress = recordLocalEdit(initialSaveProgress(false));
    progress = recordHostSnapshot(
      progress,
      1,
      { status: "error", revision: 3, persistedRevision: 3, dirty: true, error: "Disk full" },
      100,
    );
    expect(progress.error).toBe("Disk full");
    expect(deriveSaveStages(progress)).toEqual({
      browser: { state: "unavailable" },
      host: { state: "reached", at: 100 },
      disk: { state: "error" },
    });
    progress = recordHostSnapshot(progress, 1, saved(3), 200);
    expect(progress.error).toBeUndefined();
    expect(deriveSaveStages(progress).disk).toEqual({ state: "reached", at: 200 });
  });
});
