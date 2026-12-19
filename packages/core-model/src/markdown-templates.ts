import type { CanonicalMetadata, JsonValue } from "./canonical-format.js";
import { substituteTemplateText, type TemplateValues } from "./templates.js";

/** Project Markdown snippet offered by the slash menu and inserted inline. */
export interface MarkdownTemplate {
  readonly id: string;
  readonly name: string;
  readonly body: string;
}

export const MARKDOWN_TEMPLATES_METADATA_KEY = "squillpad:markdown-templates";
export const MARKDOWN_TEMPLATE_MAX = 100;
export const MARKDOWN_TEMPLATE_NAME_MAX = 80;
export const MARKDOWN_TEMPLATE_BODY_MAX = 20_000;

const STABLE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CURSOR_PATTERN = /\{\{\s*cursor\s*\}\}/gu;

const nameKey = (name: string) => name.trim().toLocaleLowerCase("en");

export function isMarkdownTemplate(value: unknown): value is MarkdownTemplate {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  return (
    keys.length === 3 &&
    typeof record.id === "string" &&
    STABLE_ID_PATTERN.test(record.id) &&
    typeof record.name === "string" &&
    record.name.trim().length > 0 &&
    record.name === record.name.trim() &&
    record.name.length <= MARKDOWN_TEMPLATE_NAME_MAX &&
    typeof record.body === "string" &&
    record.body.length <= MARKDOWN_TEMPLATE_BODY_MAX
  );
}

/** Templates with distinct IDs and names, within the project limit. */
export function isMarkdownTemplateList(value: unknown): value is readonly MarkdownTemplate[] {
  if (!Array.isArray(value) || value.length > MARKDOWN_TEMPLATE_MAX) return false;
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const template of value) {
    if (!isMarkdownTemplate(template)) return false;
    if (ids.has(template.id) || names.has(nameKey(template.name))) return false;
    ids.add(template.id);
    names.add(nameKey(template.name));
  }
  return true;
}

/** Reasons a template cannot be saved next to the project's other templates; empty when valid. */
export function markdownTemplateProblems(
  template: MarkdownTemplate,
  templates: readonly MarkdownTemplate[],
): readonly string[] {
  const problems: string[] = [];
  const name = template.name.trim();
  if (name.length === 0) problems.push("Give the template a name.");
  else if (name.length > MARKDOWN_TEMPLATE_NAME_MAX) {
    problems.push(`Names can be at most ${MARKDOWN_TEMPLATE_NAME_MAX} characters.`);
  } else if (
    templates.some((item) => item.id !== template.id && nameKey(item.name) === nameKey(name))
  ) {
    problems.push("Another Markdown template already has this name.");
  }
  if (template.body.length > MARKDOWN_TEMPLATE_BODY_MAX) {
    problems.push(`Templates can be at most ${MARKDOWN_TEMPLATE_BODY_MAX} characters.`);
  }
  if (
    !templates.some((item) => item.id === template.id) &&
    templates.length >= MARKDOWN_TEMPLATE_MAX
  ) {
    problems.push(`A project can have at most ${MARKDOWN_TEMPLATE_MAX} Markdown templates.`);
  }
  return problems;
}

/** Project Markdown templates sorted by name; invalid entries are skipped. */
export function readMarkdownTemplates(metadata: CanonicalMetadata): readonly MarkdownTemplate[] {
  const value = metadata[MARKDOWN_TEMPLATES_METADATA_KEY];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const templates = (value as { readonly templates?: unknown }).templates;
  if (!Array.isArray(templates)) return [];
  return sortMarkdownTemplates(templates.filter(isMarkdownTemplate));
}

export function sortMarkdownTemplates(
  templates: readonly MarkdownTemplate[],
): readonly MarkdownTemplate[] {
  return [...templates].sort(
    (left, right) =>
      left.name.localeCompare(right.name, "en", { sensitivity: "base" }) ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
}

/** Adds a template or replaces the one with its ID. */
export function withMarkdownTemplate(
  metadata: CanonicalMetadata,
  template: MarkdownTemplate,
): CanonicalMetadata {
  if (!isMarkdownTemplate(template)) throw new Error("Markdown template is invalid");
  const problems = markdownTemplateProblems(template, readMarkdownTemplates(metadata));
  if (problems.length > 0) throw new Error(problems[0]);
  const others = readMarkdownTemplates(metadata).filter((item) => item.id !== template.id);
  return writeTemplates(metadata, [...others, template]);
}

/** Replaces every project Markdown template at once, such as after merging an import. */
export function withMarkdownTemplates(
  metadata: CanonicalMetadata,
  templates: readonly MarkdownTemplate[],
): CanonicalMetadata {
  if (!isMarkdownTemplateList(templates)) throw new Error("Markdown templates are invalid");
  return writeTemplates(metadata, templates);
}

export function withoutMarkdownTemplate(
  metadata: CanonicalMetadata,
  id: string,
): CanonicalMetadata {
  const current = readMarkdownTemplates(metadata);
  if (!current.some((item) => item.id === id)) return metadata;
  return writeTemplates(
    metadata,
    current.filter((item) => item.id !== id),
  );
}

function writeTemplates(
  metadata: CanonicalMetadata,
  templates: readonly MarkdownTemplate[],
): CanonicalMetadata {
  const stored = sortMarkdownTemplates(templates).map(({ id, name, body }) => ({
    id,
    name,
    body,
  })) as JsonValue;
  return { ...metadata, [MARKDOWN_TEMPLATES_METADATA_KEY]: { templates: stored } };
}

/**
 * Merges imported templates by normalized name first and stable ID second: a match takes the
 * imported body and keeps the destination ID; unmatched templates are added.
 */
export function mergeMarkdownTemplates(
  current: readonly MarkdownTemplate[],
  imported: readonly MarkdownTemplate[],
): readonly MarkdownTemplate[] {
  if (!isMarkdownTemplateList(imported)) throw new Error("Imported Markdown templates are invalid");
  const templates = [...current];
  const claimed = new Set<string>();
  for (const template of imported) {
    const nameIndex = templates.findIndex((item) => nameKey(item.name) === nameKey(template.name));
    const idIndex = templates.findIndex((item) => item.id === template.id);
    const targetIndex = nameIndex >= 0 ? nameIndex : idIndex;
    if (targetIndex < 0) {
      templates.push(template);
      claimed.add(template.id);
      continue;
    }
    const target = templates[targetIndex]!;
    if (claimed.has(target.id)) {
      throw new Error("Imported Markdown templates have an ambiguous name and ID collision");
    }
    claimed.add(target.id);
    templates[targetIndex] = { ...template, id: target.id };
  }
  if (templates.length > MARKDOWN_TEMPLATE_MAX) {
    throw new Error(`A project can have at most ${MARKDOWN_TEMPLATE_MAX} Markdown templates`);
  }
  if (new Set(templates.map((item) => nameKey(item.name))).size !== templates.length) {
    throw new Error("Imported Markdown templates would give two templates the same name");
  }
  return sortMarkdownTemplates(templates);
}

/**
 * Fills `{{date}}` and `{{title}}` and removes every `{{cursor}}` marker. The caret goes where the
 * first marker was, or after the text when there is none.
 */
export function expandMarkdownTemplate(
  body: string,
  values: TemplateValues,
): { readonly text: string; readonly caret: number } {
  const filled = substituteTemplateText(body, values);
  let caret: number | undefined;
  let removed = 0;
  const text = filled.replace(CURSOR_PATTERN, (match, offset: number) => {
    caret ??= offset - removed;
    removed += match.length;
    return "";
  });
  return { text, caret: caret ?? text.length };
}
