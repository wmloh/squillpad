import { Dropdown } from "../Dropdown";

export function NumberField({
  name,
  value,
  set,
  min,
  max,
  integer = false,
}: {
  name: string;
  value: number;
  set: (n: number) => void;
  min?: number;
  max?: number;
  integer?: boolean;
}) {
  const shown = Number(value.toFixed(5));
  return (
    <label>
      {name}
      <input
        type="number"
        key={shown}
        defaultValue={shown}
        min={min}
        max={max}
        step={integer ? 1 : "any"}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            e.preventDefault();
            e.currentTarget.value = String(shown);
          }
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const input = e.currentTarget;
          if (
            input.validity.valid &&
            Number.isFinite(input.valueAsNumber) &&
            input.valueAsNumber !== shown
          )
            set(input.valueAsNumber);
          input.value = String(shown);
        }}
      />
    </label>
  );
}

export function TextField({
  name,
  value,
  set,
  multi = false,
}: {
  name: string;
  value: string;
  set: (v: string) => void;
  multi?: boolean;
}) {
  const props = {
    defaultValue: value,
    onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.target.value !== value) set(e.target.value);
      e.target.value = value;
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.value = value;
      }
      if (e.key === "Enter" && (!multi || e.ctrlKey || e.metaKey)) e.currentTarget.blur();
    },
  };
  return (
    <label>
      {name}
      {multi ? <textarea key={value} {...props} /> : <input key={value} {...props} />}
    </label>
  );
}

export function ColorField({
  name,
  value,
  set,
}: {
  name: string;
  value: string;
  set: (v: string) => void;
}) {
  return (
    <label>
      {name}
      <input type="color" value={value} onChange={(e) => set(e.target.value)} />
    </label>
  );
}
export function Choice<T extends string>({
  name,
  choices,
  value,
  set,
}: {
  name: string;
  choices: readonly T[];
  value: T;
  set: (v: T) => void;
}) {
  return (
    <div>
      {name}
      <Dropdown
        ariaLabel={name}
        value={value}
        options={choices.map((value) => ({
          value,
          label: value[0]!.toUpperCase() + value.slice(1),
        }))}
        onChange={set}
      />
    </div>
  );
}
