import { useEffect, useState, type RefObject } from "react";
import type { RepositoryPageSnapshotState } from "@squillpad/core-model";
import {
  deriveSaveStages,
  type PageSaveProgress,
  type SaveStage,
  type SaveStageState,
  type SynchronizationStatus,
} from "@squillpad/synchronization";
import {
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
} from "@squillpad/ui";

import { errorMessage, requestJson } from "./host-api";

export interface SaveStagesProps {
  readonly detailsRef: RefObject<HTMLDetailsElement | null>;
  readonly sectionId: string;
  readonly pageId: string;
  readonly progress: PageSaveProgress | undefined;
  readonly syncStatus: SynchronizationStatus;
  readonly saveError: string | undefined;
  readonly hostSession: boolean;
  /** Changes after each snapshot operation so an open popover compares again. */
  readonly snapshotRefreshKey: number;
}

type SnapshotView =
  | { readonly kind: "host-only" }
  | { readonly kind: "loading" }
  | { readonly kind: "waiting" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "loaded"; readonly state: RepositoryPageSnapshotState };

interface StageRow {
  readonly key: string;
  readonly label: string;
  readonly state: SaveStageState;
  readonly detail: string;
}

/** Caret disclosure beside the save chip listing where the selected page's changes are kept. */
export function SaveStages({
  detailsRef,
  sectionId,
  pageId,
  progress,
  syncStatus,
  saveError,
  hostSession,
  snapshotRefreshKey,
}: SaveStagesProps) {
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<SnapshotView>({ kind: "loading" });
  const stages = progress === undefined ? undefined : deriveSaveStages(progress);
  const diskAt = stages?.disk.at;
  const connected = syncStatus === "synchronized";

  useEffect(() => {
    if (!open) return;
    if (!hostSession) {
      setSnapshot({ kind: "host-only" });
      return;
    }
    if (!connected) {
      setSnapshot((current) => (current.kind === "loaded" ? current : { kind: "waiting" }));
      return;
    }
    let cancelled = false;
    setSnapshot((current) => (current.kind === "loaded" ? current : { kind: "loading" }));
    requestJson<RepositoryPageSnapshotState>("/api/repository-sync/page-state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sectionId, pageId }),
    })
      .then((state) => {
        if (!cancelled) setSnapshot({ kind: "loaded", state });
      })
      .catch((reason: unknown) => {
        if (!cancelled) setSnapshot({ kind: "failed", message: errorMessage(reason) });
      });
    return () => {
      cancelled = true;
    };
    // A new disk write can change the comparison, so it refreshes an open popover too.
  }, [connected, diskAt, hostSession, open, pageId, sectionId, snapshotRefreshKey]);

  const rows: readonly StageRow[] = [
    browserRow(stages?.browser),
    hostRow(stages?.host, syncStatus),
    diskRow(stages?.disk),
    snapshotRow(snapshot),
  ];
  const error = saveError ?? progress?.error;

  return (
    <details
      ref={detailsRef}
      className="save-stages"
      onToggle={(event) => {
        prepareAnimatedMenu(event.currentTarget);
        setOpen(event.currentTarget.open);
      }}
      onAnimationEnd={(event) =>
        finishAnimatedMenu(event.currentTarget, event.animationName, event.target)
      }
    >
      <summary
        className="topbar-status-control save-stages__summary"
        aria-label="Save details"
        title="Show where this page's changes are saved"
        onClick={(event) => prepareAnimatedMenuFromSummary(event.currentTarget, event)}
      >
        <CaretIcon />
      </summary>
      <div data-animated-menu className="save-stages__panel" aria-label="Save details">
        <ol className="save-stages__list">
          {rows.map((row) => (
            <li key={row.key} className="save-stages__stage" data-state={row.state}>
              <span className="save-stages__marker" aria-hidden="true" />
              <span className="save-stages__text">
                <strong>{row.label}</strong>
                <small>{row.detail}</small>
              </span>
            </li>
          ))}
        </ol>
        {error !== undefined && (
          <p className="save-stages__error" role="alert">
            Last error: {error}
          </p>
        )}
      </div>
    </details>
  );
}

function browserRow(stage: SaveStage | undefined): StageRow {
  const label = "In this browser";
  switch (stage?.state) {
    case "reached":
      return {
        key: "browser",
        label,
        state: "reached",
        detail: `Kept ${formatStageTime(stage.at)}`,
      };
    case "pending":
      return { key: "browser", label, state: "pending", detail: "Writing to browser storage…" };
    case "unavailable":
      return { key: "browser", label, state: "unavailable", detail: "Browser storage is off" };
    default:
      return { key: "browser", label, state: "unknown", detail: "Opening browser storage…" };
  }
}

function hostRow(stage: SaveStage | undefined, syncStatus: SynchronizationStatus): StageRow {
  const label = "Received by host";
  if (stage?.state === "reached") {
    return {
      key: "host",
      label,
      state: "reached",
      detail: `Confirmed ${formatStageTime(stage.at)}`,
    };
  }
  const connected = syncStatus === "synchronized";
  return {
    key: "host",
    label,
    state: stage?.state ?? "unknown",
    detail: connected
      ? stage?.state === "pending"
        ? "Sending to the host…"
        : "Waiting for the host to confirm"
      : "Waiting for the host to reconnect",
  };
}

function diskRow(stage: SaveStage | undefined): StageRow {
  const label = "Written to disk";
  switch (stage?.state) {
    case "reached":
      return { key: "disk", label, state: "reached", detail: `Saved ${formatStageTime(stage.at)}` };
    case "error":
      return { key: "disk", label, state: "error", detail: "The last save to disk failed" };
    case "pending":
      return { key: "disk", label, state: "pending", detail: "Waiting to be written to disk" };
    default:
      return { key: "disk", label, state: "unknown", detail: "Waiting for the host" };
  }
}

function snapshotRow(view: SnapshotView): StageRow {
  const key = "snapshot";
  const label = "In last snapshot";
  switch (view.kind) {
    case "host-only":
      return { key, label, state: "unavailable", detail: "Snapshot status is shown on the host" };
    case "loading":
      return { key, label, state: "unknown", detail: "Comparing with the last snapshot…" };
    case "waiting":
      return { key, label, state: "unknown", detail: "Waiting for the host to reconnect" };
    case "failed":
      return { key, label, state: "error", detail: `Could not compare: ${view.message}` };
    case "loaded": {
      const { state } = view;
      if (state.state === "not-configured") {
        return { key, label, state: "unavailable", detail: "Snapshots are not set up" };
      }
      const when =
        state.committedAt === undefined
          ? undefined
          : formatStageTime(Date.parse(state.committedAt));
      if (state.state === "unchanged") {
        return {
          key,
          label,
          state: "reached",
          detail: `Matches the snapshot ${when ?? ""}`.trim(),
        };
      }
      return {
        key,
        label,
        state: "pending",
        detail: when === undefined ? "No snapshot taken yet" : `Changed since the snapshot ${when}`,
      };
    }
  }
}

/** Formats a stage time as "at 14:03:12" today, otherwise with its date. */
export function formatStageTime(at: number | undefined, now = Date.now()): string {
  if (at === undefined || !Number.isFinite(at)) return "";
  const date = new Date(at);
  const today = new Date(now).toDateString() === date.toDateString();
  return today
    ? `at ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`
    : `on ${date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`;
}

function CaretIcon() {
  return (
    <svg className="save-stages__caret" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <path
        d="M3 4.5 6 7.5 9 4.5"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
      />
    </svg>
  );
}
