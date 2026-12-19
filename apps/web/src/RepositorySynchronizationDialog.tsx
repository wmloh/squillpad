import { useCallback, useRef } from "react";

import { RepositoryChangeSummary } from "./RepositoryChangeSummary";
import { RepositorySnapshotReview } from "./RepositorySnapshotReview";
import { SnapshotHistoryView } from "./SnapshotHistory";
import type { RepositorySynchronizationState } from "./useRepositorySynchronization";
import { ConfirmationDialog } from "./ConfirmationDialog";
import { useModalDialog } from "./useModalDialog";

const FORCE_PUSH_PHRASE = "FORCE PUSH";
const PRUNE_PHRASE = "DELETE INVALID";

interface RepositorySynchronizationDialogProps {
  readonly state: RepositorySynchronizationState;
  readonly theme: "light" | "dark";
}

export function RepositorySynchronizationDialogs({
  state,
  theme,
}: RepositorySynchronizationDialogProps) {
  const {
    status,
    open,
    historyOpen,
    url,
    note,
    busy,
    error,
    invalidRemoteCommit,
    invalidSnapshotSeen,
    message,
    review,
    confirmation,
    confirmationTrigger,
    history,
    reloadRequested,
    setHistoryOpen,
    setUrl,
    setNote,
    beginOperation,
    run,
    openHistory,
    forcePushInvalidRemote,
    pruneInvalidSnapshots,
    confirmPending,
    cancelPending,
    closeSynchronization,
    handleResult,
    handleComparisonReview,
  } = state;

  const blocked = busy || reloadRequested;
  const mainCloseRef = useRef<HTMLButtonElement>(null);
  const historyCloseRef = useRef<HTMLButtonElement>(null);
  const syncButton = useCallback(
    () => document.querySelector<HTMLButtonElement>(".repository-sync-button"),
    [],
  );
  const mainModal = useModalDialog({
    open: open && status !== undefined,
    busy: blocked,
    onDismiss: closeSynchronization,
    initialFocusRef: mainCloseRef,
    fallbackFocus: syncButton,
  });
  const historyModal = useModalDialog({
    open: historyOpen && status !== undefined,
    busy: blocked,
    onDismiss: () => setHistoryOpen(false),
    initialFocusRef: historyCloseRef,
    fallbackFocus: syncButton,
  });

  if (status === undefined) return null;

  const forcePush = confirmation?.phrase === FORCE_PUSH_PHRASE;
  const prune = confirmation?.phrase === PRUNE_PHRASE;
  const repositoryLinkDisabled =
    busy || review !== undefined || confirmation !== undefined || reloadRequested;

  return (
    <>
      {mainModal.visible && (
        <dialog
          ref={mainModal.dialogRef}
          className={`repository-sync-dialog${review === undefined ? "" : " repository-sync-review-dialog"}`}
          data-dialog-phase={mainModal.phase}
          aria-labelledby="repository-sync-title"
          aria-busy={busy}
          style={mainModal.originStyle}
          {...mainModal.dialogProps}
        >
          <header>
            <div>
              <div className="repository-sync-title-row">
                <h2 id="repository-sync-title">GitHub snapshots</h2>
                <span className="repository-sync-help-control">
                  <button
                    type="button"
                    className="repository-sync-help"
                    aria-label="Show GitHub setup instructions"
                    aria-describedby="repository-sync-instructions"
                  >
                    <InfoIcon />
                  </button>
                  <div
                    id="repository-sync-instructions"
                    className="repository-sync-tooltip"
                    role="tooltip"
                  >
                    <ol>
                      <li>Use an empty repository or one that already holds this project.</li>
                      <li>
                        Use an SSH URL such as <code>git@github.com:owner/repository.git</code>{" "}
                        or, for GitHub Enterprise,{" "}
                        <code>git@github.company.com:owner/repository.git</code>; HTTPS URLs are
                        not supported.
                      </li>
                      <li>Set up SSH keys or an SSH agent on this computer first.</li>
                      <li>
                        Snapshots are separate from live page sync and disk saves, and only this
                        host can create them.
                      </li>
                    </ol>
                  </div>
                </span>
              </div>
              <p className="repository-sync-subtitle">
                Save versions of this project to GitHub so another host can continue from them.
              </p>
            </div>
            <button
              ref={mainCloseRef}
              type="button"
              className="repository-sync-close"
              aria-label="Close GitHub snapshots"
              title="Close"
              disabled={busy || reloadRequested}
              onClick={closeSynchronization}
            >
              <RepositorySyncCloseIcon />
            </button>
          </header>

          {!status.configured ? (
            <section className="repository-sync-card" aria-label="Connect GitHub repository">
              <label>
                Repository SSH URL
                <input
                  type="text"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  value={url}
                  placeholder="git@github.com:owner/project.git"
                  disabled={repositoryLinkDisabled}
                  onChange={(event) => setUrl(event.target.value)}
                />
                <small className="repository-sync-hint">
                  SquillPad checks the repository before using it.
                </small>
              </label>
              <label>
                First snapshot note
                <input
                  value={note}
                  maxLength={200}
                  placeholder="Optional"
                  disabled={busy}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
              <div className="repository-sync-button-row">
                <button
                  type="button"
                  className={`repository-sync-run-button repository-sync-run-button--${theme}`}
                  disabled={repositoryLinkDisabled || url.trim().length === 0}
                  onClick={() => void run("/api/repository-sync/configure", { url, note })}
                >
                  {busy ? "Checking…" : "Connect"}
                </button>
              </div>
            </section>
          ) : review !== undefined ? null : (
            <>
              <section className="repository-sync-repository" aria-label="Edit GitHub repository">
                <label htmlFor="repository-sync-url">Repository</label>
                <div className="repository-sync-repository__row">
                  <input
                    id="repository-sync-url"
                    type="text"
                    autoCapitalize="none"
                    autoComplete="off"
                    spellCheck={false}
                    value={url}
                    placeholder="git@github.com:owner/project.git"
                    disabled={repositoryLinkDisabled}
                    onChange={(event) => setUrl(event.target.value)}
                  />
                  {status.branch !== undefined && (
                    <span className="repository-sync-branch" title="Branch">
                      {status.branch}
                    </span>
                  )}
                  <button
                    type="button"
                    title="Check the new repository, then switch to it. Snapshot history on this host is kept."
                    disabled={
                      repositoryLinkDisabled ||
                      url.trim().length === 0 ||
                      url.trim() === status.remoteUrl
                    }
                    onClick={() => void run("/api/repository-sync/configure", { url, note })}
                  >
                    {busy ? "Checking…" : "Save link"}
                  </button>
                </div>
              </section>
              <section className="repository-sync-actions" aria-label="Sync with GitHub">
                <RepositoryChangeSummary
                  disabled={busy || historyOpen || review !== undefined || reloadRequested}
                  onReview={handleComparisonReview}
                  refreshToken={state.comparisonRefreshToken}
                />
                <label>
                  Snapshot note
                  <input
                    value={note}
                    maxLength={200}
                    placeholder="Optional: describe what changed"
                    disabled={busy}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </label>
                <div className="repository-sync-button-row">
                  <button
                    type="button"
                    className={`repository-sync-run-button repository-sync-run-button--${theme}`}
                    disabled={busy || review !== undefined || reloadRequested}
                    onClick={() => void run("/api/repository-sync/run", { note })}
                  >
                    {busy ? "Syncing…" : "Sync with GitHub"}
                  </button>
                  <button
                    type="button"
                    className="repository-sync-history-button"
                    disabled={busy || review !== undefined || reloadRequested}
                    onClick={openHistory}
                  >
                    Snapshot history
                  </button>
                  {invalidRemoteCommit !== undefined && (
                    <button
                      type="button"
                      className="repository-sync-force-push-button"
                      title="Replace the GitHub snapshot, which is in an outdated format, with this host's project"
                      disabled={busy || review !== undefined || reloadRequested}
                      onClick={forcePushInvalidRemote}
                    >
                      Force push to GitHub
                    </button>
                  )}
                </div>
                <small className="repository-sync-hint">
                  Syncing saves open pages, records a snapshot, and compares it with GitHub. If both
                  sides changed, you review them before anything is overwritten.
                </small>
              </section>
            </>
          )}

          {message !== undefined && <p className="repository-sync-message">{message}</p>}
          {error !== undefined && (
            <div className="repository-sync-error" role="alert">
              <strong>Sync stopped.</strong>
              <p>{error}</p>
              <p>
                {invalidRemoteCommit === undefined
                  ? "Nothing on GitHub was overwritten. Fix the problem, then try again."
                  : "Nothing on GitHub was overwritten. This project is valid, so you can force push it to replace the GitHub snapshot."}
              </p>
            </div>
          )}

          {review !== undefined && (
            <RepositorySnapshotReview
              busy={busy}
              onOperationStart={beginOperation}
              onResult={handleResult}
              review={review}
              theme={theme}
            />
          )}
        </dialog>
      )}
      {historyModal.visible && (
        <dialog
          ref={historyModal.dialogRef}
          className="repository-sync-dialog repository-sync-history-dialog"
          data-dialog-phase={historyModal.phase}
          aria-labelledby="repository-sync-history-title"
          aria-busy={busy}
          style={historyModal.originStyle}
          {...historyModal.dialogProps}
        >
          <header>
            <div>
              <h2 id="repository-sync-history-title">Snapshot history</h2>
              <p className="repository-sync-subtitle">
                See how the project changed between any two snapshots.
              </p>
            </div>
            <div className="repository-sync-header-actions">
              {invalidSnapshotSeen && (
                <button
                  type="button"
                  className="repository-sync-force-push-button"
                  title="Check every snapshot and delete those that fail validation from this host and GitHub"
                  disabled={busy || reloadRequested}
                  onClick={pruneInvalidSnapshots}
                >
                  Delete invalid snapshots
                </button>
              )}
              <button
                ref={historyCloseRef}
                type="button"
                className="repository-sync-close"
                aria-label="Close snapshot history"
                title="Close"
                disabled={busy || reloadRequested}
                onClick={() => {
                  if (!busy && !reloadRequested) setHistoryOpen(false);
                }}
              >
                <RepositorySyncCloseIcon />
              </button>
            </div>
          </header>

          {history === undefined ? (
            error === undefined ? (
              <p className="snapshot-compare__status">Loading snapshot history…</p>
            ) : (
              <div className="repository-sync-error" role="alert">
                <strong>Snapshot history couldn't be loaded.</strong>
                <p>{error}</p>
              </div>
            )
          ) : (
            <div className="snapshot-history-body">
              {error !== undefined && (
                <div className="repository-sync-error" role="alert">
                  <strong>That action didn't finish.</strong>
                  <p>{error}</p>
                </div>
              )}
              {history.length === 0 ? (
                <p className="snapshot-compare__status">
                  No snapshots yet. Sync with GitHub to record the first one.
                </p>
              ) : (
                <SnapshotHistoryView state={state} theme={theme} />
              )}
            </div>
          )}
        </dialog>
      )}
      <ConfirmationDialog
        open={confirmation !== undefined}
        title={
          prune
            ? "Delete invalid snapshots?"
            : forcePush
              ? "Force push to GitHub?"
              : confirmation?.phrase === "PUBLISH DELETIONS"
                ? "Publish deletions?"
                : "Restore snapshot?"
        }
        description={
          <>
            {prune
              ? "This rewrites snapshot history on this host and on GitHub. The current project content stays the same. Later snapshots receive new IDs, merged histories are flattened, and other hosts must resolve a conflict on their next sync."
              : forcePush
                ? "This replaces the project on GitHub, where other hosts sync from. GitHub commits missing from this host are dropped from the branch."
                : confirmation?.phrase === "PUBLISH DELETIONS"
                  ? "Publish the deleted project files to GitHub?"
                  : "Restore this snapshot on this host and GitHub as a new commit?"}
            {confirmation !== undefined && confirmation.deletedPaths.length > 0 && (
              <>
                <p>This removes the following project files:</p>
                <ul className="confirmation-dialog__file-list">
                  {confirmation.deletedPaths.map((path) => (
                    <li key={path}>{path}</li>
                  ))}
                </ul>
              </>
            )}
          </>
        }
        confirmLabel={
          prune
            ? "Delete invalid snapshots"
            : forcePush
              ? "Force push"
              : confirmation?.phrase === "PUBLISH DELETIONS"
                ? "Publish deletions"
                : "Restore snapshot"
        }
        busy={busy}
        trigger={confirmationTrigger}
        fallbackFocus={() => (historyOpen ? historyCloseRef.current : mainCloseRef.current)}
        onConfirm={confirmPending}
        onCancel={cancelPending}
      />
    </>
  );
}

function InfoIcon() {
  return (
    <svg
      className="repository-sync-info-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path
        d="M12 11v5M12 8h.01"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}

function RepositorySyncCloseIcon() {
  return (
    <svg
      className="repository-sync-close-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="m7 7 10 10M17 7 7 17"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}
