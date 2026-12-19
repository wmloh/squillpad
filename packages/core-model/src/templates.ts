import {
  DEFAULT_LAYER,
  layerIdOf,
  orderedLayers,
  type CanvasLayer,
  type CanvasRecord,
  type ValidationIssue,
  type ValidationResult,
} from "./canonical-format.js";
import { elementBounds, type CanvasBounds } from "./canvas-elements.js";

/** Project-relative directory holding one subdirectory per shared template. */
export const TEMPLATES_DIRECTORY = "templates";
export const TEMPLATE_SCHEMA_VERSION = 1;
export const TEMPLATE_NAME_MAX = 100;
/** Most templates one project keeps, so listing stays quick. */
export const TEMPLATE_COUNT_MAX = 200;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MANIFEST_KEYS = new Set(["schemaVersion", "id", "name", "scope", "createdAt", "updatedAt"]);

/**
 * A shared template's `template.json`. Its canvas, Markdown and assets sit beside it with the same
 * layout as a page, so page validation applies to the content unchanged.
 */
export interface TemplateManifest {
  readonly schemaVersion: typeof TEMPLATE_SCHEMA_VERSION;
  readonly id: string;
  readonly name: string;
  /** Whether the template was saved from a whole page or from selected objects. */
  readonly scope: "page" | "selection";
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Validates a template manifest, rejecting unknown keys like other canonical documents. */
export function validateTemplateManifest(value: unknown): ValidationResult<TemplateManifest> {
  const issues: ValidationIssue[] = [];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { success: false, issues: [{ path: "$", message: "expected a template manifest" }] };
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!MANIFEST_KEYS.has(key)) issues.push({ path: `$.${key}`, message: "unknown key" });
  }
  if (record.schemaVersion !== TEMPLATE_SCHEMA_VERSION) {
    issues.push({ path: "$.schemaVersion", message: "unsupported template schema version" });
  }
  if (typeof record.id !== "string" || !UUID.test(record.id)) {
    issues.push({ path: "$.id", message: "expected a UUID" });
  }
  if (!isTemplateName(record.name)) {
    issues.push({ path: "$.name", message: `expected 1-${TEMPLATE_NAME_MAX} characters` });
  }
  if (record.scope !== "page" && record.scope !== "selection") {
    issues.push({ path: "$.scope", message: "expected page or selection" });
  }
  for (const key of ["createdAt", "updatedAt"] as const) {
    const time = record[key];
    if (typeof time !== "string" || Number.isNaN(Date.parse(time))) {
      issues.push({ path: `$.${key}`, message: "expected an ISO timestamp" });
    }
  }
  return issues.length === 0
    ? { success: true, data: record as unknown as TemplateManifest }
    : { success: false, issues };
}

/** Returns whether a value is a trimmed, non-empty template name within the length limit. */
export function isTemplateName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= TEMPLATE_NAME_MAX &&
    value.trim() === value
  );
}

/** Normalizes user input to a template name, or undefined when nothing usable remains. */
export function normalizeTemplateName(value: string): string | undefined {
  const name = value.replace(/\s+/gu, " ").trim().slice(0, TEMPLATE_NAME_MAX).trim();
  return name.length === 0 ? undefined : name;
}

/** Values substituted into template Markdown when it is inserted or turned into a page. */
export interface TemplateValues {
  /** The viewer's local date as `YYYY-MM-DD`. */
  readonly date: string;
  /** The title of the page receiving the template. */
  readonly title: string;
}

/** Replaces `{{date}}` and `{{title}}` (spaces inside the braces allowed); others stay as text. */
export function substituteTemplateText(source: string, values: TemplateValues): string {
  return source.replace(/\{\{\s*(date|title)\s*\}\}/gu, (_match, name: "date" | "title") =>
    name === "date" ? values.date : values.title,
  );
}

/** Applies {@link substituteTemplateText} to every Markdown source of a template. */
export function substituteTemplateMarkdown(
  markdown: Readonly<Record<string, string>>,
  values: TemplateValues,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(markdown).map(([id, source]) => [id, substituteTemplateText(source, values)]),
  );
}

/** Returns a local calendar date as `YYYY-MM-DD`. */
export function localDateString(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Union of the records' world-space bounds, or undefined for empty content. */
export function templateBounds(canvas: readonly CanvasRecord[]): CanvasBounds | undefined {
  if (canvas.length === 0) return undefined;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const record of canvas) {
    const bounds = elementBounds(record);
    minX = Math.min(minX, bounds.x);
    minY = Math.min(minY, bounds.y);
    maxX = Math.max(maxX, bounds.x + bounds.width);
    maxY = Math.max(maxY, bounds.y + bounds.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Where inserted template records go: the target page's layers and a template-to-page map. */
export interface TemplateLayerMatch {
  /** The target layers, with any recreated layers added on top. */
  readonly layers: readonly CanvasLayer[];
  /** Target layer ID for each template layer ID used by the records. */
  readonly layerIds: ReadonlyMap<string, string>;
  /** Whether `layers` differs from the target layers. */
  readonly changed: boolean;
}

/**
 * Matches the layers a template's records use to the target page. Default-layer records join the
 * active layer, as a paste does. A named layer joins the target layer with the same name (ignoring
 * case and surrounding spaces) or is recreated, visible and unlocked, above the existing layers.
 */
export function matchTemplateLayers(
  templateLayers: readonly CanvasLayer[] | undefined,
  records: readonly CanvasRecord[],
  targetLayers: readonly CanvasLayer[],
  activeLayerId: string,
  createId: () => string,
): TemplateLayerMatch {
  const used = new Set(records.map(layerIdOf));
  const key = (name: string) => name.trim().toLocaleLowerCase();
  const byName = new Map<string, string>();
  for (const layer of orderedLayers(targetLayers)) {
    if (!byName.has(key(layer.name))) byName.set(key(layer.name), layer.id);
  }
  let order = Math.max(0, ...targetLayers.map((layer) => layer.order));
  const added: CanvasLayer[] = [];
  const layerIds = new Map<string, string>();
  for (const layer of orderedLayers(templateLayers)) {
    if (!used.has(layer.id)) continue;
    if (layer.id === DEFAULT_LAYER.id) {
      layerIds.set(layer.id, activeLayerId);
      continue;
    }
    const existing = byName.get(key(layer.name));
    if (existing !== undefined) {
      layerIds.set(layer.id, existing);
      continue;
    }
    order += 1;
    const created = { id: createId(), name: layer.name, visible: true, locked: false, order };
    added.push(created);
    byName.set(key(layer.name), created.id);
    layerIds.set(layer.id, created.id);
  }
  // Records on a layer the template does not list (not valid content) join the active layer.
  for (const id of used) if (!layerIds.has(id)) layerIds.set(id, activeLayerId);
  return {
    layers: added.length === 0 ? targetLayers : [...targetLayers, ...added],
    layerIds,
    changed: added.length > 0,
  };
}
