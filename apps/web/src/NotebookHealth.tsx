import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import {
  NOTEBOOK_HEALTH_ELEMENT_KINDS,
  type NotebookHealthCleanupResult,
  type NotebookHealthElementKind,
  type NotebookHealthIssue,
  type NotebookHealthPage,
  type NotebookHealthReport,
  type NotebookHealthSummary,
} from "@squillpad/core-model";
import {
  closeAnimatedMenu,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
} from "@squillpad/ui";

import { ConfirmationDialog } from "./ConfirmationDialog";
import { errorMessage, requestJson } from "./host-api";

/** Coalesces bursts of host health events, such as several saves, into one request. */
const EVENT_REFRESH_DELAY_MS = 250;

/** A page and, optionally, the element on it to center. */
export interface HealthRevealTarget {
  readonly sectionId: string;
  readonly pageId: string;
  readonly elementId?: string;
  readonly cardId?: string;
}

export interface NotebookHealthProps {
  readonly detailsRef: RefObject<HTMLDetailsElement | null>;
  /** Repairs run only on the host; other profiles see the report alone. */
  readonly hostSession: boolean;
  readonly clientReadOnly: boolean;
  /** Changes when the host reports that health may have changed; the chip then refreshes. */
  readonly revision?: number | undefined;
  readonly onReveal: (target: HealthRevealTarget) => void;
}

type HealthTab = "overview" | "pages" | "issues";
type PageSortKey = "title" | "section" | "elements" | "bytes";
type Fix =
  | { readonly kind: "orphan-images" }
  | { readonly kind: "runtime-cache" }
  | { readonly kind: "retry-save"; readonly pageId: string; readonly pageTitle: string };

const TABS: readonly { readonly id: HealthTab; readonly label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "pages", label: "Pages" },
  { id: "issues", label: "Issues" },
];

const ELEMENT_LABELS: Readonly<Record<NotebookHealthElementKind, string>> = {
  strokes: "Strokes",
  shapes: "Shapes and tables",
  markdown: "Markdown",
  boards: "Kanban boards and card notes",
  images: "Images",
  tags: "Source and reference tags",
};

/** Top-bar Health chip with an issue count, opening a tabbed report of notebook storage. */
export function NotebookHealth({
  detailsRef,
  hostSession,
  clientReadOnly,
  revision,
  onReveal,
}: NotebookHealthProps) {
  const idPrefix = useId();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<HealthTab>("overview");
  const [report, setReport] = useState<NotebookHealthReport>();
  const [issueCount, setIssueCount] = useState(0);
  const openRef = useRef(open);
  const [loadError, setLoadError] = useState<string>();
  const [fix, setFix] = useState<Fix>();
  const [fixing, setFixing] = useState(false);
  const [fixMessage, setFixMessage] = useState<string>();
  const tabRefs = useRef(new Map<HealthTab, HTMLButtonElement>());
  const canRepair = hostSession && !clientReadOnly;

  const refresh = useCallback(async () => {
    try {
      const next = await requestJson<NotebookHealthReport>("/api/notebook-health", {
        method: "GET",
      });
      setReport(next);
      setIssueCount(next.issues.length);
      setLoadError(undefined);
    } catch (reason) {
      setLoadError(errorMessage(reason));
    }
  }, []);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  // A closed chip needs only the cached issue count; the detailed report is measured when shown.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (openRef.current) {
        void refresh();
        return;
      }
      requestJson<NotebookHealthSummary>("/api/notebook-health/summary", { method: "GET" })
        .then((summary) => setIssueCount(summary.issueCount))
        .catch(() => undefined);
    }, EVENT_REFRESH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [refresh, revision]);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  const runFix = async () => {
    if (fix === undefined || !canRepair) return;
    setFixing(true);
    try {
      if (fix.kind === "orphan-images") {
        const result = await requestJson<NotebookHealthCleanupResult>(
          "/api/notebook-health/orphan-images/cleanup",
          { method: "POST" },
        );
        setFixMessage(
          `Removed ${countLabel(result.removedFileCount, "unused image")} (${formatByteCount(result.removedBytes)}).`,
        );
      } else if (fix.kind === "runtime-cache") {
        const result = await requestJson<NotebookHealthCleanupResult>(
          "/api/storage/runtime-cache/cleanup",
          { method: "POST" },
        );
        setFixMessage(`Cleared ${formatByteCount(result.removedBytes)} of sync history.`);
      } else {
        await requestJson<{ readonly saved: boolean }>("/api/notebook-health/retry-save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pageId: fix.pageId }),
        });
        setFixMessage(`Saved “${fix.pageTitle}”.`);
      }
    } catch (reason) {
      setFixMessage(`The fix did not finish: ${errorMessage(reason)}`);
    } finally {
      setFixing(false);
      setFix(undefined);
      void refresh();
    }
  };

  const reveal = (target: HealthRevealTarget) => {
    const details = detailsRef.current;
    if (details !== null) closeAnimatedMenu(details);
    onReveal(target);
  };

  const selectTab = (next: HealthTab) => {
    setTab(next);
    tabRefs.current.get(next)?.focus();
  };
  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const index = TABS.findIndex((candidate) => candidate.id === tab);
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : undefined;
    if (event.key === "Home") selectTab(TABS[0]!.id);
    else if (event.key === "End") selectTab(TABS[TABS.length - 1]!.id);
    else if (step !== undefined) selectTab(TABS[(index + step + TABS.length) % TABS.length]!.id);
    else return;
    event.preventDefault();
  };

  return (
    <details
      ref={detailsRef}
      className="notebook-health"
      onToggle={(event) => {
        prepareAnimatedMenu(event.currentTarget);
        const nowOpen = event.currentTarget.open;
        setOpen(nowOpen);
        // A confirmation inside a closed panel would be hidden, so closing cancels it.
        if (!nowOpen) {
          setFix(undefined);
          setFixMessage(undefined);
        }
      }}
      onAnimationEnd={(event) =>
        finishAnimatedMenu(event.currentTarget, event.animationName, event.target)
      }
    >
      <summary
        className={`topbar-status-control notebook-health__summary${issueCount > 0 ? " has-issues" : ""}`}
        aria-label={
          issueCount > 0 ? `Notebook health: ${countLabel(issueCount, "issue")}` : "Notebook health"
        }
        title="Show notebook storage and problems"
        onClick={(event) => prepareAnimatedMenuFromSummary(event.currentTarget, event)}
      >
        Health
        {issueCount > 0 && (
          <span className="notebook-health__count" aria-hidden="true">
            {issueCount}
          </span>
        )}
      </summary>
      <div data-animated-menu className="notebook-health__panel" aria-label="Notebook health">
        <div className="notebook-health__tabs" role="tablist" aria-label="Notebook health views">
          {TABS.map((candidate) => (
            <button
              key={candidate.id}
              ref={(element) => {
                if (element === null) tabRefs.current.delete(candidate.id);
                else tabRefs.current.set(candidate.id, element);
              }}
              type="button"
              role="tab"
              id={`${idPrefix}-tab-${candidate.id}`}
              aria-controls={`${idPrefix}-panel-${candidate.id}`}
              aria-selected={tab === candidate.id}
              tabIndex={tab === candidate.id ? 0 : -1}
              onClick={() => setTab(candidate.id)}
              onKeyDown={handleTabKeyDown}
            >
              {candidate.label}
              {candidate.id === "issues" && issueCount > 0 && (
                <span className="notebook-health__tab-count">{issueCount}</span>
              )}
            </button>
          ))}
        </div>
        <div
          className="notebook-health__body"
          role="tabpanel"
          id={`${idPrefix}-panel-${tab}`}
          aria-labelledby={`${idPrefix}-tab-${tab}`}
        >
          {report === undefined ? (
            <p className="notebook-health__note">
              {loadError === undefined
                ? "Measuring the notebook…"
                : `The report is unavailable: ${loadError}`}
            </p>
          ) : tab === "overview" ? (
            <HealthOverview
              report={report}
              canRepair={canRepair}
              onClearRuntimeCache={() => setFix({ kind: "runtime-cache" })}
            />
          ) : tab === "pages" ? (
            <HealthPages report={report} onOpenPage={reveal} />
          ) : (
            <HealthIssues
              issues={report.issues}
              canRepair={canRepair}
              onReveal={reveal}
              onFix={setFix}
            />
          )}
        </div>
        <footer className="notebook-health__footer">
          {fixMessage !== undefined ? (
            <span role="status">{fixMessage}</span>
          ) : (
            <span>
              {report === undefined ? "" : `Measured ${formatMeasuredAt(report.measuredAt)}`}
              {!canRepair && " · Repairs are available on the host"}
            </span>
          )}
          <button type="button" onClick={() => void refresh()}>
            Refresh
          </button>
        </footer>
        <ConfirmationDialog
          open={fix !== undefined}
          title={fixTitle(fix)}
          description={fixDescription(fix)}
          confirmLabel={fixConfirmLabel(fix)}
          busyLabel="Working…"
          busy={fixing}
          onConfirm={() => void runFix()}
          onCancel={() => setFix(undefined)}
          fallbackFocus={() => detailsRef.current?.querySelector("summary")}
        />
      </div>
    </details>
  );
}

function HealthOverview({
  report,
  canRepair,
  onClearRuntimeCache,
}: {
  readonly report: NotebookHealthReport;
  readonly canRepair: boolean;
  readonly onClearRuntimeCache: () => void;
}) {
  const { totals, storage } = report;
  const trashPages = report.pages.filter((page) => page.location === "trash").length;
  return (
    <div className="notebook-health__overview">
      <dl className="notebook-health__stats">
        <div>
          <dt>Pages</dt>
          <dd>
            {totals.pages}
            {totals.archivedPages > 0 && <small> ({totals.archivedPages} archived)</small>}
          </dd>
        </div>
        <div>
          <dt>Sections</dt>
          <dd>{totals.sections}</dd>
        </div>
        <div>
          <dt>Page content</dt>
          <dd>{formatByteCount(totals.bytes)}</dd>
        </div>
        <div>
          <dt>Issues</dt>
          <dd>{report.issues.length}</dd>
        </div>
      </dl>
      <table className="notebook-health__table">
        <caption>Content by element</caption>
        <thead>
          <tr>
            <th scope="col">Element</th>
            <th scope="col" className="is-numeric">
              Count
            </th>
            <th scope="col" className="is-numeric">
              Estimated size
            </th>
          </tr>
        </thead>
        <tbody>
          {NOTEBOOK_HEALTH_ELEMENT_KINDS.map((kind) => (
            <tr key={kind}>
              <th scope="row">{ELEMENT_LABELS[kind]}</th>
              <td className="is-numeric">{totals.elements[kind].count}</td>
              <td className="is-numeric">{formatByteCount(totals.elements[kind].bytes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {totals.sharedImages > 0 && (
        <p className="notebook-health__note">
          {countLabel(totals.sharedImages, "image")} appear on more than one page and are counted
          once; the extra copies take {formatByteCount(totals.sharedImageDuplicateBytes)}.
        </p>
      )}
      <dl className="notebook-health__storage">
        <div>
          <dt>Project files</dt>
          <dd>{formatByteCount(storage.canonicalBytes)}</dd>
        </div>
        <div>
          <dt>Recycle bin</dt>
          <dd>
            {formatByteCount(storage.trashBytes)}
            {trashPages > 0 && <small> ({countLabel(trashPages, "page")})</small>}
          </dd>
        </div>
        <div>
          <dt>Runtime cache</dt>
          <dd>{formatByteCount(storage.runtimeCacheBytes)}</dd>
        </div>
      </dl>
      {canRepair && (
        <div className="notebook-health__actions">
          <button type="button" onClick={onClearRuntimeCache}>
            Clear runtime cache
          </button>
          <small>
            Removes stored sync history only. Project files and the recycle bin are kept.
          </small>
        </div>
      )}
    </div>
  );
}

function HealthPages({
  report,
  onOpenPage,
}: {
  readonly report: NotebookHealthReport;
  readonly onOpenPage: (target: HealthRevealTarget) => void;
}) {
  const [sort, setSort] = useState<{ key: PageSortKey; descending: boolean }>({
    key: "bytes",
    descending: true,
  });
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (pageId: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(pageId)) next.add(pageId);
      return next;
    });
  const sorted = (pages: readonly NotebookHealthPage[]) =>
    [...pages].sort((left, right) => {
      const order = comparePages(left, right, sort.key);
      return sort.descending ? -order : order;
    });
  const groups = [
    {
      key: "notebook",
      label: "Notebook pages",
      pages: sorted(report.pages.filter((page) => page.location !== "trash")),
    },
    {
      key: "trash",
      label: "Recycle bin",
      pages: sorted(report.pages.filter((page) => page.location === "trash")),
    },
  ].filter((group) => group.pages.length > 0);
  const header = (key: PageSortKey, label: string, numeric = false) => (
    <th
      scope="col"
      className={numeric ? "is-numeric" : undefined}
      aria-sort={sort.key === key ? (sort.descending ? "descending" : "ascending") : "none"}
    >
      <button
        type="button"
        className="notebook-health__sort"
        onClick={() =>
          setSort((current) =>
            current.key === key
              ? { key, descending: !current.descending }
              : { key, descending: numeric },
          )
        }
      >
        {label}
        <span aria-hidden="true">{sort.key === key ? (sort.descending ? " ↓" : " ↑") : ""}</span>
      </button>
    </th>
  );

  return (
    <div className="notebook-health__scroll">
      <table className="notebook-health__table notebook-health__pages">
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Details</span>
            </th>
            {header("title", "Page")}
            {header("section", "Section")}
            {header("elements", "Elements", true)}
            {header("bytes", "Size", true)}
          </tr>
        </thead>
        {groups.map((group) => (
          <tbody key={group.key}>
            <tr className="notebook-health__group">
              <th scope="rowgroup" colSpan={5}>
                {group.label}
              </th>
            </tr>
            {group.pages.map((page) => {
              const isExpanded = expanded.has(page.pageId);
              const breakdownId = `health-breakdown-${page.pageId}`;
              return (
                <Fragment key={page.pageId}>
                  <tr>
                    <td>
                      <button
                        type="button"
                        className="notebook-health__expand"
                        aria-expanded={isExpanded}
                        aria-controls={breakdownId}
                        aria-label={`Show elements on ${page.title}`}
                        onClick={() => toggle(page.pageId)}
                      >
                        <span aria-hidden="true">{isExpanded ? "▾" : "▸"}</span>
                      </button>
                    </td>
                    <th scope="row">
                      {page.location === "trash" ? (
                        <span>{page.title}</span>
                      ) : (
                        <button
                          type="button"
                          className="notebook-health__link"
                          onClick={() =>
                            onOpenPage({ sectionId: page.sectionId, pageId: page.pageId })
                          }
                        >
                          {page.title}
                        </button>
                      )}
                      {page.location === "archived" && (
                        <span className="notebook-health__tag">Archived</span>
                      )}
                      {page.sharedImageCount > 0 && (
                        <span className="notebook-health__tag">
                          {countLabel(page.sharedImageCount, "shared image")}
                        </span>
                      )}
                      {page.unreadable === true && (
                        <span className="notebook-health__tag is-error">Unreadable</span>
                      )}
                    </th>
                    <td>{page.sectionTitle}</td>
                    <td className="is-numeric">{elementCount(page)}</td>
                    <td className="is-numeric">{formatByteCount(page.bytes)}</td>
                  </tr>
                  {isExpanded &&
                    NOTEBOOK_HEALTH_ELEMENT_KINDS.map((kind, index) => (
                      <tr
                        key={kind}
                        id={index === 0 ? breakdownId : undefined}
                        className="notebook-health__breakdown"
                      >
                        <td />
                        <td colSpan={2}>{ELEMENT_LABELS[kind]}</td>
                        <td className="is-numeric">{page.elements[kind].count}</td>
                        <td className="is-numeric">{formatByteCount(page.elements[kind].bytes)}</td>
                      </tr>
                    ))}
                </Fragment>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function HealthIssues({
  issues,
  canRepair,
  onReveal,
  onFix,
}: {
  readonly issues: readonly NotebookHealthIssue[];
  readonly canRepair: boolean;
  readonly onReveal: (target: HealthRevealTarget) => void;
  readonly onFix: (fix: Fix) => void;
}) {
  if (issues.length === 0) {
    return <p className="notebook-health__note">No problems found.</p>;
  }
  const hasOrphans = issues.some((issue) => issue.kind === "orphan-images");
  return (
    <div className="notebook-health__scroll">
      {hasOrphans && canRepair && (
        <div className="notebook-health__actions">
          <button type="button" onClick={() => onFix({ kind: "orphan-images" })}>
            Remove unused images
          </button>
          <small>Removes image files that no page uses, on every page.</small>
        </div>
      )}
      <ul className="notebook-health__issues">
        {issues.map((issue, index) => (
          <li key={index} className="notebook-health__issue" data-kind={issue.kind}>
            <span className="notebook-health__issue-text">
              <strong>{issueTitle(issue)}</strong>
              <small>{issueDetail(issue)}</small>
            </span>
            <span className="notebook-health__issue-actions">
              {(issue.kind === "missing-image" || issue.kind === "broken-link") && (
                <button
                  type="button"
                  onClick={() =>
                    onReveal({
                      sectionId: issue.sectionId,
                      pageId: issue.pageId,
                      elementId: issue.elementId,
                      ...(issue.kind === "broken-link" && issue.cardId !== undefined
                        ? { cardId: issue.cardId }
                        : {}),
                    })
                  }
                >
                  Show
                </button>
              )}
              {(issue.kind === "failed-save" ||
                issue.kind === "orphan-images" ||
                issue.kind === "unreadable-page") && (
                <button
                  type="button"
                  onClick={() => onReveal({ sectionId: issue.sectionId, pageId: issue.pageId })}
                >
                  Open page
                </button>
              )}
              {issue.kind === "failed-save" && canRepair && (
                <button
                  type="button"
                  onClick={() =>
                    onFix({ kind: "retry-save", pageId: issue.pageId, pageTitle: issue.pageTitle })
                  }
                >
                  Retry save
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function issueTitle(issue: NotebookHealthIssue): string {
  switch (issue.kind) {
    case "missing-image":
      return "Missing image";
    case "orphan-images":
      return countLabel(issue.count, "unused image");
    case "broken-link":
      return issue.reason === "ambiguous"
        ? "Ambiguous page link"
        : issue.reason === "trashed"
          ? "Link to a deleted page"
          : "Broken page link";
    case "failed-save":
      return "Last save failed";
    case "unreadable-page":
      return "Unreadable page";
    case "recovery-journal":
      return "Unfinished page operation";
  }
}

function issueDetail(issue: NotebookHealthIssue): string {
  switch (issue.kind) {
    case "missing-image":
      return `On “${issue.pageTitle}”: the image file is missing.`;
    case "orphan-images":
      return `On “${issue.pageTitle}”: ${formatByteCount(issue.bytes)} of image files no element uses.`;
    case "broken-link": {
      const what = issue.target === undefined ? "A card's page link" : `[[${issue.target}]]`;
      const why =
        issue.reason === "ambiguous"
          ? "matches more than one page"
          : issue.reason === "trashed"
            ? "points to a page in the recycle bin"
            : "matches no page";
      return `On “${issue.pageTitle}”: ${what} ${why}.`;
    }
    case "failed-save":
      return `“${issue.pageTitle}” has changes the host could not write to disk.`;
    case "unreadable-page":
      return `The files of “${issue.pageTitle}” could not be read.`;
    case "recovery-journal":
      return `An interrupted ${issue.operation}${issue.createdAt === undefined ? "" : ` from ${formatMeasuredAt(issue.createdAt)}`} finishes when the host next opens the project.`;
  }
}

function fixTitle(fix: Fix | undefined): string {
  switch (fix?.kind) {
    case "orphan-images":
      return "Remove unused images?";
    case "runtime-cache":
      return "Clear the runtime cache?";
    case "retry-save":
      return "Retry saving this page?";
    default:
      return "";
  }
}

function fixDescription(fix: Fix | undefined): string {
  switch (fix?.kind) {
    case "orphan-images":
      return "Image files that no page uses are deleted. Undo can no longer bring back an image deleted earlier, and snapshots keep any copies they already hold.";
    case "runtime-cache":
      return "Stored sync history is removed. Open pages, project files and the recycle bin are kept.";
    case "retry-save":
      return `The host writes “${fix.pageTitle}” to disk again.`;
    default:
      return "";
  }
}

function fixConfirmLabel(fix: Fix | undefined): string {
  switch (fix?.kind) {
    case "orphan-images":
      return "Remove images";
    case "runtime-cache":
      return "Clear cache";
    default:
      return "Retry save";
  }
}

function comparePages(left: NotebookHealthPage, right: NotebookHealthPage, key: PageSortKey) {
  switch (key) {
    case "title":
      return left.title.localeCompare(right.title);
    case "section":
      return left.sectionTitle.localeCompare(right.sectionTitle);
    case "elements":
      return elementCount(left) - elementCount(right);
    case "bytes":
      return left.bytes - right.bytes;
  }
}

function elementCount(page: NotebookHealthPage): number {
  return NOTEBOOK_HEALTH_ELEMENT_KINDS.reduce(
    (total, kind) => total + page.elements[kind].count,
    0,
  );
}

function countLabel(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function formatMeasuredAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : `at ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

export function formatByteCount(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
