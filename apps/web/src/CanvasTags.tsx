import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  DEFAULT_SOURCE_TAG_COLOR,
  SOURCE_TAG_COLORS,
  isSourceTagHeader,
  isTagId,
  parseTagTarget,
  readPageKey,
  SOURCE_TAG_HEADER_MAX_LENGTH,
  suggestTagId,
  TAG_ID_MAX_LENGTH,
  type NotebookHierarchy,
  type SourceTagColor,
  type TagLookup,
} from "@squillpad/core-model";
import {
  tagTargetCompletions,
  useTagRegistry,
  type CanvasTagServices,
  type SourceTagDraft,
  type TagArrival,
  type TagJumpOrigin,
} from "@squillpad/ui";

import type { TagRewriteFailures } from "./app-types";

import { ConfirmationDialog } from "./ConfirmationDialog";
import { PageKeyDialog } from "./PageKeyDialog";
import { navigateToPage } from "./page-routing";
import { useModalDialog } from "./useModalDialog";

/** Most places Back remembers. */
export const TAG_BACK_LIMIT = 10;
/** How long the Back pill stays after a jump; the keyboard command works for as long as places remain. */
export const TAG_BACK_PILL_MS = 10_000;

type TagDialogRequest =
  | {
      readonly kind: "page-key";
      readonly sectionId: string;
      readonly pageId: string;
      readonly resolve: (draft: SourceTagDraft | undefined) => void;
    }
  | {
      readonly kind: "source";
      readonly pageId: string;
      readonly pageKey: string | undefined;
      readonly resolve: (draft: SourceTagDraft | undefined) => void;
    }
  | {
      readonly kind: "edit-source";
      readonly sectionId: string;
      readonly pageId: string;
      readonly pageKey: string | undefined;
      readonly elementId: string;
      readonly tagId: string;
      readonly header: string | undefined;
      readonly color: SourceTagColor | undefined;
      readonly resolve: (draft: SourceTagDraft | undefined) => void;
    }
  | {
      readonly kind: "reference";
      readonly pageId: string;
      readonly resolve: (target: string | undefined) => void;
    }
  | {
      readonly kind: "remove";
      readonly tagCount: number;
      readonly referenceCount: number;
      readonly resolve: (confirmed: boolean) => void;
    };

interface CanvasTagOptions {
  readonly hierarchy: NotebookHierarchy | undefined;
  readonly selectedPageId: string | undefined;
  readonly lookup: TagLookup | undefined;
  readonly readOnly: boolean;
  readonly mutationDisabled: boolean;
  /** Navigation waits while a Markdown editor is open. */
  readonly navigationBlocked: () => boolean;
  readonly setPageKey: (
    sectionId: string,
    pageId: string,
    pageKey: string | undefined,
  ) => Promise<unknown>;
  /** Changes a source tag's ID and header on the host; rejects with the host's message. */
  readonly renameSourceTag: (
    sectionId: string,
    pageId: string,
    elementId: string,
    tagId: string,
    header: string | undefined,
    color?: SourceTagColor,
  ) => Promise<TagRewriteFailures | undefined>;
  /** Reports references a tag ID change could not update. */
  readonly onTagRewriteFailures: (failures: TagRewriteFailures) => void;
}

/**
 * Tag dialogs and navigation for the page canvas: following references (animated on the same
 * page, opening other pages centred on the tag), a Back history of up to {@link TAG_BACK_LIMIT}
 * places with a transient pill, and the dialogs that create tags or confirm their removal.
 */
export function useCanvasTagServices({
  hierarchy,
  selectedPageId,
  lookup,
  readOnly,
  mutationDisabled,
  navigationBlocked,
  setPageKey,
  renameSourceTag,
  onTagRewriteFailures,
}: CanvasTagOptions): {
  readonly services: CanvasTagServices | undefined;
  readonly dialogs: ReactNode;
  /** Returns to the previous place; false when there is none. */
  readonly goBack: () => boolean;
} {
  const [arrival, setArrival] = useState<TagArrival>();
  const arrivalKeyRef = useRef(0);
  const backStackRef = useRef<TagJumpOrigin[]>([]);
  const [backPill, setBackPill] = useState(false);
  const [backRevision, setBackRevision] = useState(0);
  const [request, setRequest] = useState<TagDialogRequest>();
  const shownRequestRef = useRef(request);
  if (request !== undefined) shownRequestRef.current = request;
  const shown = request ?? shownRequestRef.current;
  const latest = useRef({ hierarchy, selectedPageId, lookup, navigationBlocked });
  latest.current = { hierarchy, selectedPageId, lookup, navigationBlocked };
  const projectId = hierarchy?.notebook.projectId;

  useEffect(() => {
    backStackRef.current = [];
    setBackPill(false);
    setArrival(undefined);
  }, [projectId]);
  useEffect(() => {
    if (!backPill) return;
    const timer = window.setTimeout(() => setBackPill(false), TAG_BACK_PILL_MS);
    return () => window.clearTimeout(timer);
  }, [backPill, backRevision]);
  // An arrival for a page that did not open is dropped so a later visit opens normally.
  useEffect(() => {
    setArrival((current) =>
      current === undefined || current.pageId === selectedPageId ? current : undefined,
    );
  }, [selectedPageId]);

  const sectionOf = useCallback((pageId: string) => {
    return latest.current.hierarchy?.sections.find((section) =>
      section.pages.some((page) => page.id === pageId),
    );
  }, []);

  /** Shows a page at an arrival, opening it first unless it is the page shown. */
  const arrive = useCallback(
    (
      pageId: string,
      place: { elementId: string; zoom?: number } | { camera: TagJumpOrigin["camera"] },
    ) => {
      const { hierarchy: current, selectedPageId: shownPageId } = latest.current;
      const section = sectionOf(pageId);
      if (current === undefined || section === undefined) return false;
      const samePage = pageId === shownPageId;
      arrivalKeyRef.current += 1;
      setArrival({ key: arrivalKeyRef.current, pageId, animate: samePage, ...place });
      if (!samePage) navigateToPage(current.notebook.projectId, section.manifest.id, pageId);
      return true;
    },
    [sectionOf],
  );

  const follow = useCallback(
    (target: string, origin?: TagJumpOrigin) => {
      const { lookup: registry, navigationBlocked: blocked } = latest.current;
      if (blocked() || registry === undefined) return;
      const resolution = registry.resolve(target, origin?.pageId);
      if (resolution.status !== "resolved") return;
      const moved = arrive(resolution.pageId, {
        elementId: resolution.tag.elementId,
        ...(origin === undefined ? {} : { zoom: origin.camera.zoom }),
      });
      if (!moved || origin === undefined) return;
      backStackRef.current = [...backStackRef.current, origin].slice(-TAG_BACK_LIMIT);
      setBackPill(true);
      setBackRevision((revision) => revision + 1);
    },
    [arrive],
  );

  const goBack = useCallback(() => {
    if (backStackRef.current.length === 0) return false;
    if (latest.current.navigationBlocked()) return true;
    // Places on pages deleted since are skipped.
    while (backStackRef.current.length > 0) {
      const place = backStackRef.current.at(-1)!;
      backStackRef.current = backStackRef.current.slice(0, -1);
      if (arrive(place.pageId, { camera: place.camera })) break;
    }
    if (backStackRef.current.length === 0) setBackPill(false);
    setBackRevision((revision) => revision + 1);
    return true;
  }, [arrive]);

  const onArrivalShown = useCallback((key: number) => {
    setArrival((current) => (current?.key === key ? undefined : current));
  }, []);

  const createSourceTag = useCallback(
    (pageId: string) =>
      new Promise<SourceTagDraft | undefined>((resolve) => {
        const section = sectionOf(pageId);
        const page = section?.pages.find((candidate) => candidate.id === pageId);
        if (section === undefined || page === undefined) {
          resolve(undefined);
          return;
        }
        const pageKey = readPageKey(page.metadata);
        setRequest(
          pageKey === undefined
            ? { kind: "page-key", sectionId: section.manifest.id, pageId, resolve }
            : { kind: "source", pageId, pageKey, resolve },
        );
      }),
    [sectionOf],
  );
  const editSourceTag = useCallback(
    (pageId: string, tag: SourceTagDraft & { readonly elementId: string }) =>
      new Promise<SourceTagDraft | undefined>((resolve) => {
        const section = sectionOf(pageId);
        const page = section?.pages.find((candidate) => candidate.id === pageId);
        if (section === undefined || page === undefined) {
          resolve(undefined);
          return;
        }
        setRequest({
          kind: "edit-source",
          sectionId: section.manifest.id,
          pageId,
          pageKey: readPageKey(page.metadata),
          elementId: tag.elementId,
          tagId: tag.tagId,
          header: tag.header,
          color: tag.color,
          resolve,
        });
      }),
    [sectionOf],
  );
  const createReference = useCallback(
    (pageId: string) =>
      new Promise<string | undefined>((resolve) =>
        setRequest({ kind: "reference", pageId, resolve }),
      ),
    [],
  );
  const confirmSourceTagRemoval = useCallback(
    (tagCount: number, referenceCount: number) =>
      new Promise<boolean>((resolve) =>
        setRequest({ kind: "remove", tagCount, referenceCount, resolve }),
      ),
    [],
  );

  const backTarget = backStackRef.current.at(-1);
  const backTitle =
    backTarget === undefined
      ? undefined
      : `Back to ${
          sectionOf(backTarget.pageId)?.pages.find((page) => page.id === backTarget.pageId)
            ?.title ?? "the previous place"
        }`;
  const services = useMemo<CanvasTagServices | undefined>(() => {
    if (projectId === undefined) return undefined;
    return {
      follow,
      ...(readOnly
        ? {}
        : { createSourceTag, editSourceTag, createReference, confirmSourceTagRemoval }),
      ...(arrival === undefined ? {} : { arrival }),
      onArrivalShown,
      ...(backPill && backTitle !== undefined
        ? { back: { title: backTitle, go: () => void goBack() } }
        : {}),
    };
  }, [
    arrival,
    backPill,
    backTitle,
    confirmSourceTagRemoval,
    createReference,
    createSourceTag,
    editSourceTag,
    follow,
    goBack,
    onArrivalShown,
    projectId,
    readOnly,
  ]);

  const close = () => setRequest(undefined);
  const fallbackFocus = () =>
    document.querySelector<HTMLElement>(".spatial-canvas[tabindex='0']") ?? undefined;
  const pageKeyPage =
    shown?.kind === "page-key"
      ? sectionOf(shown.pageId)?.pages.find((page) => page.id === shown.pageId)
      : undefined;
  const takenKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const section of hierarchy?.sections ?? []) {
      for (const page of section.pages) {
        const key = readPageKey(page.metadata);
        if (key !== undefined) keys.add(key);
      }
    }
    return keys;
  }, [hierarchy]);

  const dialogs = (
    <>
      <PageKeyDialog
        open={request?.kind === "page-key" && !readOnly}
        pageTitle={pageKeyPage?.title ?? ""}
        pageKey={undefined}
        takenKeys={takenKeys}
        disabled={mutationDisabled}
        reason="Source tags need a page ID so references can reach them, such as {{tag:page-id/tag-id}}."
        onCancel={() => {
          if (request?.kind === "page-key") request.resolve(undefined);
          close();
        }}
        onSubmit={async (pageKey) => {
          if (request?.kind !== "page-key" || pageKey === undefined) return;
          await setPageKey(request.sectionId, request.pageId, pageKey);
          setRequest({
            kind: "source",
            pageId: request.pageId,
            pageKey,
            resolve: request.resolve,
          });
        }}
      />
      <SourceTagDialog
        open={(request?.kind === "source" || request?.kind === "edit-source") && !readOnly}
        pageId={
          shown?.kind === "source" || shown?.kind === "edit-source" ? shown.pageId : undefined
        }
        pageKey={
          shown?.kind === "source" || shown?.kind === "edit-source" ? shown.pageKey : undefined
        }
        editing={
          shown?.kind === "edit-source"
            ? {
                elementId: shown.elementId,
                tagId: shown.tagId,
                ...(shown.header === undefined ? {} : { header: shown.header }),
                ...(shown.color === undefined ? {} : { color: shown.color }),
              }
            : undefined
        }
        disabled={mutationDisabled}
        fallbackFocus={fallbackFocus}
        onCancel={() => {
          if (request?.kind === "source" || request?.kind === "edit-source") {
            request.resolve(undefined);
          }
          close();
        }}
        onSubmit={async (draft) => {
          if (request?.kind === "source") {
            request.resolve(draft);
          } else if (request?.kind === "edit-source") {
            if (draft.tagId === request.tagId) {
              request.resolve(draft);
            } else {
              // Rejections keep the dialog open with the host's message.
              const failures = await renameSourceTag(
                request.sectionId,
                request.pageId,
                request.elementId,
                draft.tagId,
                draft.header,
                draft.color,
              );
              request.resolve(undefined);
              if (failures !== undefined) onTagRewriteFailures(failures);
            }
          }
          close();
        }}
      />
      <TagReferenceDialog
        open={request?.kind === "reference" && !readOnly}
        contextPageId={shown?.kind === "reference" ? shown.pageId : undefined}
        fallbackFocus={fallbackFocus}
        onCancel={() => {
          if (request?.kind === "reference") request.resolve(undefined);
          close();
        }}
        onSubmit={(target) => {
          if (request?.kind === "reference") request.resolve(target);
          close();
        }}
      />
      <ConfirmationDialog
        open={request?.kind === "remove"}
        title={
          shown?.kind === "remove" && shown.tagCount > 1
            ? `Delete ${shown.tagCount} source tags?`
            : "Delete source tag?"
        }
        description={
          shown?.kind === "remove"
            ? `${shown.referenceCount} ${shown.referenceCount === 1 ? "reference points" : "references point"} here. ${shown.referenceCount === 1 ? "It" : "They"} will show as broken until a source tag with the same ID is added.`
            : ""
        }
        confirmLabel="Delete"
        fallbackFocus={fallbackFocus}
        onCancel={() => {
          if (request?.kind === "remove") request.resolve(false);
          close();
        }}
        onConfirm={() => {
          if (request?.kind === "remove") request.resolve(true);
          close();
        }}
      />
    </>
  );

  return { services, dialogs, goBack };
}

/**
 * Asks for a source tag's optional header and its tag ID, unique on the page: a new tag, or an
 * existing one when `editing` names it. Changing an existing tag's ID moves its references.
 */
function SourceTagDialog({
  open,
  pageId,
  pageKey,
  editing,
  disabled = false,
  fallbackFocus,
  onSubmit,
  onCancel,
}: {
  readonly open: boolean;
  readonly pageId: string | undefined;
  readonly pageKey: string | undefined;
  readonly editing?: (SourceTagDraft & { readonly elementId: string }) | undefined;
  readonly disabled?: boolean;
  readonly fallbackFocus: () => HTMLElement | undefined;
  /** May reject with a message to show, keeping the dialog open. */
  readonly onSubmit: (draft: SourceTagDraft) => void | Promise<void>;
  readonly onCancel: () => void;
}) {
  const titleId = useId();
  const headerId = useId();
  const tagId = useId();
  const hintId = useId();
  const headerRef = useRef<HTMLInputElement>(null);
  const [header, setHeader] = useState("");
  const [color, setColor] = useState<SourceTagColor>(DEFAULT_SOURCE_TAG_COLOR);
  const [value, setValue] = useState("");
  const [edited, setEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const modal = useModalDialog({
    open,
    onDismiss: onCancel,
    dismissOnBackdrop: true,
    initialFocusRef: headerRef,
    fallbackFocus,
  });
  const lookup = useTagRegistry();
  const taken = useMemo(
    () =>
      new Set(
        (pageId === undefined ? [] : (lookup?.tagsOf(pageId) ?? []))
          .filter((tag) => tag.elementId !== editing?.elementId)
          .map((tag) => tag.tagId),
      ),
    [editing?.elementId, lookup, pageId],
  );
  const references =
    editing === undefined || pageId === undefined
      ? 0
      : (lookup?.referenceCount(pageId, editing.tagId) ?? 0);

  useEffect(() => {
    if (!open) return;
    setHeader(editing?.header ?? "");
    setColor(editing?.color ?? DEFAULT_SOURCE_TAG_COLOR);
    setValue(editing?.tagId ?? "");
    setEdited(editing !== undefined);
    setBusy(false);
    setFailure(undefined);
    // The dialog fills in once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!modal.visible) return null;

  const trimmedHeader = header.trim();
  const problem =
    value.length === 0
      ? "Enter a tag ID."
      : !isTagId(value)
        ? `Use lowercase letters and digits joined by single hyphens, up to ${TAG_ID_MAX_LENGTH} characters.`
        : taken.has(value)
          ? "Another source tag on this page already uses this tag ID."
          : trimmedHeader.length > 0 && !isSourceTagHeader(trimmedHeader)
            ? `Keep the header to one line of up to ${SOURCE_TAG_HEADER_MAX_LENGTH} characters.`
            : undefined;
  const unchanged =
    editing !== undefined &&
    value === editing.tagId &&
    trimmedHeader === (editing.header ?? "") &&
    color === (editing.color ?? DEFAULT_SOURCE_TAG_COLOR);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (problem !== undefined || busy || disabled) return;
    if (unchanged) {
      onCancel();
      return;
    }
    setBusy(true);
    setFailure(undefined);
    try {
      await onSubmit({
        tagId: value,
        ...(editing === undefined || color !== (editing.color ?? DEFAULT_SOURCE_TAG_COLOR)
          ? { color }
          : {}),
        ...(trimmedHeader.length === 0 ? {} : { header: trimmedHeader }),
      });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "The tag could not be changed.");
    } finally {
      setBusy(false);
    }
  };
  const renaming = editing !== undefined && value !== editing.tagId;
  const hint =
    (value.length > 0 ? problem : undefined) ??
    failure ??
    (renaming && references > 0
      ? `${references} ${references === 1 ? "reference" : "references"} will be updated to the new ID.`
      : "Unique on this page.");

  return (
    <dialog
      ref={modal.dialogRef}
      className="confirmation-dialog page-key-dialog tag-dialog"
      data-confirmation-phase={modal.phase}
      aria-labelledby={titleId}
      style={modal.originStyle}
      {...modal.dialogProps}
    >
      <form className="confirmation-dialog__body" onSubmit={(event) => void save(event)}>
        {pageKey === undefined ? null : <p className="confirmation-dialog__eyebrow">#{pageKey}</p>}
        <h2 id={titleId}>{editing === undefined ? "Add source tag" : "Edit source tag"}</h2>
        <p className="confirmation-dialog__description">
          References jump here. Others reach it as{" "}
          <code>{`{{tag:${pageKey ?? "page-id"}/${value || "tag-id"}}}`}</code>.
        </p>
        <label className="template-dialog__field" htmlFor={headerId}>
          Header (optional)
          <input
            ref={headerRef}
            id={headerId}
            value={header}
            maxLength={SOURCE_TAG_HEADER_MAX_LENGTH}
            autoComplete="off"
            onChange={(event) => {
              setHeader(event.target.value);
              setFailure(undefined);
              if (!edited) setValue(suggestTagId(event.target.value) ?? "");
            }}
          />
        </label>
        <label className="template-dialog__field" htmlFor={tagId}>
          Tag ID
          <span className="page-key-dialog__input">
            <span aria-hidden="true">#</span>
            <input
              id={tagId}
              value={value}
              maxLength={TAG_ID_MAX_LENGTH}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={problem !== undefined && value.length > 0}
              aria-describedby={hintId}
              onChange={(event) => {
                setEdited(true);
                setFailure(undefined);
                setValue(event.target.value.toLowerCase().replace(/[\s_]/gu, "-"));
              }}
            />
          </span>
        </label>
        <p
          id={hintId}
          className={
            (problem !== undefined && value.length > 0) || failure !== undefined
              ? "template-dialog__error"
              : "page-key-dialog__hint"
          }
        >
          {hint}
        </p>
        <fieldset className="tag-dialog__colors" disabled={disabled || busy}>
          <legend>Color</legend>
          <div className="tag-dialog__swatches">
            {(Object.keys(SOURCE_TAG_COLORS) as SourceTagColor[]).map((name) => (
              <button
                key={name}
                type="button"
                aria-label={name[0]!.toUpperCase() + name.slice(1)}
                aria-pressed={name === color}
                title={name[0]!.toUpperCase() + name.slice(1)}
                className="tag-dialog__swatch"
                style={{ "--tag-color": SOURCE_TAG_COLORS[name] } as CSSProperties}
                onClick={() => setColor(name)}
              >
                {name === color ? <span aria-hidden="true">✓</span> : null}
              </button>
            ))}
          </div>
        </fieldset>
        <div className="confirmation-dialog__actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="submit"
            className="template-dialog__primary"
            disabled={problem !== undefined || busy || disabled}
            aria-busy={busy || undefined}
          >
            {editing === undefined ? "Add" : "Save"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

const MAX_TARGET_SUGGESTIONS = 8;

/**
 * Asks for a reference target with page ID then tag ID autocomplete. Bare tag IDs resolve on
 * the page that holds the reference. A target that does not resolve yet can still be added and
 * shows as broken.
 */
function TagReferenceDialog({
  open,
  contextPageId,
  fallbackFocus,
  onSubmit,
  onCancel,
}: {
  readonly open: boolean;
  readonly contextPageId: string | undefined;
  readonly fallbackFocus: () => HTMLElement | undefined;
  readonly onSubmit: (target: string) => void;
  readonly onCancel: () => void;
}) {
  const titleId = useId();
  const inputId = useId();
  const listId = useId();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [active, setActive] = useState(-1);
  const modal = useModalDialog({
    open,
    onDismiss: onCancel,
    dismissOnBackdrop: true,
    initialFocusRef: inputRef,
    fallbackFocus,
  });
  const lookup = useTagRegistry();

  useEffect(() => {
    if (!open) return;
    setValue("");
    setActive(-1);
  }, [open]);

  if (!modal.visible) return null;

  const suggestions =
    lookup === undefined
      ? []
      : tagTargetCompletions(lookup, value, contextPageId === undefined ? {} : { contextPageId })
          .filter((suggestion) => suggestion.target !== value)
          .slice(0, MAX_TARGET_SUGGESTIONS);
  const target = parseTagTarget(value);
  const resolution = target === undefined ? undefined : lookup?.resolve(target, contextPageId);
  const status =
    value.length === 0
      ? "Type a tag ID on this page, or a page ID followed by /."
      : target === undefined
        ? "Use tag-id or page-id/tag-id, in lowercase letters, digits and single hyphens."
        : resolution === undefined
          ? "Loading tags…"
          : resolution.status === "resolved"
            ? `Jumps to ${resolution.tag.header === undefined ? `#${resolution.tag.tagId}` : `“${resolution.tag.header}”`}${resolution.pageId === contextPageId ? " on this page" : ` on #${resolution.pageKey ?? ""}`}.`
            : resolution.status === "missing-page"
              ? "No page has this page ID yet; the reference will show as broken."
              : "No source tag matches yet; the reference will show as broken.";
  const choose = (index: number) => {
    const suggestion = suggestions[index];
    if (suggestion === undefined) return;
    setValue(suggestion.target);
    setActive(-1);
    inputRef.current?.focus();
  };
  const keyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (suggestions.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      // -1 is the typed text itself; the list wraps through it.
      setActive((current) => {
        const next = current + step;
        return next < -1 ? suggestions.length - 1 : next >= suggestions.length ? -1 : next;
      });
    } else if ((event.key === "Enter" || event.key === "Tab") && active >= 0) {
      event.preventDefault();
      choose(active);
    }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (target !== undefined) onSubmit(value);
  };
  const activeIndex = active < suggestions.length ? active : -1;

  return (
    <dialog
      ref={modal.dialogRef}
      className="confirmation-dialog page-key-dialog tag-dialog"
      data-confirmation-phase={modal.phase}
      aria-labelledby={titleId}
      style={modal.originStyle}
      {...modal.dialogProps}
    >
      <form className="confirmation-dialog__body" onSubmit={save}>
        <h2 id={titleId}>Add reference tag</h2>
        <p className="confirmation-dialog__description">
          A reference jumps to one source tag, on this page or another page with a page ID.
        </p>
        <label className="template-dialog__field" htmlFor={inputId}>
          Target
          <input
            ref={inputRef}
            id={inputId}
            className="tag-dialog__target"
            value={value}
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={suggestions.length > 0}
            aria-controls={listId}
            aria-activedescendant={activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
            aria-describedby={hintId}
            aria-invalid={value.length > 0 && target === undefined}
            onKeyDown={keyDown}
            onChange={(event) => {
              setValue(event.target.value.toLowerCase().replace(/[\s_]/gu, "-"));
              setActive(-1);
            }}
          />
        </label>
        <ul
          id={listId}
          className="tag-dialog__suggestions"
          role="listbox"
          aria-label="Matching pages and tags"
          hidden={suggestions.length === 0}
        >
          {suggestions.map((suggestion, index) => (
            <li
              key={suggestion.target}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              className={`tag-dialog__suggestion is-${suggestion.kind}${index === activeIndex ? " is-active" : ""}`}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              <span className="tag-dialog__suggestion-target">{suggestion.target}</span>
              {suggestion.detail === undefined ? null : (
                <span className="tag-dialog__suggestion-detail">{suggestion.detail}</span>
              )}
            </li>
          ))}
        </ul>
        <p
          id={hintId}
          className={
            value.length > 0 && target === undefined
              ? "template-dialog__error"
              : "page-key-dialog__hint"
          }
        >
          {status}
        </p>
        <div className="confirmation-dialog__actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="submit"
            className="template-dialog__primary"
            disabled={target === undefined}
          >
            Add
          </button>
        </div>
      </form>
    </dialog>
  );
}
