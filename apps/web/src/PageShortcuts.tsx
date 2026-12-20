import { useState } from "react";
import { readNotebookIcon, type NotebookIcon } from "@squillpad/core-model";
import { isPageHidden } from "./hierarchy-visibility";
import { NotebookIconGlyph } from "./notebook-icons";
import { ScrollFrame } from "./ScrollFrame";
import {
  loadPageShortcutsCollapsed,
  savePageShortcutsCollapsed,
  type PageShortcut,
} from "./page-shortcuts";

const DEFAULT_PAGE_ICON: NotebookIcon = { kind: "built-in", name: "file" };

export interface PageShortcutsProps {
  readonly favorites: readonly PageShortcut[];
  readonly recent: readonly PageShortcut[];
  readonly selectedPageId: string | undefined;
  readonly disabled: boolean;
  /** Hidden with the rest of the sidebar lists while navigation is collapsed. */
  readonly concealed: boolean;
  readonly onOpenPage: (sectionId: string, pageId: string) => void;
}

/** The collapsible Favorites and Recent area at the top of the sidebar. */
export function PageShortcuts({
  favorites,
  recent,
  selectedPageId,
  disabled,
  concealed,
  onOpenPage,
}: PageShortcutsProps) {
  const [collapsed, setCollapsed] = useState(() =>
    loadPageShortcutsCollapsed(typeof window === "undefined" ? undefined : window.localStorage),
  );
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    savePageShortcutsCollapsed(window.localStorage, next);
  };
  return (
    <nav
      className={["page-shortcuts", collapsed ? "is-collapsed" : ""].filter(Boolean).join(" ")}
      aria-label="Favorites and recent pages"
      aria-hidden={concealed}
      inert={concealed}
    >
      <button
        className="page-shortcuts__toggle"
        type="button"
        aria-expanded={!collapsed}
        aria-controls="page-shortcuts-lists"
        title={collapsed ? "Show favorites and recent pages" : "Hide favorites and recent pages"}
        onClick={toggle}
      >
        <svg
          className="page-shortcuts__chevron"
          viewBox="0 0 24 24"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="m9 6 6 6-6 6"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.6"
          />
        </svg>
        Favorites &amp; recent
      </button>
      <div id="page-shortcuts-lists" className="page-shortcuts__body" inert={collapsed}>
        <ScrollFrame scrollbar>
          <div className="page-shortcuts__content">
            <PageShortcutGroup
              heading="Favorites"
              empty="Star a page to keep it here."
              shortcuts={favorites}
              selectedPageId={selectedPageId}
              disabled={disabled}
              onOpenPage={onOpenPage}
            />
            <PageShortcutGroup
              heading="Recent"
              empty="Pages you open appear here."
              shortcuts={recent}
              selectedPageId={selectedPageId}
              disabled={disabled}
              onOpenPage={onOpenPage}
            />
          </div>
        </ScrollFrame>
      </div>
    </nav>
  );
}

function PageShortcutGroup({
  heading,
  empty,
  shortcuts,
  selectedPageId,
  disabled,
  onOpenPage,
}: {
  readonly heading: string;
  readonly empty: string;
  readonly shortcuts: readonly PageShortcut[];
  readonly selectedPageId: string | undefined;
  readonly disabled: boolean;
  readonly onOpenPage: (sectionId: string, pageId: string) => void;
}) {
  const headingId = `page-shortcuts-${heading.toLowerCase()}`;
  return (
    <section className="page-shortcuts__group" aria-labelledby={headingId}>
      <h3 id={headingId} className="page-shortcuts__heading">
        {heading}
      </h3>
      {shortcuts.length === 0 ? (
        <p className="page-shortcuts__empty">{empty}</p>
      ) : (
        <ul className="page-shortcuts__list">
          {shortcuts.map(({ section, page }) => {
            const archived = isPageHidden(section, page);
            const title = page.title.length > 0 ? page.title : "Untitled";
            const active = page.id === selectedPageId;
            return (
              <li key={page.id} className={active ? "is-active" : undefined}>
                <button
                  type="button"
                  className="page-shortcuts__item"
                  disabled={disabled}
                  aria-current={active ? "page" : undefined}
                  title={`${title} in ${section.manifest.title}${archived ? " (archived)" : ""}`}
                  onClick={() => onOpenPage(section.manifest.id, page.id)}
                >
                  <NotebookIconGlyph
                    icon={readNotebookIcon(page.metadata) ?? DEFAULT_PAGE_ICON}
                    className="page-shortcuts__icon"
                  />
                  <span className="page-shortcuts__title">{title}</span>
                  <span className="page-shortcuts__section">
                    {archived ? `${section.manifest.title} · Archived` : section.manifest.title}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
