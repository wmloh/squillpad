import { useEffect, useId, useRef, useState } from "react";
import { CANVAS_PAGE_PRESETS, type CanvasFlow, type CanvasPagePreset } from "@squillpad/core-model";
import { Dropdown } from "@squillpad/ui";

import { ToggleSwitch } from "./ToggleSwitch";
import { useModalDialog } from "./useModalDialog";

const flows: readonly { readonly value: CanvasFlow; readonly label: string }[] = [
  { value: "scroll", label: "Infinite scroll" },
  { value: "pages", label: "Discrete pages" },
];

interface BoundedPageChoice {
  readonly preset: CanvasPagePreset;
  /** Present only for pages without a bottom edge. */
  readonly flow: CanvasFlow | undefined;
}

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
  readonly onCreate: (preset: CanvasPagePreset, flow: CanvasFlow | undefined) => void;
}) {
  const titleId = useId();
  const sizeId = useId();
  const createRef = useRef<HTMLButtonElement>(null);
  const flowLabelId = useId();
  const [preset, setPreset] = useState<CanvasPagePreset>("a4-portrait");
  const [unbounded, setUnbounded] = useState(false);
  const [flow, setFlow] = useState<CanvasFlow>("scroll");
  const [submitted, setSubmitted] = useState<BoundedPageChoice>();
  const modal = useModalDialog({
    open: open && submitted === undefined,
    onDismiss: onCancel,
    dismissOnBackdrop: true,
    initialFocusRef: createRef,
  });
  useEffect(() => {
    if (modal.visible || submitted === undefined) return;
    // Create once the modal releases keyboard focus so the new page title can receive it.
    const frame = requestAnimationFrame(() => {
      setSubmitted(undefined);
      onCreate(submitted.preset, submitted.flow);
    });
    return () => cancelAnimationFrame(frame);
  }, [modal.visible, onCreate, submitted]);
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
        <ToggleSwitch
          className="bounded-page-dialog__toggle"
          checked={unbounded}
          label="Unbounded vertically"
          description="Keep the page width but remove its bottom edge"
          onChange={setUnbounded}
        />
        <div className="bounded-page-dialog__flow">
          <span id={flowLabelId}>Vertical layout</span>
          <div
            className="segmented-control"
            role="radiogroup"
            aria-labelledby={flowLabelId}
            aria-disabled={!unbounded}
          >
            {flows.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={flow === option.value}
                className={flow === option.value ? "is-active" : ""}
                disabled={!unbounded}
                onClick={() => setFlow(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="confirmation-dialog__actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button
          ref={createRef}
          type="button"
          disabled={disabled || !open || submitted !== undefined}
          onClick={() => setSubmitted({ preset, flow: unbounded ? flow : undefined })}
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
