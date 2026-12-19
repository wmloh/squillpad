/** Opt-in diagnostics shared by the canvas and synchronization paths. */
export interface CanvasMeasurement {
  readonly work: Record<string, number>;
  readonly saveStage?: (stage: "browser" | "host" | "disk", version: number) => void;
}

declare global {
  var __squillpadCanvasMeasurement: CanvasMeasurement | undefined;
}

export function countCanvasWork(work: Record<string, number>, key: string, count: number): void {
  work[key] = (work[key] ?? 0) + count;
}
