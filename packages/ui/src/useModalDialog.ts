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
import { dispatchEscape, useEscapeLayer } from "./escape-stack";
import { MOTION_LAYOUT_MS } from "./motion";
import { useMotionSettle } from "./useMotionSettle";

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
  /** Explicit initiating control for dialogs opened after an asynchronous request. */
  readonly trigger?: () => HTMLElement | null | undefined;
  /** Logical control to focus when the trigger no longer exists or cannot take focus. */
  readonly fallbackFocus?: () => HTMLElement | null | undefined;
  readonly openDurationMs?: number;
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
  trigger,
  fallbackFocus,
  openDurationMs = MOTION_LAYOUT_MS,
  closeDurationMs = MOTION_LAYOUT_MS,
}: ModalDialogOptions): ModalDialogController {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | undefined>(undefined);
  const closingRef = useRef(false);
  // Start closed even when mounted open, so the opening effect owns the transition.
  // Otherwise reduced motion can settle before that effect sets the phase back to opening.
  const [visible, setVisible] = useState(false);
  const [phase, setPhase] = useState<ModalDialogPhase>("closed");
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [origin, setOrigin] = useState({ x: "50%", y: "50%" });
  const latest = useRef({ open, busy, onDismiss, fallbackFocus, initialFocusRef, trigger });
  latest.current = { open, busy, onDismiss, fallbackFocus, initialFocusRef, trigger };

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
    const dialog = dialogRef.current;
    const active = document.activeElement;
    const focusWasInside =
      active === null || active === document.body || (dialog?.contains(active) ?? false);
    if (dialog !== null) {
      closingRef.current = true;
      closeDialog(dialog);
      closingRef.current = false;
    }
    // The native close event arrives after this returns, possibly before React re-renders; it
    // must see the dialog as closed, or it reopens the dialog and takes focus back.
    phaseRef.current = "closed";
    if (focusWasInside || document.activeElement === document.body) {
      const trigger = triggerRef.current;
      const target = isFocusable(trigger) ? trigger : latest.current.fallbackFocus?.();
      if (isFocusable(target)) target.focus({ preventScroll: true });
    }
    triggerRef.current = undefined;
    setVisible(false);
    setPhase("closed");
  }, []);

  const captureReversal = useMotionSettle(
    dialogRef,
    phase,
    (settled) => (settled === "opening" ? setPhase("open") : finishClosing()),
    { openDurationMs, closeDurationMs },
  );

  // Capture the trigger before the dialog mounts and takes focus.
  useLayoutEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    const explicitTrigger = latest.current.trigger?.();
    if (isFocusable(explicitTrigger)) {
      triggerRef.current = explicitTrigger;
    } else if (
      active instanceof HTMLElement &&
      active !== document.body &&
      dialogRef.current?.contains(active) !== true
    ) {
      triggerRef.current = active;
    }
    captureReversal();
    setVisible(true);
    setPhase("opening");
  }, [captureReversal, open]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !visible || dialog === null) return;
    if (!dialog.open) showDialog(dialog);
    measureOrigin();
    const preferred = latest.current.initialFocusRef?.current;
    // Native showModal focuses the first control; prefer a non-destructive one or the dialog.
    (isFocusable(preferred) ? preferred : dialog).focus({ preventScroll: true });
  }, [measureOrigin, open, visible]);

  useEffect(() => {
    if (open || !visible) return;
    captureReversal();
    setPhase("closing");
  }, [captureReversal, open, visible]);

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

  // A busy dialog still takes Escape, so the surfaces beneath it stay open.
  useEscapeLayer(open, { element: () => dialogRef.current, onEscape: requestDismiss });

  const dialogProps = {
    tabIndex: -1 as const,
    onKeyDown: (event: ReactKeyboardEvent<HTMLDialogElement>) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
      // Suppress the native cancel and keep background shortcuts from reacting to this key.
      event.preventDefault();
      event.stopPropagation();
      // A menu opened inside the dialog closes before the dialog does.
      dispatchEscape();
    },
    onCancel: (event: SyntheticEvent<HTMLDialogElement>) => {
      // React propagates a nested dialog's cancel to its ancestors; only handle our own.
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      dispatchEscape();
    },
    onClose: (event: SyntheticEvent<HTMLDialogElement>) => {
      // Closing a nested dialog, such as a confirmation, must not dismiss this one.
      if (event.target !== event.currentTarget) return;
      const dialog = dialogRef.current;
      if (closingRef.current || dialog === null) return;
      // Browsers may force-close a dialog after repeated cancel requests; keep it modal while
      // the owner still wants it open.
      requestDismiss();
      if (latest.current.open || phaseRef.current === "closing") showDialog(dialog);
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
