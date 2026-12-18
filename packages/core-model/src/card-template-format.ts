import {
  boardEffortScore,
  boardPriorityScore,
  type BoardCardPriority,
} from "./canonical-format.js";
import { isHexColor } from "./value-normalization.js";

/*
 * Card template shapes and their validation. This module imports only types from the canonical
 * format, so the canonical format can use these validators for board snapshots without a cycle.
 */

export type CardFieldType = "single" | "multi" | "text" | "number";
export const CARD_FIELD_TYPES: readonly CardFieldType[] = ["single", "multi", "text", "number"];

/** A custom field value: an option ID, option IDs, text or a number. */
export type CardFieldValue = string | number | readonly string[];

export interface CardFieldOption {
  readonly id: string;
  readonly name: string;
  /** Six-digit hexadecimal color for chips. */
  readonly color?: string;
}

/** A custom field a card template defines. */
export interface CardTemplateField {
  readonly id: string;
  readonly name: string;
  readonly type: CardFieldType;
  readonly required?: true;
  /** The value is shown as a chip on card faces. */
  readonly chip?: true;
  /** Choices of single and multi choice fields. */
  readonly options?: readonly CardFieldOption[];
  readonly min?: number;
  readonly max?: number;
  readonly default?: CardFieldValue;
}

/** The field definitions a board keeps for each template its cards use. */
export interface CardTemplateSnapshot {
  readonly name: string;
  readonly fields: readonly CardTemplateField[];
}

export type CardBuiltinRequirement = "required" | "optional" | "hidden";
export const CARD_BUILTIN_REQUIREMENTS: readonly CardBuiltinRequirement[] = [
  "required",
  "optional",
  "hidden",
];

/** A label a template offers by name; boards missing it get it with this color. */
export interface CardTemplateLabel {
  readonly name: string;
  readonly color: string;
}

/** How a template treats the built-in card details; a missing entry is optional. */
export interface CardTemplateBuiltins {
  readonly due?: { readonly requirement: CardBuiltinRequirement; readonly offsetDays?: number };
  readonly priority?: {
    readonly requirement: CardBuiltinRequirement;
    readonly default?: BoardCardPriority;
    /** Only these priorities are allowed when present. */
    readonly allowed?: readonly BoardCardPriority[];
  };
  readonly labels?: {
    readonly requirement: CardBuiltinRequirement;
    readonly options?: readonly CardTemplateLabel[];
    /** Names of `options` applied to new cards. */
    readonly default?: readonly string[];
    /** Only `options` are allowed. */
    readonly restrict?: true;
  };
  readonly assignee?: {
    readonly requirement: CardBuiltinRequirement;
    readonly default?: string;
    /** Only these names are allowed when present. */
    readonly allowed?: readonly string[];
  };
  readonly checklist?: {
    readonly requirement: CardBuiltinRequirement;
    readonly default?: readonly string[];
  };
  readonly estimate?: { readonly requirement: CardBuiltinRequirement; readonly default?: number };
  readonly color?: { readonly requirement: CardBuiltinRequirement; readonly default?: string };
  readonly notes?: { readonly requirement: CardBuiltinRequirement; readonly default?: string };
}

export type CardBuiltinField = keyof CardTemplateBuiltins;
export const CARD_BUILTIN_FIELDS: readonly CardBuiltinField[] = [
  "due",
  "priority",
  "labels",
  "assignee",
  "checklist",
  "estimate",
  "color",
  "notes",
];

export type CardRuleOperator =
  | "is"
  | "is-not"
  | "contains"
  | "not-contains"
  | "empty"
  | "not-empty"
  | "at-least"
  | "at-most";

/**
 * A test of one card value. `subject` is a built-in field name or `field:<id>`. Values are option
 * IDs for choice fields, priorities, label names, text, or numbers.
 */
export interface CardRuleCondition {
  readonly subject: string;
  readonly operator: CardRuleOperator;
  readonly value?: string | number;
}

/** Cards matching every condition must not also match `deny`. */
export interface CardTemplateRule {
  readonly id: string;
  readonly conditions: readonly CardRuleCondition[];
  readonly deny: CardRuleCondition;
  /** Explanation shown when the rule blocks an edit. */
  readonly message?: string;
}

/** A project-wide card template. */
export interface CardTemplate {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  /** New card title; `{{date}}` becomes today's date. */
  readonly title?: string;
  readonly builtins: CardTemplateBuiltins;
  readonly fields: readonly CardTemplateField[];
  readonly rules: readonly CardTemplateRule[];
}

/** What kind of value a rule subject holds, which decides its operators. */
export type CardRuleSubjectKind = "choice" | "set" | "text" | "number" | "presence";

export const CARD_RULE_OPERATORS: Readonly<
  Record<CardRuleSubjectKind, readonly CardRuleOperator[]>
> = {
  choice: ["is", "is-not", "empty", "not-empty"],
  set: ["contains", "not-contains", "empty", "not-empty"],
  text: ["is", "is-not", "empty", "not-empty"],
  number: ["is", "is-not", "at-least", "at-most", "empty", "not-empty"],
  presence: ["empty", "not-empty"],
};

export const CARD_TEMPLATE_MAX = 50;
export const CARD_TEMPLATE_NAME_MAX = 80;
export const CARD_TEMPLATE_TEXT_MAX = 1000;
export const CARD_TEMPLATE_FIELD_MAX = 30;
export const CARD_FIELD_OPTION_MAX = 50;
export const CARD_TEMPLATE_RULE_MAX = 30;
export const CARD_RULE_CONDITION_MAX = 5;
export const CARD_TEMPLATE_LIST_MAX = 50;
export const CARD_FIELD_NUMBER_LIMIT = 1_000_000_000;
export const CARD_DUE_OFFSET_MAX = 3650;

const BUILTIN_SUBJECT_KINDS: Readonly<Record<CardBuiltinField, CardRuleSubjectKind>> = {
  due: "presence",
  priority: "choice",
  labels: "set",
  assignee: "text",
  checklist: "presence",
  estimate: "number",
  color: "presence",
  notes: "presence",
};

const FIELD_SUBJECT_KINDS: Readonly<Record<CardFieldType, CardRuleSubjectKind>> = {
  single: "choice",
  multi: "set",
  text: "text",
  number: "number",
};

const PRIORITIES: readonly string[] = ["1", "2", "3", "4", "5"];
const STABLE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The rule subject naming a custom field. */
export function cardFieldSubject(fieldId: string): string {
  return `field:${fieldId}`;
}

/** The custom field ID a rule subject names, if it names one. */
export function cardSubjectFieldId(subject: string): string | undefined {
  return subject.startsWith("field:") ? subject.slice("field:".length) : undefined;
}

/** The value kind of a rule subject in a template, or undefined when it names nothing. */
export function cardRuleSubjectKind(
  fields: readonly CardTemplateField[],
  subject: string,
): CardRuleSubjectKind | undefined {
  const fieldId = cardSubjectFieldId(subject);
  if (fieldId !== undefined) {
    const field = fields.find((item) => item.id === fieldId);
    return field === undefined ? undefined : FIELD_SUBJECT_KINDS[field.type];
  }
  return (CARD_BUILTIN_FIELDS as readonly string[]).includes(subject)
    ? BUILTIN_SUBJECT_KINDS[subject as CardBuiltinField]
    : undefined;
}

export function isCardStableId(value: unknown): value is string {
  return typeof value === "string" && STABLE_ID_PATTERN.test(value);
}

/** Readable text for a field value, such as option names joined by commas. */
export function cardFieldValueText(field: CardTemplateField, value: CardFieldValue): string {
  if (typeof value === "number") return String(value);
  const options = new Map((field.options ?? []).map((option) => [option.id, option.name]));
  if (Array.isArray(value)) {
    return value.map((id: string) => options.get(id) ?? "Removed option").join(", ");
  }
  if (field.type === "single") return options.get(value as string) ?? "Removed option";
  return value as string;
}

/** Checks a value's shape for a field type, without checking it against the field's options. */
export function isCardFieldValueShape(value: unknown): value is CardFieldValue {
  if (typeof value === "string") return value.length <= CARD_TEMPLATE_TEXT_MAX;
  if (typeof value === "number") return isFieldNumber(value);
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= CARD_FIELD_OPTION_MAX &&
    value.every(isCardStableId) &&
    new Set(value).size === value.length
  );
}

/** Checks a value against a field's type, options and range. */
export function isCardFieldValueFor(field: CardTemplateField, value: unknown): boolean {
  const optionIds = new Set((field.options ?? []).map((option) => option.id));
  switch (field.type) {
    case "single":
      return typeof value === "string" && optionIds.has(value);
    case "multi":
      return (
        isCardFieldValueShape(value) &&
        Array.isArray(value) &&
        value.every((id: string) => optionIds.has(id))
      );
    case "text":
      return (
        typeof value === "string" &&
        value.trim().length > 0 &&
        value.length <= CARD_TEMPLATE_TEXT_MAX
      );
    case "number":
      return (
        typeof value === "number" &&
        isFieldNumber(value) &&
        (field.min === undefined || value >= field.min) &&
        (field.max === undefined || value <= field.max)
      );
  }
}

export function isCardTemplateField(value: unknown): value is CardTemplateField {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "id",
      "name",
      "type",
      "required",
      "chip",
      "options",
      "min",
      "max",
      "default",
    ])
  ) {
    return false;
  }
  if (!isCardStableId(value.id) || !isName(value.name)) return false;
  if (!CARD_FIELD_TYPES.includes(value.type as CardFieldType)) return false;
  if (value.required !== undefined && value.required !== true) return false;
  if (value.chip !== undefined && value.chip !== true) return false;
  const choice = value.type === "single" || value.type === "multi";
  if (choice) {
    if (!Array.isArray(value.options) || value.options.length === 0) return false;
    if (value.options.length > CARD_FIELD_OPTION_MAX) return false;
    const ids = new Set<string>();
    for (const option of value.options) {
      if (!isRecord(option) || !hasOnlyKeys(option, ["id", "name", "color"])) return false;
      if (!isCardStableId(option.id) || ids.has(option.id) || !isName(option.name)) return false;
      if (option.color !== undefined && !isHexColor(option.color)) return false;
      ids.add(option.id);
    }
  } else if (value.options !== undefined) {
    return false;
  }
  if (value.type !== "number" && (value.min !== undefined || value.max !== undefined)) return false;
  if (value.min !== undefined && !isFieldNumber(value.min)) return false;
  if (value.max !== undefined && !isFieldNumber(value.max)) return false;
  if (typeof value.min === "number" && typeof value.max === "number" && value.min > value.max) {
    return false;
  }
  return (
    value.default === undefined ||
    isCardFieldValueFor(value as unknown as CardTemplateField, value.default)
  );
}

/** Validates a list of field definitions, including unique IDs. */
export function isCardTemplateFieldList(value: unknown): value is readonly CardTemplateField[] {
  if (!Array.isArray(value) || value.length > CARD_TEMPLATE_FIELD_MAX) return false;
  const ids = new Set<string>();
  for (const field of value) {
    if (!isCardTemplateField(field) || ids.has(field.id)) return false;
    ids.add(field.id);
  }
  return true;
}

export function isCardTemplateSnapshot(value: unknown): value is CardTemplateSnapshot {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["name", "fields"]) &&
    isName(value.name) &&
    isCardTemplateFieldList(value.fields)
  );
}

export function isCardTemplateBuiltins(value: unknown): value is CardTemplateBuiltins {
  if (!isRecord(value) || !hasOnlyKeys(value, CARD_BUILTIN_FIELDS)) return false;
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry) || !CARD_BUILTIN_REQUIREMENTS.includes(entry.requirement as never)) {
      return false;
    }
    if (!isBuiltinEntry(key as CardBuiltinField, entry)) return false;
  }
  return true;
}

function isBuiltinEntry(field: CardBuiltinField, entry: Record<string, unknown>): boolean {
  switch (field) {
    case "due":
      return (
        hasOnlyKeys(entry, ["requirement", "offsetDays"]) &&
        (entry.offsetDays === undefined ||
          (Number.isInteger(entry.offsetDays) &&
            Math.abs(entry.offsetDays as number) <= CARD_DUE_OFFSET_MAX))
      );
    case "priority": {
      if (!hasOnlyKeys(entry, ["requirement", "default", "allowed"])) return false;
      if (entry.default !== undefined && !PRIORITIES.includes(entry.default as string))
        return false;
      if (entry.allowed === undefined) return true;
      return (
        isUniqueStrings(entry.allowed, PRIORITIES.length) &&
        entry.allowed.length > 0 &&
        entry.allowed.every((item) => PRIORITIES.includes(item)) &&
        (entry.default === undefined || entry.allowed.includes(entry.default as string))
      );
    }
    case "labels": {
      if (!hasOnlyKeys(entry, ["requirement", "options", "default", "restrict"])) return false;
      if (entry.restrict !== undefined && entry.restrict !== true) return false;
      const options = entry.options ?? [];
      if (!Array.isArray(options) || options.length > CARD_TEMPLATE_LIST_MAX) return false;
      const names = new Set<string>();
      for (const option of options) {
        if (!isRecord(option) || !hasOnlyKeys(option, ["name", "color"])) return false;
        if (!isLabelName(option.name) || !isHexColor(option.color)) return false;
        const key = option.name.trim().toLocaleLowerCase("en");
        if (names.has(key)) return false;
        names.add(key);
      }
      if (entry.restrict === true && options.length === 0) return false;
      if (entry.default === undefined) return true;
      return (
        isUniqueStrings(entry.default, CARD_TEMPLATE_LIST_MAX) &&
        entry.default.every((name) => names.has(name.trim().toLocaleLowerCase("en")))
      );
    }
    case "assignee": {
      if (!hasOnlyKeys(entry, ["requirement", "default", "allowed"])) return false;
      if (entry.default !== undefined && !isLabelLikeText(entry.default)) return false;
      if (entry.allowed === undefined) return true;
      return (
        isUniqueStrings(entry.allowed, CARD_TEMPLATE_LIST_MAX) &&
        entry.allowed.length > 0 &&
        entry.allowed.every(isLabelLikeText) &&
        (entry.default === undefined ||
          entry.allowed.some((name) => sameText(name, entry.default as string)))
      );
    }
    case "checklist":
      return (
        hasOnlyKeys(entry, ["requirement", "default"]) &&
        (entry.default === undefined ||
          (isUniqueStrings(entry.default, CARD_TEMPLATE_LIST_MAX, true) &&
            entry.default.every((item) => item.trim().length > 0 && item.length <= 1000)))
      );
    case "estimate":
      return (
        hasOnlyKeys(entry, ["requirement", "default"]) &&
        (entry.default === undefined ||
          (typeof entry.default === "number" &&
            Number.isInteger(entry.default) &&
            entry.default >= 1 &&
            entry.default <= 5))
      );
    case "color":
      return (
        hasOnlyKeys(entry, ["requirement", "default"]) &&
        (entry.default === undefined || isHexColor(entry.default))
      );
    case "notes":
      return (
        hasOnlyKeys(entry, ["requirement", "default"]) &&
        (entry.default === undefined ||
          (typeof entry.default === "string" && entry.default.length <= 20_000))
      );
  }
}

/** Validates a condition against the subjects and options a template defines. */
export function isCardRuleCondition(
  fields: readonly CardTemplateField[],
  value: unknown,
): value is CardRuleCondition {
  if (!isRecord(value) || !hasOnlyKeys(value, ["subject", "operator", "value"])) return false;
  if (typeof value.subject !== "string") return false;
  const kind = cardRuleSubjectKind(fields, value.subject);
  if (kind === undefined) return false;
  const operator = value.operator as CardRuleOperator;
  if (!CARD_RULE_OPERATORS[kind].includes(operator)) return false;
  if (operator === "empty" || operator === "not-empty") return value.value === undefined;
  const fieldId = cardSubjectFieldId(value.subject);
  const field = fields.find((item) => item.id === fieldId);
  switch (kind) {
    case "choice":
      return field === undefined
        ? PRIORITIES.includes(value.value as string)
        : (field.options ?? []).some((option) => option.id === value.value);
    case "set":
      return field === undefined
        ? isLabelName(value.value)
        : (field.options ?? []).some((option) => option.id === value.value);
    case "text":
      return isLabelLikeText(value.value);
    case "number":
      return typeof value.value === "number" && isFieldNumber(value.value);
    case "presence":
      return false;
  }
}

/** Reads current and legacy project templates through the same validation boundary. */
export function parseCardTemplate(value: unknown): CardTemplate | undefined {
  if (isCardTemplate(value)) return value;
  if (!isRecord(value) || !isRecord(value.builtins) || !Array.isArray(value.rules))
    return undefined;
  const builtins = { ...value.builtins };
  if (isRecord(builtins.priority)) {
    const priority = builtins.priority;
    builtins.priority = {
      ...priority,
      ...(priority.default === undefined
        ? {}
        : {
            default: boardPriorityScore(priority.default) ?? priority.default,
          }),
      ...(Array.isArray(priority.allowed)
        ? {
            allowed: priority.allowed.map((item: unknown) => boardPriorityScore(item) ?? item),
          }
        : {}),
    };
  }
  if (isRecord(builtins.estimate) && builtins.estimate.default !== undefined) {
    builtins.estimate = {
      ...builtins.estimate,
      default: boardEffortScore(builtins.estimate.default) ?? builtins.estimate.default,
    };
  }
  const condition = (item: unknown) =>
    isRecord(item) && item.subject === "priority" && item.value !== undefined
      ? { ...item, value: boardPriorityScore(item.value) ?? item.value }
      : item;
  const rules = value.rules.map((rule: unknown) =>
    isRecord(rule) && Array.isArray(rule.conditions)
      ? { ...rule, conditions: rule.conditions.map(condition), deny: condition(rule.deny) }
      : rule,
  );
  const migrated = { ...value, builtins, rules };
  return isCardTemplate(migrated) ? migrated : undefined;
}

export function isCardTemplate(value: unknown): value is CardTemplate {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["id", "name", "description", "title", "builtins", "fields", "rules"])
  ) {
    return false;
  }
  if (!isCardStableId(value.id) || !isName(value.name)) return false;
  if (value.description !== undefined && !isText(value.description)) return false;
  if (value.title !== undefined && !isText(value.title)) return false;
  if (!isCardTemplateBuiltins(value.builtins) || !isCardTemplateFieldList(value.fields)) {
    return false;
  }
  const fields = value.fields;
  if (!Array.isArray(value.rules) || value.rules.length > CARD_TEMPLATE_RULE_MAX) return false;
  const ruleIds = new Set<string>();
  for (const rule of value.rules) {
    if (!isRecord(rule) || !hasOnlyKeys(rule, ["id", "conditions", "deny", "message"])) {
      return false;
    }
    if (!isCardStableId(rule.id) || ruleIds.has(rule.id)) return false;
    ruleIds.add(rule.id);
    if (rule.message !== undefined && !isText(rule.message)) return false;
    if (
      !Array.isArray(rule.conditions) ||
      rule.conditions.length === 0 ||
      rule.conditions.length > CARD_RULE_CONDITION_MAX ||
      !rule.conditions.every((condition) => isCardRuleCondition(fields, condition)) ||
      !isCardRuleCondition(fields, rule.deny)
    ) {
      return false;
    }
  }
  return true;
}

function isFieldNumber(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Math.abs(value) <= CARD_FIELD_NUMBER_LIMIT
  );
}

function isName(value: unknown): value is string {
  return (
    typeof value === "string" && value.trim().length > 0 && value.length <= CARD_TEMPLATE_NAME_MAX
  );
}

function isLabelName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 40;
}

function isLabelLikeText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 100;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length <= CARD_TEMPLATE_TEXT_MAX;
}

function isUniqueStrings(
  value: unknown,
  maximum: number,
  allowDuplicates = false,
): value is string[] {
  if (!Array.isArray(value) || value.length > maximum) return false;
  if (!value.every((item) => typeof item === "string")) return false;
  return (
    allowDuplicates ||
    new Set(value.map((item: string) => item.toLocaleLowerCase("en"))).size === value.length
  );
}

function sameText(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase("en") === right.trim().toLocaleLowerCase("en");
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
