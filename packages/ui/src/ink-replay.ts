import { useCallback, useEffect, useRef, useState } from "react";
import type { CanvasElement, InkReplayStep, InkReplayTake } from "@squillpad/core-model";
import { prefersReducedMotion } from "./motion";

interface Recording {
  readonly pageId: string;
  readonly layerId: string;
  readonly steps: InkReplayStep[];
  stroke?: { readonly id: string; readonly startedAt: number };
}

interface PlaybackStroke {
  readonly startsAt: number;
  readonly endsAt: number;
}

export interface InkPlayback {
  readonly strokes: ReadonlyMap<string, PlaybackStroke>;
  readonly duration: number;
  readonly startedAt: number;
  readonly reducedMotion: boolean;
}

const STEP_GAP_MS = 160;

/** Updates only the visible mark currently redrawing. Pending marks wait for their start. */
export function useReplayStrokeProgress(
  playback: InkPlayback | undefined,
  id: string,
  discrete: boolean,
): number {
  const timing = playback?.strokes.get(id);
  const [frame, setFrame] = useState<{ owner: InkPlayback; progress: number }>();
  useEffect(() => {
    if (playback === undefined || timing === undefined) return;
    let raf = 0;
    const draw = () => {
      const elapsed = performance.now() - playback.startedAt;
      const progress =
        elapsed >= timing.endsAt
          ? 1
          : discrete || playback.reducedMotion
            ? 0
            : Math.max(0, (elapsed - timing.startsAt) / (timing.endsAt - timing.startsAt));
      setFrame({ owner: playback, progress });
      if (progress < 1) raf = requestAnimationFrame(draw);
    };
    const start = discrete || playback.reducedMotion ? timing.endsAt : timing.startsAt;
    const timer = window.setTimeout(
      draw,
      Math.max(0, start - (performance.now() - playback.startedAt)),
    );
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [playback, timing, discrete]);
  if (playback === undefined || timing === undefined) return 1;
  return frame?.owner === playback ? frame.progress : 0;
}

/** Resolves stable IDs against the current visible canvas and skips missing steps. */
export function buildInkPlayback(
  take: InkReplayTake,
  visible: readonly CanvasElement[],
): InkPlayback | undefined {
  const ids = new Set(take.steps.map(({ elementId }) => elementId));
  const groups = new Map<string, CanvasElement[]>();
  for (const element of visible) {
    if (element.kind !== "ink" && element.kind !== "shape") continue;
    const id = element.kind === "ink" ? (element.inkReplaySourceId ?? element.id) : element.id;
    if (!ids.has(id)) continue;
    const pieces = groups.get(id);
    if (pieces === undefined) groups.set(id, [element]);
    else pieces.push(element);
  }

  const weight = (piece: CanvasElement) => (piece.kind === "ink" ? piece.points.length : 1);
  const strokes = new Map<string, PlaybackStroke>();
  let duration = 0;
  for (const { elementId, durationMs } of take.steps) {
    const pieces = groups.get(elementId);
    if (pieces === undefined) continue;
    if (strokes.size > 0) duration += STEP_GAP_MS;
    const total = pieces.reduce((sum, piece) => sum + weight(piece), 0);
    const end = duration + durationMs;
    for (const piece of pieces) {
      const startsAt = duration;
      duration += (durationMs * weight(piece)) / total;
      strokes.set(piece.id, { startsAt, endsAt: Math.min(duration, end) });
    }
    duration = end;
  }
  if (strokes.size === 0) return undefined;
  return { strokes, duration, startedAt: performance.now(), reducedMotion: prefersReducedMotion() };
}

export function useInkRecording(pageId: string) {
  const pending = useRef<Recording>(undefined);
  const [target, setTarget] = useState<Pick<Recording, "pageId" | "layerId">>();
  const layerId = target?.pageId === pageId ? target.layerId : undefined;
  const [leaveRequest, setLeaveRequest] = useState<{ confirm: () => void }>();
  const discard = useCallback(() => {
    pending.current = undefined;
    setTarget(undefined);
    setLeaveRequest(undefined);
  }, []);
  const confirmLeave = useCallback(
    (confirm: () => void) => {
      if (pending.current?.pageId !== pageId) return true;
      setLeaveRequest((current) => current ?? { confirm });
      return false;
    },
    [pageId],
  );

  const finishLeave = (confirmed: boolean) => {
    if (leaveRequest === undefined) return;
    setLeaveRequest(undefined);
    if (confirmed) {
      discard();
      leaveRequest.confirm();
    }
  };

  useEffect(() => {
    if (pending.current !== undefined && pending.current.pageId !== pageId) discard();
  }, [discard, pageId]);

  useEffect(() => {
    if (layerId === undefined) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [layerId]);

  return {
    layerId,
    start(targetLayerId: string) {
      if (pending.current?.pageId === pageId) return;
      pending.current = { pageId, layerId: targetLayerId, steps: [] };
      setTarget({ pageId, layerId: targetLayerId });
    },
    startStroke(id: string) {
      const recording = pending.current;
      if (recording?.pageId === pageId) recording.stroke = { id, startedAt: performance.now() };
    },
    commitStroke(strokeId: string, elementId: string, targetLayerId: string) {
      const recording = pending.current;
      if (
        recording?.pageId !== pageId ||
        recording.layerId !== targetLayerId ||
        recording.stroke?.id !== strokeId
      )
        return;
      const durationMs = Math.max(0, Math.round(performance.now() - recording.stroke.startedAt));
      recording.steps.push({ elementId, durationMs });
      delete recording.stroke;
    },
    steps() {
      return pending.current?.pageId === pageId ? pending.current.steps : [];
    },
    discard,
    confirmLeave,
    leaveRequest,
    finishLeave,
  };
}
