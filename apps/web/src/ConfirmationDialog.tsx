import { useId, useRef, type ReactNode } from "react";

import { useModalDialog } from "./useModalDialog";

export interface ConfirmationDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly description: ReactNode;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  /** Confirm button text while the action runs, such as "Deleting…". */
  readonly busyLabel?: string;
  readonly busy?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  /** Control to focus after closing when the opening trigger no longer exists. */
  readonly fallbackFocus?: () => HTMLElement | null | undefined;
}

/** A centered, reusable modal confirmation for destructive or consequential actions. */
export function ConfirmationDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  busyLabel = "Working…",
  busy = false,
  onConfirm,
  onCancel,
  fallbackFocus,
}: ConfirmationDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const modal = useModalDialog({
    open,
    busy,
    onDismiss: onCancel,
    dismissOnBackdrop: true,
    // Destructive confirmations start on the safe choice.
    initialFocusRef: cancelButtonRef,
    ...(fallbackFocus === undefined ? {} : { fallbackFocus }),
  });

  if (!modal.visible) return null;

  return (
    <dialog
      ref={modal.dialogRef}
      className="confirmation-dialog"
      data-confirmation-phase={modal.phase}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={busy}
      style={modal.originStyle}
      {...modal.dialogProps}
    >
      <div className="confirmation-dialog__icon" aria-hidden="true">
        !
      </div>
      <div className="confirmation-dialog__body">
        <p className="confirmation-dialog__eyebrow">Confirm action</p>
        <h2 id={titleId}>{title}</h2>
        <div id={descriptionId} className="confirmation-dialog__description">
          {description}
        </div>
      </div>
      <div className="confirmation-dialog__actions">
        <button ref={cancelButtonRef} type="button" disabled={busy} onClick={onCancel}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className="confirmation-dialog__confirm"
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? busyLabel : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
