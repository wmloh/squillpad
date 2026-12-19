import { useEffect, useId, useMemo, useRef, useState } from "react";

import {
  createPageLinkIndex,
  NOTEBOOK_ICON_METADATA_KEY,
  readNotebookIcon,
  type NotebookHierarchy,
  type PageLinkResolution,
  type PageLinkTarget,
  type TrashedPageLinkTarget,
  type TrashItem,
} from "@squillpad/core-model";
import type { PageLinkServices } from "@squillpad/ui";

import { ConfirmationDialog } from "./ConfirmationDialog";
import { NotebookIconGlyph } from "./notebook-icons";
import { pageRoute } from "./page-routing";
import { fetchRecycleBin } from "./RecycleBin";
import { useModalDialog } from "./useModalDialog";

/** A link that needs a choice before it can open: shared titles or a recycle bin target. */
export interface PageLinkPrompt {
  readonly target: string;
  readonly resolution: Extract<PageLinkResolution, { status: "ambiguous" | "trashed" }>;
}

interface PageLinkServicesOptions {
  readonly hierarchy: NotebookHierarchy | undefined;
  /** Reloads recycle bin items when it changes, in addition to hierarchy changes. */
  readonly trashRevision: number;
  readonly onOpenPage: (page: PageLinkTarget) => void;
  readonly onPrompt: (prompt: PageLinkPrompt) => void;
  /** Creates a page without opening it, for promoting board cards. */
  readonly onCreatePage?: (title: string) => Promise<string | undefined>;
}

/** Resolves `[[Page]]` links against the hierarchy and recycle bin for canvases. */
export function usePageLinkServices({
  hierarchy,
  trashRevision,
  onOpenPage,
  onPrompt,
  onCreatePage,
}: PageLinkServicesOptions): {
  readonly services: PageLinkServices | undefined;
  readonly trash: readonly TrashItem[];
} {
  const [trash, setTrash] = useState<readonly TrashItem[]>([]);
  const callbacks = useRef({ onOpenPage, onPrompt, onCreatePage });
  callbacks.current = { onOpenPage, onPrompt, onCreatePage };

  useEffect(() => {
    if (hierarchy === undefined) return;
    let cancelled = false;
    // Links still resolve without the bin; trashed targets then read as missing.
    fetchRecycleBin().then(
      (listing) => {
        if (!cancelled) setTrash(listing.items);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [hierarchy, trashRevision]);

  const services = useMemo<PageLinkServices | undefined>(() => {
    if (hierarchy === undefined) return undefined;
    const projectId = hierarchy.notebook.projectId;
    return {
      index: createPageLinkIndex(hierarchy, trash),
      onActivate: (target, resolution) => {
        if (resolution.status === "resolved") callbacks.current.onOpenPage(resolution.target);
        else if (resolution.status !== "missing") {
          callbacks.current.onPrompt({ target, resolution });
        }
      },
      renderIcon: (page) => {
        const icon = pageIcon(page);
        return icon === undefined ? null : (
          <NotebookIconGlyph icon={icon} className="page-link__icon" />
        );
      },
      hrefFor: (page) => pageRoute(projectId, { sectionId: page.sectionId, pageId: page.pageId }),
      createPage: (title) => callbacks.current.onCreatePage?.(title) ?? Promise.resolve(undefined),
    };
  }, [hierarchy, trash]);
  return { services, trash };
}

export interface PageLinkDialogProps {
  readonly prompt: PageLinkPrompt | undefined;
  readonly restoreDisabled: boolean;
  readonly busy: boolean;
  readonly onOpenPage: (page: PageLinkTarget) => void;
  readonly onRestore: (candidate: TrashedPageLinkTarget) => void;
  readonly onClose: () => void;
}

/** Offers the pages sharing a link's title, or restoring its target from the recycle bin. */
export function PageLinkDialog({
  prompt,
  restoreDisabled,
  busy,
  onOpenPage,
  onRestore,
  onClose,
}: PageLinkDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Keep the last prompt while the dialog animates closed.
  const [shown, setShown] = useState(prompt);
  const [chosenRestore, setChosenRestore] = useState<TrashedPageLinkTarget>();
  if (prompt !== undefined && prompt !== shown) {
    setShown(prompt);
    setChosenRestore(undefined);
  }
  const singleRestore =
    shown?.resolution.status === "trashed" && shown.resolution.candidates.length === 1
      ? shown.resolution.candidates[0]
      : undefined;
  const restore = singleRestore ?? chosenRestore;
  const modal = useModalDialog({
    open: prompt !== undefined && singleRestore === undefined,
    busy,
    onDismiss: onClose,
    dismissOnBackdrop: true,
    initialFocusRef: cancelRef,
  });
  if (shown === undefined) return null;
  const { target, resolution } = shown;
  const ambiguous = resolution.status === "ambiguous";

  const chooser = modal.visible && (
    <dialog
      ref={modal.dialogRef}
      className="confirmation-dialog page-link-dialog"
      data-confirmation-phase={modal.phase}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={busy}
      style={modal.originStyle}
      {...modal.dialogProps}
    >
      <div className="confirmation-dialog__icon page-link-dialog__icon" aria-hidden="true">
        {ambiguous ? "?" : "↺"}
      </div>
      <div className="confirmation-dialog__body">
        <p className="confirmation-dialog__eyebrow">Page link</p>
        <h2 id={titleId}>{ambiguous ? "Choose a page" : "Page in the recycle bin"}</h2>
        <p id={descriptionId} className="confirmation-dialog__description">
          {ambiguous ? (
            <>
              More than one page is named <strong>{target}</strong>. Open one of them:
            </>
          ) : (
            <>
              <strong>{target}</strong> was deleted. Restore it to open it.
            </>
          )}
        </p>
        <ul className="page-link-dialog__list">
          {resolution.status === "ambiguous"
            ? resolution.candidates.map((page) => {
                const icon = pageIcon(page);
                return (
                  <li key={page.pageId}>
                    <button
                      type="button"
                      className="page-link-dialog__option"
                      disabled={busy}
                      onClick={() => onOpenPage(page)}
                    >
                      {icon === undefined ? null : (
                        <NotebookIconGlyph icon={icon} className="page-link__icon" />
                      )}
                      <span className="page-link-dialog__title">{page.title}</span>
                      <span className="page-link-dialog__detail">
                        {page.sectionTitle}
                        {page.archived ? " · Archived" : ""}
                      </span>
                    </button>
                  </li>
                );
              })
            : resolution.candidates.map((candidate) => (
                <li key={candidate.itemId}>
                  <button
                    type="button"
                    className="page-link-dialog__option"
                    disabled={busy || restoreDisabled}
                    title={restoreDisabled ? "Restoring is unavailable right now" : undefined}
                    onClick={() => setChosenRestore(candidate)}
                  >
                    <span className="page-link-dialog__title">
                      {candidate.kind === "section"
                        ? `Restore section ${candidate.sectionTitle}`
                        : `Restore ${candidate.title}`}
                    </span>
                    <span className="page-link-dialog__detail">
                      {candidate.kind === "section" ? "Whole section" : candidate.sectionTitle}
                    </span>
                  </button>
                </li>
              ))}
        </ul>
      </div>
      <div className="confirmation-dialog__actions">
        <button ref={cancelRef} type="button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </dialog>
  );
  return (
    <>
      {chooser}
      <ConfirmationDialog
        open={prompt !== undefined && restore !== undefined}
        title="Page in the recycle bin"
        description={
          restore?.kind === "section"
            ? `Restore the section “${restore.sectionTitle}” and its pages to open “${target}”?`
            : `Restore “${restore?.title ?? target}” to open it?`
        }
        confirmLabel={
          restore?.kind === "section"
            ? `Restore section ${restore.sectionTitle}`
            : `Restore ${restore?.title ?? target}`
        }
        busy={busy}
        confirmDisabled={restoreDisabled}
        onConfirm={() => {
          if (restore !== undefined && !restoreDisabled) onRestore(restore);
        }}
        onCancel={() => {
          if (singleRestore !== undefined) onClose();
          else setChosenRestore(undefined);
        }}
      />
    </>
  );
}

function pageIcon(page: PageLinkTarget) {
  return page.icon === undefined
    ? undefined
    : readNotebookIcon({ [NOTEBOOK_ICON_METADATA_KEY]: page.icon });
}
