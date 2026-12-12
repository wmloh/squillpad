import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SyntheticEvent,
} from "react";

export type ModalDialogPhase = "opening" | "open" | "closing" | "closed";

export interface ModalDialogOptions {
  readonly open: boolean;
  /** Blocks Escape and backdrop dismissal while an operation is in progress. */
  readonly busy?: boolean;
  /** Called for Escape, native cancel requests and, when enabled, backdrop presses. */
  readonly onDismiss?: () => void;
  readonly dismissOnBackdrop?: boolean;
  /** Preferred control to focus when the dialog opens; the dialog itself is used otherwise. */
  readonly initialFocusRef?: RefObject<HTMLElement | null>;
  /** Logical control to focus when the trigger no longer exists or cannot take focus. */
  readonly fallbackFocus?: () => HTMLElement | null | undefined;
  readonly closeDurationMs?: number;
}

export interface ModalDialogController {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly visible: boolean;
  readonly phase: ModalDialogPhase;
  readonly originStyle: CSSProperties;
  readonly dialogProps: {
    readonly tabIndex: -1;
    readonly onKeyDown: (event: ReactKeyboardEvent<HTMLDialogElement>) => void;
    readonly onCancel: (event: SyntheticEvent<HTMLDialogElement>) => void;
    readonly onClose: (event: SyntheticEvent<HTMLDialogElement>) => void;
    readonly onPointerDown: (event: ReactPointerEvent<HTMLDialogElement>) => void;
  };
}

/**
 * Shares the native modal lifecycle of a `<dialog>`: `showModal()` containment, trigger-origin
 * motion, safe initial focus, top-dialog Escape handling and focus restoration after closing.
 */
export function useModalDialog({
  open,
  busy = false,
  onDismiss,
  dismissOnBackdrop = false,
  initialFocusRef,
  fallbackFocus,
  closeDurationMs = 180,
}: ModalDialogOptions): ModalDialogController {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | undefined>(undefined);
  const closeTimerRef = useRef<number | undefined>(undefined);
  const closingRef = useRef(false);
  const [visible, setVisible] = useState(open);
  const [phase, setPhase] = useState<ModalDialogPhase>(open ? "opening" : "closed");
  const [origin, setOrigin] = useState({ x: "50%", y: "50%" });
  const latest = useRef({ open, busy, onDismiss, fallbackFocus, initialFocusRef });
  latest.current = { open, busy, onDismiss, fallbackFocus, initialFocusRef };

  const measureOrigin = useCallback(() => {
    const dialog = dialogRef.current;
    const trigger = triggerRef.current;
    if (dialog === null) return;
    if (trigger?.isConnected !== true) {
      setOrigin({ x: "50%", y: "50%" });
      return;
    }
    const dialogBounds = dialog.getBoundingClientRect();
    const triggerBounds = trigger.getBoundingClientRect();
    setOrigin({
      x: `${triggerBounds.left + triggerBounds.width / 2 - dialogBounds.left}px`,
      y: `${triggerBounds.top + triggerBounds.height / 2 - dialogBounds.top}px`,
    });
  }, []);

  const finishClosing = useCallback(() => {
    closeTimerRef.current = undefined;
    const dialog = dialogRef.current;
    const active = document.activeElement;
    const focusWasInside =
      active === null || active === document.body || (dialog?.contains(active) ?? false);
    if (dialog !== null) {
      closingRef.current = true;
      closeDialog(dialog);
      closingRef.current = false;
    }
    if (focusWasInside || document.activeElement === document.body) {
      const trigger = triggerRef.current;
      const target = isFocusable(trigger) ? trigger : latest.current.fallbackFocus?.();
      if (isFocusable(target)) target.focus({ preventScroll: true });
    }
    triggerRef.current = undefined;
    setVisible(false);
    setPhase("closed");
  }, []);

  // Capture the trigger before the dialog mounts and takes focus.
  useLayoutEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      dialogRef.current?.contains(active) !== true
    ) {
      triggerRef.current = active;
    }
    if (closeTimerRef.current !== undefined) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
    setVisible(true);
    setPhase("opening");
  }, [open]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !visible || dialog === null) return;
    if (!dialog.open) showDialog(dialog);
    measureOrigin();
    const preferred = latest.current.initialFocusRef?.current;
    // Native showModal focuses the first control; prefer a non-destructive one or the dialog.
    (isFocusable(preferred) ? preferred : dialog).focus({ preventScroll: true });
    const frame = window.requestAnimationFrame(() => setPhase("open"));
    return () => window.cancelAnimationFrame(frame);
  }, [measureOrigin, open, visible]);

  useEffect(() => {
    if (open || !visible) return;
    setPhase("closing");
    const duration = prefersReducedMotion() ? 0 : closeDurationMs;
    if (duration <= 0) {
      finishClosing();
      return;
    }
    closeTimerRef.current = window.setTimeout(finishClosing, duration);
    return () => {
      if (closeTimerRef.current !== undefined) window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    };
  }, [closeDurationMs, finishClosing, open, visible]);

  useEffect(() => {
    if (!visible) return;
    const handleLayout = () => measureOrigin();
    window.addEventListener("resize", handleLayout);
    window.visualViewport?.addEventListener("resize", handleLayout);
    document.addEventListener("fullscreenchange", handleLayout);
    return () => {
      window.removeEventListener("resize", handleLayout);
      window.visualViewport?.removeEventListener("resize", handleLayout);
      document.removeEventListener("fullscreenchange", handleLayout);
    };
  }, [measureOrigin, visible]);

  const requestDismiss = useCallback(() => {
    const { busy: currentBusy, onDismiss: dismiss, open: currentOpen } = latest.current;
    if (currentBusy || !currentOpen) return;
    dismiss?.();
  }, []);

  const dialogProps = {
    tabIndex: -1 as const,
    onKeyDown: (event: ReactKeyboardEvent<HTMLDialogElement>) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
      // Suppress the native cancel and keep background shortcuts from reacting to this key.
      event.preventDefault();
      event.stopPropagation();
      requestDismiss();
    },
    onCancel: (event: SyntheticEvent<HTMLDialogElement>) => {
      event.preventDefault();
      requestDismiss();
    },
    onClose: () => {
      const dialog = dialogRef.current;
      if (closingRef.current || dialog === null) return;
      // Browsers may force-close a dialog after repeated cancel requests; keep it modal while
      // the owner still wants it open.
      requestDismiss();
      if (latest.current.open || closeTimerRef.current !== undefined) showDialog(dialog);
    },
    onPointerDown: (event: ReactPointerEvent<HTMLDialogElement>) => {
      if (!dismissOnBackdrop || event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      const inside =
        event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom;
      if (!inside) requestDismiss();
    },
  };

  return {
    dialogRef,
    visible,
    phase,
    originStyle: {
      "--dialog-origin-x": origin.x,
      "--dialog-origin-y": origin.y,
    } as CSSProperties,
    dialogProps,
  };
}

function showDialog(dialog: HTMLDialogElement): void {
  if (dialog.open) return;
  if (typeof dialog.showModal === "function" && dialog.isConnected) {
    dialog.showModal();
  } else {
    dialog.setAttribute("open", "");
  }
}

function closeDialog(dialog: HTMLDialogElement): void {
  if (typeof dialog.close === "function") dialog.close();
  else dialog.removeAttribute("open");
}

function isFocusable(element: HTMLElement | null | undefined): element is HTMLElement {
  if (element === null || element === undefined || !element.isConnected) return false;
  if (element.matches(":disabled") || element.closest("[inert]") !== null) return false;
  const dialog = element.closest("dialog");
  return dialog === null || dialog.open;
}

/** Without a media query API (as in tests), close immediately instead of waiting for motion. */
function prefersReducedMotion(): boolean {
  if (typeof window.matchMedia !== "function") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
