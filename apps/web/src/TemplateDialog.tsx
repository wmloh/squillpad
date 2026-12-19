import { ConfirmationDialog } from "./ConfirmationDialog";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";

import {
  normalizeTemplateName,
  type TemplateManifest,
  type TemplateSummary,
} from "@squillpad/core-model";
import { exportPageToSvg } from "@squillpad/ui";

import { errorMessage } from "./host-api";
import { Dropdown } from "./Dropdown";
import {
  deleteTemplate,
  listTemplates,
  loadTemplate,
  renameTemplate,
  saveTemplate,
  type TemplateContent,
  type TemplateSaveBody,
} from "./template-api";
import { useModalDialog } from "./useModalDialog";

/** What the template dialog was opened for. */
export type TemplateRequest =
  | {
      readonly kind: "choose";
      readonly purpose: "insert" | "page";
      /** Uses the chosen template; the dialog closes once it resolves and stays open on failure. */
      readonly onChoose: (template: TemplateManifest) => Promise<void>;
    }
  | {
      readonly kind: "save";
      readonly content: Omit<TemplateSaveBody, "name" | "replaceId">;
      readonly defaultName: string;
    };

export interface TemplateDialogProps {
  readonly request: TemplateRequest | undefined;
  readonly theme: "light" | "dark";
  /** Disables changes, such as while the host is disconnected. */
  readonly readOnly: boolean;
  readonly onClose: () => void;
  readonly onSaved?: (template: TemplateManifest, replaced: boolean) => void;
}

/** Shared template library: pick a template to use, rename or delete one, or save a new one. */
export function TemplateDialog({
  request,
  theme,
  readOnly,
  onClose,
  onSaved,
}: TemplateDialogProps) {
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  // Keep the last request while the dialog animates closed.
  const [shown, setShown] = useState(request);
  if (request !== undefined && request !== shown) setShown(request);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const modal = useModalDialog({
    open: request !== undefined,
    busy,
    onDismiss: onClose,
    dismissOnBackdrop: true,
    initialFocusRef: shown?.kind === "save" ? nameRef : cancelRef,
  });
  if (!modal.visible || shown === undefined) return null;
  const save = shown.kind === "save";
  return (
    <dialog
      ref={modal.dialogRef}
      className={`confirmation-dialog template-dialog${save ? " is-save" : ""}`}
      data-confirmation-phase={modal.phase}
      aria-labelledby={titleId}
      aria-busy={busy}
      style={modal.originStyle}
      {...modal.dialogProps}
    >
      <div className="confirmation-dialog__icon template-dialog__icon" aria-hidden="true">
        <TemplateGlyph />
      </div>
      {save ? (
        <TemplateSaveForm
          // A new request starts a fresh form.
          key={shown.defaultName + shown.content.scope}
          request={shown}
          titleId={titleId}
          nameRef={nameRef}
          cancelRef={cancelRef}
          busy={busy}
          readOnly={readOnly}
          setBusy={setBusy}
          onClose={onClose}
          {...(onSaved === undefined ? {} : { onSaved })}
        />
      ) : (
        <TemplatePicker
          request={shown}
          titleId={titleId}
          cancelRef={cancelRef}
          theme={theme}
          busy={busy}
          readOnly={readOnly}
          setBusy={setBusy}
          onClose={onClose}
        />
      )}
    </dialog>
  );
}

function useTemplateList() {
  const [templates, setTemplates] = useState<readonly TemplateSummary[]>();
  const [error, setError] = useState<string>();
  const refresh = () =>
    listTemplates().then(
      (next) => {
        setTemplates(next);
        setError(undefined);
        return next;
      },
      (reason: unknown) => {
        setError(errorMessage(reason));
        setTemplates((current) => current ?? []);
        return undefined;
      },
    );
  useEffect(() => {
    void refresh();
  }, []);
  return { templates, error, setError, refresh };
}

function TemplatePicker({
  request,
  titleId,
  cancelRef,
  theme,
  busy,
  readOnly,
  setBusy,
  onClose,
}: {
  readonly request: Extract<TemplateRequest, { kind: "choose" }>;
  readonly titleId: string;
  readonly cancelRef: RefObject<HTMLButtonElement | null>;
  readonly theme: "light" | "dark";
  readonly busy: boolean;
  readonly readOnly: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly onClose: () => void;
}) {
  const { templates, error, setError, refresh } = useTemplateList();
  const [selectedId, setSelectedId] = useState<string>();
  const [renaming, setRenaming] = useState<string>();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const selected =
    templates?.find((template) => template.id === selectedId) ?? templates?.[0] ?? undefined;
  const preview = useTemplatePreview(selected, theme);

  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await operation();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  const choose = (template: TemplateManifest) =>
    void run(async () => {
      await request.onChoose(template);
      onClose();
    });
  const commitRename = (event: FormEvent) => {
    event.preventDefault();
    if (selected === undefined || renaming === undefined) return;
    const name = normalizeTemplateName(renaming);
    if (name === undefined || name === selected.name) {
      setRenaming(undefined);
      return;
    }
    void run(async () => {
      await renameTemplate(selected.id, name);
      await refresh();
      setRenaming(undefined);
    });
  };
  const confirmDelete = () =>
    selected !== undefined &&
    void run(async () => {
      await deleteTemplate(selected.id);
      setConfirmingDelete(false);
      setSelectedId(undefined);
      await refresh();
    });
  const action = request.purpose === "insert" ? "Insert" : "Create page";

  return (
    <>
      <div className="confirmation-dialog__body">
        <p className="confirmation-dialog__eyebrow">Templates</p>
        <h2 id={titleId}>
          {request.purpose === "insert" ? "Insert template" : "New page from template"}
        </h2>
        {templates !== undefined && templates.length === 0 ? (
          <p className="confirmation-dialog__description">
            No templates yet. Save one with <strong>Page → Save page as template</strong>, or select
            objects and choose <strong>Edit → Save as template</strong>.
          </p>
        ) : (
          <div className="template-dialog__browser">
            <ul className="template-dialog__list" aria-label="Templates">
              {(templates ?? []).map((template) => (
                <li key={template.id}>
                  <button
                    type="button"
                    className="template-dialog__option"
                    aria-pressed={template.id === selected?.id}
                    disabled={busy}
                    onClick={() => {
                      setSelectedId(template.id);
                      setRenaming(undefined);
                      setConfirmingDelete(false);
                    }}
                    onDoubleClick={() => choose(template)}
                  >
                    <span className="template-dialog__title">{template.name}</span>
                    <span className="template-dialog__detail">
                      {template.builtIn === true
                        ? "Starter"
                        : template.scope === "page"
                          ? "Page"
                          : "Selection"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="template-dialog__preview" aria-live="polite">
              {preview === undefined ? (
                <span className="template-dialog__preview-empty">
                  {selected === undefined ? "Loading…" : "Preparing preview…"}
                </span>
              ) : preview === "" ? (
                <span className="template-dialog__preview-empty">Empty template</span>
              ) : (
                <img src={preview} alt={`Preview of ${selected?.name ?? "template"}`} />
              )}
              {selected?.builtIn === true ? (
                <p className="template-dialog__manage template-dialog__starter-note">
                  Built-in starter. Insert it and save your version to customize it.
                </p>
              ) : (
                selected !== undefined && (
                  <div className="template-dialog__manage">
                    {renaming !== undefined ? (
                      <form className="template-dialog__rename" onSubmit={commitRename}>
                        <input
                          aria-label="Template name"
                          value={renaming}
                          maxLength={100}
                          autoFocus
                          disabled={busy}
                          onChange={(event) => setRenaming(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key !== "Escape") return;
                            event.preventDefault();
                            event.stopPropagation();
                            setRenaming(undefined);
                          }}
                        />
                        <button type="submit" disabled={busy}>
                          Save name
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busy || readOnly}
                          onClick={() => setRenaming(selected.name)}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          disabled={busy || readOnly}
                          onClick={() => setConfirmingDelete(true)}
                        >
                          Delete
                        </button>
                      </>
                    )}
                  </div>
                )
              )}
            </div>
          </div>
        )}
        {error !== undefined && (
          <p className="template-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="confirmation-dialog__actions">
        <button ref={cancelRef} type="button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="template-dialog__primary"
          disabled={busy || readOnly || selected === undefined}
          onClick={() => selected !== undefined && choose(selected)}
        >
          {busy ? "Working…" : action}
        </button>
      </div>
      <ConfirmationDialog
        open={confirmingDelete && selected !== undefined && !readOnly}
        title={`Delete “${selected?.name ?? ""}”?`}
        description="Delete this shared template for everyone using the notebook?"
        confirmLabel="Delete template"
        busy={busy}
        onConfirm={confirmDelete}
        onCancel={() => setConfirmingDelete(false)}
      />
    </>
  );
}

/** Renders a template as a small SVG data URL; images are left out of the preview. */
function useTemplatePreview(
  template: TemplateManifest | undefined,
  theme: "light" | "dark",
): string | undefined {
  const [content, setContent] = useState<{ key: string; value: TemplateContent | null }>();
  const key = template === undefined ? undefined : `${template.id}:${template.updatedAt}`;
  useEffect(() => {
    if (template === undefined || key === undefined) return;
    let cancelled = false;
    loadTemplate(template.id).then(
      (value) => !cancelled && setContent({ key, value }),
      () => !cancelled && setContent({ key, value: null }),
    );
    return () => {
      cancelled = true;
    };
  }, [key, template]);
  return useMemo(() => {
    if (content === undefined || content.key !== key) return undefined;
    if (content.value === null || content.value.canvas.length === 0) return "";
    try {
      const { svg } = exportPageToSvg({
        elements: content.value.canvas,
        markdownSources: content.value.markdown,
        theme,
        background: null,
        padding: 24,
      });
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    } catch {
      return "";
    }
  }, [content, key, theme]);
}

function TemplateSaveForm({
  request,
  titleId,
  nameRef,
  cancelRef,
  busy,
  readOnly,
  setBusy,
  onClose,
  onSaved,
}: {
  readonly request: Extract<TemplateRequest, { kind: "save" }>;
  readonly titleId: string;
  readonly nameRef: RefObject<HTMLInputElement | null>;
  readonly cancelRef: RefObject<HTMLButtonElement | null>;
  readonly busy: boolean;
  readonly readOnly: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly onClose: () => void;
  readonly onSaved?: (template: TemplateManifest, replaced: boolean) => void;
}) {
  const { templates: allTemplates, error, setError } = useTemplateList();
  // Starters are read-only and may share a name with a project template.
  const templates = allTemplates?.filter((template) => template.builtIn !== true);
  const [name, setName] = useState(request.defaultName);
  const [replaceId, setReplaceId] = useState("");
  const [confirmReplace, setConfirmReplace] = useState(false);
  const normalized = normalizeTemplateName(name);
  const clash =
    replaceId === "" && normalized !== undefined
      ? templates?.find(
          (template) => template.name.toLocaleLowerCase() === normalized.toLocaleLowerCase(),
        )
      : undefined;
  const save = async () => {
    if (normalized === undefined || clash !== undefined || readOnly || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const saved = await saveTemplate({
        ...request.content,
        name: normalized,
        ...(replaceId === "" ? {} : { replaceId }),
      });
      onSaved?.(saved, replaceId !== "");
      setConfirmReplace(false);
      onClose();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  const objectCount = request.content.canvas.length;
  const form = (
    <form
      className="template-dialog__form"
      onSubmit={(event) => {
        event.preventDefault();
        if (normalized === undefined || clash !== undefined || readOnly || busy) return;
        if (replaceId === "") void save();
        else setConfirmReplace(true);
      }}
    >
      <div className="confirmation-dialog__body">
        <p className="confirmation-dialog__eyebrow">Templates</p>
        <h2 id={titleId}>
          {request.content.scope === "page"
            ? "Save page as template"
            : "Save selection as template"}
        </h2>
        <p className="confirmation-dialog__description">
          {objectCount} {objectCount === 1 ? "object" : "objects"}. Templates are shared with
          everyone using this notebook. Use <code>{"{{date}}"}</code> and <code>{"{{title}}"}</code>{" "}
          in text to fill in the date and page title on insert.
        </p>
        <label className="template-dialog__field">
          <span>Save as</span>
          <Dropdown
            ariaLabel="Save as"
            value={replaceId}
            disabled={busy}
            options={[
              { value: "", label: "New template" },
              ...(templates ?? []).map((template) => ({
                value: template.id,
                label: `Replace “${template.name}”`,
              })),
            ]}
            onChange={(id) => {
              setReplaceId(id);
              const target = templates?.find((template) => template.id === id);
              if (target !== undefined) setName(target.name);
            }}
          />
        </label>
        <label className="template-dialog__field">
          <span>Name</span>
          <input
            ref={nameRef}
            value={name}
            maxLength={100}
            disabled={busy}
            aria-invalid={clash !== undefined}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {clash !== undefined && (
          <p className="template-dialog__error" role="status">
            A template named “{clash.name}” exists. Choose another name or replace it.
          </p>
        )}
        {error !== undefined && (
          <p className="template-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="confirmation-dialog__actions">
        <button ref={cancelRef} type="button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          type="submit"
          className="template-dialog__primary"
          disabled={busy || readOnly || normalized === undefined || clash !== undefined}
        >
          {busy ? "Saving…" : replaceId === "" ? "Save template" : "Replace template"}
        </button>
      </div>
    </form>
  );
  return (
    <>
      {form}
      <ConfirmationDialog
        open={confirmReplace && !readOnly}
        title="Replace template?"
        description={`Replace “${templates?.find((template) => template.id === replaceId)?.name ?? name}” for everyone using the notebook?`}
        confirmLabel="Replace template"
        busy={busy}
        onConfirm={() => void save()}
        onCancel={() => setConfirmReplace(false)}
      />
    </>
  );
}

function TemplateGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="3.5" y="3.5" width="12" height="14" rx="1.5" strokeDasharray="2.4 1.8" />
        <rect x="8.5" y="7" width="12" height="13.5" rx="1.5" />
        <path d="M11.5 11h6M11.5 14h6M11.5 17h3.5" />
      </g>
    </svg>
  );
}
