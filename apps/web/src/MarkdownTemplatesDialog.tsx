import {
  MARKDOWN_TEMPLATE_BODY_MAX,
  MARKDOWN_TEMPLATE_MAX,
  MARKDOWN_TEMPLATE_NAME_MAX,
  markdownTemplateProblems,
  type MarkdownTemplate,
} from "@squillpad/core-model";
import { randomId } from "@squillpad/ui";
import { useId, useRef, useState } from "react";

import { ConfirmationDialog } from "./ConfirmationDialog";
import { useModalDialog } from "./useModalDialog";

export interface MarkdownTemplatesDialogProps {
  readonly open: boolean;
  readonly templates: readonly MarkdownTemplate[];
  readonly onSave: (template: MarkdownTemplate) => void;
  readonly onDelete: (templateId: string) => void;
  readonly onClose: () => void;
}

type Confirm =
  | { readonly kind: "discard"; readonly then: () => void }
  | { readonly kind: "delete"; readonly template: MarkdownTemplate };

const normalized = (template: MarkdownTemplate): MarkdownTemplate => ({
  ...template,
  name: template.name.trim(),
});

/** Manages the project's Markdown templates, which the slash menu inserts inline. */
export function MarkdownTemplatesDialog({
  open,
  templates,
  onSave,
  onDelete,
  onClose,
}: MarkdownTemplatesDialogProps) {
  const titleId = useId();
  const fieldId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<MarkdownTemplate>();
  const [saved, setSaved] = useState<MarkdownTemplate>();
  const [confirm, setConfirm] = useState<Confirm>();
  const dirty = draft !== undefined && JSON.stringify(draft) !== JSON.stringify(saved);
  const guard = (then: () => void) => (dirty ? setConfirm({ kind: "discard", then }) : then());
  const close = () =>
    guard(() => {
      setDraft(undefined);
      setSaved(undefined);
      onClose();
    });
  const modal = useModalDialog({
    open,
    busy: confirm !== undefined,
    onDismiss: close,
    initialFocusRef: closeRef,
  });
  if (!modal.visible) return null;

  const select = (template: MarkdownTemplate | undefined) =>
    guard(() => {
      setDraft(template);
      setSaved(template);
    });
  const problems =
    draft === undefined ? [] : markdownTemplateProblems(normalized(draft), templates);
  const isNew = draft !== undefined && !templates.some((item) => item.id === draft.id);

  return (
    <>
      <dialog
        ref={modal.dialogRef}
        className="card-template-dialog card-template-manager markdown-template-manager"
        data-dialog-phase={modal.phase}
        aria-labelledby={titleId}
        style={modal.originStyle}
        {...modal.dialogProps}
      >
        <header className="card-template-dialog__header">
          <div>
            <p className="card-template-eyebrow">Project</p>
            <h2 id={titleId}>Markdown templates</h2>
            <p className="card-template-muted">
              Type <code>/</code> and a template&apos;s name in any text box to insert it where the
              caret is. Templates are shared by every page in this project.
            </p>
          </div>
          <button ref={closeRef} type="button" onClick={close}>
            Close
          </button>
        </header>
        <div className="card-template-manager__body">
          <nav className="card-template-manager__list" aria-label="Markdown templates">
            <button
              type="button"
              className="card-template-primary"
              disabled={templates.length >= MARKDOWN_TEMPLATE_MAX}
              onClick={() => select({ id: randomId(), name: "", body: "" })}
            >
              New template
            </button>
            {templates.length === 0 && (
              <p className="card-template-muted">No Markdown templates yet.</p>
            )}
            <ul>
              {templates.map((template) => (
                <li key={template.id}>
                  <button
                    type="button"
                    aria-current={draft?.id === template.id ? "true" : undefined}
                    onClick={() => select(template)}
                  >
                    <span>{template.name}</span>
                    <small>{firstLine(template.body)}</small>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          {draft === undefined ? (
            <p className="card-template-manager__empty card-template-muted">
              Choose a template to edit, or create a new one.
            </p>
          ) : (
            <div className="card-template-editor">
              <fieldset className="card-template-section">
                <legend>Template</legend>
                <div className="card-template-grid">
                  <label htmlFor={`${fieldId}-name`}>Name</label>
                  <input
                    id={`${fieldId}-name`}
                    type="text"
                    maxLength={MARKDOWN_TEMPLATE_NAME_MAX}
                    value={draft.name}
                    placeholder="Meeting notes"
                    onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
                  />
                </div>
                <label className="markdown-template-body" htmlFor={`${fieldId}-body`}>
                  <span>Markdown</span>
                  <textarea
                    id={`${fieldId}-body`}
                    spellCheck={false}
                    maxLength={MARKDOWN_TEMPLATE_BODY_MAX}
                    value={draft.body}
                    placeholder={"## Meeting {{date}}\n\n- {{cursor}}"}
                    aria-describedby={`${fieldId}-hint`}
                    onChange={(event) => setDraft({ ...draft, body: event.currentTarget.value })}
                  />
                </label>
                <p id={`${fieldId}-hint`} className="card-template-muted">
                  <code>{"{{cursor}}"}</code> sets where the caret lands; <code>{"{{date}}"}</code>{" "}
                  and <code>{"{{title}}"}</code> become today&apos;s date and the page title.
                </p>
              </fieldset>
            </div>
          )}
        </div>
        {draft !== undefined && (
          <footer className="card-template-dialog__actions">
            <div className="card-template-problems" aria-live="polite">
              {problems.length > 0 && (
                <ul>
                  {problems.map((problem) => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              )}
            </div>
            {!isNew && (
              <button
                type="button"
                className="is-danger"
                onClick={() => setConfirm({ kind: "delete", template: draft })}
              >
                Delete template
              </button>
            )}
            <button type="button" disabled={!dirty} onClick={() => setDraft(saved)}>
              {isNew ? "Discard" : "Revert"}
            </button>
            <button
              type="button"
              className="card-template-primary"
              disabled={!dirty || problems.length > 0}
              onClick={() => {
                const template = normalized(draft);
                onSave(template);
                setDraft(template);
                setSaved(template);
              }}
            >
              {isNew ? "Create template" : "Save changes"}
            </button>
          </footer>
        )}
      </dialog>
      <ConfirmationDialog
        open={confirm?.kind === "discard"}
        title="Discard template changes?"
        description="Your unsaved changes to this Markdown template will be lost."
        confirmLabel="Discard changes"
        onCancel={() => setConfirm(undefined)}
        onConfirm={() => {
          const then = confirm?.kind === "discard" ? confirm.then : undefined;
          setConfirm(undefined);
          setSaved(draft);
          then?.();
        }}
      />
      <ConfirmationDialog
        open={confirm?.kind === "delete"}
        title="Delete Markdown template?"
        description={
          <>
            <strong>{confirm?.kind === "delete" ? confirm.template.name : ""}</strong> will no
            longer be offered in the slash menu. Text already inserted from it stays as it is.
          </>
        }
        confirmLabel="Delete template"
        onCancel={() => setConfirm(undefined)}
        onConfirm={() => {
          if (confirm?.kind === "delete") onDelete(confirm.template.id);
          setConfirm(undefined);
          setDraft(undefined);
          setSaved(undefined);
        }}
      />
    </>
  );
}

function firstLine(body: string): string {
  const line = body.split("\n").find((text) => text.trim().length > 0) ?? "";
  return line.length === 0 ? "Empty" : line.trim();
}
