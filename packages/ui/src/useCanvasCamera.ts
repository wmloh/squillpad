import { useCallback, useEffect, useRef, useState } from "react";
import { readKeyboardPanSpeedMultiplier } from "@squillpad/core-model";

import { DEFAULT_CAMERA, panCamera, type Camera, type Point } from "./canvas-camera";
import type { CanvasPerformanceInstrumentation } from "./performance-instrumentation";

const KEYBOARD_PAN_SPEED_PX_PER_SECOND = 960;

export function useCanvasCamera(
  controlledCamera: Camera | undefined,
  onCameraChange: ((camera: Camera) => void) | undefined,
  keyboardPanSpeedMultiplier: number,
  performance: CanvasPerformanceInstrumentation,
  reportPerformance: () => void,
  constrain?: (camera: Camera) => Camera,
) {
  const cameraRef = useRef<Camera>(DEFAULT_CAMERA);
  const keyboardPanKeysRef = useRef(new Set<string>());
  const keyboardPanSpeedMultiplierRef = useRef(
    readKeyboardPanSpeedMultiplier(keyboardPanSpeedMultiplier),
  );
  keyboardPanSpeedMultiplierRef.current = readKeyboardPanSpeedMultiplier(
    keyboardPanSpeedMultiplier,
  );
  const keyboardPanFrameRef = useRef<number | undefined>(undefined);
  const keyboardPanLastTimestampRef = useRef<number | undefined>(undefined);
  const cameraFrameRef = useRef<number | undefined>(undefined);
  const cameraFrameStartedAtRef = useRef<number | undefined>(undefined);
  const [localCamera, setCameraState] = useState<Camera>(DEFAULT_CAMERA);
  const requestedCamera = controlledCamera ?? localCamera;
  const camera = constrain?.(requestedCamera) ?? requestedCamera;
  cameraRef.current = camera;
  useEffect(() => {
    if (controlledCamera === undefined) return;
    setCameraState((current) => (current === controlledCamera ? current : controlledCamera));
  }, [controlledCamera]);
  const setCamera = useCallback(
    (next: Camera | ((camera: Camera) => Camera)) => {
      const requested = typeof next === "function" ? next(cameraRef.current) : next;
      const value = constrain?.(requested) ?? requested;
      cameraRef.current = value;
      setCameraState(value);
      onCameraChange?.(value);
      cameraFrameStartedAtRef.current ??= performance.now();
      if (cameraFrameRef.current !== undefined) return;
      cameraFrameRef.current = requestAnimationFrame(() => {
        cameraFrameRef.current = undefined;
        const startedAt = cameraFrameStartedAtRef.current;
        cameraFrameStartedAtRef.current = undefined;
        if (startedAt === undefined) return;
        performance.recordPanZoomFrame(startedAt);
        reportPerformance();
      });
    },
    [constrain, onCameraChange, performance, reportPerformance],
  );
  const animateKeyboardPan = useCallback(
    (timestamp: number) => {
      const keys = keyboardPanKeysRef.current;
      if (keys.size === 0) {
        keyboardPanFrameRef.current = undefined;
        keyboardPanLastTimestampRef.current = undefined;
        return;
      }

      const previousTimestamp = keyboardPanLastTimestampRef.current ?? timestamp;
      const elapsed = Math.min(50, Math.max(0, timestamp - previousTimestamp));
      keyboardPanLastTimestampRef.current = timestamp;
      let x = 0;
      let y = 0;
      for (const key of keys) {
        const direction = keyboardPanDelta(key);
        if (direction === undefined) continue;
        x += direction.x;
        y += direction.y;
      }
      if (x !== 0 || y !== 0) {
        const distance =
          (KEYBOARD_PAN_SPEED_PX_PER_SECOND * keyboardPanSpeedMultiplierRef.current * elapsed) /
          1000;
        setCamera((current) => panCamera(current, { x: x * distance, y: y * distance }));
      }
      keyboardPanFrameRef.current = requestAnimationFrame(animateKeyboardPan);
    },
    [setCamera],
  );
  const stopKeyboardPan = useCallback(() => {
    keyboardPanKeysRef.current.clear();
    const frame = keyboardPanFrameRef.current;
    if (frame !== undefined) cancelAnimationFrame(frame);
    keyboardPanFrameRef.current = undefined;
    keyboardPanLastTimestampRef.current = undefined;
  }, []);
  const startKeyboardPan = useCallback(
    (key: string) => {
      const direction = keyboardPanDelta(key);
      if (direction === undefined) return;
      const keys = keyboardPanKeysRef.current;
      const wasIdle = keys.size === 0;
      keys.add(key);
      if (wasIdle) {
        keyboardPanLastTimestampRef.current = performance.now();
        const initialDistance =
          (KEYBOARD_PAN_SPEED_PX_PER_SECOND * keyboardPanSpeedMultiplierRef.current) / 60;
        setCamera((current) =>
          panCamera(current, {
            x: direction.x * initialDistance,
            y: direction.y * initialDistance,
          }),
        );
      }
      if (keyboardPanFrameRef.current === undefined) {
        keyboardPanFrameRef.current = requestAnimationFrame(animateKeyboardPan);
      }
    },
    [animateKeyboardPan, performance, setCamera],
  );
  const releaseKeyboardPanKey = useCallback(
    (key: string) => {
      if (!keyboardPanKeysRef.current.delete(key)) return;
      if (keyboardPanKeysRef.current.size === 0) stopKeyboardPan();
    },
    [stopKeyboardPan],
  );

  useEffect(
    () => () => {
      stopKeyboardPan();
      if (cameraFrameRef.current !== undefined) cancelAnimationFrame(cameraFrameRef.current);
      cameraFrameRef.current = undefined;
      cameraFrameStartedAtRef.current = undefined;
    },
    [stopKeyboardPan],
  );
  return { camera, cameraRef, setCamera, startKeyboardPan, stopKeyboardPan, releaseKeyboardPanKey };
}

export function keyboardPanDelta(key: string): Point | undefined {
  switch (key) {
    case "ArrowLeft":
      return { x: 1, y: 0 };
    case "ArrowRight":
      return { x: -1, y: 0 };
    case "ArrowUp":
      return { x: 0, y: 1 };
    case "ArrowDown":
      return { x: 0, y: -1 };
    default:
      return undefined;
  }
}
