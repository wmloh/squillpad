import {
  BOARD_CARD_PRIORITIES,
  CARD_BUILTIN_FIELDS,
  CARD_BUILTIN_NAMES,
  CARD_FIELD_OPTION_MAX,
  CARD_RULE_CONDITION_MAX,
  CARD_RULE_OPERATORS,
  CARD_TEMPLATE_FIELD_MAX,
  CARD_TEMPLATE_LIST_MAX,
  CARD_TEMPLATE_MAX,
  CARD_TEMPLATE_RULE_MAX,
  cardFieldSubject,
  cardRuleSubjectKind,
  cardSubjectFieldId,
  cardTemplateProblems,
  type BoardCardPriority,
  type CardBuiltinField,
  type CardBuiltinRequirement,
  type CardFieldType,
  type CardRuleCondition,
  type CardRuleOperator,
  type CardTemplate,
  type CardTemplateBuiltins,
  type CardTemplateField,
  type CardTemplateRule,
} from "@squillpad/core-model";
import { BOARD_COLOR_PALETTE, randomId } from "@squillpad/ui";
import { useId, useRef, useState, type ReactNode } from "react";

import { ColorSwatches, FieldValueInput, NumberInput, ToggleChoices } from "./CardTemplateControls";
import { ConfirmationDialog } from "./ConfirmationDialog";
import { Dropdown } from "./Dropdown";
import { useModalDialog } from "./useModalDialog";

export interface CardTemplatesDialogProps {
  readonly open: boolean;
  readonly templates: readonly CardTemplate[];
  readonly onSave: (template: CardTemplate) => void;
  readonly onDelete: (templateId: string) => void;
  readonly onClose: () => void;
}

const FIELD_TYPE_NAMES: Readonly<Record<CardFieldType, string>> = {
  single: "Single choice",
  multi: "Multiple choice",
  text: "Text",
  number: "Number",
};

const REQUIREMENT_NAMES: Readonly<Record<CardBuiltinRequirement, string>> = {
  required: "Required",
  optional: "Optional",
  hidden: "Hidden",
};

const OPERATOR_NAMES: Readonly<Record<CardRuleOperator, string>> = {
  is: "is",
  "is-not": "is not",
  contains: "includes",
  "not-contains": "does not include",
  empty: "is empty",
  "not-empty": "is set",
  "at-least": "is at least",
  "at-most": "is at most",
};

/** Setting changes; an undefined value removes that setting. */
type Patch<T> = { readonly [Key in keyof T]?: T[Key] | undefined };

type Confirm =
  | { readonly kind: "discard"; readonly then: () => void }
  | { readonly kind: "delete"; readonly template: CardTemplate };

function blankTemplate(): CardTemplate {
  return { id: randomId(), name: "", builtins: {}, fields: [], rules: [] };
}

/** Manages the project's card templates: their fields, defaults, allowed values and rules. */
export function CardTemplatesDialog({
  open,
  templates,
  onSave,
  onDelete,
  onClose,
}: CardTemplatesDialogProps) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<CardTemplate>();
  const [saved, setSaved] = useState<CardTemplate>();
  const [confirm, setConfirm] = useState<Confirm>();
  // Remounts the editor when a revert restores values that inputs only read on mount.
  const [revision, setRevision] = useState(0);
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

  const select = (template: CardTemplate | undefined) =>
    guard(() => {
      setDraft(template);
      setSaved(template);
    });
  const problems = draft === undefined ? [] : cardTemplateProblems(normalized(draft), templates);
  const isNew = draft !== undefined && !templates.some((item) => item.id === draft.id);

  return (
    <>
      <dialog
        ref={modal.dialogRef}
        className="card-template-dialog card-template-manager"
        data-dialog-phase={modal.phase}
        aria-labelledby={titleId}
        style={modal.originStyle}
        {...modal.dialogProps}
      >
        <header className="card-template-dialog__header">
          <div>
            <p className="card-template-eyebrow">Project</p>
            <h2 id={titleId}>Card templates</h2>
            <p className="card-template-muted">
              Templates are shared by every board in this project. Cards made from a template follow
              its required fields, allowed values and rules.
            </p>
          </div>
          <button ref={closeRef} type="button" onClick={close}>
            Close
          </button>
        </header>
        <div className="card-template-manager__body">
          <nav className="card-template-manager__list" aria-label="Card templates">
            <button
              type="button"
              className="card-template-primary"
              disabled={templates.length >= CARD_TEMPLATE_MAX}
              onClick={() => select(blankTemplate())}
            >
              New template
            </button>
            {templates.length === 0 && (
              <p className="card-template-muted">No card templates yet.</p>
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
                    <small>
                      {template.fields.length} {template.fields.length === 1 ? "field" : "fields"} ·{" "}
                      {template.rules.length} {template.rules.length === 1 ? "rule" : "rules"}
                    </small>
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
            <TemplateEditor key={`${draft.id}:${revision}`} template={draft} onChange={setDraft} />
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
            <button
              type="button"
              disabled={!dirty}
              onClick={() => {
                setDraft(saved);
                setRevision((current) => current + 1);
              }}
            >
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
        description="Your unsaved changes to this card template will be lost."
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
        title="Delete card template?"
        description={
          <>
            <strong>{confirm?.kind === "delete" ? confirm.template.name : ""}</strong> will no
            longer be offered for new cards. Cards made from it keep their values and show its
            fields as read-only.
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

/** Trims names and drops empty optional values, so saving stores a clean template. */
function normalized(template: CardTemplate): CardTemplate {
  const text = (value: string | undefined) =>
    value === undefined || value.trim().length === 0 ? undefined : value.trim();
  const description = text(template.description);
  const title =
    template.title === undefined || template.title.length === 0 ? undefined : template.title;
  const { description: _description, title: _title, ...rest } = template;
  return {
    ...rest,
    name: template.name.trim(),
    ...(description === undefined ? {} : { description }),
    ...(title === undefined ? {} : { title }),
    fields: template.fields.map((field) => ({
      ...field,
      name: field.name.trim(),
      ...(field.options === undefined
        ? {}
        : { options: field.options.map((option) => ({ ...option, name: option.name.trim() })) }),
    })),
    rules: template.rules.map((rule) => {
      const message = text(rule.message);
      const { message: _message, ...ruleRest } = rule;
      return message === undefined ? ruleRest : { ...ruleRest, message };
    }),
  };
}

function TemplateEditor({
  template,
  onChange,
}: {
  readonly template: CardTemplate;
  readonly onChange: (template: CardTemplate) => void;
}) {
  const id = useId();
  const set = <Key extends keyof CardTemplate>(key: Key, value: CardTemplate[Key] | undefined) => {
    const { [key]: _previous, ...rest } = template;
    onChange((value === undefined ? rest : { ...rest, [key]: value }) as CardTemplate);
  };
  return (
    <div className="card-template-editor">
      <fieldset className="card-template-section">
        <legend>Template</legend>
        <div className="card-template-grid">
          <label htmlFor={`${id}-name`}>Name</label>
          <input
            id={`${id}-name`}
            type="text"
            maxLength={80}
            value={template.name}
            placeholder="Bug report"
            onChange={(event) => set("name", event.currentTarget.value)}
          />
          <label htmlFor={`${id}-description`}>Description</label>
          <input
            id={`${id}-description`}
            type="text"
            maxLength={1000}
            value={template.description ?? ""}
            placeholder="Shown when choosing a template"
            onChange={(event) => set("description", event.currentTarget.value || undefined)}
          />
          <label htmlFor={`${id}-title`}>Card title</label>
          <input
            id={`${id}-title`}
            type="text"
            maxLength={1000}
            value={template.title ?? ""}
            placeholder="Starting title, such as Bug: or Standup {{date}}"
            onChange={(event) => set("title", event.currentTarget.value || undefined)}
          />
        </div>
      </fieldset>
      <BuiltinSettings
        builtins={template.builtins}
        onChange={(builtins) => set("builtins", builtins)}
      />
      <FieldSettings
        fields={template.fields}
        onChange={(fields) => onChange({ ...template, fields })}
      />
      <RuleSettings template={template} onChange={(rules) => onChange({ ...template, rules })} />
    </div>
  );
}

function BuiltinSettings({
  builtins,
  onChange,
}: {
  readonly builtins: CardTemplateBuiltins;
  readonly onChange: (builtins: CardTemplateBuiltins) => void;
}) {
  const id = useId();
  const update = <Field extends CardBuiltinField>(
    field: Field,
    patch: Patch<NonNullable<CardTemplateBuiltins[Field]>>,
  ) => {
    const current = { requirement: "optional" as const, ...builtins[field] };
    const merged = Object.fromEntries(
      Object.entries({ ...current, ...patch }).filter(([, value]) => value !== undefined),
    ) as unknown as NonNullable<CardTemplateBuiltins[Field]>;
    const { [field]: _previous, ...rest } = builtins;
    // An optional field without settings is the same as no entry.
    onChange(
      Object.keys(merged).length === 1 && merged.requirement === "optional"
        ? rest
        : { ...rest, [field]: merged },
    );
  };
  const settings: Record<CardBuiltinField, ReactNode> = {
    due: (
      <label className="card-template-inline">
        <span>Due in</span>
        <NumberInput
          label="Default due date, in days from creation"
          value={builtins.due?.offsetDays}
          min={-3650}
          max={3650}
          step="1"
          placeholder="—"
          onChange={(value) =>
            update("due", { offsetDays: value === undefined ? undefined : Math.round(value) })
          }
        />
        <span>days</span>
      </label>
    ),
    priority: (
      <div className="card-template-stack">
        <label className="card-template-inline">
          <span>Default</span>
          <Dropdown<BoardCardPriority | "">
            ariaLabel="Default priority"
            value={builtins.priority?.default ?? ""}
            options={[
              { value: "", label: "None" },
              ...BOARD_CARD_PRIORITIES.map((priority) => ({
                value: priority,
                label: priority,
              })),
            ]}
            onChange={(value) => update("priority", { default: value || undefined })}
          />
        </label>
        <div className="card-template-inline">
          <span>Allowed</span>
          <ToggleChoices
            label="Allowed priorities"
            choices={BOARD_CARD_PRIORITIES.map((priority) => ({
              key: priority,
              name: priority,
            }))}
            chosen={new Set(builtins.priority?.allowed ?? BOARD_CARD_PRIORITIES)}
            onToggle={(key) => {
              const current = builtins.priority?.allowed ?? BOARD_CARD_PRIORITIES;
              const next = current.includes(key as BoardCardPriority)
                ? current.filter((item) => item !== key)
                : BOARD_CARD_PRIORITIES.filter((item) => item === key || current.includes(item));
              update("priority", {
                allowed: next.length === BOARD_CARD_PRIORITIES.length ? undefined : next,
              });
            }}
          />
        </div>
      </div>
    ),
    labels: <LabelSettings builtins={builtins} update={(patch) => update("labels", patch)} />,
    assignee: (
      <div className="card-template-stack">
        <label className="card-template-inline">
          <span>Default</span>
          <input
            type="text"
            maxLength={100}
            value={builtins.assignee?.default ?? ""}
            onChange={(event) =>
              update("assignee", { default: event.currentTarget.value.trim() || undefined })
            }
          />
        </label>
        <label className="card-template-inline">
          <span>Only</span>
          <input
            type="text"
            placeholder="Anyone; or names separated by commas"
            defaultValue={builtins.assignee?.allowed?.join(", ") ?? ""}
            onBlur={(event) => {
              const names = [
                ...new Set(
                  event.currentTarget.value
                    .split(",")
                    .map((name) => name.trim())
                    .filter(Boolean),
                ),
              ].slice(0, CARD_TEMPLATE_LIST_MAX);
              update("assignee", { allowed: names.length === 0 ? undefined : names });
            }}
          />
        </label>
      </div>
    ),
    checklist: (
      <textarea
        aria-label="Default checklist items, one per line"
        rows={2}
        placeholder="Default items, one per line"
        defaultValue={builtins.checklist?.default?.join("\n") ?? ""}
        onBlur={(event) => {
          const items = event.currentTarget.value
            .split("\n")
            .map((item) => item.trim())
            .filter(Boolean)
            .slice(0, CARD_TEMPLATE_LIST_MAX);
          update("checklist", { default: items.length === 0 ? undefined : items });
        }}
      />
    ),
    estimate: (
      <label className="card-template-inline">
        <span>Default</span>
        <Dropdown
          ariaLabel="Default effort"
          value={String(builtins.estimate?.default ?? "")}
          options={[
            { value: "", label: "None" },
            ...BOARD_CARD_PRIORITIES.map((value) => ({ value, label: value })),
          ]}
          onChange={(value) =>
            update("estimate", { default: value === "" ? undefined : Number(value) })
          }
        />
      </label>
    ),
    color: (
      <ColorSwatches
        label="Default accent color"
        value={builtins.color?.default}
        clearable
        onChange={(color) => update("color", { default: color })}
      />
    ),
    notes: (
      <textarea
        aria-label="Default notes"
        rows={2}
        placeholder="Default Markdown notes"
        value={builtins.notes?.default ?? ""}
        onChange={(event) => update("notes", { default: event.currentTarget.value || undefined })}
      />
    ),
  };
  return (
    <fieldset className="card-template-section">
      <legend>Built-in details</legend>
      <div className="card-template-builtins">
        {CARD_BUILTIN_FIELDS.map((field) => (
          <div key={field} className="card-template-builtin" data-builtin-field={field}>
            <label htmlFor={`${id}-${field}`}>{CARD_BUILTIN_NAMES[field]}</label>
            <Dropdown<CardBuiltinRequirement>
              id={`${id}-${field}`}
              value={builtins[field]?.requirement ?? "optional"}
              options={(["optional", "required", "hidden"] as const).map((requirement) => ({
                value: requirement,
                label: REQUIREMENT_NAMES[requirement],
              }))}
              onChange={(requirement) => update(field, { requirement })}
            />
            <div className="card-template-builtin__settings">{settings[field]}</div>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

function LabelSettings({
  builtins,
  update,
}: {
  readonly builtins: CardTemplateBuiltins;
  readonly update: (patch: Patch<NonNullable<CardTemplateBuiltins["labels"]>>) => void;
}) {
  const options = builtins.labels?.options ?? [];
  const defaults = builtins.labels?.default ?? [];
  const setOptions = (next: typeof options, nextDefaults = defaults) =>
    update({
      options: next.length === 0 ? undefined : next,
      default: nextDefaults.length === 0 ? undefined : nextDefaults,
      ...(next.length === 0 ? { restrict: undefined } : {}),
    });
  return (
    <div className="card-template-stack">
      {options.map((option, index) => {
        const isDefault = defaults.includes(option.name);
        return (
          <div key={index} className="card-template-inline">
            <input
              type="text"
              aria-label={`Label ${index + 1} name`}
              maxLength={40}
              value={option.name}
              onChange={(event) => {
                const name = event.currentTarget.value;
                setOptions(
                  options.map((item, position) => (position === index ? { ...item, name } : item)),
                  defaults.map((item) => (item === option.name ? name : item)),
                );
              }}
            />
            <Dropdown
              ariaLabel={`Label ${index + 1} color`}
              value={option.color}
              options={BOARD_COLOR_PALETTE.map((color) => ({
                value: color,
                label: color,
                swatch: color,
              }))}
              onChange={(color) =>
                setOptions(
                  options.map((item, position) => (position === index ? { ...item, color } : item)),
                )
              }
            />
            <label className="card-template-check">
              <input
                type="checkbox"
                checked={isDefault}
                onChange={() =>
                  setOptions(
                    options,
                    isDefault
                      ? defaults.filter((item) => item !== option.name)
                      : [...defaults, option.name],
                  )
                }
              />
              Default
            </label>
            <button
              type="button"
              aria-label={`Remove label ${option.name || index + 1}`}
              onClick={() =>
                setOptions(
                  options.filter((_, position) => position !== index),
                  defaults.filter((item) => item !== option.name),
                )
              }
            >
              ×
            </button>
          </div>
        );
      })}
      <div className="card-template-inline">
        <button
          type="button"
          disabled={options.length >= CARD_TEMPLATE_LIST_MAX}
          onClick={() =>
            setOptions([
              ...options,
              {
                name: "",
                color: BOARD_COLOR_PALETTE[options.length % BOARD_COLOR_PALETTE.length]!,
              },
            ])
          }
        >
          Add label
        </button>
        <label className="card-template-check">
          <input
            type="checkbox"
            checked={builtins.labels?.restrict === true}
            disabled={options.length === 0}
            onChange={(event) =>
              update({ restrict: event.currentTarget.checked ? true : undefined })
            }
          />
          Only these labels
        </label>
      </div>
    </div>
  );
}

function FieldSettings({
  fields,
  onChange,
}: {
  readonly fields: readonly CardTemplateField[];
  readonly onChange: (fields: readonly CardTemplateField[]) => void;
}) {
  const id = useId();
  const replace = (index: number, field: CardTemplateField) =>
    onChange(fields.map((item, position) => (position === index ? field : item)));
  const move = (index: number, step: number) => {
    const next = [...fields];
    const [moved] = next.splice(index, 1);
    next.splice(index + step, 0, moved!);
    onChange(next);
  };
  return (
    <fieldset className="card-template-section">
      <legend>Custom fields</legend>
      {fields.length === 0 && (
        <p className="card-template-muted">
          Add choices, text or numbers that cards made from this template carry.
        </p>
      )}
      {fields.map((field, index) => {
        const choice = field.type === "single" || field.type === "multi";
        const without = <Key extends keyof CardTemplateField>(key: Key) => {
          const { [key]: _removed, ...rest } = field;
          return rest as CardTemplateField;
        };
        return (
          <div key={field.id} className="card-template-field" data-template-field={index}>
            <div className="card-template-inline">
              <input
                type="text"
                aria-label={`Field ${index + 1} name`}
                placeholder="Field name"
                maxLength={80}
                value={field.name}
                onChange={(event) => replace(index, { ...field, name: event.currentTarget.value })}
              />
              <Dropdown<CardFieldType>
                ariaLabel={`Field ${index + 1} type`}
                value={field.type}
                options={(Object.keys(FIELD_TYPE_NAMES) as CardFieldType[]).map((type) => ({
                  value: type,
                  label: FIELD_TYPE_NAMES[type],
                }))}
                onChange={(type) => {
                  const {
                    options: _options,
                    min: _min,
                    max: _max,
                    default: _default,
                    ...rest
                  } = field;
                  const keepsOptions =
                    (type === "single" || type === "multi") && field.options !== undefined;
                  replace(index, {
                    ...rest,
                    type,
                    ...(type === "single" || type === "multi"
                      ? { options: keepsOptions ? field.options : [] }
                      : {}),
                  });
                }}
              />
              <label className="card-template-check">
                <input
                  type="checkbox"
                  checked={field.required === true}
                  onChange={(event) =>
                    replace(
                      index,
                      event.currentTarget.checked
                        ? { ...field, required: true }
                        : without("required"),
                    )
                  }
                />
                Required
              </label>
              <label className="card-template-check" title="Show the value on card faces">
                <input
                  type="checkbox"
                  checked={field.chip === true}
                  onChange={(event) =>
                    replace(
                      index,
                      event.currentTarget.checked ? { ...field, chip: true } : without("chip"),
                    )
                  }
                />
                On card
              </label>
              <span className="card-template-spacer" />
              <button
                type="button"
                aria-label={`Move ${field.name || `field ${index + 1}`} up`}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={`Move ${field.name || `field ${index + 1}`} down`}
                disabled={index === fields.length - 1}
                onClick={() => move(index, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                className="is-danger"
                aria-label={`Remove ${field.name || `field ${index + 1}`}`}
                onClick={() => onChange(fields.filter((_, position) => position !== index))}
              >
                ×
              </button>
            </div>
            {choice && (
              <div className="card-template-stack card-template-options">
                {(field.options ?? []).map((option, optionIndex) => (
                  <div key={option.id} className="card-template-inline">
                    <input
                      type="text"
                      aria-label={`${field.name || "Field"} choice ${optionIndex + 1}`}
                      placeholder="Choice"
                      maxLength={80}
                      value={option.name}
                      onChange={(event) =>
                        replace(index, {
                          ...field,
                          options: field.options!.map((item) =>
                            item.id === option.id
                              ? { ...item, name: event.currentTarget.value }
                              : item,
                          ),
                        })
                      }
                    />
                    <ColorSwatches
                      label={`${field.name || "Field"} choice ${optionIndex + 1} color`}
                      value={option.color}
                      clearable
                      onChange={(color) =>
                        replace(index, {
                          ...field,
                          options: field.options!.map((item) => {
                            if (item.id !== option.id) return item;
                            const { color: _color, ...rest } = item;
                            return color === undefined ? rest : { ...rest, color };
                          }),
                        })
                      }
                    />
                    <button
                      type="button"
                      aria-label={`Remove choice ${option.name || optionIndex + 1}`}
                      onClick={() => {
                        const options = field.options!.filter((item) => item.id !== option.id);
                        const fieldDefault = field.default;
                        const keepsDefault = Array.isArray(fieldDefault)
                          ? fieldDefault.filter((item: string) => item !== option.id)
                          : fieldDefault === option.id
                            ? undefined
                            : fieldDefault;
                        const base = without("default");
                        replace(index, {
                          ...base,
                          options,
                          ...(keepsDefault === undefined ||
                          (Array.isArray(keepsDefault) && keepsDefault.length === 0)
                            ? {}
                            : { default: keepsDefault }),
                        });
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  disabled={(field.options ?? []).length >= CARD_FIELD_OPTION_MAX}
                  onClick={() =>
                    replace(index, {
                      ...field,
                      options: [...(field.options ?? []), { id: randomId(), name: "" }],
                    })
                  }
                >
                  Add choice
                </button>
              </div>
            )}
            {field.type === "number" && (
              <div className="card-template-inline">
                <span>From</span>
                <NumberInput
                  label={`${field.name || "Field"} minimum`}
                  value={field.min}
                  placeholder="any"
                  onChange={(min) =>
                    replace(index, min === undefined ? without("min") : { ...field, min })
                  }
                />
                <span>to</span>
                <NumberInput
                  label={`${field.name || "Field"} maximum`}
                  value={field.max}
                  placeholder="any"
                  onChange={(max) =>
                    replace(index, max === undefined ? without("max") : { ...field, max })
                  }
                />
              </div>
            )}
            <div className="card-template-inline">
              <label htmlFor={`${id}-${field.id}-default`}>Default</label>
              <FieldValueInput
                id={`${id}-${field.id}-default`}
                field={field}
                value={field.default}
                onChange={(value) =>
                  replace(
                    index,
                    value === undefined ? without("default") : { ...field, default: value },
                  )
                }
              />
            </div>
          </div>
        );
      })}
      <button
        type="button"
        disabled={fields.length >= CARD_TEMPLATE_FIELD_MAX}
        onClick={() =>
          onChange([
            ...fields,
            {
              id: randomId(),
              name: "",
              type: "single",
              options: [{ id: randomId(), name: "" }],
            },
          ])
        }
      >
        Add field
      </button>
    </fieldset>
  );
}

/** Subjects a rule can test: built-in details, then the template's custom fields. */
function ruleSubjects(template: CardTemplate): readonly { value: string; name: string }[] {
  return [
    ...CARD_BUILTIN_FIELDS.map((field) => ({ value: field, name: CARD_BUILTIN_NAMES[field] })),
    ...template.fields.map((field) => ({
      value: cardFieldSubject(field.id),
      name: field.name || "Unnamed field",
    })),
  ];
}

/** A condition on a subject with its first operator and a sensible first value. */
function startCondition(template: CardTemplate, subject: string): CardRuleCondition {
  const kind = cardRuleSubjectKind(template.fields, subject) ?? "presence";
  const operator = CARD_RULE_OPERATORS[kind][0]!;
  return withOperator(template, { subject, operator }, operator);
}

function withOperator(
  template: CardTemplate,
  condition: CardRuleCondition,
  operator: CardRuleOperator,
): CardRuleCondition {
  if (operator === "empty" || operator === "not-empty") {
    return { subject: condition.subject, operator };
  }
  if (
    condition.value !== undefined &&
    condition.operator !== "empty" &&
    condition.operator !== "not-empty"
  ) {
    return { ...condition, operator };
  }
  const kind = cardRuleSubjectKind(template.fields, condition.subject);
  const field = template.fields.find((item) => item.id === cardSubjectFieldId(condition.subject));
  const value =
    kind === "number"
      ? condition.subject === "estimate"
        ? 1
        : 0
      : (field?.options?.[0]?.id ??
        (condition.subject === "priority"
          ? "5"
          : condition.subject === "labels"
            ? (template.builtins.labels?.options?.[0]?.name ?? "")
            : ""));
  return { subject: condition.subject, operator, value };
}

function ConditionEditor({
  template,
  condition,
  label,
  onChange,
}: {
  readonly template: CardTemplate;
  readonly condition: CardRuleCondition;
  readonly label: string;
  readonly onChange: (condition: CardRuleCondition) => void;
}) {
  const listId = useId();
  const kind = cardRuleSubjectKind(template.fields, condition.subject);
  const operators = kind === undefined ? [] : CARD_RULE_OPERATORS[kind];
  const field = template.fields.find((item) => item.id === cardSubjectFieldId(condition.subject));
  const needsValue = condition.operator !== "empty" && condition.operator !== "not-empty";
  let valueControl: ReactNode = null;
  if (needsValue && field?.options !== undefined) {
    valueControl = (
      <Dropdown
        ariaLabel={`${label} value`}
        value={String(condition.value ?? "")}
        placeholder="Choose…"
        options={field.options.map((option) => ({
          value: option.id,
          label: option.name || "Unnamed",
          swatch: option.color,
        }))}
        onChange={(value) => onChange({ ...condition, value })}
      />
    );
  } else if (needsValue && condition.subject === "priority") {
    valueControl = (
      <Dropdown
        ariaLabel={`${label} value`}
        value={String(condition.value ?? "")}
        options={BOARD_CARD_PRIORITIES.map((priority) => ({
          value: priority,
          label: priority,
        }))}
        onChange={(value) => onChange({ ...condition, value })}
      />
    );
  } else if (needsValue && condition.subject === "estimate") {
    const score = String(condition.value ?? "");
    const options: { value: string; label: string }[] = BOARD_CARD_PRIORITIES.map((value) => ({
      value,
      label: value,
    }));
    if (score !== "" && !options.some((option) => option.value === score)) {
      options.unshift({ value: score, label: score });
    }
    valueControl = (
      <Dropdown
        ariaLabel={`${label} value`}
        value={score}
        options={options}
        onChange={(value) => onChange({ ...condition, value: Number(value) })}
      />
    );
  } else if (needsValue && kind === "number") {
    valueControl = (
      <NumberInput
        label={`${label} value`}
        value={typeof condition.value === "number" ? condition.value : undefined}
        onChange={(value) => onChange({ ...condition, value: value ?? 0 })}
      />
    );
  } else if (needsValue) {
    const suggestions =
      condition.subject === "labels"
        ? (template.builtins.labels?.options ?? []).map((option) => option.name)
        : (template.builtins.assignee?.allowed ?? []);
    valueControl = (
      <>
        <input
          type="text"
          aria-label={`${label} value`}
          maxLength={condition.subject === "labels" ? 40 : 100}
          list={listId}
          value={String(condition.value ?? "")}
          onChange={(event) => onChange({ ...condition, value: event.currentTarget.value })}
        />
        <datalist id={listId}>
          {suggestions.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </>
    );
  }
  return (
    <div className="card-template-inline card-template-condition">
      <Dropdown
        ariaLabel={`${label} detail`}
        value={condition.subject}
        options={[
          ...(kind === undefined ? [{ value: condition.subject, label: "Removed field" }] : []),
          ...ruleSubjects(template).map((subject) => ({
            value: subject.value,
            label: subject.name,
          })),
        ]}
        onChange={(subject) => onChange(startCondition(template, subject))}
      />
      <Dropdown<CardRuleOperator>
        ariaLabel={`${label} test`}
        value={condition.operator}
        options={operators.map((operator) => ({
          value: operator,
          label: OPERATOR_NAMES[operator],
        }))}
        onChange={(operator) => onChange(withOperator(template, condition, operator))}
      />
      {valueControl}
    </div>
  );
}

function RuleSettings({
  template,
  onChange,
}: {
  readonly template: CardTemplate;
  readonly onChange: (rules: readonly CardTemplateRule[]) => void;
}) {
  const rules = template.rules;
  const replace = (index: number, rule: CardTemplateRule) =>
    onChange(rules.map((item, position) => (position === index ? rule : item)));
  const firstChoice = template.fields.find((field) => field.type === "single");
  return (
    <fieldset className="card-template-section">
      <legend>Rules</legend>
      <p className="card-template-muted">
        A rule forbids a combination: when every condition holds, the last one must not. Cards that
        break a rule cannot be created, and edits that would break one are refused.
      </p>
      {rules.map((rule, index) => (
        <div key={rule.id} className="card-template-rule" data-template-rule={index}>
          {rule.conditions.map((condition, conditionIndex) => (
            <div key={conditionIndex} className="card-template-rule__line">
              <span className="card-template-rule__word">
                {conditionIndex === 0 ? "When" : "and"}
              </span>
              <ConditionEditor
                template={template}
                condition={condition}
                label={`Rule ${index + 1} condition ${conditionIndex + 1}`}
                onChange={(next) =>
                  replace(index, {
                    ...rule,
                    conditions: rule.conditions.map((item, position) =>
                      position === conditionIndex ? next : item,
                    ),
                  })
                }
              />
              {rule.conditions.length > 1 && (
                <button
                  type="button"
                  aria-label={`Remove condition ${conditionIndex + 1} of rule ${index + 1}`}
                  onClick={() =>
                    replace(index, {
                      ...rule,
                      conditions: rule.conditions.filter(
                        (_, position) => position !== conditionIndex,
                      ),
                    })
                  }
                >
                  ×
                </button>
              )}
            </div>
          ))}
          <div className="card-template-rule__line">
            <span className="card-template-rule__word">deny</span>
            <ConditionEditor
              template={template}
              condition={rule.deny}
              label={`Rule ${index + 1} denied`}
              onChange={(deny) => replace(index, { ...rule, deny })}
            />
          </div>
          <div className="card-template-inline">
            <input
              type="text"
              aria-label={`Rule ${index + 1} message`}
              placeholder="Message shown when the rule blocks an edit (optional)"
              maxLength={1000}
              value={rule.message ?? ""}
              onChange={(event) => {
                const { message: _previous, ...rest } = rule;
                const message = event.currentTarget.value;
                replace(index, message.length === 0 ? rest : { ...rest, message });
              }}
            />
            <button
              type="button"
              disabled={rule.conditions.length >= CARD_RULE_CONDITION_MAX}
              onClick={() =>
                replace(index, {
                  ...rule,
                  conditions: [...rule.conditions, startCondition(template, "priority")],
                })
              }
            >
              Add condition
            </button>
            <button
              type="button"
              className="is-danger"
              aria-label={`Remove rule ${index + 1}`}
              onClick={() => onChange(rules.filter((_, position) => position !== index))}
            >
              Remove rule
            </button>
          </div>
        </div>
      ))}
      <button
        type="button"
        disabled={rules.length >= CARD_TEMPLATE_RULE_MAX}
        onClick={() =>
          onChange([
            ...rules,
            {
              id: randomId(),
              conditions: [
                startCondition(
                  template,
                  firstChoice === undefined ? "priority" : cardFieldSubject(firstChoice.id),
                ),
              ],
              deny: { subject: "assignee", operator: "empty" },
            },
          ])
        }
      >
        Add rule
      </button>
    </fieldset>
  );
}
