import type { CanvasMeasurement } from "@squillpad/core-model";

type Stage = Parameters<NonNullable<CanvasMeasurement["saveStage"]>>[0];

interface Sample {
  previewFrameMs?: number;
  commitFrameMs?: number;
  commitStartedAt?: number;
  insertedId?: string;
  stages: Partial<Record<Stage, { version: number; ms: number }>>;
  work?: Record<string, number>;
}

declare global {
  interface Window {
    canvasBaseline?: { arm: () => void; sample: Sample };
  }
}

/** Runs in the browser before the application loads. */
export function installCanvasBaselineProbe() {
  const ink = "[data-canvas-element-id].kind-ink";
  const preview = ".canvas-ink-preview path";
  let sample: Sample = { stages: {} };
  let existing = new Set<string>();
  let waitingForMove = false;
  const afterPaintOpportunity = (callback: () => void) =>
    requestAnimationFrame(() => requestAnimationFrame(callback));
  const afterMutation = (ready: () => boolean, callback: () => void) => {
    const observer = new MutationObserver(() => {
      if (!ready()) return;
      observer.disconnect();
      afterPaintOpportunity(callback);
    });
    observer.observe(document.querySelector(".canvas-world")!, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["d", "hidden"],
    });
  };

  window.canvasBaseline = {
    arm() {
      existing = new Set(
        Array.from(
          document.querySelectorAll<HTMLElement>(ink),
          (element) => element.dataset.canvasElementId!,
        ),
      );
      sample = { stages: {} };
      waitingForMove = true;
    },
    get sample() {
      return sample;
    },
  };
  document.addEventListener(
    "pointermove",
    (event) => {
      if (!waitingForMove || event.buttons !== 1) return;
      waitingForMove = false;
      const previousPath = document.querySelector(preview)?.getAttribute("d");
      afterMutation(
        () => {
          const path = document.querySelector(preview);
          const next = path?.getAttribute("d");
          return Boolean(next && next !== previousPath && !path?.closest("[hidden]"));
        },
        () => {
          sample.previewFrameMs = performance.now() - event.timeStamp;
        },
      );
    },
    true,
  );

  document.addEventListener(
    "pointerup",
    (event) => {
      if (
        waitingForMove ||
        sample.commitStartedAt !== undefined ||
        sample.previewFrameMs === undefined
      )
        return;
      const started = event.timeStamp;
      sample.commitStartedAt = started;
      globalThis.__squillpadCanvasMeasurement = {
        work: {},
        saveStage(stage, version) {
          sample.stages[stage] ??= { version, ms: performance.now() - started };
        },
      };
      let insertedId: string | undefined;
      afterMutation(
        () => {
          const inserted = Array.from(document.querySelectorAll<HTMLElement>(ink)).find(
            (element) =>
              !existing.has(element.dataset.canvasElementId!) &&
              Boolean(element.querySelector("svg path[d]")),
          );
          insertedId = inserted?.dataset.canvasElementId;
          return insertedId !== undefined;
        },
        () => {
          sample.insertedId = insertedId!;
          sample.commitFrameMs = performance.now() - started;
          sample.work = { ...globalThis.__squillpadCanvasMeasurement!.work };
        },
      );
    },
    true,
  );
}

export async function browserUpdatePayload() {
  const names = (await indexedDB.databases()).flatMap(({ name }) =>
    name?.startsWith("squillpad.2:") ? [name] : [],
  );
  if (names.length !== 1) throw new Error(`Expected one page database, found ${names.length}`);
  return new Promise<{ entries: number; bytes: number }>((resolve, reject) => {
    const opened = indexedDB.open(names[0]!);
    opened.onerror = () => reject(opened.error);
    opened.onsuccess = () => {
      const db = opened.result;
      const transaction = db.transaction("updates");
      const request = transaction.objectStore("updates").getAll();
      transaction.onabort = () => {
        db.close();
        reject(transaction.error);
      };
      transaction.oncomplete = () => {
        db.close();
        const records = request.result as Uint8Array[];
        resolve({
          entries: records.length,
          bytes: records.reduce((sum, entry) => sum + entry.byteLength, 0),
        });
      };
    };
  });
}
