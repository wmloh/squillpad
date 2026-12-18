import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { isPageKey, suggestTagId, TAG_ID_MAX_LENGTH } from "@squillpad/core-model";

import { errorMessage } from "./host-api";
import { useModalDialog } from "./useModalDialog";

export interface PageKeyDialogProps {
  readonly open: boolean;
  readonly pageTitle: string;
  /** The page's current page ID, if it has one. */
  readonly pageKey: string | undefined;
  /** Page IDs other pages already use. */
  readonly takenKeys: ReadonlySet<string>;
  readonly disabled?: boolean;
  /** Explains why the page needs an ID, such as before its first source tag. */
  readonly reason?: string;
  /** Saves the page ID, or clears it when undefined; a rejection is shown in the dialog. */
  readonly onSubmit: (pageKey: string | undefined) => Promise<void>;
  readonly onCancel: () => void;
}

/** Sets, changes or clears a page's kebab-case page ID, checking its format and uniqueness. */
export function PageKeyDialog({
  open,
  pageTitle,
  pageKey,
  takenKeys,
  disabled = false,
  reason,
  onSubmit,
  onCancel,
}: PageKeyDialogProps) {
  const titleId = useId();
  const inputId = useId();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const modal = useModalDialog({
    open,
    busy,
    onDismiss: onCancel,
    dismissOnBackdrop: true,
    initialFocusRef: inputRef,
  });

  useEffect(() => {
    if (!open) return;
    setValue(pageKey ?? suggestTagId(pageTitle) ?? "");
    setFailure(undefined);
    setBusy(false);
  }, [open, pageKey, pageTitle]);

  if (!modal.visible) return null;

  const problem =
    value.length === 0
      ? "Enter a page ID."
      : !isPageKey(value)
        ? `Use lowercase letters and digits joined by single hyphens, up to ${TAG_ID_MAX_LENGTH} characters.`
        : value !== pageKey && takenKeys.has(value)
          ? "Another page already uses this page ID."
          : undefined;
  const submit = async (next: string | undefined) => {
    setBusy(true);
    setFailure(undefined);
    try {
      await onSubmit(next);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (problem !== undefined || busy || disabled) return;
    if (value === pageKey) onCancel();
    else void submit(value);
  };

  return (
    <dialog
      ref={modal.dialogRef}
      className="confirmation-dialog page-key-dialog"
      data-confirmation-phase={modal.phase}
      aria-labelledby={titleId}
      aria-busy={busy}
      style={modal.originStyle}
      {...modal.dialogProps}
    >
      <form className="confirmation-dialog__body" onSubmit={save}>
        <p className="confirmation-dialog__eyebrow">{pageTitle}</p>
        <h2 id={titleId}>{pageKey === undefined ? "Set page ID" : "Change page ID"}</h2>
        <p className="confirmation-dialog__description">
          {reason ??
            (pageKey === undefined
              ? "Tag references use the page ID to reach this page's source tags, such as {{tag:page-id/tag-id}}."
              : "Tag references use the page ID to reach this page's source tags. Changing it updates references across the notebook and To-Do tasks.")}
        </p>
        <label className="template-dialog__field" htmlFor={inputId}>
          Page ID
          <span className="page-key-dialog__input">
            <span aria-hidden="true">#</span>
            <input
              ref={inputRef}
              id={inputId}
              value={value}
              maxLength={TAG_ID_MAX_LENGTH}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={problem !== undefined && value.length > 0}
              aria-describedby={hintId}
              disabled={busy || disabled}
              onChange={(event) =>
                setValue(event.target.value.toLowerCase().replace(/[\s_]/gu, "-"))
              }
            />
          </span>
        </label>
        <p
          id={hintId}
          className={
            failure !== undefined || (problem !== undefined && value.length > 0)
              ? "template-dialog__error"
              : "page-key-dialog__hint"
          }
          role={failure === undefined ? undefined : "alert"}
        >
          {failure ?? (value.length > 0 ? problem : undefined) ?? "Unique in this notebook."}
        </p>
        <div className="confirmation-dialog__actions">
          {pageKey !== undefined && (
            <button
              type="button"
              className="page-key-dialog__clear"
              disabled={busy || disabled}
              onClick={() => void submit(undefined)}
            >
              Clear page ID
            </button>
          )}
          <button type="button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button
            type="submit"
            className="template-dialog__primary"
            disabled={busy || disabled || problem !== undefined}
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
