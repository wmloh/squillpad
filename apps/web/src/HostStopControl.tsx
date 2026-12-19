import { useState } from "react";

import { ConfirmationDialog } from "./ConfirmationDialog";
import { RepositoryChangeSummary } from "./RepositoryChangeSummary";

export interface HostStopControlProps {
  readonly onStopHosting: () => void;
  readonly onSyncNow?: (() => void) | undefined;
  readonly stopping: boolean;
}

/** Offers a sync reminder and a safe host shutdown confirmation. */
export function HostStopControl({ onStopHosting, onSyncNow, stopping }: HostStopControlProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="topbar-icon-button host-stop-control"
        aria-label="Stop hosting"
        aria-haspopup="dialog"
        title="Stop hosting"
        disabled={stopping}
        onClick={() => setOpen(true)}
      >
        <PowerIcon />
      </button>
      <ConfirmationDialog
        open={open}
        title="Stop hosting?"
        description={
          <>
            {onSyncNow === undefined
              ? "Close this read-only session to reopen the notebook."
              : "Every connected device, including this browser, is disconnected and other devices become read-only."}
            {onSyncNow !== undefined && (
              <>
                <p>Optionally sync your latest changes to GitHub before you stop hosting.</p>
                {open && <RepositoryChangeSummary />}
              </>
            )}
          </>
        }
        confirmLabel="Stop hosting"
        busyLabel="Stopping…"
        busy={stopping}
        {...(onSyncNow === undefined
          ? {}
          : {
              alternative: {
                label: "Sync with GitHub",
                onSelect: () => {
                  setOpen(false);
                  onSyncNow();
                },
              },
            })}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          setOpen(false);
          onStopHosting();
        }}
      />
    </>
  );
}

function PowerIcon() {
  return (
    <svg className="topbar-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M12 3v8" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
      <path
        d="M7.05 5.9a8 8 0 1 0 9.9 0"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}
