import type { BoardCardPriority, CardFieldValue, CardTemplateField } from "@squillpad/core-model";
import { BOARD_COLOR_PALETTE } from "@squillpad/ui";
import { useEffect, useState, type CSSProperties } from "react";

import { Dropdown } from "./Dropdown";

export const PRIORITY_NAMES: Readonly<Record<BoardCardPriority, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

/** A row of palette colors; choosing the current color again clears it when `clearable`. */
export function ColorSwatches({
  label,
  value,
  clearable = false,
  onChange,
}: {
  readonly label: string;
  readonly value: string | undefined;
  readonly clearable?: boolean;
  readonly onChange: (color: string | undefined) => void;
}) {
  return (
    <div className="card-template-swatches" role="group" aria-label={label}>
      {BOARD_COLOR_PALETTE.map((color) => (
        <button
          key={color}
          type="button"
          className="card-template-swatch"
          aria-label={color}
          aria-pressed={value === color}
          title={clearable && value === color ? `${color} (choose again to clear)` : color}
          style={{ "--card-template-swatch": color } as CSSProperties}
          onClick={() => onChange(clearable && value === color ? undefined : color)}
        />
      ))}
    </div>
  );
}

/** A number input that keeps partial typing such as "1." until it is a number. */
export function NumberInput({
  id,
  label,
  value,
  min,
  max,
  step = "any",
  placeholder,
  onChange,
}: {
  readonly id?: string;
  readonly label?: string;
  readonly value: number | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly step?: string;
  readonly placeholder?: string;
  readonly onChange: (value: number | undefined) => void;
}) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  useEffect(() => {
    setText((current) => {
      const parsed = current.trim().length === 0 ? undefined : Number(current);
      return parsed === value ? current : value === undefined ? "" : String(value);
    });
  }, [value]);
  return (
    <input
      id={id}
      type="number"
      inputMode="decimal"
      aria-label={label}
      value={text}
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      onChange={(event) => {
        const next = event.currentTarget.value;
        setText(next);
        const number = Number(next);
        onChange(next.trim().length > 0 && Number.isFinite(number) ? number : undefined);
      }}
    />
  );
}

/** Pressable choices, for multi choice fields and labels. */
export function ToggleChoices({
  label,
  choices,
  chosen,
  onToggle,
}: {
  readonly label: string;
  readonly choices: readonly {
    readonly key: string;
    readonly name: string;
    readonly color?: string | undefined;
  }[];
  readonly chosen: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
}) {
  if (choices.length === 0) return <p className="card-template-muted">No choices yet.</p>;
  return (
    <div className="card-template-toggles" role="group" aria-label={label}>
      {choices.map((choice) => (
        <button
          key={choice.key}
          type="button"
          className="card-template-toggle"
          aria-pressed={chosen.has(choice.key)}
          style={
            choice.color === undefined
              ? undefined
              : ({ "--card-template-swatch": choice.color } as CSSProperties)
          }
          onClick={() => onToggle(choice.key)}
        >
          {choice.color !== undefined && <span className="card-template-dot" aria-hidden="true" />}
          {choice.name || "Unnamed"}
        </button>
      ))}
    </div>
  );
}

/** A control for one custom field value, used for new cards and template defaults. */
export function FieldValueInput({
  id,
  field,
  value,
  onChange,
}: {
  readonly id: string;
  readonly field: CardTemplateField;
  readonly value: CardFieldValue | undefined;
  readonly onChange: (value: CardFieldValue | undefined) => void;
}) {
  const options = field.options ?? [];
  switch (field.type) {
    case "single":
      return (
        <Dropdown
          id={id}
          value={typeof value === "string" ? value : ""}
          options={[
            { value: "", label: "None" },
            ...options.map((option) => ({
              value: option.id,
              label: option.name || "Unnamed",
              swatch: option.color,
            })),
          ]}
          onChange={(next) => onChange(next || undefined)}
        />
      );
    case "multi": {
      const chosen = Array.isArray(value) ? (value as readonly string[]) : [];
      return (
        <ToggleChoices
          label={field.name}
          choices={options.map((option) => ({
            key: option.id,
            name: option.name,
            color: option.color,
          }))}
          chosen={new Set(chosen)}
          onToggle={(key) => {
            const next = chosen.includes(key)
              ? chosen.filter((item) => item !== key)
              : [...chosen, key];
            onChange(next.length === 0 ? undefined : next);
          }}
        />
      );
    }
    case "text":
      return (
        <input
          id={id}
          type="text"
          maxLength={1000}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.currentTarget.value || undefined)}
        />
      );
    case "number":
      return (
        <NumberInput
          id={id}
          value={typeof value === "number" ? value : undefined}
          min={field.min}
          max={field.max}
          onChange={onChange}
        />
      );
  }
}
