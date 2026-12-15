import {
  BOARD_CARD_PRIORITIES,
  cardBuiltinRequirement,
  cardTemplateDraftViolations,
  createCardTemplateDraft,
  isBoardDate,
  localIsoDate,
  orderedBoardLabels,
  type BoardCardPriority,
  type CardBuiltinField,
  type CardTemplate,
  type CardTemplateDraft,
} from "@squillpad/core-model";
import type { KanbanCardTemplateRequest, KanbanCardTemplateResult } from "@squillpad/ui";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import {
  ColorSwatches,
  FieldValueInput,
  NumberInput,
  PRIORITY_NAMES,
  ToggleChoices,
} from "./CardTemplateControls";
import { useModalDialog } from "./useModalDialog";

export interface CardTemplateFormDialogProps {
  /** The pending request; the dialog is open while there is one. */
  readonly request: KanbanCardTemplateRequest | undefined;
  /** The live project templates; the form follows edits to its template. */
  readonly templates: readonly CardTemplate[];
  /** Names offered for a free-text assignee. */
  readonly assignees: readonly string[];
  readonly onSubmit: (result: KanbanCardTemplateResult) => void;
  readonly onCancel: () => void;
}

/** The form for a new card made from a card template. */
export function CardTemplateFormDialog({
  request,
  templates,
  assignees,
  onSubmit,
  onCancel,
}: CardTemplateFormDialogProps) {
  const titleId = useId();
  const titleInputRef = useRef<HTMLInputElement>(null);
  const open = request !== undefined;
  // Keeps showing the last request while the dialog animates closed.
  const [shown, setShown] = useState(request);
  const [draft, setDraft] = useState(() =>
    request === undefined ? undefined : createCardTemplateDraft(request.template, localIsoDate()),
  );
  // A new request starts a fresh draft in the same render, so the dialog mounts complete.
  if (request !== undefined && request !== shown) {
    setShown(request);
    setDraft(createCardTemplateDraft(request.template, localIsoDate()));
  }
  const template =
    shown === undefined
      ? undefined
      : (templates.find((item) => item.id === shown.template.id) ?? shown.template);
  const modal = useModalDialog({
    open,
    onDismiss: onCancel,
    initialFocusRef: titleInputRef,
  });

  // A template deleted while its form is open cancels the form.
  useEffect(() => {
    if (request !== undefined && !templates.some((item) => item.id === request.template.id)) {
      onCancel();
    }
  }, [onCancel, request, templates]);

  if (!modal.visible || shown === undefined || template === undefined || draft === undefined) {
    return null;
  }
  const problems = cardTemplateDraftViolations(shown.board, shown.columnId, template, draft);
  const set = <Key extends keyof CardTemplateDraft>(key: Key, value: CardTemplateDraft[Key]) =>
    setDraft((current) => {
      if (current === undefined) return current;
      const { [key]: _previous, ...rest } = current;
      return (value === undefined ? rest : { ...rest, [key]: value }) as CardTemplateDraft;
    });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (problems.length > 0 || !open) return;
    onSubmit({ template, draft: { ...draft, title: draft.title.trim() } });
  };
  const visible = (field: CardBuiltinField) => cardBuiltinRequirement(template, field) !== "hidden";
  const fieldLabel = (text: string, required: boolean) => (
    <>
      {text}
      {required && (
        <span className="card-template-required" aria-label="required">
          {" "}
          *
        </span>
      )}
    </>
  );
  const row = (field: CardBuiltinField, label: string, control: ReactNode) =>
    visible(field) ? (
      <div className="card-template-form__row" key={field}>
        <label htmlFor={`${titleId}-${field}`}>
          {fieldLabel(label, cardBuiltinRequirement(template, field) === "required")}
        </label>
        {control}
      </div>
    ) : null;

  const { assignee, priority } = template.builtins;
  const labelChoices = labelChoicesFor(template, shown.board);
  const allowedPriorities = priority?.allowed ?? BOARD_CARD_PRIORITIES;

  return (
    <dialog
      ref={modal.dialogRef}
      className="card-template-dialog card-template-form"
      data-dialog-phase={modal.phase}
      aria-labelledby={titleId}
      style={modal.originStyle}
      {...modal.dialogProps}
    >
      <form onSubmit={submit} noValidate>
        <header className="card-template-dialog__header">
          <div>
            <p className="card-template-eyebrow">New card from template</p>
            <h2 id={titleId}>{template.name}</h2>
            {template.description !== undefined && template.description.length > 0 && (
              <p className="card-template-muted">{template.description}</p>
            )}
          </div>
        </header>
        <div className="card-template-form__fields">
          <div className="card-template-form__row">
            <label htmlFor={`${titleId}-title`}>{fieldLabel("Title", true)}</label>
            <input
              ref={titleInputRef}
              id={`${titleId}-title`}
              type="text"
              maxLength={1000}
              value={draft.title}
              onChange={(event) => set("title", event.currentTarget.value)}
            />
          </div>
          {row(
            "due",
            "Due date",
            <input
              id={`${titleId}-due`}
              type="date"
              value={draft.due ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                set("due", isBoardDate(value) ? value : undefined);
              }}
            />,
          )}
          {row(
            "priority",
            "Priority",
            <select
              id={`${titleId}-priority`}
              value={draft.priority ?? ""}
              onChange={(event) =>
                set("priority", (event.currentTarget.value || undefined) as BoardCardPriority)
              }
            >
              <option value="">None</option>
              {allowedPriorities.map((item) => (
                <option key={item} value={item}>
                  {PRIORITY_NAMES[item]}
                </option>
              ))}
            </select>,
          )}
          {row(
            "labels",
            "Labels",
            <ToggleChoices
              label="Labels"
              choices={labelChoices}
              chosen={new Set(draft.labels.map((name) => name.toLocaleLowerCase("en")))}
              onToggle={(key) => {
                const choice = labelChoices.find((item) => item.key === key)!;
                const has = draft.labels.some((name) => name.toLocaleLowerCase("en") === key);
                set(
                  "labels",
                  has
                    ? draft.labels.filter((name) => name.toLocaleLowerCase("en") !== key)
                    : [...draft.labels, choice.name],
                );
              }}
            />,
          )}
          {row(
            "assignee",
            "Assignee",
            assignee?.allowed !== undefined ? (
              <select
                id={`${titleId}-assignee`}
                value={draft.assignee ?? ""}
                onChange={(event) => set("assignee", event.currentTarget.value || undefined)}
              >
                <option value="">Unassigned</option>
                {assignee.allowed.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <input
                  id={`${titleId}-assignee`}
                  type="text"
                  maxLength={100}
                  list={`${titleId}-assignees`}
                  value={draft.assignee ?? ""}
                  onChange={(event) => set("assignee", event.currentTarget.value || undefined)}
                />
                <datalist id={`${titleId}-assignees`}>
                  {assignees.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </>
            ),
          )}
          {row(
            "estimate",
            "Estimate",
            <NumberInput
              id={`${titleId}-estimate`}
              value={draft.estimate}
              min={0}
              max={9999}
              onChange={(value) => set("estimate", value)}
            />,
          )}
          {row(
            "checklist",
            "Checklist",
            <textarea
              id={`${titleId}-checklist`}
              rows={3}
              placeholder="One item per line"
              value={draft.checklist.join("\n")}
              onChange={(event) => set("checklist", event.currentTarget.value.split("\n"))}
            />,
          )}
          {row(
            "color",
            "Accent color",
            <ColorSwatches
              label="Accent color"
              value={draft.color}
              clearable
              onChange={(color) => set("color", color)}
            />,
          )}
          {row(
            "notes",
            "Notes",
            <textarea
              id={`${titleId}-notes`}
              rows={4}
              placeholder="Markdown notes"
              value={draft.notes}
              onChange={(event) => set("notes", event.currentTarget.value)}
            />,
          )}
          {template.fields.map((field) => (
            <div className="card-template-form__row" key={field.id}>
              <label htmlFor={`${titleId}-field-${field.id}`}>
                {fieldLabel(field.name, field.required === true)}
              </label>
              <FieldValueInput
                id={`${titleId}-field-${field.id}`}
                field={field}
                value={draft.fields[field.id]}
                onChange={(value) => {
                  const { [field.id]: _previous, ...others } = draft.fields;
                  set("fields", value === undefined ? others : { ...others, [field.id]: value });
                }}
              />
            </div>
          ))}
        </div>
        <div className="card-template-problems" aria-live="polite">
          {problems.length > 0 && (
            <>
              <p>Before creating this card:</p>
              <ul>
                {problems.map((problem) => (
                  <li key={problem.key}>{problem.message}</li>
                ))}
              </ul>
            </>
          )}
        </div>
        <footer className="card-template-dialog__actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="submit"
            className="card-template-primary"
            disabled={problems.length > 0}
            title={problems.length > 0 ? problems[0]!.message : undefined}
          >
            Create card
          </button>
        </footer>
      </form>
    </dialog>
  );
}

/** Template labels, then the board's other labels unless the template restricts them. */
function labelChoicesFor(
  template: CardTemplate,
  board: KanbanCardTemplateRequest["board"],
): { readonly key: string; readonly name: string; readonly color: string }[] {
  const choices = new Map<string, { key: string; name: string; color: string }>();
  for (const option of template.builtins.labels?.options ?? []) {
    const key = option.name.trim().toLocaleLowerCase("en");
    choices.set(key, { key, name: option.name.trim(), color: option.color });
  }
  if (template.builtins.labels?.restrict !== true) {
    for (const [, label] of orderedBoardLabels(board)) {
      const key = label.name.trim().toLocaleLowerCase("en");
      if (key.length > 0 && !choices.has(key)) {
        choices.set(key, { key, name: label.name.trim(), color: label.color });
      }
    }
  }
  return [...choices.values()];
}
