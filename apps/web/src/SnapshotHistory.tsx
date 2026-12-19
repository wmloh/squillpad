import { SpatialCanvas } from "@squillpad/ui";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import type {
  RepositoryCommitSummary as CommitSummary,
  RepositoryLineChanges,
} from "@squillpad/core-model";
import { Dropdown } from "./Dropdown";
import { RepositoryChangeChips } from "./RepositoryChangeSummary";
import {
  formatRelativeTime,
  formatShortDate,
  snapshotLabel,
  snapshotScope,
} from "./snapshot-labels";
import {
  formatTimestamp,
  type PreviewPage,
  type RepositorySynchronizationState,
  type SnapshotOption,
} from "./useRepositorySynchronization";

type Side = "older" | "newer";
type ViewMode = "split" | Side;

/** Matches `.snapshot-menu__popover` min-width (11rem) plus a small inset. */
const MENU_WIDTH_PX = 184;

const SIDE_NAME: Readonly<Record<Side, string>> = { older: "Before", newer: "After" };

/** Timeline rail plus comparison workspace for the snapshot history dialog. */
export function SnapshotHistoryView({
  state,
  theme,
}: {
  readonly state: RepositorySynchronizationState;
  readonly theme: "light" | "dark";
}) {
  const {
    busy,
    reloadRequested,
    history,
    snapshotOptions,
    olderSnapshotId,
    newerSnapshotId,
    selectSnapshot,
    requestRestore,
  } = state;
  const blocked = busy || reloadRequested;

  return (
    <section className="snapshot-history" aria-label="Snapshot comparison">
      <SnapshotTimeline
        count={history?.length ?? 0}
        options={snapshotOptions}
        beforeId={olderSnapshotId}
        afterId={newerSnapshotId}
        disabled={blocked}
        onSelect={selectSnapshot}
        onRestore={(commit) => void requestRestore(commit)}
      />
      <SnapshotComparison state={state} theme={theme} />
    </section>
  );
}

function SnapshotTimeline({
  count,
  options,
  beforeId,
  afterId,
  disabled,
  onSelect,
  onRestore,
}: {
  readonly count: number;
  readonly options: readonly SnapshotOption[];
  readonly beforeId: string | undefined;
  readonly afterId: string | undefined;
  readonly disabled: boolean;
  readonly onSelect: (side: Side, id: string) => void;
  readonly onRestore: (commit: CommitSummary) => void;
}) {
  const [menu, setMenu] = useState<{
    readonly id: string;
    /** Pointer position within the entry for right-click menus; omitted for the ⋮ button. */
    readonly at?: { readonly x: number; readonly y: number };
  }>();
  const beforeIndex = options.findIndex((option) => option.id === beforeId);
  const afterIndex = options.findIndex((option) => option.id === afterId);
  const [rangeStart, rangeEnd] =
    beforeIndex < afterIndex ? [beforeIndex, afterIndex] : [afterIndex, beforeIndex];

  return (
    <aside className="snapshot-timeline" aria-label="Snapshot timeline">
      <div className="snapshot-timeline__header">
        <h3>Timeline</h3>
        <span>
          {count} snapshot{count === 1 ? "" : "s"}
        </span>
      </div>
      <p className="snapshot-timeline__hint">
        Click to set <strong>Before</strong> · Shift+click to set <strong>After</strong>
      </p>
      <ol className="snapshot-timeline__list">
        {options.map((option, index) => {
          const role: Side | undefined =
            option.id === beforeId ? "older" : option.id === afterId ? "newer" : undefined;
          const inRange = rangeStart >= 0 && index > rangeStart && index < rangeEnd;
          const { title, meta, tooltip } = describeOption(option);
          const classes = [
            "snapshot-timeline__item",
            role === undefined ? "" : `is-${role === "older" ? "before" : "after"}`,
            inRange ? "is-in-range" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <li key={option.id} className={classes}>
              <button
                type="button"
                className="snapshot-timeline__entry"
                disabled={disabled}
                title={tooltip}
                aria-label={`${title}${role === undefined ? "" : `, selected as ${SIDE_NAME[role]}`}`}
                onClick={(event: MouseEvent) =>
                  onSelect(event.shiftKey ? "newer" : "older", option.id)
                }
                onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
                  event.preventDefault();
                  const item = event.currentTarget.parentElement?.getBoundingClientRect();
                  // Keyboard-invoked context menus report no pointer position.
                  const fromPointer =
                    item !== undefined && (event.clientX !== 0 || event.clientY !== 0);
                  setMenu({
                    id: option.id,
                    ...(fromPointer
                      ? {
                          at: {
                            // Keep the menu inside the scrolling timeline column.
                            x: Math.max(
                              0,
                              Math.min(event.clientX - item.left, item.width - MENU_WIDTH_PX),
                            ),
                            y: event.clientY - item.top,
                          },
                        }
                      : {}),
                  });
                }}
              >
                <span className="snapshot-timeline__dot" aria-hidden="true" />
                <span className="snapshot-timeline__text">
                  <span className="snapshot-timeline__title">{title}</span>
                  <span className="snapshot-timeline__meta">{meta}</span>
                </span>
                {role !== undefined && (
                  <span className="snapshot-timeline__tag" aria-hidden="true">
                    {SIDE_NAME[role]}
                  </span>
                )}
              </button>
              <SnapshotMenu
                open={menu?.id === option.id}
                {...(menu?.id === option.id && menu.at !== undefined ? { at: menu.at } : {})}
                disabled={disabled}
                label={title}
                onOpenChange={(open) => setMenu(open ? { id: option.id } : undefined)}
              >
                <button type="button" role="menuitem" onClick={() => onSelect("older", option.id)}>
                  Set as Before
                </button>
                <button type="button" role="menuitem" onClick={() => onSelect("newer", option.id)}>
                  Set as After
                </button>
                {option.commit !== undefined && (
                  <>
                    <hr />
                    <button
                      type="button"
                      role="menuitem"
                      className="danger"
                      onClick={(event) => {
                        event.currentTarget
                          .closest(".snapshot-menu")
                          ?.querySelector<HTMLButtonElement>(".snapshot-menu__trigger")
                          ?.focus({ preventScroll: true });
                        onRestore(option.commit!);
                      }}
                    >
                      Restore this version…
                    </button>
                  </>
                )}
              </SnapshotMenu>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

function describeOption(option: SnapshotOption): {
  readonly title: string;
  readonly meta: string;
  readonly tooltip: string;
} {
  const commit = option.commit;
  if (commit === undefined) {
    return {
      title: "Current version",
      meta: "Live project on this host",
      tooltip: "The project as it is right now, including changes not yet recorded",
    };
  }
  const label = snapshotLabel(commit);
  const when = label.titleIsDate
    ? formatRelativeTime(commit.timestamp)
    : formatShortDate(commit.timestamp);
  return {
    title: label.title,
    meta: `${when} · ${snapshotScope(commit)}`,
    tooltip: [
      formatTimestamp(commit.timestamp),
      commit.author,
      commit.commit.slice(0, 7),
      `${commit.changedPaths.length} changed file${commit.changedPaths.length === 1 ? "" : "s"}`,
    ].join(" · "),
  };
}

/** Small overflow menu for one timeline entry. */
function SnapshotMenu({
  open,
  at,
  disabled,
  label,
  onOpenChange,
  children,
}: {
  readonly open: boolean;
  readonly at?: { readonly x: number; readonly y: number };
  readonly disabled: boolean;
  readonly label: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [onOpenChange, open]);
  useEffect(() => {
    if (open) rootRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [open]);

  return (
    <div
      ref={rootRef}
      className="snapshot-menu"
      onKeyDown={(event) => {
        if (open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault();
          const items = [
            ...(rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
          ];
          const current = items.indexOf(document.activeElement as HTMLButtonElement);
          const step = event.key === "ArrowDown" ? 1 : -1;
          items[(current + step + items.length) % items.length]?.focus();
        }
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          onOpenChange(false);
          rootRef.current?.querySelector<HTMLButtonElement>(".snapshot-menu__trigger")?.focus();
        }
      }}
    >
      <button
        type="button"
        className="snapshot-menu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More actions for ${label}`}
        title="More actions (or right-click the entry)"
        disabled={disabled}
        onClick={() => onOpenChange(!open)}
      >
        <MoreIcon />
      </button>
      {open && (
        <div
          className="snapshot-menu__popover"
          role="menu"
          style={at === undefined ? undefined : { top: at.y, left: at.x, right: "auto" }}
          onClick={() => onOpenChange(false)}
        >
          {children}
        </div>
      )}
    </div>
  );
}

function SnapshotComparison({
  state,
  theme,
}: {
  readonly state: RepositorySynchronizationState;
  readonly theme: "light" | "dark";
}) {
  const {
    busy,
    reloadRequested,
    olderSnapshot,
    newerSnapshot,
    olderSelection,
    newerSelection,
    selectedSectionId,
    selectedPageId,
    olderPage,
    newerPage,
    previewMode,
    compareSnapshots,
    synchronizeNavigation,
    dimCommonElements,
    orderSwapFlash,
    comparisonSections,
    selectedSection,
    comparisonChanges,
    comparisonPageChanges,
    previewPage,
    previewCamerasLinked,
    comparisonContentBounds,
    dimmedPreviewElementIds,
    comparisonCamera,
    setSelectedSectionId,
    setSelectedPageId,
    setLinkedCamera,
    setPreviewMode,
    setCompareSnapshots,
    setSynchronizeNavigation,
    setDimCommonElements,
    handleOlderCameraChange,
    handleNewerCameraChange,
  } = state;
  const blocked = busy || reloadRequested;

  if (olderSnapshot === undefined || newerSnapshot === undefined) {
    return (
      <div className="snapshot-compare">
        <p className="snapshot-compare__status">Loading the selected snapshots…</p>
      </div>
    );
  }

  const viewMode: ViewMode = compareSnapshots ? "split" : previewMode;
  const bothPages = olderPage !== undefined && newerPage !== undefined;
  const setViewMode = (mode: ViewMode) => {
    if (mode === "split") {
      setCompareSnapshots(true);
      if (synchronizeNavigation) setLinkedCamera(state.olderCamera ?? state.newerCamera);
    } else {
      setCompareSnapshots(false);
      setPreviewMode(mode);
    }
  };
  const viewOptions: readonly { mode: ViewMode; label: string; disabled: boolean }[] = [
    {
      mode: "split",
      label: "Side by side",
      disabled: olderPage === undefined && newerPage === undefined,
    },
    { mode: "older", label: "Before", disabled: olderPage === undefined },
    { mode: "newer", label: "After", disabled: newerPage === undefined },
  ];

  const pane = (side: Side, page: PreviewPage | undefined, key: string, camera: boolean) => (
    <div className="repository-sync-preview-canvas snapshot-pane">
      <SnapshotPaneHeader side={side} option={side === "older" ? olderSelection : newerSelection} />
      {page === undefined ? (
        <div className="repository-sync-missing-page">
          <p>This page doesn't exist in the {SIDE_NAME[side]} snapshot.</p>
        </div>
      ) : (
        <div className="repository-sync-canvas-preview">
          <SpatialCanvas
            key={key}
            {...(camera && previewCamerasLinked && comparisonCamera !== undefined
              ? { camera: comparisonCamera }
              : {})}
            {...(camera && comparisonContentBounds !== undefined
              ? { contentBounds: comparisonContentBounds }
              : {})}
            {...(camera && dimmedPreviewElementIds !== undefined
              ? { dimmedElementIds: dimmedPreviewElementIds }
              : {})}
            elements={page.canvas}
            layers={page.layers}
            markdownSources={page.markdown}
            onCameraChange={side === "older" ? handleOlderCameraChange : handleNewerCameraChange}
            pageId={page.manifest.id}
            readOnly
            theme={theme}
          />
        </div>
      )}
    </div>
  );

  return (
    <div className="repository-sync-preview snapshot-compare">
      <div className="snapshot-compare__toolbar">
        <div className="snapshot-compare__location">
          <Dropdown
            ariaLabel="Comparison section"
            title="Section"
            value={selectedSectionId}
            disabled={blocked}
            options={comparisonSections.map((section) => ({
              value: section.id,
              label: section.title,
              ...(comparisonPageChanges === undefined
                ? {}
                : {
                    detail: (
                      <LineCountBadge
                        changes={sumChanges(
                          section.pages.map(
                            (page) => comparisonPageChanges[`${section.id}/${page.id}`],
                          ),
                        )}
                      />
                    ),
                  }),
            }))}
            onChange={(id) => {
              const section = comparisonSections.find((candidate) => candidate.id === id);
              setSelectedSectionId(section?.id);
              setSelectedPageId(section?.pages[0]?.id);
            }}
          />
          <span className="snapshot-compare__separator" aria-hidden="true">
            /
          </span>
          <Dropdown
            ariaLabel="Comparison page"
            title="Page"
            value={selectedPageId}
            disabled={blocked}
            options={(selectedSection?.pages ?? []).map((page) => ({
              value: page.id,
              label: page.title,
              ...(comparisonPageChanges === undefined
                ? {}
                : {
                    detail: (
                      <LineCountBadge
                        changes={comparisonPageChanges[`${selectedSection?.id}/${page.id}`]}
                      />
                    ),
                  }),
            }))}
            onChange={setSelectedPageId}
          />
        </div>
        {comparisonChanges !== undefined ? (
          <RepositoryChangeChips changes={comparisonChanges} context="from Before to After" />
        ) : (
          <span className="snapshot-compare__hint">Same snapshot on both sides</span>
        )}
        <div className="snapshot-compare__view">
          <div className="segmented-control" role="radiogroup" aria-label="View">
            {viewOptions.map((option) => (
              <button
                key={option.mode}
                type="button"
                role="radio"
                aria-checked={viewMode === option.mode}
                className={viewMode === option.mode ? "is-active" : ""}
                disabled={blocked || option.disabled}
                onClick={() => setViewMode(option.mode)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="snapshot-compare__toggles" role="group" aria-label="Side-by-side options">
            <IconToggle
              pressed={synchronizeNavigation}
              disabled={blocked || viewMode !== "split" || !bothPages}
              label="Link pan and zoom"
              onChange={(pressed) => {
                setSynchronizeNavigation(pressed);
                if (pressed) setLinkedCamera(state.olderCamera ?? state.newerCamera);
              }}
            >
              <LinkIcon />
            </IconToggle>
            <IconToggle
              pressed={dimCommonElements}
              disabled={blocked || viewMode !== "split" || !bothPages}
              label="Dim unchanged elements"
              onChange={setDimCommonElements}
            >
              <DimIcon />
            </IconToggle>
          </div>
        </div>
      </div>

      {viewMode === "split" ? (
        olderPage === undefined && newerPage === undefined ? (
          <p className="snapshot-compare__status">Loading page previews…</p>
        ) : (
          <div
            className={`repository-sync-preview-canvases${orderSwapFlash ? " repository-sync-preview-canvases--swap" : ""}`}
            role="group"
            aria-label="Before and after canvases"
          >
            {pane("older", olderPage, `${olderSnapshot.option.id}:${selectedPageId}:older`, true)}
            {pane("newer", newerPage, `${newerSnapshot.option.id}:${selectedPageId}:newer`, true)}
          </div>
        )
      ) : previewPage === undefined ? (
        <p className="snapshot-compare__status">Loading page preview…</p>
      ) : (
        <div className="repository-sync-preview-canvases is-single" role="group">
          {pane(
            previewMode,
            previewPage,
            `${olderSnapshot.option.id}:${newerSnapshot.option.id}:${selectedPageId}:${previewMode}`,
            false,
          )}
        </div>
      )}
    </div>
  );
}

function SnapshotPaneHeader({
  side,
  option,
}: {
  readonly side: Side;
  readonly option: SnapshotOption | undefined;
}) {
  const commit = option?.commit;
  const label = commit === undefined ? undefined : snapshotLabel(commit);
  const meta =
    commit === undefined
      ? "Live"
      : [
          label?.titleIsDate === true ? undefined : formatShortDate(commit.timestamp),
          commit.author,
          commit.commit.slice(0, 7),
        ]
          .filter((part) => part !== undefined)
          .join(" · ");
  return (
    <header className="snapshot-pane__header">
      <span className={`snapshot-pane__role is-${side === "older" ? "before" : "after"}`}>
        {SIDE_NAME[side]}
      </span>
      <span className="snapshot-pane__title">{label?.title ?? "Current version"}</span>
      <span className="snapshot-pane__meta">{meta}</span>
    </header>
  );
}

export function IconToggle({
  pressed,
  disabled,
  label,
  onChange,
  children,
}: {
  readonly pressed: boolean;
  readonly disabled: boolean;
  readonly label: string;
  readonly onChange: (pressed: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`repository-sync-icon-toggle${pressed ? " is-active" : ""}`}
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!pressed)}
    >
      {children}
    </button>
  );
}

function SvgIcon({ children }: { readonly children: ReactNode }) {
  return (
    <svg
      className="repository-sync-glyph"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
    >
      {children}
    </svg>
  );
}

export function LinkIcon() {
  return (
    <SvgIcon>
      <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
    </SvgIcon>
  );
}

export function DimIcon() {
  return (
    <SvgIcon>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor" stroke="none" />
    </SvgIcon>
  );
}

function MoreIcon() {
  return (
    <SvgIcon>
      <path d="M12 6h.01M12 12h.01M12 18h.01" strokeWidth="2.6" />
    </SvgIcon>
  );
}

/** "+12 −3" for a page or section, or a quiet "No changes". */
function LineCountBadge({ changes }: { readonly changes: RepositoryLineChanges | undefined }) {
  if (changes === undefined || changes.insertions + changes.deletions === 0) {
    return <span className="line-count-badge is-empty">No changes</span>;
  }
  return (
    <span
      className="line-count-badge"
      title={`${changes.insertions} line${changes.insertions === 1 ? "" : "s"} added, ${changes.deletions} removed`}
    >
      <span className="repository-change-bar__insertions">+{changes.insertions}</span>
      <span className="repository-change-bar__deletions">−{changes.deletions}</span>
    </span>
  );
}

function sumChanges(
  changes: readonly (RepositoryLineChanges | undefined)[],
): RepositoryLineChanges | undefined {
  const present = changes.filter((change) => change !== undefined);
  if (present.length === 0) return undefined;
  return present.reduce((total, change) => ({
    insertions: total.insertions + change.insertions,
    deletions: total.deletions + change.deletions,
  }));
}
