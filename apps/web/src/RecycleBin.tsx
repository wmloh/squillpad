import { useEffect, useState, type RefObject } from "react";

import {
  NOTEBOOK_ICON_METADATA_KEY,
  readNotebookIcon,
  type NotebookHierarchy,
  type TrashItem,
} from "@squillpad/core-model";
import {
  ANIMATED_MENU_CLOSE,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
} from "@squillpad/ui";

import { positionFooterMenu, useFooterMenuPosition } from "./AppSettings";
import { errorMessage, requestJson } from "./host-api";
import { NotebookIconGlyph } from "./notebook-icons";
import { ScrollFrame } from "./ScrollFrame";

/** The host's recycle bin listing; only the host may delete items forever. */
export interface RecycleBinListing {
  readonly items: readonly TrashItem[];
  readonly canPurge: boolean;
}

export interface RecycleBinProps {
  readonly detailsRef: RefObject<HTMLDetailsElement | null>;
  /** An open bin reloads when the hierarchy or this revision changes. */
  readonly hierarchy: NotebookHierarchy;
  readonly revision: number;
  readonly disabled: boolean;
  readonly onRestore: (item: TrashItem) => void;
  readonly onRequestPurge: (item: TrashItem) => void;
  readonly onRequestEmpty: (count: number) => void;
}

/** Sidebar footer disclosure listing deleted pages and sections with restore actions. */
export function RecycleBin({
  detailsRef,
  hierarchy,
  revision,
  disabled,
  onRestore,
  onRequestPurge,
  onRequestEmpty,
}: RecycleBinProps) {
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<RecycleBinListing>();
  const [loadError, setLoadError] = useState<string>();
  useFooterMenuPosition(detailsRef);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetchRecycleBin().then(
      (next) => {
        if (cancelled) return;
        setListing(next);
        setLoadError(undefined);
      },
      (reason: unknown) => {
        if (!cancelled) setLoadError(errorMessage(reason));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, hierarchy, revision]);

  // The listing can change height, so keep the menu anchored inside the viewport.
  useEffect(() => {
    const details = detailsRef.current;
    if (open && details?.open === true) positionFooterMenu(details);
  }, [detailsRef, listing, open]);

  // Most recently deleted first.
  const items = [...(listing?.items ?? [])].reverse();
  const canPurge = listing?.canPurge === true;

  return (
    <details
      ref={detailsRef}
      className="topbar-settings recycle-bin"
      onToggle={(event) => {
        const details = event.currentTarget;
        if (details.open) positionFooterMenu(details);
        setOpen(details.open);
        prepareAnimatedMenu(details);
      }}
      onAnimationEnd={(event) => {
        finishAnimatedMenu(event.currentTarget, event.animationName, event.target);
        if (event.animationName === ANIMATED_MENU_CLOSE && !event.currentTarget.open) {
          event.currentTarget.style.removeProperty("--section-settings-menu-left");
          event.currentTarget.style.removeProperty("--section-settings-menu-top");
          event.currentTarget.style.removeProperty("--section-settings-menu-max-height");
        }
      }}
    >
      <summary
        aria-label="Recycle bin"
        title="Recycle bin"
        onClick={(event) => {
          const details = event.currentTarget.parentElement;
          if (details instanceof HTMLDetailsElement && !details.open) positionFooterMenu(details);
          prepareAnimatedMenuFromSummary(event.currentTarget, event);
        }}
      >
        <RecycleBinIcon />
      </summary>
      <div
        className="topbar-settings__menu recycle-bin__menu"
        data-animated-menu
        role="group"
        aria-label="Recycle bin"
      >
        <ScrollFrame className="footer-menu__frame">
          <div className="footer-menu__scroll">
            <header className="settings-scope__header">
              <h2 className="settings-scope__heading">Recycle bin</h2>
              <p className="settings-fineprint">
                {canPurge
                  ? "Deleted pages and sections stay here until you restore them or delete them forever."
                  : "Deleted pages and sections stay here until restored. Only the host can delete them forever."}
              </p>
            </header>
            {loadError !== undefined ? (
              <p className="recycle-bin__status" role="alert">
                {loadError}
              </p>
            ) : listing === undefined ? (
              <p className="recycle-bin__status">Loading…</p>
            ) : items.length === 0 ? (
              <p className="recycle-bin__status">The recycle bin is empty.</p>
            ) : (
              <ul className="recycle-bin__list" aria-label="Deleted items">
                {items.map((item) => (
                  <RecycleBinRow
                    key={item.id}
                    item={item}
                    canPurge={canPurge}
                    disabled={disabled}
                    onRestore={() => onRestore(item)}
                    onPurge={() => onRequestPurge(item)}
                  />
                ))}
              </ul>
            )}
            {canPurge && (
              <button
                type="button"
                className="recycle-bin__empty"
                disabled={disabled || items.length === 0}
                onClick={() => onRequestEmpty(items.length)}
              >
                Empty recycle bin
              </button>
            )}
          </div>
        </ScrollFrame>
      </div>
    </details>
  );
}

function RecycleBinRow({
  item,
  canPurge,
  disabled,
  onRestore,
  onPurge,
}: {
  readonly item: TrashItem;
  readonly canPurge: boolean;
  readonly disabled: boolean;
  readonly onRestore: () => void;
  readonly onPurge: () => void;
}) {
  const icon =
    item.icon === undefined
      ? undefined
      : readNotebookIcon({ [NOTEBOOK_ICON_METADATA_KEY]: item.icon });
  const title = item.title.length > 0 ? item.title : "Untitled";
  return (
    <li className="recycle-bin__item">
      <span className="recycle-bin__icon" aria-hidden="true">
        {icon === undefined ? (
          <RecycleBinKindIcon kind={item.kind} />
        ) : (
          <NotebookIconGlyph icon={icon} className="navigation-icon" />
        )}
      </span>
      <span className="recycle-bin__text">
        <span className="recycle-bin__title">{title}</span>
        <span className="recycle-bin__meta">{recycleBinItemDescription(item)}</span>
      </span>
      <span className="recycle-bin__actions">
        <button
          type="button"
          disabled={disabled}
          aria-label={`Restore ${title}`}
          title="Restore to its original place"
          onClick={onRestore}
        >
          Restore
        </button>
        {canPurge && (
          <button
            type="button"
            className="recycle-bin__purge"
            disabled={disabled}
            aria-label={`Delete ${title} forever`}
            title="Delete forever"
            onClick={onPurge}
          >
            <RecycleBinIcon />
          </button>
        )}
      </span>
    </li>
  );
}

/** Describes where an item came from, when it was deleted and by whom. */
export function recycleBinItemDescription(item: TrashItem, now = Date.now()): string {
  const origin =
    item.kind === "page"
      ? `Page from ${item.sectionTitle.length > 0 ? item.sectionTitle : "Untitled"}`
      : `Section, ${item.pageCount ?? 0} ${item.pageCount === 1 ? "page" : "pages"}`;
  const by = item.deletedBy === null ? "" : ` by ${item.deletedBy}`;
  return `${origin} · deleted ${relativeTime(Date.parse(item.deletedAt), now)}${by}`;
}

function relativeTime(time: number, now: number): string {
  const seconds = Math.round((time - now) / 1000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of [
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ] as const) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return format.format(0, "second");
}

export function fetchRecycleBin(): Promise<RecycleBinListing> {
  return requestJson<RecycleBinListing>("/api/hierarchy/trash", { method: "GET" });
}

function RecycleBinIcon() {
  return (
    <svg
      className="topbar-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7" />
    </svg>
  );
}

function RecycleBinKindIcon({ kind }: { readonly kind: TrashItem["kind"] }) {
  return (
    <svg
      className="navigation-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={kind === "page" ? "M7 3h7l4 4v14H7zM14 3v4h4" : "M3 6h6l2 2h10v11H3zM3 10h18"} />
    </svg>
  );
}
