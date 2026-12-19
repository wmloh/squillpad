import { useEffect, useId, useRef, useState } from "react";
import { CANVAS_PAGE_PRESETS, type CanvasPagePreset } from "@squillpad/core-model";
import { Dropdown } from "@squillpad/ui";

import { useModalDialog } from "./useModalDialog";

const presets = CANVAS_PAGE_PRESETS.map(({ id, label, width, height }) => ({
  value: id,
  label,
  detail: `${width} × ${height}`,
}));

export function BoundedPageDialog({
  open,
  disabled,
  onCancel,
  onCreate,
}: {
  readonly open: boolean;
  readonly disabled: boolean;
  readonly onCancel: () => void;
  readonly onCreate: (preset: CanvasPagePreset) => void;
}) {
  const titleId = useId();
  const sizeId = useId();
  const createRef = useRef<HTMLButtonElement>(null);
  const [preset, setPreset] = useState<CanvasPagePreset>("a4-portrait");
  const [submittedPreset, setSubmittedPreset] = useState<CanvasPagePreset>();
  const modal = useModalDialog({
    open: open && submittedPreset === undefined,
    onDismiss: onCancel,
    dismissOnBackdrop: true,
    initialFocusRef: createRef,
  });
  useEffect(() => {
    if (modal.visible || submittedPreset === undefined) return;
    // Create once the modal releases keyboard focus so the new page title can receive it.
    const frame = requestAnimationFrame(() => {
      setSubmittedPreset(undefined);
      onCreate(submittedPreset);
    });
    return () => cancelAnimationFrame(frame);
  }, [modal.visible, onCreate, submittedPreset]);
  if (!modal.visible) return null;
  return (
    <dialog
      ref={modal.dialogRef}
      className="confirmation-dialog bounded-page-dialog"
      data-confirmation-phase={modal.phase}
      aria-labelledby={titleId}
      style={modal.originStyle}
      {...modal.dialogProps}
    >
      <div className="confirmation-dialog__body">
        <h2 id={titleId}>New bounded page</h2>
        <label htmlFor={sizeId}>Page size</label>
        <Dropdown id={sizeId} value={preset} options={presets} onChange={setPreset} />
      </div>
      <div className="confirmation-dialog__actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button
          ref={createRef}
          type="button"
          disabled={disabled || !open || submittedPreset !== undefined}
          onClick={() => setSubmittedPreset(preset)}
        >
          Create page
        </button>
      </div>
    </dialog>
  );
}

export function BoundedPageGlyph() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="2" y="2" width="12" height="12" rx="1.6" />
      <path d="M5.5 8h5M8 5.5v5" />
    </svg>
  );
}
