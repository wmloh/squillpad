import type { ReactNode } from "react";
import {
  formatBoardDate,
  readNotebookIcon,
  type NotebookHierarchy,
  type NotebookIcon,
  type NotebookSection,
  type PageManifest,
} from "@squillpad/core-model";

import type { NotebookDueCard, NotebookTask, PageActivityEntry } from "./app-types";
import { BoundedPageGlyph } from "./BoundedPageDialog";
import { isPageHidden } from "./hierarchy-visibility";
import { NotebookIconGlyph } from "./notebook-icons";
import type { PageShortcut } from "./page-shortcuts";
import { taskKey, type NotebookDashboardData } from "./useNotebookDashboard";

const DEFAULT_PAGE_ICON: NotebookIcon = { kind: "built-in", name: "file" };
const RECENTLY_CHANGED_MAX = 8;

export interface NotebookHomeProps {
  readonly hierarchy: NotebookHierarchy;
  /** The section new pages go to; Home keeps the sidebar's section selected. */
  readonly selectedSection: NotebookSection | undefined;
  readonly favorites: readonly PageShortcut[];
  readonly recent: readonly PageShortcut[];
  readonly dashboard: NotebookDashboardData;
  readonly creationDisabled: boolean;
  readonly navigationDisabled: boolean;
  readonly clientReadOnly: boolean;
  readonly onCreatePage: () => void;
  readonly onCreateBoundedPage: () => void;
  /** Opens the template picker to create a page in the selected section. */
  readonly onCreatePageFromTemplate: () => void;
  readonly onCreateSection: () => void;
  readonly onOpenPage: (sectionId: string, pageId: string) => void;
  readonly onOpenTask: (task: NotebookTask) => void;
  /** Opens a card's page and centers the card on its board. */
  readonly onOpenCard: (card: NotebookDueCard) => void;
}

/** The notebook dashboard shown in place of a page canvas. */
export function NotebookHome({
  hierarchy,
  selectedSection,
  favorites,
  recent,
  dashboard,
  creationDisabled,
  navigationDisabled,
  clientReadOnly,
  onCreatePage,
  onCreateBoundedPage,
  onCreatePageFromTemplate,
  onCreateSection,
  onOpenPage,
  onOpenTask,
  onOpenCard,
}: NotebookHomeProps) {
  const pages = pageLookup(hierarchy);
  const dueCards = (dashboard.dueCards ?? []).filter((card) => {
    // Archive state can change between refreshes; the sidebar's hierarchy is the newest.
    const location = pages.get(card.pageId);
    return location !== undefined && !isPageHidden(location.section, location.page);
  });
  const changed = recentlyChanged(dashboard.activity, pages);
  const taskGroups = groupTasks(dashboard.tasks ?? [], pages);
  const now = Date.now();
  return (
    <section className="page-workspace notebook-home" aria-label="Notebook home">
      <header className="notebook-home__header">
        <div className="notebook-home__heading">
          <NotebookIconGlyph
            icon={{ kind: "built-in", name: "home" }}
            className="notebook-home__heading-icon"
          />
          <h1>Home</h1>
        </div>
        <div className="notebook-home__actions" role="group" aria-label="Create">
          <button
            className="notebook-home__action"
            type="button"
            disabled={creationDisabled || selectedSection === undefined}
            title={
              selectedSection === undefined
                ? "Create a section first"
                : `Add a page to ${selectedSection.manifest.title}`
            }
            onClick={onCreatePage}
          >
            <PlusGlyph />
            New page
            {selectedSection !== undefined && (
              <span className="notebook-home__action-detail">
                in {selectedSection.manifest.title}
              </span>
            )}
          </button>
          <button
            className="notebook-home__action"
            type="button"
            aria-haspopup="dialog"
            disabled={creationDisabled || selectedSection === undefined}
            onClick={onCreateBoundedPage}
          >
            <BoundedPageGlyph />
            New bounded page
          </button>
          <button
            className="notebook-home__action"
            type="button"
            disabled={creationDisabled || selectedSection === undefined}
            title={
              selectedSection === undefined
                ? "Create a section first"
                : `Add a page from a shared template to ${selectedSection.manifest.title}`
            }
            onClick={onCreatePageFromTemplate}
          >
            <PlusGlyph />
            From template
          </button>
          <button
            className="notebook-home__action"
            type="button"
            disabled={creationDisabled}
            onClick={onCreateSection}
          >
            <PlusGlyph />
            New section
          </button>
        </div>
      </header>
      {dashboard.error !== undefined && (
        <p className="notebook-home__notice" role="status">
          {dashboard.error}
        </p>
      )}
      <div className="notebook-home__grid">
        <div className="notebook-home__work">
          {dueCards.length > 0 && (
            <HomePanel className="notebook-home__due" heading="Due cards" count={dueCards.length}>
              <ul className="notebook-home__list">
                {dueCards.map((card) => {
                  const location = pages.get(card.pageId)!;
                  const title = card.title.replace(/\s+/gu, " ").trim() || "Untitled";
                  const due = formatBoardDate(card.due, true);
                  return (
                    <li key={`${card.pageId}:${card.boardId}:${card.cardId}`}>
                      <button
                        type="button"
                        className="notebook-home__card"
                        disabled={navigationDisabled}
                        title={`Show on ${location.page.title || "Untitled"}`}
                        onClick={() => onOpenCard(card)}
                      >
                        <span className={`notebook-home__due-state is-${card.state}`}>
                          {card.state === "overdue" ? "Overdue" : "Due"} {formatBoardDate(card.due)}
                          <span className="visually-hidden">, {due}</span>
                        </span>
                        <span className="notebook-home__card-title">{title}</span>
                        <span className="notebook-home__page-detail">
                          {location.page.title || "Untitled"} · {card.boardTitle || "Board"} ·{" "}
                          {card.columnName || "Untitled"}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {dashboard.dueCardsTruncated && (
                <p className="notebook-home__empty">Showing the first {dueCards.length} cards.</p>
              )}
            </HomePanel>
          )}
          <HomePanel
            className="notebook-home__tasks"
            heading="Open tasks"
            count={dashboard.tasks?.length}
          >
            {dashboard.tasks === undefined ? (
              <p className="notebook-home__empty">Loading tasks…</p>
            ) : taskGroups.length === 0 ? (
              <p className="notebook-home__empty">
                Unchecked <code>- [ ]</code> items in Markdown blocks appear here.
              </p>
            ) : (
              <ul className="notebook-home__task-groups">
                {taskGroups.map(({ section, page, tasks }) => (
                  <li key={page.id} className="notebook-home__task-group">
                    <PageEntry
                      section={section}
                      page={page}
                      disabled={navigationDisabled}
                      onOpen={() => onOpenPage(section.manifest.id, page.id)}
                    />
                    <ul className="notebook-home__task-list">
                      {tasks.map((task) => {
                        const key = taskKey(task);
                        const text = plainTaskText(task.text);
                        return (
                          <li key={key} className="notebook-home__task">
                            <input
                              type="checkbox"
                              checked={false}
                              disabled={clientReadOnly || dashboard.checking.has(key)}
                              aria-label={`Mark done: ${text}`}
                              title="Mark done"
                              onChange={() => void dashboard.checkTask(task)}
                            />
                            <button
                              type="button"
                              className="notebook-home__task-text"
                              disabled={navigationDisabled}
                              title="Show on page"
                              onClick={() => onOpenTask(task)}
                            >
                              {text}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
            {dashboard.tasksTruncated && (
              <p className="notebook-home__empty">
                Showing the first {dashboard.tasks?.length} tasks.
              </p>
            )}
          </HomePanel>
        </div>
        <HomePanel className="notebook-home__changed" heading="Recently changed">
          {dashboard.activity === undefined ? (
            <p className="notebook-home__empty">Loading changes…</p>
          ) : changed.length === 0 ? (
            <p className="notebook-home__empty">Edited pages appear here.</p>
          ) : (
            <ul className="notebook-home__list">
              {changed.map(({ entry, section, page }) => (
                <li key={page.id}>
                  <PageEntry
                    section={section}
                    page={page}
                    disabled={navigationDisabled}
                    detail={
                      <>
                        <time dateTime={entry.modifiedAt} title={formatTime(entry.modifiedAt)}>
                          {formatRelativeTime(entry.modifiedAt, now)}
                        </time>
                        {entry.editor !== null && ` · ${entry.editor}`}
                      </>
                    }
                    onOpen={() => onOpenPage(section.manifest.id, page.id)}
                  />
                </li>
              ))}
            </ul>
          )}
        </HomePanel>
        <ShortcutPanel
          className="notebook-home__favorites"
          heading="Favorite pages"
          empty="Star a page from its title to pin it here."
          shortcuts={favorites}
          disabled={navigationDisabled}
          onOpenPage={onOpenPage}
        />
        <ShortcutPanel
          className="notebook-home__recent"
          heading="Recently opened"
          empty="Pages you open in this browser are listed here."
          shortcuts={recent}
          disabled={navigationDisabled}
          onOpenPage={onOpenPage}
        />
      </div>
    </section>
  );
}

function HomePanel({
  className,
  heading,
  count,
  children,
}: {
  readonly className: string;
  readonly heading: string;
  readonly count?: number | undefined;
  readonly children: ReactNode;
}) {
  return (
    <section className={`notebook-home__panel ${className}`} aria-label={heading}>
      <h2 className="notebook-home__panel-heading">
        {heading}
        {count !== undefined && count > 0 && <span className="notebook-home__count">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

function ShortcutPanel({
  className,
  heading,
  empty,
  shortcuts,
  disabled,
  onOpenPage,
}: {
  readonly className: string;
  readonly heading: string;
  readonly empty: string;
  readonly shortcuts: readonly PageShortcut[];
  readonly disabled: boolean;
  readonly onOpenPage: (sectionId: string, pageId: string) => void;
}) {
  return (
    <HomePanel className={className} heading={heading}>
      {shortcuts.length === 0 ? (
        <p className="notebook-home__empty">{empty}</p>
      ) : (
        <ul className="notebook-home__list">
          {shortcuts.map(({ section, page }) => (
            <li key={page.id}>
              <PageEntry
                section={section}
                page={page}
                disabled={disabled}
                onOpen={() => onOpenPage(section.manifest.id, page.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </HomePanel>
  );
}

function PageEntry({
  section,
  page,
  detail,
  disabled,
  onOpen,
}: {
  readonly section: NotebookSection;
  readonly page: PageManifest;
  readonly detail?: ReactNode;
  readonly disabled: boolean;
  readonly onOpen: () => void;
}) {
  const title = page.title.length > 0 ? page.title : "Untitled";
  const archived = isPageHidden(section, page);
  const sectionLabel = archived ? `${section.manifest.title} · Archived` : section.manifest.title;
  return (
    <button
      type="button"
      className="notebook-home__page"
      disabled={disabled}
      title={`${title} in ${sectionLabel}`}
      onClick={onOpen}
    >
      <NotebookIconGlyph
        icon={readNotebookIcon(page.metadata) ?? DEFAULT_PAGE_ICON}
        className="notebook-home__page-icon"
      />
      <span className="notebook-home__page-title">{title}</span>
      <span className="notebook-home__page-detail">
        {detail === undefined ? (
          sectionLabel
        ) : (
          <>
            {sectionLabel} · {detail}
          </>
        )}
      </span>
    </button>
  );
}

function PlusGlyph() {
  return (
    <svg className="notebook-home__action-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 5.5v13M5.5 12h13"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.6"
      />
    </svg>
  );
}

interface PageLocation {
  readonly section: NotebookSection;
  readonly page: PageManifest;
}

function pageLookup(hierarchy: NotebookHierarchy): ReadonlyMap<string, PageLocation> {
  const pages = new Map<string, PageLocation>();
  for (const section of hierarchy.sections) {
    for (const page of section.pages) pages.set(page.id, { section, page });
  }
  return pages;
}

/** The newest edited pages that normal navigation lists; archived pages stay off Home. */
export function recentlyChanged(
  activity: readonly PageActivityEntry[] | undefined,
  pages: ReadonlyMap<string, PageLocation>,
): readonly (PageLocation & { readonly entry: PageActivityEntry })[] {
  const result: (PageLocation & { readonly entry: PageActivityEntry })[] = [];
  for (const entry of activity ?? []) {
    const location = pages.get(entry.pageId);
    if (location === undefined || isPageHidden(location.section, location.page)) continue;
    result.push({ ...location, entry });
    if (result.length === RECENTLY_CHANGED_MAX) break;
  }
  return result;
}

function groupTasks(
  tasks: readonly NotebookTask[],
  pages: ReadonlyMap<string, PageLocation>,
): readonly (PageLocation & { readonly tasks: readonly NotebookTask[] })[] {
  const groups = new Map<string, PageLocation & { tasks: NotebookTask[] }>();
  for (const task of tasks) {
    const location = pages.get(task.pageId);
    if (location === undefined) continue;
    const group = groups.get(task.pageId) ?? { ...location, tasks: [] };
    group.tasks.push(task);
    groups.set(task.pageId, group);
  }
  return [...groups.values()];
}

/** Task text without inline Markdown punctuation, for a plain list entry. */
export function plainTaskText(text: string): string {
  const plain = text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, "$1")
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?![\w*])/g, "$1$2")
    .trim();
  return plain.length > 0 ? plain : text;
}

export function formatRelativeTime(iso: string, now: number): string {
  const seconds = Math.round((Date.parse(iso) - now) / 1000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const units: readonly [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 365 * 24 * 3600],
    ["month", 30 * 24 * 3600],
    ["week", 7 * 24 * 3600],
    ["day", 24 * 3600],
    ["hour", 3600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString();
}
