import {
  CARD_TEMPLATE_FIELD_MAX,
  CARD_TEMPLATE_MAX,
  isCardFieldValueShape,
  isCardTemplateSnapshot,
  type CardFieldValue,
  type CardTemplateSnapshot,
} from "./card-template-format.js";
import {
  decodeInkPointsBase64,
  encodeInkPointsBase64,
  InkPointCodecError,
} from "./ink-point-codec.js";
import {
  isSourceTagColor,
  isSourceTagHeader,
  isTagId,
  parseTagTarget,
  SOURCE_TAG_MIN_WIDTH,
  type SourceTagColor,
} from "./page-tags.js";
import { pdfBackgroundProblem, type PdfBackground } from "./pdf-background.js";
import { isHexColor, isIntegerInRange } from "./value-normalization.js";
import type { DiagramLabel, DiagramMarker, DiagramPathSegment } from "./diagram-model.js";
import { assertDiagramDocument, DIAGRAM_LIMITS } from "./diagram-validation.js";
import {
  nativeDiagramGroups,
  reconstructNativeDiagram,
  type DiagramMemberMetadata,
} from "./diagram-native.js";
import { isDiagramProjectionVersion } from "./diagram-projection.js";

/** Current canonical project schema version. */
export const CANONICAL_SCHEMA_VERSION = 2 as const;

export const CANONICAL_COORDINATE_DECIMALS = 3;
export const CANONICAL_STYLE_DECIMALS = 4;

const STABLE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MARKDOWN_SOURCE_PATTERN = /^markdown\/[0-9a-f-]+\.md$/;
const IMAGE_ASSET_PATTERN = /^assets\/[0-9a-f]{64}\.(?:png|jpe?g|gif|webp)$/;

export type JsonPrimitive = boolean | number | string | null;
export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
export type CanonicalMetadata = Readonly<Record<string, JsonValue>>;

export interface NotebookSettings {
  readonly defaultZoom: number;
  readonly metadata: CanonicalMetadata;
}

export interface NotebookManifest {
  readonly schemaVersion: typeof CANONICAL_SCHEMA_VERSION;
  readonly projectId: string;
  readonly title: string;
  readonly sectionIds: readonly string[];
  readonly settings: NotebookSettings;
}

export interface SectionManifest {
  readonly schemaVersion: typeof CANONICAL_SCHEMA_VERSION;
  readonly id: string;
  readonly title: string;
  readonly pageIds: readonly string[];
  readonly metadata: CanonicalMetadata;
}

export interface PageManifest {
  readonly schemaVersion: typeof CANONICAL_SCHEMA_VERSION;
  readonly id: string;
  readonly title: string;
  readonly metadata: CanonicalMetadata;
  /** The bounded canvas width and fixed, minimum scroll, or per-page height. */
  readonly canvasSize?: CanvasPageSize;
  /** Omit for a fixed single page. */
  readonly canvasFlow?: CanvasFlow;
  /** A PDF drawn behind the canvas; requires discrete pages. */
  readonly pdf?: PdfBackground;
}

export type CanvasFlow = "scroll" | "pages";

export interface CanvasPageSize {
  readonly width: number;
  readonly height: number;
}

export type CanonicalPoint = readonly [x: number, y: number];

interface CanvasRecordBase {
  readonly id: string;
  readonly layerId?: string;
  readonly groupId?: string;
  /** Blocks edits other than unlocking; a missing flag means unlocked. */
  readonly locked?: boolean;
  readonly position: CanonicalPoint;
  readonly z: number;
}

export interface MarkdownCanvasRecord extends CanvasRecordBase {
  readonly kind: "markdown";
  readonly textGroupId?: string;
  readonly markdownStyleId?: string;
  readonly width: number;
  readonly height: number;
  readonly source: string;
}

export interface ImageCanvasRecord extends CanvasRecordBase {
  readonly kind: "image";
  readonly width: number;
  readonly height: number;
  readonly asset: string;
}

export type InkPoint = CanonicalPoint;

export interface InkStyle {
  readonly color: string;
  readonly width: number;
  readonly opacity: number;
  readonly highlighter: boolean;
  readonly smoothing?: number;
}

export interface InkCanvasRecord extends CanvasRecordBase {
  readonly kind: "ink";
  readonly points: readonly InkPoint[];
  readonly style: InkStyle;
  /** ID of the recorded stroke this eraser fragment came from. */
  readonly inkReplaySourceId?: string;
}

export interface LineGeometry {
  readonly kind: "line";
  readonly start: CanonicalPoint;
  readonly end: CanonicalPoint;
}

export interface ArrowGeometry {
  readonly kind: "arrow";
  readonly start: CanonicalPoint;
  readonly end: CanonicalPoint;
  /** A point the arrow curves through; omitted for a straight arrow. */
  readonly via?: CanonicalPoint;
}

export interface RectangleGeometry {
  readonly kind: "rectangle";
  readonly width: number;
  readonly height: number;
  readonly radius?: number;
  /** Clockwise degrees about the box center in (-180, 180]; omitted when zero. */
  readonly rotation?: number;
}

export interface EllipseGeometry {
  readonly kind: "ellipse";
  readonly width: number;
  readonly height: number;
  /** Clockwise degrees about the box center in (-180, 180]; omitted when zero. */
  readonly rotation?: number;
}

/** Three vertices relative to the record position. */
export interface TriangleGeometry {
  readonly kind: "triangle";
  readonly vertices: readonly [CanonicalPoint, CanonicalPoint, CanonicalPoint];
}

/**
 * A page-aligned grid of cells filling a width-by-height box. With a zero gap the cells share
 * borders; otherwise each cell is a separate box and may have rounded corners.
 */
export interface TableGeometry {
  readonly kind: "table";
  readonly width: number;
  readonly height: number;
  readonly rows: number;
  readonly columns: number;
  /** World-space distance between neighboring cells; zero draws a shared-border grid. */
  readonly gap: number;
  /** Cell corner radius; omitted for sharp corners and only allowed when the gap is positive. */
  readonly cornerRadius?: number;
}

export interface PolygonGeometry {
  readonly kind: "polygon";
  readonly points: readonly CanonicalPoint[];
}

export interface PathGeometry {
  readonly kind: "path";
  readonly start: CanonicalPoint;
  readonly segments: readonly DiagramPathSegment[];
  readonly closed: boolean;
  readonly startMarker?: DiagramMarker;
  readonly endMarker?: DiagramMarker;
}

/** A self-contained label, with an optional normalized outline for interior fitting. */
export interface LabelGeometry {
  readonly kind: "label";
  readonly width: number;
  readonly height: number;
  readonly rotation?: number;
  readonly text: Omit<DiagramLabel, "frameScale" | "colorVariable">;
  readonly region?: readonly CanonicalPoint[];
}

export type BoundedShapeGeometry = RectangleGeometry | EllipseGeometry | LabelGeometry;
export type ShapeGeometry =
  | LineGeometry
  | ArrowGeometry
  | BoundedShapeGeometry
  | TriangleGeometry
  | TableGeometry
  | PolygonGeometry
  | PathGeometry;

/** Inclusive limits on a table's row and column counts. */
export const TABLE_DIMENSION_MIN = 1;
export const TABLE_DIMENSION_MAX = 20;

export interface ShapeStyle {
  readonly dash?: readonly number[];
  readonly strokeColor: string;
  readonly strokeWidth: number;
  readonly fillColor: string | null;
  readonly opacity: number;
}

export interface ShapeCanvasRecord extends CanvasRecordBase {
  readonly kind: "shape";
  readonly geometry: ShapeGeometry;
  readonly style: ShapeStyle;
  readonly diagram?: DiagramMemberMetadata;
}

/** One Kanban column; `order` is a fractional key sorted by code units, then by column ID. */
export interface BoardColumn {
  readonly name: string;
  readonly order: string;
  /** Marks the board's Done column; only the first marked column in order counts. */
  readonly done?: true;
  /** Work-in-progress limit; a column holding more cards is shown as over its limit. */
  readonly wipLimit?: number;
}

export const BOARD_CARD_PRIORITIES = ["1", "2", "3", "4", "5"] as const;
export type BoardCardPriority = (typeof BOARD_CARD_PRIORITIES)[number];

export function boardPriorityScore(value: unknown): BoardCardPriority | undefined {
  return BOARD_CARD_PRIORITIES.find((score) => score === value);
}

/** Reads a current effort score. */
export function boardEffortScore(value: unknown): number | undefined {
  return isIntegerInRange(value, 1, 5) ? value : undefined;
}

export const BOARD_COMMENT_TEXT_MAX = 20_000;

export interface BoardCardComment {
  readonly author: string;
  readonly authorId: string;
  readonly createdAt: string;
  readonly editedAt?: string;
  readonly source: string;
}

/** One checklist entry; entries are keyed by ID so concurrent edits merge per item. */
export interface BoardChecklistItem {
  readonly text: string;
  readonly done: boolean;
  readonly order: string;
}

/**
 * A board-defined colored label that cards reference by ID. Labels without an order key, from
 * boards that were never rearranged, come first by name; ordered labels follow by key.
 */
export interface BoardLabel {
  readonly name: string;
  readonly color: string;
  readonly order?: string;
}

/**
 * One Kanban card. A card whose column no longer exists, after a concurrent column deletion, is
 * shown in the first column. Every detail field is optional, so a new card is a title only.
 */
export interface BoardCard {
  readonly columnId: string;
  readonly order: string;
  readonly title: string;
  /** Stable ID of a linked page; the link survives page renames. */
  readonly pageId?: string;
  /** Calendar date as `YYYY-MM-DD`, without a time zone. */
  readonly due?: string;
  readonly priority?: BoardCardPriority;
  /** IDs of board labels; references to deleted labels are ignored. */
  readonly labels?: Readonly<Record<string, true>>;
  readonly assignee?: string;
  readonly checklist?: Readonly<Record<string, BoardChecklistItem>>;
  /** Accent color as six-digit hexadecimal. */
  readonly color?: string;
  /** Effort score from 1 to 5. */
  readonly estimate?: number;
  readonly comments?: Readonly<Record<string, BoardCardComment>>;
  /** The card has Markdown notes stored like a Markdown block, under the card's ID. */
  readonly notes?: true;
  /** ID of the project card template the card was made from. */
  readonly template?: string;
  /** Custom field values keyed by template field ID. */
  readonly fields?: Readonly<Record<string, CardFieldValue>>;
}

export type BoardDensity = "compact" | "detailed";

/**
 * A Kanban board. Columns and cards are keyed by stable ID so concurrent edits merge per card.
 * Its size is derived from its content by `boardLayout` and multiplied by its scale.
 */
export interface BoardCanvasRecord extends CanvasRecordBase {
  readonly kind: "board";
  readonly title: string;
  readonly columns: Readonly<Record<string, BoardColumn>>;
  readonly cards: Readonly<Record<string, BoardCard>>;
  readonly labels?: Readonly<Record<string, BoardLabel>>;
  /** World units per board layout unit. Older boards default to 1. */
  readonly scale?: number;
  /** Card faces are compact unless the board stores `detailed`. */
  readonly density?: "detailed";
  /**
   * Field definitions of the card templates its cards use, keyed by template ID, so cards show
   * their fields when the project template is gone or the board is in another project.
   */
  readonly cardTemplates?: Readonly<Record<string, CardTemplateSnapshot>>;
}

/** Limits that keep a board legible and its record small. */
export const BOARD_COLUMN_MAX = 20;
export const BOARD_CARD_MAX = 1000;
export const BOARD_SCALE_MIN = 0.25;
export const BOARD_SCALE_MAX = 4;
export const BOARD_TEXT_MAX = 1000;
export const BOARD_ORDER_KEY_MAX = 128;
export const BOARD_LABEL_MAX = 30;
export const BOARD_LABEL_NAME_MAX = 40;
export const BOARD_ASSIGNEE_MAX = 100;
export const BOARD_CHECKLIST_MAX = 100;
export const BOARD_ESTIMATE_MAX = 5;
export const BOARD_WIP_LIMIT_MAX = 999;
const BOARD_ORDER_KEY_PATTERN = /^[0-9A-Za-z]*[1-9A-Za-z]$/;
const BOARD_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Reports whether a value is a real calendar date written as `YYYY-MM-DD`. */
export function isBoardDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = BOARD_DATE_PATTERN.exec(value);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** IDs of the cards on a board that have Markdown notes. */
export function boardNoteIds(board: BoardCanvasRecord): string[] {
  return Object.entries(board.cards)
    .filter(([, card]) => card.notes === true)
    .map(([id]) => id);
}

/**
 * Sorted IDs of every Markdown source a page stores: Markdown blocks and card notes. Each names
 * one `markdown/<id>.md` file.
 */
export function markdownSourceIds(canvas: readonly CanvasRecord[]): string[] {
  return canvas
    .flatMap((record) =>
      record.kind === "markdown"
        ? [record.id]
        : record.kind === "board"
          ? boardNoteIds(record)
          : [],
    )
    .sort();
}

/** A destination point that references can jump to; its tag ID is unique on its page. */
export interface SourceTagCanvasRecord extends CanvasRecordBase {
  readonly kind: "source-tag";
  readonly tagId: string;
  readonly header?: string;
  readonly color?: SourceTagColor;
  /** A manually resized world-space width. Missing uses the default header-based width. */
  readonly width?: number;
}

/** A link to one source tag: `page-id/tag-id`, or a bare `tag-id` on the same page. */
export interface TagReferenceCanvasRecord extends CanvasRecordBase {
  readonly kind: "tag-reference";
  readonly target: string;
}

export type CanvasRecord =
  | MarkdownCanvasRecord
  | ImageCanvasRecord
  | InkCanvasRecord
  | ShapeCanvasRecord
  | BoardCanvasRecord
  | SourceTagCanvasRecord
  | TagReferenceCanvasRecord;

export interface ValidationIssue {
  readonly path: string;
  readonly message: string;
}

export type ValidationResult<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly issues: readonly ValidationIssue[] };

export type CanonicalDocumentKind = "notebook" | "section" | "page";

/** Quantizes a world coordinate to its canonical precision and removes negative zero. */
export function canonicalCoordinate(value: number): number {
  return roundCanonicalNumber(value, CANONICAL_COORDINATE_DECIMALS);
}

/** Validates a root notebook manifest without coercing input. */
export function validateNotebookManifest(value: unknown): ValidationResult<NotebookManifest> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) {
    return invalidRoot("notebook manifest must be an object");
  }

  exactKeys(value, ["projectId", "schemaVersion", "sectionIds", "settings", "title"], "$", issues);
  schemaVersion(value.schemaVersion, "$.schemaVersion", issues);
  stableId(value.projectId, "$.projectId", issues);
  stringValue(value.title, "$.title", issues);
  uniqueStableIds(value.sectionIds, "$.sectionIds", issues);
  notebookSettings(value.settings, "$.settings", issues);
  return result<NotebookManifest>(value, issues);
}

/** Validates a section manifest without coercing input. */
export function validateSectionManifest(value: unknown): ValidationResult<SectionManifest> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) {
    return invalidRoot("section manifest must be an object");
  }

  exactKeys(value, ["id", "metadata", "pageIds", "schemaVersion", "title"], "$", issues);
  schemaVersion(value.schemaVersion, "$.schemaVersion", issues);
  stableId(value.id, "$.id", issues);
  stringValue(value.title, "$.title", issues);
  uniqueStableIds(value.pageIds, "$.pageIds", issues);
  metadata(value.metadata, "$.metadata", issues);
  return result<SectionManifest>(value, issues);
}

/** Validates a page manifest without coercing input. */
export function validatePageManifest(value: unknown): ValidationResult<PageManifest> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) {
    return invalidRoot("page manifest must be an object");
  }

  exactKeys(value, ["id", "metadata", "schemaVersion", "title"], "$", issues, [
    "canvasSize",
    "canvasFlow",
    "pdf",
  ]);
  schemaVersion(value.schemaVersion, "$.schemaVersion", issues);
  stableId(value.id, "$.id", issues);
  stringValue(value.title, "$.title", issues);
  metadata(value.metadata, "$.metadata", issues);
  if ("canvasSize" in value) {
    if (isRecord(value.canvasSize)) {
      exactKeys(value.canvasSize, ["width", "height"], "$.canvasSize", issues);
      positiveCoordinate(value.canvasSize.width, "$.canvasSize.width", issues);
      positiveCoordinate(value.canvasSize.height, "$.canvasSize.height", issues);
    } else {
      issues.push({ path: "$.canvasSize", message: "must be an object" });
    }
  }
  if ("canvasFlow" in value) {
    if (value.canvasFlow !== "scroll" && value.canvasFlow !== "pages")
      issues.push({ path: "$.canvasFlow", message: "must be scroll or pages" });
    if (!("canvasSize" in value))
      issues.push({ path: "$.canvasFlow", message: "requires a canvas size" });
  }
  if ("pdf" in value) {
    const problem = pdfBackgroundProblem(value.pdf, value.canvasSize, value.canvasFlow);
    if (problem !== undefined) issues.push({ path: "$.pdf", message: problem });
  }
  return result<PageManifest>(value, issues);
}

/** Validates one independently identified canvas JSONL record. */
export function validateCanvasRecord(value: unknown): ValidationResult<CanvasRecord> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) {
    return invalidRoot("canvas record must be an object");
  }

  stableId(value.id, "$.id", issues);
  point(value.position, "$.position", issues);
  integer(value.z, "$.z", issues);
  if (value.layerId !== undefined && value.layerId !== DEFAULT_LAYER.id)
    stableId(value.layerId, "$.layerId", issues);
  if (value.groupId !== undefined) stableId(value.groupId, "$.groupId", issues);
  if (value.locked !== undefined && typeof value.locked !== "boolean") {
    issues.push({ path: "$.locked", message: "must be a boolean" });
  }
  if (value.kind === "markdown") {
    exactKeys(value, ["height", "id", "kind", "position", "source", "width", "z"], "$", issues, [
      "layerId",
      "groupId",
      "locked",
      "textGroupId",
      "markdownStyleId",
    ]);
    if (value.textGroupId !== undefined) stableId(value.textGroupId, "$.textGroupId", issues);
    if (value.markdownStyleId !== undefined)
      stableId(value.markdownStyleId, "$.markdownStyleId", issues);
    positiveCoordinate(value.width, "$.width", issues);
    positiveCoordinate(value.height, "$.height", issues);
    markdownSource(value.source, value.id, "$.source", issues);
  } else if (value.kind === "ink") {
    exactKeys(value, ["id", "kind", "points", "position", "style", "z"], "$", issues, [
      "layerId",
      "groupId",
      "locked",
      "inkReplaySourceId",
    ]);
    if (value.inkReplaySourceId !== undefined)
      stableId(value.inkReplaySourceId, "$.inkReplaySourceId", issues);
    inkPoints(value.points, "$.points", issues);
    inkStyle(value.style, "$.style", issues);
  } else if (value.kind === "shape") {
    exactKeys(value, ["geometry", "id", "kind", "position", "style", "z"], "$", issues, [
      "layerId",
      "groupId",
      "locked",
      "diagram",
    ]);
    if (value.diagram !== undefined) {
      if (value.groupId === undefined)
        issues.push({ path: "$.groupId", message: "diagram members require a group" });
      const metadata = value.diagram;
      if (!isRecord(metadata)) {
        issues.push({ path: "$.diagram", message: "expected diagram member metadata" });
      } else {
        exactKeys(metadata, ["partKey"], "$.diagram", issues, ["source", "revision"]);
        if (
          typeof metadata.partKey !== "string" ||
          !metadata.partKey ||
          metadata.partKey.length > 256
        )
          issues.push({ path: "$.diagram.partKey", message: "invalid diagram part key" });
        if (metadata.source !== undefined) {
          stableId(metadata.revision, "$.diagram.revision", issues);
          try {
            if (
              !isRecord(metadata.source) ||
              !isDiagramProjectionVersion(metadata.source.projectionVersion) ||
              Object.keys(metadata.source).length !== 2
            )
              throw new Error("Invalid diagram source");
            assertDiagramDocument(metadata.source.document);
          } catch {
            issues.push({ path: "$.diagram.source", message: "invalid diagram source graph" });
          }
        } else if (metadata.revision !== undefined) {
          issues.push({
            path: "$.diagram.revision",
            message: "only the source member has a revision",
          });
        }
      }
    }
    shapeGeometry(value.geometry, "$.geometry", issues);
    const geometry = isRecord(value.geometry) ? value.geometry : undefined;
    shapeStyle(value.style, "$.style", issues, geometry?.kind);
  } else if (value.kind === "image") {
    exactKeys(value, ["asset", "height", "id", "kind", "position", "width", "z"], "$", issues, [
      "layerId",
      "groupId",
      "locked",
    ]);
    positiveCoordinate(value.width, "$.width", issues);
    positiveCoordinate(value.height, "$.height", issues);
    imageAsset(value.asset, "$.asset", issues);
  } else if (value.kind === "board") {
    exactKeys(value, ["cards", "columns", "id", "kind", "position", "title", "z"], "$", issues, [
      "layerId",
      "groupId",
      "locked",
      "labels",
      "scale",
      "density",
      "cardTemplates",
    ]);
    boardText(value.title, "$.title", issues);
    boardColumns(value.columns, "$.columns", issues);
    boardCards(value.cards, "$.cards", issues);
    if (value.labels !== undefined) boardLabels(value.labels, "$.labels", issues);
    if (
      value.scale !== undefined &&
      (typeof value.scale !== "number" ||
        !Number.isFinite(value.scale) ||
        value.scale < BOARD_SCALE_MIN ||
        value.scale > BOARD_SCALE_MAX)
    ) {
      issues.push({
        path: "$.scale",
        message: `must be between ${BOARD_SCALE_MIN} and ${BOARD_SCALE_MAX}`,
      });
    }
    if (value.cardTemplates !== undefined) {
      boardCardTemplates(value.cardTemplates, "$.cardTemplates", issues);
    }
    if (value.density !== undefined && value.density !== "detailed") {
      issues.push({ path: "$.density", message: "must be detailed when present" });
    }
  } else if (value.kind === "source-tag") {
    exactKeys(value, ["id", "kind", "position", "tagId", "z"], "$", issues, [
      "layerId",
      "groupId",
      "locked",
      "header",
      "color",
      "width",
    ]);
    if (value.width !== undefined) {
      positiveCoordinate(value.width, "$.width", issues);
      if (typeof value.width === "number" && value.width < SOURCE_TAG_MIN_WIDTH) {
        issues.push({ path: "$.width", message: `must be at least ${SOURCE_TAG_MIN_WIDTH}` });
      }
    }
    if (value.color !== undefined && !isSourceTagColor(value.color)) {
      issues.push({ path: "$.color", message: "must be a source tag color" });
    }
    if (!isTagId(value.tagId)) {
      issues.push({ path: "$.tagId", message: "must be a kebab-case tag ID" });
    }
    if (value.header !== undefined && !isSourceTagHeader(value.header)) {
      issues.push({ path: "$.header", message: "must be a trimmed single-line header" });
    }
  } else if (value.kind === "tag-reference") {
    exactKeys(value, ["id", "kind", "position", "target", "z"], "$", issues, [
      "layerId",
      "groupId",
      "locked",
    ]);
    if (typeof value.target !== "string" || parseTagTarget(value.target) === undefined) {
      issues.push({ path: "$.target", message: "must be page-id/tag-id or tag-id" });
    }
  } else {
    issues.push({
      path: "$.kind",
      message: "must be markdown, image, ink, shape, board, source-tag, or tag-reference",
    });
  }
  return result<CanvasRecord>(value, issues);
}

/** Reports whether an untrusted value is canonical shape geometry. */
export function isShapeGeometry(value: unknown): value is ShapeGeometry {
  const issues: ValidationIssue[] = [];
  shapeGeometry(value, "$", issues);
  return issues.length === 0;
}

/** Validates a complete canvas collection, including permanent ID uniqueness. */
export function validateCanvasRecords(value: unknown): ValidationResult<readonly CanvasRecord[]> {
  if (!Array.isArray(value)) {
    return invalidRoot("canvas records must be an array");
  }

  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  const records = value.map((record: unknown, index) => {
    const recordResult = validateCanvasRecord(record);
    if (!recordResult.success) {
      for (const issue of recordResult.issues) {
        issues.push({ path: `$[${index}]${issue.path.slice(1)}`, message: issue.message });
      }
    }
    if (isRecord(record) && typeof record.id === "string") {
      if (seen.has(record.id)) {
        issues.push({ path: `$[${index}].id`, message: "must not duplicate another object ID" });
      }
      seen.add(record.id);
    }
    return recordResult.success ? recordResult.data : record;
  });
  // Card notes share the page's Markdown files, so their card IDs must be unique among them.
  value.forEach((record, index) => {
    if (!isRecord(record) || record.kind !== "board" || !isRecord(record.cards)) return;
    for (const [cardId, card] of Object.entries(record.cards)) {
      if (!isRecord(card) || card.notes !== true) continue;
      if (seen.has(cardId)) {
        issues.push({
          path: `$[${index}].cards.${cardId}`,
          message: "must not share its ID with another object or card notes",
        });
      }
      seen.add(cardId);
    }
  });
  if (issues.length === 0) {
    for (const [group, members] of nativeDiagramGroups(records as CanvasRecord[])) {
      try {
        reconstructNativeDiagram(members);
      } catch (error) {
        issues.push({
          path: "$",
          message: `Invalid diagram group ${group}: ${(error as Error).message}`,
        });
      }
    }
  }
  return result<readonly CanvasRecord[]>(records, issues);
}

/** Serializes a structured canonical file with sorted keys, two-space indentation, and one LF. */
export function serializeCanonicalJson(value: unknown): string {
  return `${JSON.stringify(sortJsonValue(value), null, 2)}\n`;
}

const COMPACT_RECORD_VERSION = 1;
const COMPACT_V1_INK_DEFAULTS = { opacity: 1, highlighter: false } as const;
const UTF8_ENCODER = new TextEncoder();

/** Serializes canvas records in stable z/ID order with one object per LF line. */
export function serializeCanvasJsonLines(
  records: readonly CanvasRecord[],
  layers?: readonly CanvasLayer[],
  serializeRecord = serializeCanvasRecord,
  pageSlots?: readonly string[],
): string {
  const ordered = [...records].sort(
    (left, right) => left.z - right.z || compareCodeUnits(left.id, right.id),
  );
  const lines = ordered.map((record) => serializeRecord(record)).join("\n");
  const header =
    layers === undefined && pageSlots === undefined
      ? ""
      : JSON.stringify(
          sortJsonValue({
            ...(layers === undefined ? {} : { layers: orderedLayers(layers) }),
            ...(pageSlots === undefined ? {} : { pageSlots }),
          }),
        ) + "\n";
  return header + (lines.length > 0 ? `${lines}\n` : "");
}

/** Reuses record lines across immutable snapshots. */
export function createCanvasRecordSerializer(): typeof serializeCanvasRecord {
  const cache = new WeakMap<CanvasRecord, string>();
  return (record) => {
    let line = cache.get(record);
    if (line === undefined) {
      line = serializeCanvasRecord(record);
      cache.set(record, line);
    }
    return line;
  };
}

/** Measures the UTF-8 bytes occupied by the canonical canvas JSONL representation. */
export function measureCanonicalCanvasBytes(
  records: readonly CanvasRecord[],
  layers?: readonly CanvasLayer[],
  pageSlots?: readonly string[],
): number {
  return UTF8_ENCODER.encode(serializeCanvasJsonLines(records, layers, undefined, pageSlots))
    .byteLength;
}

/** Measures each canonical canvas record as an independent JSONL line. */
export function measureCanonicalCanvasRecordBytes(
  records: readonly CanvasRecord[],
): Readonly<Record<string, number>> {
  const ordered = [...records].sort(
    (left, right) => left.z - right.z || compareCodeUnits(left.id, right.id),
  );
  return Object.fromEntries(
    ordered.map((record) => [
      record.id,
      UTF8_ENCODER.encode(`${serializeCanvasRecord(record)}\n`).byteLength,
    ]),
  );
}

function serializeCanvasRecord(value: CanvasRecord): string {
  const record = canonicalCanvasRecord(value);
  if (record.kind === "markdown") {
    const { source, ...fields } = record;
    if (!STABLE_ID_PATTERN.test(record.id) || source !== `markdown/${record.id}.md`) {
      throw new Error("Invalid Markdown source for canvas record");
    }
    return JSON.stringify(sortJsonValue({ ...fields, v: COMPACT_RECORD_VERSION }));
  }

  const unpacked = JSON.stringify(sortJsonValue(record));
  if (record.kind === "ink") {
    const points = encodeInkPointsBase64(record.points);
    if (points === undefined) return unpacked;
    const { opacity, highlighter, ...requiredStyle } = record.style;
    const compact = JSON.stringify(
      sortJsonValue({
        ...record,
        v: COMPACT_RECORD_VERSION,
        points,
        style: {
          ...requiredStyle,
          ...(opacity === COMPACT_V1_INK_DEFAULTS.opacity ? {} : { opacity }),
          ...(highlighter === COMPACT_V1_INK_DEFAULTS.highlighter ? {} : { highlighter }),
        },
      }),
    );
    if (UTF8_ENCODER.encode(compact).byteLength < UTF8_ENCODER.encode(unpacked).byteLength) {
      return compact;
    }
  }
  return unpacked;
}

/** Omits an explicit unlocked flag so locking and unlocking round-trip to the same bytes. */
function canonicalCanvasRecord(record: CanvasRecord): CanvasRecord {
  if (record.locked !== false) return record;
  const { locked: _locked, ...unlocked } = record;
  return unlocked as CanvasRecord;
}

function result<T>(value: unknown, issues: readonly ValidationIssue[]): ValidationResult<T> {
  return issues.length === 0 ? { success: true, data: value as T } : { success: false, issues };
}

function invalidRoot<T>(message: string): ValidationResult<T> {
  return { success: false, issues: [{ path: "$", message }] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  path: string,
  issues: ValidationIssue[],
  optional: readonly string[] = [],
): void {
  for (const key of Object.keys(value)) {
    if (!expected.includes(key) && !optional.includes(key)) {
      issues.push({
        path: `${path}.${key}`,
        message: "is not a recognized field in this schema version",
      });
    }
  }
  for (const key of expected) {
    if (!(key in value)) issues.push({ path: `${path}.${key}`, message: "is required" });
  }
}

function schemaVersion(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (value !== CANONICAL_SCHEMA_VERSION) {
    issues.push({ path, message: `must equal ${CANONICAL_SCHEMA_VERSION}` });
  }
}

function stableId(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (typeof value !== "string" || !STABLE_ID_PATTERN.test(value)) {
    issues.push({ path, message: "must be a lowercase RFC 4122 UUID" });
  }
}

function stringValue(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (typeof value !== "string") issues.push({ path, message: "must be a string" });
}

function uniqueStableIds(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!Array.isArray(value)) {
    issues.push({ path, message: "must be an array" });
    return;
  }
  const seen = new Set<string>();
  value.forEach((id, index) => {
    stableId(id, `${path}[${index}]`, issues);
    if (typeof id === "string" && seen.has(id)) {
      issues.push({ path: `${path}[${index}]`, message: "must not duplicate another ID" });
    }
    if (typeof id === "string") seen.add(id);
  });
}

function notebookSettings(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(value, ["defaultZoom", "metadata"], path, issues);
  positiveStyleNumber(value.defaultZoom, `${path}.defaultZoom`, issues);
  metadata(value.metadata, `${path}.metadata`, issues);
}

function metadata(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value) || !isJsonValue(value)) {
    issues.push({ path, message: "must be a JSON object containing only finite numbers" });
  }
}

function point(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!Array.isArray(value) || value.length !== 2) {
    issues.push({ path, message: "must be an [x, y] tuple" });
    return;
  }
  coordinate(value[0], `${path}[0]`, issues);
  coordinate(value[1], `${path}[1]`, issues);
}

function inkPoints(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!Array.isArray(value) || value.length === 0) {
    issues.push({ path, message: "must be a non-empty array" });
    return;
  }
  value.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    point(item, itemPath, issues);
  });
}

function inkStyle(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(value, ["color", "highlighter", "opacity", "width"], path, issues, ["smoothing"]);
  stringValue(value.color, `${path}.color`, issues);
  positiveCoordinate(value.width, `${path}.width`, issues);
  unitStyleNumber(value.opacity, `${path}.opacity`, issues);
  if (typeof value.highlighter !== "boolean") {
    issues.push({ path: `${path}.highlighter`, message: "must be a boolean" });
  }
  if (value.smoothing !== undefined) unitStyleNumber(value.smoothing, `${path}.smoothing`, issues);
}

function shapeGeometry(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  if (value.kind === "line" || value.kind === "arrow") {
    exactKeys(value, ["end", "kind", "start"], path, issues, value.kind === "arrow" ? ["via"] : []);
    point(value.start, `${path}.start`, issues);
    point(value.end, `${path}.end`, issues);
    if (value.via !== undefined) point(value.via, `${path}.via`, issues);
  } else if (value.kind === "rectangle" || value.kind === "ellipse" || value.kind === "label") {
    exactKeys(
      value,
      ["height", "kind", "width", ...(value.kind === "label" ? ["text"] : [])],
      path,
      issues,
      [
        "rotation",
        ...(value.kind === "rectangle" ? ["radius"] : value.kind === "label" ? ["region"] : []),
      ],
    );
    positiveCoordinate(value.width, `${path}.width`, issues);
    positiveCoordinate(value.height, `${path}.height`, issues);
    if (value.rotation !== undefined) rotation(value.rotation, `${path}.rotation`, issues);
    if (value.kind === "rectangle" && value.radius !== undefined) {
      coordinate(value.radius, `${path}.radius`, issues);
      if (typeof value.radius === "number" && value.radius < 0)
        issues.push({ path: `${path}.radius`, message: "must not be negative" });
    }
    if (value.kind === "label") {
      for (const key of ["width", "height"] as const) {
        if (typeof value[key] === "number" && value[key] > 2 * DIAGRAM_LIMITS.coordinate)
          issues.push({ path: `${path}.${key}`, message: "outside native label size limits" });
      }
      shapeLabel(value.text, `${path}.text`, issues);
      if (value.region !== undefined) shapePolygon(value.region, `${path}.region`, issues, true);
    }
  } else if (value.kind === "polygon") {
    exactKeys(value, ["kind", "points"], path, issues);
    shapePolygon(value.points, `${path}.points`, issues);
  } else if (value.kind === "path") {
    exactKeys(value, ["kind", "start", "segments", "closed"], path, issues, [
      "startMarker",
      "endMarker",
    ]);
    nativeShapePoint(value.start, `${path}.start`, issues);
    if (typeof value.closed !== "boolean")
      issues.push({ path: `${path}.closed`, message: "must be a boolean" });
    for (const key of ["startMarker", "endMarker"] as const) {
      if (
        value[key] !== undefined &&
        (typeof value[key] !== "string" ||
          !["none", "arrow", "triangle", "circle", "diamond", "bar"].includes(value[key]))
      )
        issues.push({ path: `${path}.${key}`, message: "invalid marker" });
    }
    if (
      !Array.isArray(value.segments) ||
      value.segments.length < 1 ||
      value.segments.length > DIAGRAM_LIMITS.pathSegments
    ) {
      issues.push({
        path: `${path}.segments`,
        message: `must contain 1 to ${DIAGRAM_LIMITS.pathSegments} path segments`,
      });
    } else
      value.segments.forEach((segment: unknown, index) => {
        const segmentPath = `${path}.segments[${index}]`;
        if (
          !isRecord(segment) ||
          typeof segment.kind !== "string" ||
          !["line", "quadratic", "cubic"].includes(segment.kind)
        ) {
          issues.push({ path: segmentPath, message: "invalid path segment" });
          return;
        }
        const controls =
          segment.kind === "quadratic"
            ? ["control"]
            : segment.kind === "cubic"
              ? ["control1", "control2"]
              : [];
        exactKeys(segment, ["kind", "to", ...controls], segmentPath, issues);
        for (const key of ["to", ...controls])
          nativeShapePoint(segment[key], `${segmentPath}.${key}`, issues);
      });
  } else if (value.kind === "triangle") {
    exactKeys(value, ["kind", "vertices"], path, issues);
    if (!Array.isArray(value.vertices) || value.vertices.length !== 3) {
      issues.push({ path: `${path}.vertices`, message: "must contain exactly three points" });
    } else {
      value.vertices.forEach((vertex, index) =>
        point(vertex, `${path}.vertices[${index}]`, issues),
      );
    }
  } else if (value.kind === "table") {
    exactKeys(value, ["columns", "gap", "height", "kind", "rows", "width"], path, issues, [
      "cornerRadius",
    ]);
    positiveCoordinate(value.width, `${path}.width`, issues);
    positiveCoordinate(value.height, `${path}.height`, issues);
    tableDimension(value.rows, `${path}.rows`, issues);
    tableDimension(value.columns, `${path}.columns`, issues);
    coordinate(value.gap, `${path}.gap`, issues);
    if (typeof value.gap === "number" && value.gap < 0) {
      issues.push({ path: `${path}.gap`, message: "must not be negative" });
    }
    if (value.cornerRadius !== undefined) {
      positiveCoordinate(value.cornerRadius, `${path}.cornerRadius`, issues);
      if (value.gap === 0) {
        issues.push({ path: `${path}.cornerRadius`, message: "requires a positive gap" });
      }
    }
  } else {
    issues.push({
      path: `${path}.kind`,
      message: "unsupported shape geometry",
    });
  }
}

function nativeShapePoint(value: unknown, path: string, issues: ValidationIssue[]): void {
  point(value, path, issues);
  if (
    Array.isArray(value) &&
    value.some((n) => typeof n === "number" && Math.abs(n) > 2 * DIAGRAM_LIMITS.coordinate)
  )
    issues.push({ path, message: "outside native shape coordinate limits" });
}

function shapePolygon(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
  normalized = false,
): void {
  if (!Array.isArray(value) || value.length < 3 || value.length > DIAGRAM_LIMITS.pathSegments) {
    issues.push({ path, message: `must contain 3 to ${DIAGRAM_LIMITS.pathSegments} points` });
    return;
  }
  value.forEach((vertex: unknown, index) => {
    nativeShapePoint(vertex, `${path}[${index}]`, issues);
    if (
      normalized &&
      Array.isArray(vertex) &&
      vertex.some((n) => typeof n !== "number" || n < 0 || n > 1)
    )
      issues.push({ path: `${path}[${index}]`, message: "must be within the normalized frame" });
  });
}

export const SHAPE_LABEL_MAX_LENGTH = DIAGRAM_LIMITS.labelLength;

function shapeLabel(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(
    value,
    [
      "source",
      "color",
      "fontSize",
      "minimumFontSize",
      "alignment",
      "wrap",
      "fit",
      "rotateWithItem",
      "padding",
    ],
    path,
    issues,
  );
  if (
    typeof value.source !== "string" ||
    value.source.length > SHAPE_LABEL_MAX_LENGTH ||
    Array.from(value.source).some((character) => {
      const code = character.charCodeAt(0);
      return (
        (code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159)
      );
    })
  )
    issues.push({ path: `${path}.source`, message: "invalid label source" });
  if (!isHexColor(value.color))
    issues.push({ path: `${path}.color`, message: "invalid label color" });
  for (const key of ["fontSize", "minimumFontSize", "padding"] as const) {
    coordinate(value[key], `${path}.${key}`, issues);
    const n = value[key];
    if (typeof n === "number" && (n < (key === "padding" ? 0 : 0.1) || n > 10_000))
      issues.push({ path: `${path}.${key}`, message: "outside label size limits" });
  }
  if (
    typeof value.minimumFontSize === "number" &&
    typeof value.fontSize === "number" &&
    value.minimumFontSize > value.fontSize
  )
    issues.push({ path: `${path}.minimumFontSize`, message: "must not exceed font size" });
  if (typeof value.alignment !== "string" || !["left", "right", "center"].includes(value.alignment))
    issues.push({ path: `${path}.alignment`, message: "invalid alignment" });
  for (const key of ["wrap", "fit", "rotateWithItem"] as const) {
    if (typeof value[key] !== "boolean")
      issues.push({ path: `${path}.${key}`, message: "must be a boolean" });
  }
}

function boardText(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (typeof value !== "string" || value.length > BOARD_TEXT_MAX) {
    issues.push({ path, message: `must be a string of at most ${BOARD_TEXT_MAX} characters` });
  }
}

function boardOrderKey(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (
    typeof value !== "string" ||
    value.length > BOARD_ORDER_KEY_MAX ||
    !BOARD_ORDER_KEY_PATTERN.test(value)
  ) {
    issues.push({ path, message: "must be a base-62 order key without a trailing zero" });
  }
}

function boardEntries(
  value: unknown,
  path: string,
  maximum: number,
  issues: ValidationIssue[],
  flags?: false,
): readonly [string, Record<string, unknown> | undefined][];
function boardEntries(
  value: unknown,
  path: string,
  maximum: number,
  issues: ValidationIssue[],
  flags: true,
): readonly [string, unknown][];
function boardEntries(
  value: unknown,
  path: string,
  maximum: number,
  issues: ValidationIssue[],
  flags = false,
): readonly [string, unknown][] {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object keyed by stable IDs" });
    return [];
  }
  const entries = Object.entries(value);
  if (entries.length > maximum) {
    issues.push({ path, message: `must have at most ${maximum} entries` });
  }
  return entries.map(([id, item]) => {
    stableId(id, `${path}.${id}`, issues);
    if (flags) return [id, item];
    if (!isRecord(item)) {
      issues.push({ path: `${path}.${id}`, message: "must be an object" });
      return [id, undefined];
    }
    return [id, item];
  });
}

function boardColumns(value: unknown, path: string, issues: ValidationIssue[]): void {
  for (const [id, column] of boardEntries(value, path, BOARD_COLUMN_MAX, issues)) {
    if (column === undefined) continue;
    const itemPath = `${path}.${id}`;
    exactKeys(column, ["name", "order"], itemPath, issues, ["done", "wipLimit"]);
    boardText(column.name, `${itemPath}.name`, issues);
    boardOrderKey(column.order, `${itemPath}.order`, issues);
    if (column.done !== undefined && column.done !== true) {
      issues.push({ path: `${itemPath}.done`, message: "must be true when present" });
    }
    if (
      column.wipLimit !== undefined &&
      !isIntegerInRange(column.wipLimit, 1, BOARD_WIP_LIMIT_MAX)
    ) {
      issues.push({
        path: `${itemPath}.wipLimit`,
        message: `must be an integer from 1 to ${BOARD_WIP_LIMIT_MAX}`,
      });
    }
  }
}

function boardCards(value: unknown, path: string, issues: ValidationIssue[]): void {
  for (const [id, card] of boardEntries(value, path, BOARD_CARD_MAX, issues)) {
    if (card === undefined) continue;
    const itemPath = `${path}.${id}`;
    exactKeys(card, ["columnId", "order", "title"], itemPath, issues, [
      "pageId",
      "due",
      "priority",
      "labels",
      "assignee",
      "checklist",
      "color",
      "estimate",
      "comments",
      "notes",
      "template",
      "fields",
    ]);
    stableId(card.columnId, `${itemPath}.columnId`, issues);
    boardOrderKey(card.order, `${itemPath}.order`, issues);
    boardText(card.title, `${itemPath}.title`, issues);
    if (card.pageId !== undefined) stableId(card.pageId, `${itemPath}.pageId`, issues);
    if (card.due !== undefined && !isBoardDate(card.due)) {
      issues.push({ path: `${itemPath}.due`, message: "must be a calendar date as YYYY-MM-DD" });
    }
    if (card.priority !== undefined && boardPriorityScore(card.priority) === undefined) {
      issues.push({
        path: `${itemPath}.priority`,
        message: "must be a priority score from 1 to 5",
      });
    }
    if (card.labels !== undefined) {
      for (const [labelId, flag] of boardEntries(
        card.labels,
        `${itemPath}.labels`,
        BOARD_LABEL_MAX,
        issues,
        true,
      )) {
        if (flag !== true) {
          issues.push({ path: `${itemPath}.labels.${labelId}`, message: "must be true" });
        }
      }
    }
    if (
      card.assignee !== undefined &&
      (typeof card.assignee !== "string" || card.assignee.length > BOARD_ASSIGNEE_MAX)
    ) {
      issues.push({
        path: `${itemPath}.assignee`,
        message: `must be a string of at most ${BOARD_ASSIGNEE_MAX} characters`,
      });
    }
    if (card.checklist !== undefined)
      boardChecklist(card.checklist, `${itemPath}.checklist`, issues);
    if (card.color !== undefined && !isHexColor(card.color)) {
      issues.push({ path: `${itemPath}.color`, message: "must be a six-digit hexadecimal color" });
    }
    if (card.estimate !== undefined && boardEffortScore(card.estimate) === undefined) {
      issues.push({ path: `${itemPath}.estimate`, message: "must be a valid effort score" });
    }
    if (card.comments !== undefined) boardComments(card.comments, `${itemPath}.comments`, issues);
    if (card.notes !== undefined && card.notes !== true) {
      issues.push({ path: `${itemPath}.notes`, message: "must be true when present" });
    }
    if (card.template !== undefined) stableId(card.template, `${itemPath}.template`, issues);
    if (card.fields !== undefined) {
      for (const [fieldId, fieldValue] of boardEntries(
        card.fields,
        `${itemPath}.fields`,
        CARD_TEMPLATE_FIELD_MAX,
        issues,
        true,
      )) {
        if (!isCardFieldValueShape(fieldValue)) {
          issues.push({
            path: `${itemPath}.fields.${fieldId}`,
            message: "must be text, a number, or a non-empty list of option IDs",
          });
        }
      }
    }
  }
}

function boardCardTemplates(value: unknown, path: string, issues: ValidationIssue[]): void {
  for (const [id, snapshot] of boardEntries(value, path, CARD_TEMPLATE_MAX, issues, true)) {
    if (!isCardTemplateSnapshot(snapshot)) {
      issues.push({ path: `${path}.${id}`, message: "must be a valid card template snapshot" });
    }
  }
}

function boardComments(value: unknown, path: string, issues: ValidationIssue[]): void {
  // Comments are keyed independently so concurrent posts on an empty timeline survive.
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object keyed by stable IDs" });
    return;
  }
  for (const [id, comment] of Object.entries(value)) {
    const itemPath = `${path}.${id}`;
    stableId(id, itemPath, issues);
    if (!isBoardCardComment(comment)) {
      issues.push({
        path: itemPath,
        message: "must be a valid Markdown comment with an author and timestamps",
      });
    }
  }
}

export function isBoardCardComment(value: unknown): value is BoardCardComment {
  if (!isRecord(value)) return false;
  const issues: ValidationIssue[] = [];
  exactKeys(value, ["author", "authorId", "createdAt", "source"], "$", issues, ["editedAt"]);
  if (issues.length > 0) return false;
  const timestamp = (value: unknown) =>
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
  const authorField = (name: unknown) =>
    typeof name === "string" && name.trim().length > 0 && name.length <= 100;
  return (
    authorField(value.author) &&
    authorField(value.authorId) &&
    timestamp(value.createdAt) &&
    (value.editedAt === undefined || timestamp(value.editedAt)) &&
    typeof value.source === "string" &&
    value.source.length <= BOARD_COMMENT_TEXT_MAX &&
    value.source.trim().length > 0
  );
}

function boardChecklist(value: unknown, path: string, issues: ValidationIssue[]): void {
  for (const [id, item] of boardEntries(value, path, BOARD_CHECKLIST_MAX, issues)) {
    if (item === undefined) continue;
    const itemPath = `${path}.${id}`;
    exactKeys(item, ["done", "order", "text"], itemPath, issues);
    boardText(item.text, `${itemPath}.text`, issues);
    boardOrderKey(item.order, `${itemPath}.order`, issues);
    if (typeof item.done !== "boolean")
      issues.push({ path: `${itemPath}.done`, message: "must be a boolean" });
  }
}

function boardLabels(value: unknown, path: string, issues: ValidationIssue[]): void {
  for (const [id, label] of boardEntries(value, path, BOARD_LABEL_MAX, issues)) {
    if (label === undefined) continue;
    const itemPath = `${path}.${id}`;
    exactKeys(label, ["color", "name"], itemPath, issues, ["order"]);
    if (label.order !== undefined) boardOrderKey(label.order, `${itemPath}.order`, issues);
    if (typeof label.name !== "string" || label.name.length > BOARD_LABEL_NAME_MAX) {
      issues.push({
        path: `${itemPath}.name`,
        message: `must be a string of at most ${BOARD_LABEL_NAME_MAX} characters`,
      });
    }
    if (!isHexColor(label.color)) {
      issues.push({ path: `${itemPath}.color`, message: "must be a six-digit hexadecimal color" });
    }
  }
}

function tableDimension(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isIntegerInRange(value, TABLE_DIMENSION_MIN, TABLE_DIMENSION_MAX)) {
    issues.push({
      path,
      message: `must be an integer from ${TABLE_DIMENSION_MIN} to ${TABLE_DIMENSION_MAX}`,
    });
  }
}

function rotation(value: unknown, path: string, issues: ValidationIssue[]): void {
  coordinate(value, path, issues);
  if (typeof value !== "number") return;
  if (value === 0) issues.push({ path, message: "must be omitted when zero" });
  else if (value <= -180 || value > 180) {
    issues.push({ path, message: "must be greater than -180 and at most 180" });
  }
}

function shapeStyle(value: unknown, path: string, issues: ValidationIssue[], kind: unknown): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(value, ["fillColor", "opacity", "strokeColor", "strokeWidth"], path, issues, ["dash"]);
  if (value.dash !== undefined) {
    if (!Array.isArray(value.dash) || value.dash.length > 32)
      issues.push({ path: `${path}.dash`, message: "invalid dash pattern" });
    else
      value.dash.forEach((value, index) =>
        positiveCoordinate(value, `${path}.dash[${index}]`, issues),
      );
  }
  stringValue(value.strokeColor, `${path}.strokeColor`, issues);
  if (kind === "line" || kind === "arrow" || kind === "table") {
    positiveCoordinate(value.strokeWidth, `${path}.strokeWidth`, issues);
  } else {
    coordinate(value.strokeWidth, `${path}.strokeWidth`, issues);
    if (typeof value.strokeWidth === "number" && value.strokeWidth < 0)
      issues.push({ path: `${path}.strokeWidth`, message: "must not be negative" });
  }
  if (value.fillColor !== null) stringValue(value.fillColor, `${path}.fillColor`, issues);
  unitStyleNumber(value.opacity, `${path}.opacity`, issues);
}

function integer(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    issues.push({ path, message: "must be a safe integer" });
  }
}

function coordinate(value: unknown, path: string, issues: ValidationIssue[]): void {
  preciseNumber(value, path, CANONICAL_COORDINATE_DECIMALS, issues);
}

function positiveCoordinate(value: unknown, path: string, issues: ValidationIssue[]): void {
  coordinate(value, path, issues);
  if (typeof value === "number" && value <= 0) {
    issues.push({ path, message: "must be greater than zero" });
  }
}

function positiveStyleNumber(value: unknown, path: string, issues: ValidationIssue[]): void {
  preciseNumber(value, path, CANONICAL_STYLE_DECIMALS, issues);
  if (typeof value === "number" && value <= 0) {
    issues.push({ path, message: "must be greater than zero" });
  }
}

function unitStyleNumber(value: unknown, path: string, issues: ValidationIssue[]): void {
  preciseNumber(value, path, CANONICAL_STYLE_DECIMALS, issues);
  if (typeof value === "number" && (value < 0 || value > 1)) {
    issues.push({ path, message: "must be between zero and one" });
  }
}

function preciseNumber(
  value: unknown,
  path: string,
  decimals: number,
  issues: ValidationIssue[],
): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    issues.push({ path, message: "must be a finite number" });
  } else if (roundCanonicalNumber(value, decimals) !== value) {
    issues.push({ path, message: `must have no more than ${decimals} decimal places` });
  }
}

function markdownSource(
  value: unknown,
  id: unknown,
  path: string,
  issues: ValidationIssue[],
): void {
  if (typeof value !== "string" || !MARKDOWN_SOURCE_PATTERN.test(value)) {
    issues.push({ path, message: "must be a relative markdown/<object-id>.md path" });
  } else if (typeof id === "string" && value !== `markdown/${id}.md`) {
    issues.push({ path, message: "must use the canvas object's stable ID as its filename" });
  }
}

function imageAsset(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (typeof value !== "string" || !IMAGE_ASSET_PATTERN.test(value)) {
    issues.push({ path, message: "must be a page-local content-addressed raster asset path" });
  }
}

function roundCanonicalNumber(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** decimals;
  const rounded = Math.round((value + Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort(compareCodeUnits)
        .map((key) => [key, sortJsonValue(value[key])]),
    );
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError("Canonical JSON cannot contain non-finite numbers");
  }
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return value;
  }
  throw new TypeError("Canonical JSON can contain only JSON values");
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export interface InkReplayStep {
  readonly elementId: string;
  readonly durationMs: number;
}

export interface InkReplayTake {
  readonly createdAt: number;
  readonly steps: readonly InkReplayStep[];
}

export interface CanvasLayer {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly order: number;
  /** Display opacity from just above 0 to below 1; omitted when the layer is fully opaque. */
  readonly opacity?: number;
  readonly inkReplayTakes?: Readonly<Record<string, InkReplayTake>>;
}
/** Lowest opacity a layer can be given, so a layer never disappears without being hidden. */
export const LAYER_OPACITY_MIN = 0.05;
export const DEFAULT_LAYER: CanvasLayer = {
  id: "default",
  name: "Default",
  visible: true,
  locked: false,
  order: 0,
};
export const DEFAULT_LAYERS: readonly CanvasLayer[] = [DEFAULT_LAYER];
export function layerIdOf(record: CanvasRecord): string {
  return record.layerId ?? DEFAULT_LAYER.id;
}
export function orderedLayers(layers: readonly CanvasLayer[] = DEFAULT_LAYERS): CanvasLayer[] {
  // Concurrent additions can share an order until the next explicit reorder.
  return [...layers].sort((a, b) => a.order - b.order || compareCodeUnits(a.id, b.id));
}
export interface CanvasContent {
  readonly canvas: readonly CanvasRecord[];
  readonly layers?: readonly CanvasLayer[];
  readonly pageSlots?: readonly string[];
}
export function validateCanvasContent(
  canvas: unknown,
  layers?: unknown,
  pageSlots?: unknown,
): ValidationResult<CanvasContent> {
  const records = validateCanvasRecords(canvas);
  if (!records.success) return records;
  const issues: ValidationIssue[] = [];
  const ids = new Set<string>();
  if (layers === undefined) ids.add(DEFAULT_LAYER.id);
  else {
    if (!Array.isArray(layers)) return invalidRoot("layers must be an array");
    layers.forEach((item, i) => {
      const path = `$.layers[${i}]`;
      if (!isRecord(item)) {
        issues.push({ path, message: "expected a layer" });
        return;
      }
      exactKeys(item, ["id", "name", "order", "visible", "locked"], path, issues, [
        "opacity",
        "inkReplayTakes",
      ]);
      if (item.inkReplayTakes !== undefined)
        validateInkReplayTakes(item.inkReplayTakes, path + ".inkReplayTakes", issues);
      if (
        item.opacity !== undefined &&
        (typeof item.opacity !== "number" ||
          !Number.isFinite(item.opacity) ||
          item.opacity < LAYER_OPACITY_MIN ||
          item.opacity >= 1)
      )
        issues.push({ path: path + ".opacity", message: "expected an opacity below 1" });
      if (item.id !== DEFAULT_LAYER.id) stableId(item.id, path + ".id", issues);
      if (typeof item.id === "string") {
        if (ids.has(item.id)) issues.push({ path, message: "duplicate layer ID" });
        ids.add(item.id);
      }
      if (typeof item.name !== "string" || !item.name.trim())
        issues.push({ path, message: "expected a layer name" });
      if (typeof item.visible !== "boolean" || typeof item.locked !== "boolean")
        issues.push({ path, message: "expected boolean visibility and lock" });
      if (
        typeof item.order !== "number" ||
        !Number.isSafeInteger(item.order) ||
        (item.id === DEFAULT_LAYER.id ? item.order !== 0 : item.order <= 0)
      )
        issues.push({ path, message: "invalid layer order" });
    });
    if (!ids.has(DEFAULT_LAYER.id))
      issues.push({ path: "$.layers", message: "missing default layer" });
  }
  if (pageSlots !== undefined) {
    if (!Array.isArray(pageSlots)) return invalidRoot("pageSlots must be an array");
    const slotIds = new Set<unknown>();
    pageSlots.forEach((id, i) => {
      const path = `$.pageSlots[${i}]`;
      stableId(id, path, issues);
      if (slotIds.has(id)) issues.push({ path, message: "duplicate page slot ID" });
      slotIds.add(id);
    });
  }
  records.data.forEach((record, i) => {
    if (!ids.has(layerIdOf(record)))
      issues.push({ path: "$[" + i + "].layerId", message: "unknown layer" });
  });
  if (issues.length) return { success: false, issues };
  return {
    success: true,
    data: {
      canvas: records.data,
      ...(layers === undefined ? {} : { layers: orderedLayers(layers as CanvasLayer[]) }),
      ...(pageSlots === undefined ? {} : { pageSlots: pageSlots as string[] }),
    },
  };
}

function validateInkReplayTakes(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "expected ink replay takes keyed by ID" });
    return;
  }
  for (const [id, take] of Object.entries(value)) {
    const takePath = path + "." + id;
    stableId(id, takePath, issues);
    if (!isRecord(take)) {
      issues.push({ path: takePath, message: "expected an ink replay take" });
      continue;
    }
    exactKeys(take, ["createdAt", "steps"], takePath, issues);
    if (
      typeof take.createdAt !== "number" ||
      !Number.isSafeInteger(take.createdAt) ||
      take.createdAt < 0 ||
      take.createdAt > 8_640_000_000_000_000
    ) {
      issues.push({ path: takePath + ".createdAt", message: "invalid recording time" });
    }
    if (!Array.isArray(take.steps) || take.steps.length === 0) {
      issues.push({ path: takePath + ".steps", message: "expected at least one replay step" });
      continue;
    }
    const ids = new Set<string>();
    take.steps.forEach((step, index) => {
      const stepPath = takePath + ".steps[" + index + "]";
      if (!isRecord(step)) {
        issues.push({ path: stepPath, message: "expected a replay step" });
        return;
      }
      exactKeys(step, ["elementId", "durationMs"], stepPath, issues);
      stableId(step.elementId, stepPath + ".elementId", issues);
      if (typeof step.elementId === "string") {
        if (ids.has(step.elementId))
          issues.push({ path: stepPath, message: "duplicate replay element" });
        ids.add(step.elementId);
      }
      if (
        typeof step.durationMs !== "number" ||
        !Number.isSafeInteger(step.durationMs) ||
        step.durationMs < 0
      ) {
        issues.push({ path: stepPath + ".durationMs", message: "invalid replay duration" });
      }
    });
  }
}

/** Decodes versioned records before validating the canonical records and optional canvas header. */
export function validateCanvasLines(lines: unknown): ValidationResult<CanvasContent> {
  if (!Array.isArray(lines)) return validateCanvasContent(lines);
  const header =
    isRecord(lines[0]) && ("layers" in lines[0] || "pageSlots" in lines[0]) ? lines[0] : undefined;
  if (
    header !== undefined &&
    Object.keys(header).some((key) => key !== "layers" && key !== "pageSlots")
  ) {
    return invalidRoot("invalid canvas header");
  }
  const issues: ValidationIssue[] = [];
  const records = (header === undefined ? lines : lines.slice(1)).map((line, index) =>
    decodeCanvasRecord(line, `$[${index}]`, issues),
  );
  if (issues.length > 0) return { success: false, issues };
  return validateCanvasContent(records, header?.layers, header?.pageSlots);
}

function decodeCanvasRecord(value: unknown, path: string, issues: ValidationIssue[]): unknown {
  if (!isRecord(value)) return value;
  if (!("v" in value)) {
    if (value.kind === "markdown") {
      issues.push({
        path: `${path}.v`,
        message: "Markdown records require canvas record version 1",
      });
    }
    return value;
  }
  const { v, ...record } = value;
  if (v !== COMPACT_RECORD_VERSION) {
    issues.push({ path: `${path}.v`, message: "unsupported canvas record version" });
  } else if (record.kind === "markdown") {
    stableId(record.id, `${path}.id`, issues);
    if ("source" in record) {
      issues.push({
        path: `${path}.source`,
        message: "must be omitted on a compact Markdown record",
      });
    }
    if (typeof record.id === "string" && STABLE_ID_PATTERN.test(record.id)) {
      return { ...record, source: `markdown/${record.id}.md` };
    }
  } else if (record.kind === "ink") {
    if (typeof record.points !== "string") {
      issues.push({ path: `${path}.points`, message: "must be packed ink points in Base64" });
    } else {
      try {
        return {
          ...record,
          points: decodeInkPointsBase64(record.points),
          style: isRecord(record.style)
            ? { ...COMPACT_V1_INK_DEFAULTS, ...record.style }
            : record.style,
        };
      } catch (error) {
        if (!(error instanceof InkPointCodecError)) throw error;
        issues.push({ path: `${path}.points`, message: error.message });
      }
    }
  } else {
    issues.push({ path: `${path}.kind`, message: "compact records support Markdown and ink" });
  }
  return value;
}
