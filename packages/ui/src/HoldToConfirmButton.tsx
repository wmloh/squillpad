import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { prefersReducedMotion } from "./motion";

export const HOLD_TO_CONFIRM_MS = 1000;
const REWIND_MS = 240;
const RING_RADIUS = 15;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

export interface HoldToConfirmButtonProps {
  /** Accessible name and tooltip, which should say that the action needs a hold. */
  readonly label: string;
  readonly onConfirm: () => void;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly duration?: number;
}

interface Hold {
  readonly pointerId: number;
  readonly start: number;
  timer: number;
  frame: number;
  fired: boolean;
}

/**
 * A button that runs its action once a mouse, pen or touch press has lasted `duration`. A ring
 * fills during the hold; releasing early, leaving the button or a cancelled pointer rewinds it.
 */
export function HoldToConfirmButton({
  label,
  onConfirm,
  children,
  className,
  style,
  duration = HOLD_TO_CONFIRM_MS,
}: HoldToConfirmButtonProps) {
  const [progress, setProgressState] = useState(0);
  const progressRef = useRef(0);
  const holdRef = useRef<Hold | undefined>(undefined);
  const rewindFrameRef = useRef<number | undefined>(undefined);
  const onConfirmRef = useRef(onConfirm);
  onConfirmRef.current = onConfirm;
  const setProgress = (value: number) => {
    progressRef.current = value;
    setProgressState(value);
  };
  const stopRewind = () => {
    if (rewindFrameRef.current !== undefined) cancelAnimationFrame(rewindFrameRef.current);
    rewindFrameRef.current = undefined;
  };
  const stopHold = () => {
    const hold = holdRef.current;
    if (hold === undefined) return;
    window.clearTimeout(hold.timer);
    cancelAnimationFrame(hold.frame);
    holdRef.current = undefined;
  };
  useEffect(
    () => () => {
      const hold = holdRef.current;
      if (hold !== undefined) {
        window.clearTimeout(hold.timer);
        cancelAnimationFrame(hold.frame);
      }
      if (rewindFrameRef.current !== undefined) cancelAnimationFrame(rewindFrameRef.current);
    },
    [],
  );

  const rewind = () => {
    stopHold();
    stopRewind();
    const from = progressRef.current;
    if (from === 0) return;
    if (prefersReducedMotion()) {
      setProgress(0);
      return;
    }
    const start = performance.now();
    const length = REWIND_MS * from;
    const step = (now: number) => {
      const value = Math.max(0, from * (1 - (now - start) / length));
      setProgress(value);
      rewindFrameRef.current = value > 0 ? requestAnimationFrame(step) : undefined;
    };
    rewindFrameRef.current = requestAnimationFrame(step);
  };

  const begin = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (holdRef.current !== undefined || (event.pointerType === "mouse" && event.button !== 0))
      return;
    stopRewind();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    // Resume from a partly rewound ring so a quick re-press does not jump.
    const start = performance.now() - progressRef.current * duration;
    const hold: Hold = { pointerId: event.pointerId, start, timer: 0, frame: 0, fired: false };
    const tick = (now: number) => {
      if (holdRef.current !== hold || hold.fired) return;
      setProgress(Math.min(1, (now - hold.start) / duration));
      hold.frame = requestAnimationFrame(tick);
    };
    hold.timer = window.setTimeout(
      () => {
        if (holdRef.current !== hold) return;
        hold.fired = true;
        cancelAnimationFrame(hold.frame);
        setProgress(1);
        onConfirmRef.current();
      },
      Math.max(0, duration - progressRef.current * duration),
    );
    hold.frame = requestAnimationFrame(tick);
    holdRef.current = hold;
  };

  const end = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (holdRef.current?.pointerId !== event.pointerId) return;
    rewind();
  };

  return (
    <button
      type="button"
      className={`hold-to-confirm${className === undefined ? "" : ` ${className}`}${progress > 0 ? " is-holding" : ""}`}
      style={style}
      aria-label={label}
      title={label}
      data-hold-progress={progress === 0 ? "0" : progress >= 1 ? "1" : "partial"}
      draggable={false}
      onPointerDown={begin}
      onPointerMove={(event) => {
        event.stopPropagation();
        const hold = holdRef.current;
        if (hold?.pointerId !== event.pointerId || hold.fired) return;
        // Pointer capture keeps events here, so leaving is found from the button's own box.
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          rewind();
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onPointerLeave={end}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <svg className="hold-to-confirm__ring" viewBox="0 0 36 36" aria-hidden="true">
        <circle className="hold-to-confirm__track" cx="18" cy="18" r={RING_RADIUS} />
        <circle
          className="hold-to-confirm__fill"
          cx="18"
          cy="18"
          r={RING_RADIUS}
          strokeDasharray={RING_LENGTH}
          strokeDashoffset={RING_LENGTH * (1 - progress)}
          transform="rotate(-90 18 18)"
        />
      </svg>
      <span className="hold-to-confirm__icon" aria-hidden="true">
        {children}
      </span>
    </button>
  );
}
