import { useState, type FormEvent, type InputHTMLAttributes } from "react";

import { fromLocalInput, toLocalInput } from "./todo-due";

/** A native date and time input that rejects times already past. */
export function DueInput({
  value,
  onValueChange,
  ...props
}: {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type">) {
  return (
    <input
      aria-label="Due date and time"
      {...props}
      className="todo-due-input"
      type="datetime-local"
      min={toLocalInput(new Date())}
      max="9999-12-31T23:59"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    />
  );
}

/** Sets, changes or removes a task's due time. */
export function TodoDueForm({
  dueAt,
  disabled = false,
  save,
}: {
  readonly dueAt: string | undefined;
  readonly disabled?: boolean;
  readonly save: (dueAt: string | null) => Promise<unknown>;
}) {
  const [value, setValue] = useState(dueAt === undefined ? "" : toLocalInput(dueAt));
  const [saving, setSaving] = useState(false);
  const commit = async (next: string | null) => {
    if (saving) return;
    setSaving(true);
    await save(next);
    setSaving(false);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = fromLocalInput(value);
    if (next !== undefined) void commit(next);
  };
  return (
    <form className="todo-due-form" onSubmit={submit}>
      <DueInput
        data-todo-menu-focus
        required
        disabled={disabled}
        value={value}
        onValueChange={setValue}
      />
      <div className="todo-due-form-actions">
        {dueAt !== undefined && (
          <button
            type="button"
            className="todo-button todo-button--quiet"
            disabled={disabled || saving}
            onClick={() => void commit(null)}
          >
            Remove
          </button>
        )}
        <button
          type="submit"
          className="todo-button todo-button--primary"
          disabled={disabled || saving || value === ""}
        >
          Save
        </button>
      </div>
    </form>
  );
}
