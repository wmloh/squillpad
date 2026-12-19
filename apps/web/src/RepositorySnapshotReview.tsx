import { useEffect, useMemo, useState } from "react";

import {
  elementBounds,
  serializeCanonicalJson,
  type CanvasElement,
  type NotebookHierarchy,
} from "@squillpad/core-model";
import { SpatialCanvas, type Bounds, type Camera } from "@squillpad/ui";

import { accessHeaders } from "./host-access";
import { ConfirmationDialog } from "./ConfirmationDialog";
import { Dropdown } from "./Dropdown";
import { RepositoryChangeChips } from "./RepositoryChangeSummary";
import { DimIcon, IconToggle, LinkIcon } from "./SnapshotHistory";
import { formatShortDate, snapshotLabel } from "./snapshot-labels";
import type { RepositoryLineChanges } from "@squillpad/core-model";
import type {
  RepositoryCommitSummary,
  RepositoryMergeConflict,
  RepositoryMergePageOverride,
  RepositoryMergePreview,
  RepositoryPreviewPage,
  RepositorySnapshotReview,
  RepositorySynchronizationResult,
} from "./repository-sync-types";

interface SnapshotResponse {
  readonly hierarchy: NotebookHierarchy;
}

interface SnapshotPair {
  readonly local: NotebookHierarchy;
  readonly remote: NotebookHierarchy;
}

interface ReviewPageProps {
  readonly label: string;
  readonly commit: RepositoryCommitSummary;
  readonly page: RepositoryPreviewPage | undefined;
  readonly camera: Camera | undefined;
  readonly contentBounds: Bounds | undefined;
  readonly dimmedElementIds: ReadonlySet<string> | undefined;
  readonly onCameraChange: (camera: Camera) => void;
  readonly pageId: string;
  readonly theme: "light" | "dark";
}

export interface RepositorySnapshotReviewProps {
  readonly busy: boolean;
  readonly onOperationStart?: () => () => void;
  readonly onResult: (result: RepositorySynchronizationResult) => void;
  readonly review: RepositorySnapshotReview;
  readonly theme: "light" | "dark";
}

const noop = () => undefined;

/** Reviews a pending remote update or conflict in one inline, side-by-side workflow. */
export function RepositorySnapshotReview({
  busy,
  onOperationStart,
  onResult,
  review,
  theme,
}: RepositorySnapshotReviewProps) {
  const [snapshotPair, setSnapshotPair] = useState<SnapshotPair>();
  const [selectedSectionId, setSelectedSectionId] = useState<string>();
  const [selectedPageId, setSelectedPageId] = useState<string>();
  const [selectedLocalOnlyKey, setSelectedLocalOnlyKey] = useState<string>();
  const [localPage, setLocalPage] = useState<RepositoryPreviewPage>();
  const [remotePage, setRemotePage] = useState<RepositoryPreviewPage>();
  const [mergePreview, setMergePreview] = useState<RepositoryMergePreview>();
  const [candidatePages, setCandidatePages] = useState<
    Readonly<Record<string, RepositoryPreviewPage>>
  >({});
  const [dirtyCandidateKeys, setDirtyCandidateKeys] = useState<ReadonlySet<string>>(new Set());
  const [resolvedConflictPaths, setResolvedConflictPaths] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [linkNavigation, setLinkNavigation] = useState(true);
  const [dimCommonElements, setDimCommonElements] = useState(false);
  const [localCamera, setLocalCamera] = useState<Camera>();
  const [remoteCamera, setRemoteCamera] = useState<Camera>();
  const [linkedCamera, setLinkedCamera] = useState<Camera>();
  const [error, setError] = useState<string>();
  const [pendingChoice, setPendingChoice] = useState<ReviewChoice>();

  useEffect(() => {
    let cancelled = false;
    setSnapshotPair(undefined);
    setSelectedSectionId(undefined);
    setSelectedPageId(undefined);
    setSelectedLocalOnlyKey(undefined);
    setLocalPage(undefined);
    setRemotePage(undefined);
    setMergePreview(undefined);
    setCandidatePages({});
    setDirtyCandidateKeys(new Set());
    setResolvedConflictPaths(new Set());
    setLocalCamera(undefined);
    setRemoteCamera(undefined);
    setLinkedCamera(undefined);
    setError(undefined);
    const release = onOperationStart?.() ?? noop;
    void Promise.all([
      postJson<SnapshotResponse>("/api/repository-sync/history/snapshot", {
        commit: review.local.commit,
      }),
      postJson<SnapshotResponse>("/api/repository-sync/history/snapshot", {
        commit: review.remote.commit,
      }),
    ])
      .then(([local, remote]) => {
        if (cancelled) return;
        setSnapshotPair({ local: local.hierarchy, remote: remote.hierarchy });
        const initial = firstReviewPage(review, local.hierarchy, remote.hierarchy);
        setSelectedSectionId(initial?.sectionId);
        setSelectedPageId(initial?.pageId);
        setSelectedLocalOnlyKey(
          initial !== undefined && !hasPage(remote.hierarchy, initial.sectionId, initial.pageId)
            ? pageKey(initial.sectionId, initial.pageId)
            : undefined,
        );
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(errorMessage(reason));
      })
      .finally(release);
    return () => {
      cancelled = true;
    };
  }, [onOperationStart, review, review.local.commit, review.remote.commit]);

  const sectionOptions = useMemo(
    () =>
      snapshotPair?.remote.sections.map((section) => ({
        id: section.manifest.id,
        title: section.manifest.title,
        pages: section.pages.map((page) => ({ id: page.id, title: page.title })),
      })) ?? [],
    [snapshotPair],
  );
  const localOnlyPages = useMemo(
    () =>
      snapshotPair === undefined
        ? []
        : localOnlyPageOptions(snapshotPair.local, snapshotPair.remote),
    [snapshotPair],
  );
  const selectedSection = sectionOptions.find((section) => section.id === selectedSectionId);
  const pageOptions = useMemo(() => selectedSection?.pages ?? [], [selectedSection]);

  useEffect(() => {
    if (selectedLocalOnlyKey !== undefined) {
      if (!localOnlyPages.some((page) => page.key === selectedLocalOnlyKey)) {
        setSelectedLocalOnlyKey(undefined);
      }
      return;
    }
    if (selectedSectionId === undefined) return;
    if (!sectionOptions.some((section) => section.id === selectedSectionId)) {
      setSelectedSectionId(sectionOptions[0]?.id);
      return;
    }
    if (!pageOptions.some((page) => page.id === selectedPageId)) {
      setSelectedPageId(pageOptions[0]?.id);
    }
  }, [
    localOnlyPages,
    pageOptions,
    sectionOptions,
    selectedLocalOnlyKey,
    selectedPageId,
    selectedSectionId,
  ]);

  useEffect(() => {
    if (
      snapshotPair === undefined ||
      selectedSectionId === undefined ||
      selectedPageId === undefined
    ) {
      setLocalPage(undefined);
      setRemotePage(undefined);
      return;
    }
    let cancelled = false;
    setLocalPage(undefined);
    setRemotePage(undefined);
    setLocalCamera(undefined);
    setRemoteCamera(undefined);
    setLinkedCamera(undefined);
    const localExists = hasPage(snapshotPair.local, selectedSectionId, selectedPageId);
    const remoteExists = hasPage(snapshotPair.remote, selectedSectionId, selectedPageId);
    const release = onOperationStart?.() ?? noop;
    void Promise.all([
      localExists
        ? postJson<RepositoryPreviewPage>("/api/repository-sync/history/page", {
            commit: review.local.commit,
            sectionId: selectedSectionId,
            pageId: selectedPageId,
          })
        : Promise.resolve(undefined),
      remoteExists
        ? postJson<RepositoryPreviewPage>("/api/repository-sync/history/page", {
            commit: review.remote.commit,
            sectionId: selectedSectionId,
            pageId: selectedPageId,
          })
        : Promise.resolve(undefined),
    ])
      .then(([local, remote]) => {
        if (cancelled) return;
        setLocalPage(local);
        setRemotePage(remote);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(errorMessage(reason));
      })
      .finally(release);
    return () => {
      cancelled = true;
    };
  }, [
    onOperationStart,
    review.local.commit,
    review.remote.commit,
    selectedPageId,
    selectedSectionId,
    snapshotPair,
  ]);

  const candidateKey =
    selectedSectionId === undefined || selectedPageId === undefined
      ? undefined
      : pageKey(selectedSectionId, selectedPageId);
  const candidatePage = candidateKey === undefined ? undefined : candidatePages[candidateKey];
  const candidateHasPage =
    mergePreview?.hierarchy !== undefined &&
    selectedSectionId !== undefined &&
    selectedPageId !== undefined &&
    hasPage(mergePreview.hierarchy, selectedSectionId, selectedPageId);

  useEffect(() => {
    if (
      mergePreview === undefined ||
      candidateKey === undefined ||
      selectedSectionId === undefined ||
      selectedPageId === undefined ||
      !candidateHasPage ||
      candidatePage !== undefined
    ) {
      return;
    }
    let cancelled = false;
    const release = onOperationStart?.() ?? noop;
    void postJson<RepositoryPreviewPage>("/api/repository-sync/merge/page", {
      candidateId: mergePreview.candidateId,
      sectionId: selectedSectionId,
      pageId: selectedPageId,
    })
      .then((page) => {
        if (cancelled) return;
        setCandidatePages((current) => ({ ...current, [candidateKey]: page }));
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(errorMessage(reason));
      })
      .finally(release);
    return () => {
      cancelled = true;
    };
  }, [
    candidateHasPage,
    candidateKey,
    candidatePage,
    mergePreview,
    onOperationStart,
    selectedPageId,
    selectedSectionId,
  ]);

  const contentBounds = useMemo(
    () => combinedPreviewBounds([...(localPage?.canvas ?? []), ...(remotePage?.canvas ?? [])]),
    [localPage, remotePage],
  );
  const unchangedElementIds = useMemo(
    () =>
      localPage !== undefined && remotePage !== undefined
        ? findUnchangedElementIds(localPage, remotePage)
        : undefined,
    [localPage, remotePage],
  );
  const dimmedElementIds = dimCommonElements ? unchangedElementIds : undefined;
  const camerasLinked = linkNavigation && localPage !== undefined && remotePage !== undefined;
  const comparisonCamera = linkedCamera ?? localCamera ?? remoteCamera;
  const disabled = busy;

  const updateLocalCamera = (camera: Camera) => {
    setLocalCamera(camera);
    if (camerasLinked) {
      setRemoteCamera(camera);
      setLinkedCamera(camera);
    }
  };
  const updateRemoteCamera = (camera: Camera) => {
    setRemoteCamera(camera);
    if (camerasLinked) {
      setLocalCamera(camera);
      setLinkedCamera(camera);
    }
  };

  const request = async (path: string, body: Readonly<Record<string, unknown>>) => {
    setError(undefined);
    const release = onOperationStart?.() ?? noop;
    try {
      onResult(await postJson<RepositorySynchronizationResult>(path, body));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      release();
    }
  };

  const startMerge = async () => {
    setError(undefined);
    const release = onOperationStart?.() ?? noop;
    try {
      const preview = await postJson<RepositoryMergePreview>("/api/repository-sync/merge/preview", {
        localCommit: review.local.commit,
        remoteCommit: review.remote.commit,
      });
      setMergePreview(preview);
      setCandidatePages({});
      setDirtyCandidateKeys(new Set());
      setResolvedConflictPaths(new Set());
      const firstConflictPage = preview.conflicts
        .map(conflictPageIdentity)
        .find(
          (identity) =>
            identity !== undefined &&
            preview.hierarchy !== undefined &&
            hasPage(preview.hierarchy, identity.sectionId, identity.pageId),
        );
      if (firstConflictPage !== undefined) {
        setSelectedLocalOnlyKey(undefined);
        setSelectedSectionId(firstConflictPage.sectionId);
        setSelectedPageId(firstConflictPage.pageId);
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      release();
    }
  };

  const applyCandidate = async () => {
    if (mergePreview === undefined) return;
    const pages: RepositoryMergePageOverride[] = Object.entries(candidatePages)
      .filter(([key]) => dirtyCandidateKeys.has(key))
      .map(([key, page]) => {
        const [sectionId, pageId] = key.split(":");
        return { sectionId: sectionId as string, pageId: pageId as string, page };
      });
    await request("/api/repository-sync/merge/apply", {
      candidateId: mergePreview.candidateId,
      localCommit: review.local.commit,
      remoteCommit: review.remote.commit,
      pages,
      resolvedConflictPaths: [...resolvedConflictPaths],
    });
  };

  const updateCandidatePage = (update: (page: RepositoryPreviewPage) => RepositoryPreviewPage) => {
    if (candidateKey === undefined) return;
    setDirtyCandidateKeys((current) => new Set(current).add(candidateKey));
    setCandidatePages((current) => {
      const page = current[candidateKey];
      return page === undefined ? current : { ...current, [candidateKey]: update(page) };
    });
  };

  const resolveConflict = (conflict: RepositoryMergeConflict, side: "local" | "remote") => {
    const identity = conflictPageIdentity(conflict);
    const sourcePage = side === "local" ? localPage : remotePage;
    if (
      identity === undefined ||
      identity.sectionId !== selectedSectionId ||
      identity.pageId !== selectedPageId ||
      sourcePage === undefined
    ) {
      return;
    }
    updateCandidatePage((page) => applyConflictChoice(page, sourcePage, identity));
    setResolvedConflictPaths((current) => {
      const next = new Set(current);
      next.add(conflict.path);
      return next;
    });
  };

  const unresolvedConflictCount =
    mergePreview?.conflicts.filter((conflict) => !resolvedConflictPaths.has(conflict.path))
      .length ?? 0;

  return (
    <section className="repository-sync-review" aria-label="Snapshot review">
      <header>
        <h3>{review.kind === "conflict" ? "Both sides changed" : "GitHub has a newer version"}</h3>
        <p className="repository-sync-review-explanation">
          {review.kind === "conflict"
            ? "Compare this host with GitHub, then combine them or keep one version."
            : "Review GitHub's version before it replaces the project on this host."}
        </p>
      </header>
      {error !== undefined && (
        <p className="repository-sync-review-error" role="alert">
          {error}
        </p>
      )}
      {snapshotPair === undefined ? (
        <p>Loading both versions…</p>
      ) : (
        <>
          <div className="repository-sync-review-controls">
            <Dropdown
              ariaLabel="Review section"
              title="Section"
              value={selectedSectionId}
              disabled={disabled}
              options={sectionOptions.map((section) => ({
                value: section.id,
                label: section.title,
              }))}
              onChange={(id) => {
                setSelectedLocalOnlyKey(undefined);
                const section = sectionOptions.find((candidate) => candidate.id === id);
                setSelectedSectionId(section?.id);
                setSelectedPageId(section?.pages[0]?.id);
              }}
            />
            <Dropdown
              ariaLabel="Review page"
              title="Page"
              value={selectedPageId}
              disabled={disabled}
              options={pageOptions.map((page) => ({ value: page.id, label: page.title }))}
              onChange={(id) => {
                setSelectedLocalOnlyKey(undefined);
                setSelectedPageId(id);
              }}
            />
            {localOnlyPages.length > 0 && (
              <Dropdown
                ariaLabel="Local-only page"
                title="Pages that exist only on this host"
                value={selectedLocalOnlyKey ?? ""}
                disabled={disabled}
                options={[
                  { value: "", label: "Pages on GitHub" },
                  ...localOnlyPages.map((page) => ({
                    value: page.key,
                    label: `Only here: ${page.sectionTitle} · ${page.title}`,
                  })),
                ]}
                onChange={(key) => {
                  const selected = localOnlyPages.find((page) => page.key === key);
                  setSelectedLocalOnlyKey(selected?.key);
                  setSelectedSectionId(selected?.sectionId);
                  setSelectedPageId(selected?.pageId);
                }}
              />
            )}
            {review.publishLocal !== undefined && review.applyRemote !== undefined && (
              <span
                className="repository-sync-review-diff"
                role="group"
                aria-label="Snapshot changes"
              >
                <span>Send</span>
                <RepositoryChangeChips changes={review.publishLocal} context="to send to GitHub" />
                <span>Get</span>
                <RepositoryChangeChips changes={review.applyRemote} context="to get from GitHub" />
              </span>
            )}
            <span
              className="snapshot-compare__toggles"
              role="group"
              aria-label="Snapshot review display"
            >
              <IconToggle
                pressed={linkNavigation}
                disabled={disabled || localPage === undefined || remotePage === undefined}
                label="Link pan and zoom"
                onChange={(pressed) => {
                  setLinkNavigation(pressed);
                  if (pressed) setLinkedCamera(localCamera ?? remoteCamera);
                }}
              >
                <LinkIcon />
              </IconToggle>
              <IconToggle
                pressed={dimCommonElements}
                disabled={disabled || localPage === undefined || remotePage === undefined}
                label="Dim unchanged elements"
                onChange={setDimCommonElements}
              >
                <DimIcon />
              </IconToggle>
            </span>
          </div>
          <div
            className="repository-sync-preview-canvases"
            role="group"
            aria-label="Local and GitHub canvases"
          >
            <ReviewPage
              label="This host"
              commit={review.local}
              page={localPage}
              camera={camerasLinked ? comparisonCamera : localCamera}
              contentBounds={contentBounds}
              dimmedElementIds={dimmedElementIds}
              onCameraChange={updateLocalCamera}
              pageId={selectedPageId ?? "review-local"}
              theme={theme}
            />
            <ReviewPage
              label="GitHub"
              commit={review.remote}
              page={remotePage}
              camera={camerasLinked ? comparisonCamera : remoteCamera}
              contentBounds={contentBounds}
              dimmedElementIds={dimmedElementIds}
              onCameraChange={updateRemoteCamera}
              pageId={selectedPageId ?? "review-remote"}
              theme={theme}
            />
          </div>
          <div className="repository-sync-review-actions">
            {review.kind === "remote-update" ? (
              <button
                type="button"
                className="repository-sync-choice is-github"
                disabled={disabled}
                title={CHOICE_TOOLTIPS["apply-remote"]}
                onClick={() => setPendingChoice("apply-remote")}
              >
                {busy ? "Working…" : "Apply GitHub version"}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="repository-sync-choice is-combine"
                  disabled={disabled}
                  title={CHOICE_TOOLTIPS.combine}
                  onClick={() => setPendingChoice("combine")}
                >
                  {busy ? "Working…" : "Combine both"}
                </button>
                <button
                  type="button"
                  className="repository-sync-choice is-github"
                  disabled={disabled}
                  title={CHOICE_TOOLTIPS.remote}
                  onClick={() => setPendingChoice("remote")}
                >
                  Keep GitHub version
                </button>
                <button
                  type="button"
                  className="repository-sync-choice is-local"
                  disabled={disabled}
                  title={CHOICE_TOOLTIPS.local}
                  onClick={() => setPendingChoice("local")}
                >
                  Keep this host's version
                </button>
              </>
            )}
          </div>
          <ConfirmationDialog
            open={pendingChoice !== undefined}
            title={pendingChoice === undefined ? "" : CHOICE_TITLES[pendingChoice]}
            description={
              pendingChoice === undefined ? null : (
                <ChoiceEffects choice={pendingChoice} review={review} />
              )
            }
            confirmLabel={pendingChoice === undefined ? "Confirm" : CHOICE_CONFIRM[pendingChoice]}
            busy={busy}
            onCancel={() => setPendingChoice(undefined)}
            onConfirm={() => {
              const choice = pendingChoice;
              setPendingChoice(undefined);
              if (choice === "combine") void startMerge();
              else if (choice === "apply-combined") void applyCandidate();
              else if (choice === "apply-remote") {
                void request("/api/repository-sync/apply-remote", {
                  localCommit: review.local.commit,
                  remoteCommit: review.remote.commit,
                });
              } else if (choice !== undefined) {
                void request("/api/repository-sync/resolve", {
                  choice,
                  localCommit: review.local.commit,
                  remoteCommit: review.remote.commit,
                });
              }
            }}
          />
          {mergePreview !== undefined && (
            <section
              className="repository-sync-merge-candidate"
              aria-label="Combined snapshot candidate"
            >
              <h4>Combined result</h4>
              <p className="repository-sync-review-explanation">
                You can edit this draft. Nothing is published until you apply it.
              </p>
              {mergePreview.conflicts.length > 0 && (
                <MergeConflictList
                  conflicts={mergePreview.conflicts}
                  disabled={
                    disabled ||
                    candidatePage === undefined ||
                    localPage === undefined ||
                    remotePage === undefined
                  }
                  onChoose={resolveConflict}
                  resolvedPaths={resolvedConflictPaths}
                  selectedPage={{ sectionId: selectedSectionId, pageId: selectedPageId }}
                />
              )}
              {!mergePreview.mergeable ? (
                <p className="repository-sync-review-error">
                  Some conflicts can't be resolved visually. Keep one complete version instead.
                </p>
              ) : candidateHasPage && candidatePage === undefined ? (
                <p>Loading the combined page…</p>
              ) : (
                <>
                  {candidatePage === undefined ? (
                    <div className="repository-sync-missing-page">
                      This page isn't in the combined result. Pick another page.
                    </div>
                  ) : (
                    <div className="repository-sync-canvas-preview repository-sync-candidate-canvas">
                      <SpatialCanvas
                        elements={candidatePage.canvas}
                        layers={candidatePage.layers}
                        markdownSources={candidatePage.markdown}
                        onElementsChange={(elements, layers) =>
                          updateCandidatePage((page) => ({
                            ...page,
                            ...(layers ? { layers } : {}),
                            canvas: elements,
                            markdown: Object.fromEntries(
                              elements
                                .filter((element) => element.kind === "markdown")
                                .map((element) => [element.id, page.markdown[element.id] ?? ""]),
                            ),
                          }))
                        }
                        onMarkdownSourceChange={(elementId, source) =>
                          updateCandidatePage((page) => ({
                            ...page,
                            markdown: { ...page.markdown, [elementId]: source },
                          }))
                        }
                        pageId={candidatePage.manifest.id}
                        readOnly={disabled}
                        theme={theme}
                      />
                    </div>
                  )}
                  {unresolvedConflictCount > 0 && (
                    <p className="repository-sync-review-warning" role="status">
                      Resolve {unresolvedConflictCount} remaining conflict
                      {unresolvedConflictCount === 1 ? "" : "s"} before publishing.
                    </p>
                  )}
                  <div className="repository-sync-review-actions">
                    <button
                      type="button"
                      className="repository-sync-run-button"
                      disabled={disabled || unresolvedConflictCount > 0}
                      title={CHOICE_TOOLTIPS["apply-combined"]}
                      onClick={() => setPendingChoice("apply-combined")}
                    >
                      {busy ? "Working…" : "Apply combined snapshot"}
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        setMergePreview(undefined);
                        setCandidatePages({});
                        setDirtyCandidateKeys(new Set());
                        setResolvedConflictPaths(new Set());
                      }}
                    >
                      Discard draft
                    </button>
                  </div>
                </>
              )}
            </section>
          )}
        </>
      )}
    </section>
  );
}

type ReviewChoice = "combine" | "remote" | "local" | "apply-remote" | "apply-combined";

const CHOICE_TOOLTIPS: Readonly<Record<ReviewChoice, string>> = {
  combine: "Build an editable draft that merges both versions. Nothing changes until you apply it.",
  remote: "Replace this host's project with GitHub's version. GitHub is unchanged.",
  local: "Replace GitHub's branch with this host's version. This host is unchanged.",
  "apply-remote": "Replace this host's project with GitHub's newer version.",
  "apply-combined": "Publish the combined draft to this host and GitHub.",
};

const CHOICE_TITLES: Readonly<Record<ReviewChoice, string>> = {
  combine: "Combine both versions?",
  remote: "Keep the GitHub version?",
  local: "Keep this host's version?",
  "apply-remote": "Apply the GitHub version?",
  "apply-combined": "Apply the combined result?",
};

const CHOICE_CONFIRM: Readonly<Record<ReviewChoice, string>> = {
  combine: "Build draft",
  remote: "Replace this host's copy",
  local: "Replace GitHub's copy",
  "apply-remote": "Replace this host's copy",
  "apply-combined": "Apply to both copies",
};

/** Explains, per copy, what a review choice changes and by how many lines. */
function ChoiceEffects({
  choice,
  review,
}: {
  readonly choice: ReviewChoice;
  readonly review: RepositorySnapshotReviewProps["review"];
}) {
  const toGitHub = review.publishLocal;
  const toHost = review.applyRemote;
  const effects: { copy: string; effect: string; changes?: RepositoryLineChanges }[] = [];
  let note: string;
  switch (choice) {
    case "combine":
      effects.push(
        { copy: "This host", effect: "Unchanged for now" },
        { copy: "GitHub", effect: "Unchanged for now" },
      );
      note =
        "SquillPad builds a combined draft you can check and edit here. Both copies change only when you apply the draft.";
      break;
    case "apply-combined":
      effects.push(
        { copy: "This host", effect: "Replaced with the combined result" },
        { copy: "GitHub", effect: "Replaced with the combined result" },
      );
      note = "Both earlier versions stay in snapshot history.";
      break;
    case "remote":
    case "apply-remote":
      effects.push(
        {
          copy: "This host",
          effect: "Replaced with GitHub's version",
          ...(toHost === undefined ? {} : { changes: toHost }),
        },
        { copy: "GitHub", effect: "Unchanged" },
      );
      note = "This host's current version stays in snapshot history, so you can restore it later.";
      break;
    case "local":
      effects.push(
        { copy: "This host", effect: "Unchanged" },
        {
          copy: "GitHub",
          effect: "Branch replaced with this host's version",
          ...(toGitHub === undefined ? {} : { changes: toGitHub }),
        },
      );
      note = `GitHub's latest snapshot (${snapshotLabel(review.remote).title}, by ${review.remote.author}) is removed from the branch. This only succeeds if nobody has pushed to GitHub since this review opened.`;
      break;
  }
  return (
    <>
      <ul className="repository-sync-choice-effects">
        {effects.map(({ copy, effect, changes }) => (
          <li key={copy}>
            <strong>{copy}</strong>
            <span>{effect}</span>
            {changes !== undefined && (
              <span className="repository-change-counts">
                <span className="repository-change-bar__insertions">
                  +{changes.insertions} line{changes.insertions === 1 ? "" : "s"}
                </span>
                <span className="repository-change-bar__deletions">
                  −{changes.deletions} line{changes.deletions === 1 ? "" : "s"}
                </span>
              </span>
            )}
          </li>
        ))}
      </ul>
      <p>{note}</p>
    </>
  );
}

function ReviewPage({
  label,
  commit,
  page,
  camera,
  contentBounds,
  dimmedElementIds,
  onCameraChange,
  pageId,
  theme,
}: ReviewPageProps) {
  return (
    <div className="repository-sync-preview-canvas snapshot-pane">
      <header
        className="snapshot-pane__header"
        title={`${commit.message}\n${commit.author} · ${commit.commit.slice(0, 7)}`}
      >
        <span className="snapshot-pane__role">{label}</span>
        <span className="snapshot-pane__title">{snapshotLabel(commit).title}</span>
        <span className="snapshot-pane__meta">
          {[
            snapshotLabel(commit).titleIsDate ? undefined : formatShortDate(commit.timestamp),
            commit.author,
            commit.commit.slice(0, 7),
          ]
            .filter((part) => part !== undefined)
            .join(" · ")}
        </span>
      </header>
      {page === undefined ? (
        <div className="repository-sync-missing-page">This page doesn't exist in this version.</div>
      ) : (
        <div className="repository-sync-canvas-preview">
          <SpatialCanvas
            key={`${pageId}:${label}`}
            {...(camera === undefined ? {} : { camera })}
            {...(contentBounds === undefined ? {} : { contentBounds })}
            {...(dimmedElementIds === undefined ? {} : { dimmedElementIds })}
            elements={page.canvas}
            layers={page.layers}
            markdownSources={page.markdown}
            onCameraChange={onCameraChange}
            pageId={page.manifest.id}
            readOnly
            theme={theme}
          />
        </div>
      )}
    </div>
  );
}

function MergeConflictList({
  conflicts,
  disabled,
  onChoose,
  resolvedPaths,
  selectedPage,
}: {
  readonly conflicts: readonly RepositoryMergeConflict[];
  readonly disabled: boolean;
  readonly onChoose: (conflict: RepositoryMergeConflict, side: "local" | "remote") => void;
  readonly resolvedPaths: ReadonlySet<string>;
  readonly selectedPage: {
    readonly sectionId: string | undefined;
    readonly pageId: string | undefined;
  };
}) {
  return (
    <div className="repository-sync-merge-conflicts">
      <strong>Conflicts to resolve</strong>
      <ul>
        {conflicts.map((conflict) => {
          const identity = conflictPageIdentity(conflict);
          const isSelectedPage =
            identity !== undefined &&
            identity.sectionId === selectedPage.sectionId &&
            identity.pageId === selectedPage.pageId;
          const resolved = resolvedPaths.has(conflict.path);
          return (
            <li key={`${conflict.kind}:${conflict.path}`} className={resolved ? "is-resolved" : ""}>
              <div>
                <code>{conflict.path}</code> — {resolved ? "Resolved" : conflict.message}
              </div>
              {isSelectedPage && conflict.editable && (
                <div
                  className="repository-sync-conflict-choices"
                  role="group"
                  aria-label={`Resolve ${conflict.path}`}
                >
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onChoose(conflict, "local")}
                  >
                    Keep this host's
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onChoose(conflict, "remote")}
                  >
                    Keep GitHub's
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

interface ConflictPageIdentity {
  readonly sectionId: string;
  readonly pageId: string;
  readonly elementId?: string;
  readonly elementFieldPath?: readonly string[];
  readonly markdownId?: string;
}

function conflictPageIdentity(conflict: RepositoryMergeConflict): ConflictPageIdentity | undefined {
  const match =
    /^sections\/([^/]+)\/pages\/([^/]+)\/(?:canvas\.jsonl(?:#([^.]+)((?:\.[^.]+)*))?|markdown\/([^/]+)\.md)/.exec(
      conflict.path,
    );
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return {
    sectionId: match[1],
    pageId: match[2],
    ...(match[3] === undefined ? {} : { elementId: match[3] }),
    ...(match[4] === undefined || match[4] === ""
      ? {}
      : { elementFieldPath: match[4].slice(1).split(".") }),
    ...(match[5] === undefined ? {} : { markdownId: match[5] }),
  };
}

function applyConflictChoice(
  candidate: RepositoryPreviewPage,
  source: RepositoryPreviewPage,
  identity: ConflictPageIdentity,
): RepositoryPreviewPage {
  if (identity.elementId !== undefined) {
    const selected = source.canvas.find((element) => element.id === identity.elementId);
    const existingIndex = candidate.canvas.findIndex(
      (element) => element.id === identity.elementId,
    );
    if (selected !== undefined && existingIndex >= 0 && identity.elementFieldPath !== undefined) {
      const canvas = [...candidate.canvas];
      canvas[existingIndex] = copyJsonPath(
        canvas[existingIndex],
        selected,
        identity.elementFieldPath,
      ) as CanvasElement;
      return { ...candidate, canvas };
    }
    const canvas = candidate.canvas.filter((element) => element.id !== identity.elementId);
    const markdown = { ...candidate.markdown };
    if (selected === undefined) delete markdown[identity.elementId];
    if (selected !== undefined)
      canvas.splice(existingIndex < 0 ? canvas.length : existingIndex, 0, selected);
    return {
      ...candidate,
      canvas,
      markdown,
    };
  }
  if (identity.markdownId !== undefined) {
    const sourceValue = source.markdown[identity.markdownId];
    if (sourceValue === undefined) return candidate;
    return {
      ...candidate,
      markdown: { ...candidate.markdown, [identity.markdownId]: sourceValue },
    };
  }
  return candidate;
}

function copyJsonPath(candidate: unknown, source: unknown, path: readonly string[]): unknown {
  const result = JSON.parse(JSON.stringify(candidate)) as Record<string, unknown>;
  let resultParent = result;
  let sourceParent = source as Record<string, unknown>;
  for (const key of path.slice(0, -1)) {
    resultParent = resultParent[key] as Record<string, unknown>;
    sourceParent = sourceParent[key] as Record<string, unknown>;
  }
  const finalKey = path.at(-1);
  if (finalKey === undefined) return result;
  if (sourceParent[finalKey] === undefined) delete resultParent[finalKey];
  else resultParent[finalKey] = JSON.parse(JSON.stringify(sourceParent[finalKey])) as unknown;
  return result;
}

interface LocalOnlyPageOption {
  readonly key: string;
  readonly sectionId: string;
  readonly pageId: string;
  readonly sectionTitle: string;
  readonly title: string;
}

function localOnlyPageOptions(
  local: NotebookHierarchy,
  remote: NotebookHierarchy,
): readonly LocalOnlyPageOption[] {
  return local.sections.flatMap((section) =>
    section.pages
      .filter((page) => !hasPage(remote, section.manifest.id, page.id))
      .map((page) => ({
        key: pageKey(section.manifest.id, page.id),
        sectionId: section.manifest.id,
        pageId: page.id,
        sectionTitle: section.manifest.title,
        title: page.title,
      })),
  );
}

function firstReviewPage(
  review: RepositorySnapshotReview,
  local: NotebookHierarchy,
  remote: NotebookHierarchy,
): { readonly sectionId: string; readonly pageId: string } | undefined {
  const affected = [...review.remote.affectedPages, ...review.local.affectedPages];
  for (const page of affected) {
    if (hasPage(remote, page.sectionId, page.pageId)) {
      return { sectionId: page.sectionId, pageId: page.pageId };
    }
  }
  const remoteSection = remote.sections[0];
  const remotePage = remoteSection?.pages[0];
  if (remoteSection !== undefined && remotePage !== undefined) {
    return { sectionId: remoteSection.manifest.id, pageId: remotePage.id };
  }
  for (const page of affected) {
    if (hasPage(local, page.sectionId, page.pageId)) {
      return { sectionId: page.sectionId, pageId: page.pageId };
    }
  }
  const localSection = local.sections[0];
  const localPage = localSection?.pages[0];
  return localSection === undefined || localPage === undefined
    ? undefined
    : { sectionId: localSection.manifest.id, pageId: localPage.id };
}

function hasPage(hierarchy: NotebookHierarchy, sectionId: string, pageId: string): boolean {
  return hierarchy.sections.some(
    (section) => section.manifest.id === sectionId && section.manifest.pageIds.includes(pageId),
  );
}

function pageKey(sectionId: string, pageId: string): string {
  return `${sectionId}:${pageId}`;
}

function combinedPreviewBounds(elements: readonly CanvasElement[]): Bounds | undefined {
  if (elements.length === 0) return undefined;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const element of elements) {
    const bounds = elementBounds(element);
    minX = Math.min(minX, bounds.x);
    minY = Math.min(minY, bounds.y);
    maxX = Math.max(maxX, bounds.x + bounds.width);
    maxY = Math.max(maxY, bounds.y + bounds.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function findUnchangedElementIds(
  localPage: RepositoryPreviewPage,
  remotePage: RepositoryPreviewPage,
): ReadonlySet<string> {
  const remoteSignatures = new Set(
    remotePage.canvas.map((element) => previewElementSignature(element, remotePage.markdown)),
  );
  return new Set(
    localPage.canvas
      .filter((element) =>
        remoteSignatures.has(previewElementSignature(element, localPage.markdown)),
      )
      .map((element) => element.id),
  );
}

function previewElementSignature(
  element: CanvasElement,
  markdownSources: Readonly<Record<string, string>>,
): string {
  return serializeCanonicalJson({
    element,
    markdownSource: element.kind === "markdown" ? (markdownSources[element.id] ?? "") : null,
  });
}

async function postJson<T>(path: string, body: Readonly<Record<string, unknown>>): Promise<T> {
  const headers = new Headers(accessHeaders());
  headers.set("content-type", "application/json");
  const response = await fetch(path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const value = (await response.json().catch(() => ({}))) as { readonly error?: unknown } & T;
  if (!response.ok) {
    throw new Error(
      typeof value.error === "string" ? value.error : `Request failed (${response.status})`,
    );
  }
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
