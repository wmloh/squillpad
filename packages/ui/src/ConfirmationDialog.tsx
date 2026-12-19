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
  readonly confirmDisabled?: boolean;
  readonly onConfirm: () => void;
  readonly alternative?: { readonly label: string; readonly onSelect: () => void };
  readonly onCancel: () => void;
  /** Control to focus after closing when the opening trigger no longer exists. */
  readonly fallbackFocus?: () => HTMLElement | null | undefined;
  readonly trigger?: () => HTMLElement | null | undefined;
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
  confirmDisabled = false,
  onConfirm,
  alternative,
  onCancel,
  trigger,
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
    ...(trigger === undefined ? {} : { trigger }),
    ...(fallbackFocus === undefined ? {} : { fallbackFocus }),
  });

  // Keep the displayed choice stable while the owner clears its request and the dialog fades out.
  const shown = useRef({ title, description, confirmLabel, cancelLabel, alternative });
  if (open || !modal.visible)
    shown.current = { title, description, confirmLabel, cancelLabel, alternative };
  const content = shown.current;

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
        <h2 id={titleId}>{content.title}</h2>
        <div id={descriptionId} className="confirmation-dialog__description">
          {content.description}
        </div>
      </div>
      <div className="confirmation-dialog__actions">
        <button ref={cancelButtonRef} type="button" disabled={busy || !open} onClick={onCancel}>
          {content.cancelLabel}
        </button>
        {content.alternative !== undefined && (
          <button type="button" disabled={busy || !open} onClick={content.alternative.onSelect}>
            {content.alternative.label}
          </button>
        )}
        <button
          type="button"
          className="confirmation-dialog__confirm"
          disabled={busy || confirmDisabled || !open}
          onClick={onConfirm}
        >
          {busy && open ? busyLabel : content.confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
