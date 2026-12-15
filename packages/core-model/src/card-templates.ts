import {
  BOARD_CARD_MAX,
  BOARD_LABEL_MAX,
  type BoardCanvasRecord,
  type BoardCard,
  type BoardCardPriority,
  type CanonicalMetadata,
  type JsonValue,
} from "./canonical-format.js";
import {
  CARD_BUILTIN_FIELDS,
  CARD_TEMPLATE_MAX,
  cardSubjectFieldId,
  isCardFieldValueFor,
  isCardFieldValueShape,
  isCardRuleCondition,
  isCardTemplate,
  type CardBuiltinField,
  type CardBuiltinRequirement,
  type CardFieldValue,
  type CardRuleCondition,
  type CardTemplate,
  type CardTemplateField,
  type CardTemplateSnapshot,
} from "./card-template-format.js";
import { addBoardCard, addBoardChecklistItem, addBoardLabel } from "./kanban-board.js";
import { substituteTemplateText } from "./templates.js";

export const CARD_TEMPLATES_METADATA_KEY = "squillpad:card-templates";

const PRIORITY_NAMES: Readonly<Record<BoardCardPriority, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

export const CARD_BUILTIN_NAMES: Readonly<Record<CardBuiltinField, string>> = {
  due: "Due date",
  priority: "Priority",
  labels: "Labels",
  assignee: "Assignee",
  checklist: "Checklist",
  estimate: "Estimate",
  color: "Accent color",
  notes: "Notes",
};

const DEFAULT_LABEL_COLOR = "#6b7280";

/** Project card templates sorted by name; invalid entries are skipped. */
export function readCardTemplates(metadata: CanonicalMetadata): readonly CardTemplate[] {
  const value = metadata[CARD_TEMPLATES_METADATA_KEY];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const templates = (value as { readonly templates?: unknown }).templates;
  if (!Array.isArray(templates)) return [];
  return sortCardTemplates(templates.filter(isCardTemplate));
}

export function sortCardTemplates(templates: readonly CardTemplate[]): readonly CardTemplate[] {
  return [...templates].sort(
    (left, right) =>
      left.name.localeCompare(right.name, "en", { sensitivity: "base" }) ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
}

/** Adds a template or replaces the one with its ID. */
export function withCardTemplate(
  metadata: CanonicalMetadata,
  template: CardTemplate,
): CanonicalMetadata {
  if (!isCardTemplate(template)) throw new Error("Card template is invalid");
  const current = readCardTemplates(metadata);
  const others = current.filter((item) => item.id !== template.id);
  if (others.length >= CARD_TEMPLATE_MAX) {
    throw new Error(`A project can have at most ${CARD_TEMPLATE_MAX} card templates`);
  }
  const name = template.name.trim().toLocaleLowerCase("en");
  if (others.some((item) => item.name.trim().toLocaleLowerCase("en") === name)) {
    throw new Error("Another card template already has this name");
  }
  return writeTemplates(metadata, [...others, template]);
}

/** Replaces every project card template at once, such as after merging an import. */
export function withCardTemplates(
  metadata: CanonicalMetadata,
  templates: readonly CardTemplate[],
): CanonicalMetadata {
  const names = new Set(templates.map((item) => item.name.trim().toLocaleLowerCase("en")));
  const ids = new Set(templates.map((item) => item.id));
  if (
    templates.length > CARD_TEMPLATE_MAX ||
    names.size !== templates.length ||
    ids.size !== templates.length ||
    !templates.every(isCardTemplate)
  ) {
    throw new Error("Card templates are invalid");
  }
  return writeTemplates(metadata, templates);
}

/** Removes a template; cards made from it keep their values. */
export function withoutCardTemplate(metadata: CanonicalMetadata, id: string): CanonicalMetadata {
  const current = readCardTemplates(metadata);
  if (!current.some((item) => item.id === id)) return metadata;
  return writeTemplates(
    metadata,
    current.filter((item) => item.id !== id),
  );
}

function writeTemplates(
  metadata: CanonicalMetadata,
  templates: readonly CardTemplate[],
): CanonicalMetadata {
  // A JSON round trip drops undefined members, which canonical JSON does not allow.
  const stored = JSON.parse(JSON.stringify(sortCardTemplates(templates))) as JsonValue;
  return { ...metadata, [CARD_TEMPLATES_METADATA_KEY]: { templates: stored } };
}

export function cardTemplateSnapshot(template: CardTemplate): CardTemplateSnapshot {
  return JSON.parse(
    JSON.stringify({ name: template.name, fields: template.fields }),
  ) as CardTemplateSnapshot;
}

/** Stores the template's current field definitions on the board when they changed. */
export function withBoardTemplateSnapshot(
  board: BoardCanvasRecord,
  template: CardTemplate,
): BoardCanvasRecord {
  const snapshot = cardTemplateSnapshot(template);
  const current = board.cardTemplates?.[template.id];
  if (current !== undefined && JSON.stringify(current) === JSON.stringify(snapshot)) return board;
  return { ...board, cardTemplates: { ...board.cardTemplates, [template.id]: snapshot } };
}

/**
 * The template name and fields a card shows: the live project template when there is one,
 * otherwise the definitions the board kept.
 */
export function boardCardTemplateInfo(
  board: BoardCanvasRecord,
  card: BoardCard,
  templates: readonly CardTemplate[] = [],
):
  | {
      readonly name: string;
      readonly fields: readonly CardTemplateField[];
      readonly template?: CardTemplate;
    }
  | undefined {
  if (card.template === undefined) return undefined;
  const template = templates.find((item) => item.id === card.template);
  if (template !== undefined) return { name: template.name, fields: template.fields, template };
  return board.cardTemplates?.[card.template];
}

export function cardBuiltinRequirement(
  template: CardTemplate,
  field: CardBuiltinField,
): CardBuiltinRequirement {
  return template.builtins[field]?.requirement ?? "optional";
}

function sameText(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase("en") === right.trim().toLocaleLowerCase("en");
}

function labelNames(board: BoardCanvasRecord, card: BoardCard): string[] {
  return Object.keys(card.labels ?? {}).flatMap((id) => {
    const label = board.labels?.[id];
    return label === undefined ? [] : [label.name];
  });
}

function isEmptyValue(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "string" && value.trim().length === 0) ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** The value a rule subject has on a card; label names stand in for label IDs. */
function subjectValue(
  board: BoardCanvasRecord,
  card: BoardCard,
  subject: string,
): string | number | readonly string[] | boolean | undefined {
  const fieldId = cardSubjectFieldId(subject);
  if (fieldId !== undefined) return card.fields?.[fieldId];
  switch (subject as CardBuiltinField) {
    case "labels": {
      const names = labelNames(board, card);
      return names.length > 0 ? names : undefined;
    }
    case "checklist":
      return Object.keys(card.checklist ?? {}).length > 0 ? true : undefined;
    case "notes":
      return card.notes === true ? true : undefined;
    default:
      return card[subject as "due" | "priority" | "assignee" | "estimate" | "color"];
  }
}

/** Whether a card matches one rule condition. */
export function cardConditionMatches(
  board: BoardCanvasRecord,
  card: BoardCard,
  condition: CardRuleCondition,
): boolean {
  const value = subjectValue(board, card, condition.subject);
  const empty = isEmptyValue(value);
  switch (condition.operator) {
    case "empty":
      return empty;
    case "not-empty":
      return !empty;
    case "is":
    case "is-not": {
      if (empty) return condition.operator === "is-not";
      // Option IDs and priorities are lowercase, so ignoring case only affects free text.
      const equal =
        typeof value === "string" && typeof condition.value === "string"
          ? sameText(value, condition.value)
          : value === condition.value;
      return condition.operator === "is" ? equal : !equal;
    }
    case "contains":
    case "not-contains": {
      const items = Array.isArray(value) ? (value as readonly string[]) : [];
      const has =
        condition.subject === "labels"
          ? items.some((name) => sameText(name, String(condition.value)))
          : items.includes(String(condition.value));
      return condition.operator === "contains" ? has : !has;
    }
    case "at-least":
      return typeof value === "number" && value >= Number(condition.value);
    case "at-most":
      return typeof value === "number" && value <= Number(condition.value);
  }
}

const OPERATOR_TEXT: Readonly<Record<CardRuleCondition["operator"], string>> = {
  is: "is",
  "is-not": "is not",
  contains: "includes",
  "not-contains": "does not include",
  empty: "is empty",
  "not-empty": "is set",
  "at-least": "is at least",
  "at-most": "is at most",
};

/** The name of a rule subject in a template. */
export function cardSubjectName(fields: readonly CardTemplateField[], subject: string): string {
  const fieldId = cardSubjectFieldId(subject);
  if (fieldId !== undefined) {
    return fields.find((field) => field.id === fieldId)?.name ?? "Removed field";
  }
  return CARD_BUILTIN_NAMES[subject as CardBuiltinField] ?? subject;
}

/** Reads a condition aloud, such as "Severity is S1". */
export function describeCardCondition(
  fields: readonly CardTemplateField[],
  condition: CardRuleCondition,
): string {
  const subject = cardSubjectName(fields, condition.subject);
  const operator = OPERATOR_TEXT[condition.operator];
  if (condition.operator === "empty" || condition.operator === "not-empty") {
    return `${subject} ${operator}`;
  }
  let value = String(condition.value ?? "");
  const fieldId = cardSubjectFieldId(condition.subject);
  const field = fields.find((item) => item.id === fieldId);
  if (field?.options !== undefined) {
    value = field.options.find((option) => option.id === condition.value)?.name ?? "Removed option";
  } else if (condition.subject === "priority") {
    value = PRIORITY_NAMES[condition.value as BoardCardPriority] ?? value;
  }
  return `${subject} ${operator} ${value}`;
}

/** Explains a rule, using its own message when it has one. */
export function describeCardRule(
  template: CardTemplate,
  rule: CardTemplate["rules"][number],
): string {
  if (rule.message !== undefined && rule.message.trim().length > 0) return rule.message.trim();
  const when = rule.conditions
    .map((condition) => describeCardCondition(template.fields, condition))
    .join(" and ");
  return `Not allowed: ${describeCardCondition(template.fields, rule.deny)} when ${when}`;
}

/** A way a card does not follow its template. `key` stays the same while the cause does. */
export interface CardTemplateViolation {
  readonly key: string;
  readonly message: string;
}

/** Every way a card breaks its template's requirements, allowed values and rules. */
export function cardTemplateViolations(
  template: CardTemplate,
  board: BoardCanvasRecord,
  card: BoardCard,
): CardTemplateViolation[] {
  const violations: CardTemplateViolation[] = [];
  for (const field of CARD_BUILTIN_FIELDS) {
    if (
      cardBuiltinRequirement(template, field) === "required" &&
      isEmptyValue(subjectValue(board, card, field))
    ) {
      violations.push({
        key: `required:${field}`,
        message: `${CARD_BUILTIN_NAMES[field]} is required`,
      });
    }
  }
  const { priority, labels, assignee } = template.builtins;
  if (
    priority?.allowed !== undefined &&
    card.priority !== undefined &&
    !priority.allowed.includes(card.priority)
  ) {
    violations.push({
      key: "option:priority",
      message: `${PRIORITY_NAMES[card.priority]} priority is not allowed`,
    });
  }
  if (labels?.restrict === true) {
    const allowed = labels.options ?? [];
    for (const name of labelNames(board, card)) {
      if (!allowed.some((option) => sameText(option.name, name))) {
        violations.push({
          key: `option:labels:${name.toLocaleLowerCase("en")}`,
          message: `Label ${name || "Label"} is not allowed`,
        });
      }
    }
  }
  const name = card.assignee?.trim();
  if (
    assignee?.allowed !== undefined &&
    name !== undefined &&
    name.length > 0 &&
    !assignee.allowed.some((item) => sameText(item, name))
  ) {
    violations.push({ key: "option:assignee", message: `${name} is not an allowed assignee` });
  }
  for (const field of template.fields) {
    const value = card.fields?.[field.id];
    if (isEmptyValue(value)) {
      if (field.required === true) {
        violations.push({
          key: `required:field:${field.id}`,
          message: `${field.name} is required`,
        });
      }
    } else if (!isCardFieldValueFor(field, value)) {
      violations.push({
        key: `option:field:${field.id}`,
        message:
          field.type === "number"
            ? `${field.name} must be ${numberRangeText(field)}`
            : `${field.name} has a value the template does not allow`,
      });
    }
  }
  for (const rule of template.rules) {
    if (
      rule.conditions.every((condition) => cardConditionMatches(board, card, condition)) &&
      cardConditionMatches(board, card, rule.deny)
    ) {
      violations.push({ key: `rule:${rule.id}`, message: describeCardRule(template, rule) });
    }
  }
  return violations;
}

function numberRangeText(field: CardTemplateField): string {
  if (field.min !== undefined && field.max !== undefined) {
    return `from ${field.min} to ${field.max}`;
  }
  if (field.min !== undefined) return `at least ${field.min}`;
  if (field.max !== undefined) return `at most ${field.max}`;
  return "a number";
}

/** Violations of the live template a card was made from; none when that template is gone. */
export function boardCardViolations(
  templates: readonly CardTemplate[],
  board: BoardCanvasRecord,
  cardId: string,
): CardTemplateViolation[] {
  const card = board.cards[cardId];
  const template = templates.find((item) => item.id === card?.template);
  return card === undefined || template === undefined
    ? []
    : cardTemplateViolations(template, board, card);
}

/**
 * Why an edit must be refused: the message of the first violation the edit introduces to a
 * templated card. Violations the card already had do not block edits.
 */
export function cardTemplateEditBlock(
  templates: readonly CardTemplate[],
  before: BoardCanvasRecord,
  after: BoardCanvasRecord,
  cardId: string,
): string | undefined {
  if (after.cards[cardId] === undefined) return undefined;
  const existing = new Set(boardCardViolations(templates, before, cardId).map((item) => item.key));
  return boardCardViolations(templates, after, cardId).find((item) => !existing.has(item.key))
    ?.message;
}

/** Values entered in the new-card form for a template. Labels are named, not identified. */
export interface CardTemplateDraft {
  readonly title: string;
  readonly due?: string;
  readonly priority?: BoardCardPriority;
  readonly labels: readonly string[];
  readonly assignee?: string;
  readonly checklist: readonly string[];
  readonly estimate?: number;
  readonly color?: string;
  readonly notes: string;
  readonly fields: Readonly<Record<string, CardFieldValue>>;
}

/** A form draft prefilled with the template's title and defaults. */
export function createCardTemplateDraft(template: CardTemplate, today: string): CardTemplateDraft {
  const { due, priority, labels, assignee, checklist, estimate, color, notes } = template.builtins;
  const fields: Record<string, CardFieldValue> = {};
  for (const field of template.fields) {
    if (field.default !== undefined) fields[field.id] = field.default;
  }
  return {
    title: substituteTemplateText(template.title ?? "", { date: today, title: "" }),
    ...(due?.offsetDays === undefined ? {} : { due: addDays(today, due.offsetDays) }),
    ...(priority?.default === undefined ? {} : { priority: priority.default }),
    labels: labels?.default ?? [],
    ...(assignee?.default === undefined ? {} : { assignee: assignee.default }),
    checklist: checklist?.default ?? [],
    ...(estimate?.default === undefined ? {} : { estimate: estimate.default }),
    ...(color?.default === undefined ? {} : { color: color.default }),
    notes: notes?.default ?? "",
    fields,
  };
}

/** Adds whole days to a `YYYY-MM-DD` date. */
export function addDays(date: string, days: number): string {
  const time = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return new Date(time).toISOString().slice(0, 10);
}

/** The board ID of a label with this name, ignoring case. */
export function boardLabelIdByName(board: BoardCanvasRecord, name: string): string | undefined {
  return Object.entries(board.labels ?? {}).find(([, label]) => sameText(label.name, name))?.[0];
}

/**
 * Gives a board labels with these names, creating missing ones in the template's colors. Returns
 * the board and the label IDs that exist afterward.
 */
export function ensureBoardLabels(
  board: BoardCanvasRecord,
  names: readonly string[],
  template: CardTemplate | undefined,
  createId: () => string,
): { readonly board: BoardCanvasRecord; readonly ids: readonly string[] } {
  let next = board;
  const ids: string[] = [];
  for (const name of names) {
    let id = boardLabelIdByName(next, name);
    if (id === undefined && Object.keys(next.labels ?? {}).length < BOARD_LABEL_MAX) {
      id = createId();
      const option = template?.builtins.labels?.options?.find((item) => sameText(item.name, name));
      next = addBoardLabel(next, id, {
        name: option?.name ?? name.trim(),
        color: option?.color ?? DEFAULT_LABEL_COLOR,
      });
    }
    if (id !== undefined && !ids.includes(id)) ids.push(id);
  }
  return { board: next, ids };
}

/** Values a templated card carries, as Markdown round trips and template forms hand them over. */
export interface CardTemplateValues {
  readonly due?: string;
  readonly priority?: BoardCardPriority;
  readonly labels?: readonly string[];
  readonly assignee?: string;
  readonly checklist?: readonly { readonly text: string; readonly done: boolean }[];
  readonly estimate?: number;
  readonly color?: string;
  readonly fields?: Readonly<Record<string, CardFieldValue>>;
}

/**
 * Links an existing card to a template and fills its values, keeping only field values the
 * template's definitions accept. `template` is the live template, if the project has one.
 */
export function applyCardTemplateValues(
  board: BoardCanvasRecord,
  cardId: string,
  templateId: string,
  values: CardTemplateValues,
  template: CardTemplate | undefined,
  createId: () => string,
): BoardCanvasRecord {
  const definitions = template?.fields ?? board.cardTemplates?.[templateId]?.fields;
  if (board.cards[cardId] === undefined || definitions === undefined) return board;
  let next = template === undefined ? board : withBoardTemplateSnapshot(board, template);
  const labels = ensureBoardLabels(next, values.labels ?? [], template, createId);
  next = labels.board;
  const fields = Object.fromEntries(
    definitions.flatMap((field) => {
      const value = values.fields?.[field.id];
      return value !== undefined && isCardFieldValueFor(field, value) ? [[field.id, value]] : [];
    }),
  );
  const card = next.cards[cardId]!;
  const assignee = values.assignee?.trim();
  const updated: BoardCard = {
    ...card,
    template: templateId,
    ...(values.due === undefined ? {} : { due: values.due }),
    ...(values.priority === undefined ? {} : { priority: values.priority }),
    ...(labels.ids.length === 0
      ? {}
      : { labels: Object.fromEntries(labels.ids.map((id) => [id, true as const])) }),
    ...(assignee === undefined || assignee.length === 0 ? {} : { assignee }),
    ...(values.estimate === undefined ? {} : { estimate: values.estimate }),
    ...(values.color === undefined ? {} : { color: values.color }),
    ...(Object.keys(fields).length === 0 ? {} : { fields }),
  };
  next = { ...next, cards: { ...next.cards, [cardId]: updated } };
  for (const item of values.checklist ?? []) {
    const itemId = createId();
    next = addBoardChecklistItem(next, cardId, itemId, item.text);
    if (item.done && next.cards[cardId]?.checklist?.[itemId] !== undefined) {
      const checklist = next.cards[cardId].checklist;
      next = {
        ...next,
        cards: {
          ...next.cards,
          [cardId]: {
            ...next.cards[cardId],
            checklist: { ...checklist, [itemId]: { ...checklist[itemId]!, done: true } },
          },
        },
      };
    }
  }
  return next;
}

/**
 * Appends a card made from a template form to a column. Returns the board unchanged when the
 * column is gone or the board is full. Notes are flagged; their text is stored by the caller.
 */
export function addBoardCardFromTemplate(
  board: BoardCanvasRecord,
  columnId: string,
  cardId: string,
  template: CardTemplate,
  draft: CardTemplateDraft,
  createId: () => string,
): BoardCanvasRecord {
  if (Object.keys(board.cards).length >= BOARD_CARD_MAX) return board;
  const added = addBoardCard(board, columnId, cardId, draft.title.trim());
  if (added === board) return board;
  const next = applyCardTemplateValues(
    added,
    cardId,
    template.id,
    {
      ...(draft.due === undefined ? {} : { due: draft.due }),
      ...(draft.priority === undefined ? {} : { priority: draft.priority }),
      labels: draft.labels,
      ...(draft.assignee === undefined ? {} : { assignee: draft.assignee }),
      checklist: draft.checklist
        .map((text) => text.trim())
        .filter((text) => text.length > 0)
        .map((text) => ({ text, done: false })),
      ...(draft.estimate === undefined ? {} : { estimate: draft.estimate }),
      ...(draft.color === undefined ? {} : { color: draft.color }),
    },
    template,
    createId,
  );
  // Form values are kept even when the template rejects them, so the form can report them.
  const fields = Object.fromEntries(
    template.fields.flatMap((field) => {
      const value = draft.fields[field.id];
      return value !== undefined && !isEmptyValue(value) && isCardFieldValueShape(value)
        ? [[field.id, value]]
        : [];
    }),
  );
  const card = next.cards[cardId];
  if (card === undefined) return next;
  const { fields: _previous, ...rest } = card;
  const updated: BoardCard = {
    ...rest,
    ...(Object.keys(fields).length === 0 ? {} : { fields }),
    ...(draft.notes.trim().length === 0 ? {} : { notes: true as const }),
  };
  return { ...next, cards: { ...next.cards, [cardId]: updated } };
}

/** Problems with a form draft: an empty title, then the template's violations. */
export function cardTemplateDraftViolations(
  board: BoardCanvasRecord,
  columnId: string,
  template: CardTemplate,
  draft: CardTemplateDraft,
): CardTemplateViolation[] {
  const problems: CardTemplateViolation[] = [];
  if (draft.title.trim().length === 0) {
    problems.push({ key: "required:title", message: "Title is required" });
  }
  // Evaluate the card as it would be created, with throwaway IDs.
  let counter = 0;
  const previewId = () => `00000000-0000-4000-8000-${String((counter += 1)).padStart(12, "0")}`;
  const cardId = "00000000-0000-4000-8000-ffffffffffff";
  // Other cards cannot affect the result, and leaving them out avoids the card limit.
  const preview = addBoardCardFromTemplate(
    { ...board, cards: {} },
    columnId,
    cardId,
    template,
    { ...draft, title: draft.title.trim() || "Untitled" },
    previewId,
  );
  const card = preview.cards[cardId];
  if (card !== undefined) problems.push(...cardTemplateViolations(template, preview, card));
  return problems;
}

/** Sets one custom field value on a card, or removes it when `value` is undefined or empty. */
export function setBoardCardField(
  board: BoardCanvasRecord,
  cardId: string,
  fieldId: string,
  value: CardFieldValue | undefined,
): BoardCanvasRecord {
  const card = board.cards[cardId];
  if (card === undefined || card.template === undefined) return board;
  const { [fieldId]: previous, ...others } = card.fields ?? {};
  const empty = value === undefined || isEmptyValue(value);
  if (empty ? previous === undefined : JSON.stringify(previous) === JSON.stringify(value)) {
    return board;
  }
  const fields = empty ? others : { ...others, [fieldId]: value };
  const { fields: _previous, ...rest } = card;
  const updated: BoardCard = Object.keys(fields).length === 0 ? rest : { ...rest, fields };
  return { ...board, cards: { ...board.cards, [cardId]: updated } };
}

/**
 * Readable reasons a template cannot be saved, in form order; empty when it is valid. `others`
 * are the project's other templates, whose names must differ.
 */
export function cardTemplateProblems(
  template: CardTemplate,
  others: readonly CardTemplate[] = [],
): string[] {
  const problems: string[] = [];
  const name = template.name.trim();
  if (name.length === 0) problems.push("Give the template a name");
  else if (others.some((item) => item.id !== template.id && sameText(item.name, name))) {
    problems.push("Another card template already has this name");
  }
  const { priority, labels, assignee } = template.builtins;
  if (priority?.allowed !== undefined && priority.allowed.length === 0) {
    problems.push("Allow at least one priority");
  } else if (
    priority?.default !== undefined &&
    priority.allowed !== undefined &&
    !priority.allowed.includes(priority.default)
  ) {
    problems.push("The default priority is not one of the allowed priorities");
  }
  const labelNames = (labels?.options ?? []).map((option) => option.name.trim());
  if (labelNames.some((item) => item.length === 0)) problems.push("Name every template label");
  if (new Set(labelNames.map((item) => item.toLocaleLowerCase("en"))).size !== labelNames.length) {
    problems.push("Template label names must differ");
  }
  if (labels?.restrict === true && labelNames.length === 0) {
    problems.push("Add the labels cards may use, or allow any label");
  }
  if (assignee?.allowed !== undefined && assignee.allowed.length === 0) {
    problems.push("List at least one allowed assignee, or allow anyone");
  }
  const fieldNames = new Set<string>();
  template.fields.forEach((field, index) => {
    const label = field.name.trim() || `Field ${index + 1}`;
    if (field.name.trim().length === 0) problems.push(`Name field ${index + 1}`);
    else if (fieldNames.has(field.name.trim().toLocaleLowerCase("en"))) {
      problems.push(`Two fields are named ${field.name.trim()}`);
    }
    fieldNames.add(field.name.trim().toLocaleLowerCase("en"));
    if ((field.type === "single" || field.type === "multi") && (field.options ?? []).length === 0) {
      problems.push(`Add choices to ${label}`);
    }
    if ((field.options ?? []).some((option) => option.name.trim().length === 0)) {
      problems.push(`Name every choice of ${label}`);
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      problems.push(`${label} has a minimum above its maximum`);
    }
    if (field.default !== undefined && !isCardFieldValueFor(field, field.default)) {
      problems.push(`The default of ${label} is not allowed`);
    }
  });
  template.rules.forEach((rule, index) => {
    if (
      rule.conditions.length === 0 ||
      ![...rule.conditions, rule.deny].every((condition) =>
        isCardRuleCondition(template.fields, condition),
      )
    ) {
      problems.push(`Rule ${index + 1} refers to a field or choice that is gone, or has no value`);
    }
  });
  if (problems.length === 0 && !isCardTemplate({ ...template, name })) {
    problems.push("Some settings are out of range");
  }
  return problems;
}
