import {
  DIAGRAM_CATALOG_CATEGORIES,
  type DiagramCatalogCategory,
} from "./diagram-preset-builder.js";
import { isTodoData, type TodoData } from "./todo.js";
import {
  serializeCanonicalJson,
  BOARD_CARD_PRIORITIES,
  BOARD_COLUMN_MAX,
  BOARD_TEXT_MAX,
  type InkStyle,
  type ShapeStyle,
  TABLE_DIMENSION_MAX,
  TABLE_DIMENSION_MIN,
  type ValidationIssue,
  type ValidationResult,
} from "./canonical-format.js";
import type { BoardFilter } from "./kanban-workflow.js";
import {
  isShortcutCommandId,
  validateShortcutOverrides,
  type ShortcutOverrides,
} from "./keyboard-shortcuts.js";
import {
  DRAWING_PALETTE_MAX_SLOTS,
  DRAWING_PALETTE_MIN_SLOTS,
  type ProfileDrawingPalettes,
} from "./profile-preferences.js";
import {
  isHexColor,
  isIntegerInRange,
  isPositiveFiniteNumber,
  isUnitInterval,
} from "./value-normalization.js";

/** Version of the canonical per-profile settings record. */
export const PROFILE_SETTINGS_SCHEMA_VERSION = 1 as const;

/** Bounds and default for the profile-level arrow-key pan speed multiplier. */
export const KEYBOARD_PAN_SPEED_MULTIPLIER_MIN = 0.25;
export const KEYBOARD_PAN_SPEED_MULTIPLIER_MAX = 4;
export const KEYBOARD_PAN_SPEED_MULTIPLIER_STEP = 0.25;
export const DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER = 1;

/** Most favorite pages one profile keeps in a project. */
export const FAVORITE_PAGES_MAX = 100;

const PAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Identifies a portable SquillPad profile-settings export. */
export const PROFILE_SETTINGS_EXPORT_FORMAT = "squillpad-profile-settings" as const;

/** The application theme persisted with a profile. */
export type ProfileApplicationTheme = "light" | "dark";

/** The render-only paper treatment persisted with a profile. */
export type ProfilePageBackground = "blank" | "ruled" | "grid";

/** A drawing tool that can be remembered as the profile's last active tool. */
export type ProfileDrawingTool =
  | "select"
  | "pan"
  | "insert-space"
  | "laser"
  | "text"
  | "pen"
  | "highlighter"
  | "eraser"
  | "line"
  | "arrow"
  | "curved-arrow"
  | "rectangle"
  | "ellipse"
  | "table";

/** The eraser behavior remembered by a profile. */
export type ProfileEraserMode = "stroke" | "segment";

/** Whether new tables draw sharp or rounded cell corners. */
export type ProfileTableBorder = "sharp" | "rounded";

/** Inclusive limits for the table tool's cell gap and rounded corner radius. */
export const TABLE_GAP_MIN = 0;
export const TABLE_GAP_MAX = 64;
export const TABLE_CORNER_RADIUS_MIN = 2;
export const TABLE_CORNER_RADIUS_MAX = 32;

/** Settings applied to tables drawn with the table tool. */
export interface ProfileTablePreferences {
  readonly strokeColor: string;
  readonly strokeWidth: number;
  readonly fillColor: string | null;
  readonly opacity: number;
  readonly rows: number;
  readonly columns: number;
  readonly gap: number;
  /** Rounded corners apply only while the gap is positive. */
  readonly border: ProfileTableBorder;
  readonly cornerRadius: number;
}

export interface ProfileApplicationPreferences {
  readonly theme: ProfileApplicationTheme;
  readonly pageBackground: ProfilePageBackground;
}

export interface ProfileDrawingPreferences {
  readonly lastTool: ProfileDrawingTool;
  readonly pen: InkStyle;
  readonly highlighter: InkStyle;
  readonly penDrawsTouchNavigates: boolean;
  readonly radialToolbarEnabled: boolean;
  /** Shows the fullscreen canvas minimap. */
  readonly minimapEnabled: boolean;
  /** Moves the canvas layers panel default, minimap, touch release and layer picker to the right. */
  readonly leftHandedMode: boolean;
  readonly eraserMode: ProfileEraserMode;
  readonly eraserWidth: number;
  readonly shape: ShapeStyle;
  readonly table: ProfileTablePreferences;
}

/** Personal library view for a committed diagram, independent of its graph. */
export interface DiagramLibraryState {
  readonly open: boolean;
  readonly expandedCategories: readonly DiagramCatalogCategory[];
}

export const DEFAULT_DIAGRAM_LIBRARY_STATE: DiagramLibraryState = {
  open: true,
  expandedCategories: [],
};

export function isDiagramLibraryState(value: unknown): value is DiagramLibraryState {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) => key === "open" || key === "expandedCategories") &&
    typeof value.open === "boolean" &&
    Array.isArray(value.expandedCategories) &&
    value.expandedCategories.every((id) =>
      DIAGRAM_CATALOG_CATEGORIES.some((category) => category.id === id),
    ) &&
    new Set(value.expandedCategories).size === value.expandedCategories.length
  );
}

export function isDiagramLibraryStateId(value: unknown): value is string {
  return typeof value === "string" && PAGE_ID_PATTERN.test(value);
}

export const DIAGRAM_CONNECTOR_TYPES = [
  "connector-arrow",
  "connector-elbow",
  "connector-curved",
  "connector-line",
] as const;
export type DiagramConnectorType = (typeof DIAGRAM_CONNECTOR_TYPES)[number];
export interface DiagramConnectorPreferences {
  readonly enabled: readonly DiagramConnectorType[];
  readonly active: DiagramConnectorType;
}
export const DEFAULT_DIAGRAM_CONNECTOR_PREFERENCES: DiagramConnectorPreferences = {
  enabled: DIAGRAM_CONNECTOR_TYPES,
  active: "connector-arrow",
};

export function isDiagramConnectorPreferences(
  value: unknown,
): value is DiagramConnectorPreferences {
  return (
    isRecord(value) &&
    Array.isArray(value.enabled) &&
    value.enabled.length > 0 &&
    value.enabled.every((type: unknown) => DIAGRAM_CONNECTOR_TYPES.some((id) => id === type)) &&
    new Set(value.enabled).size === value.enabled.length &&
    value.enabled.includes(value.active) &&
    Object.keys(value).every((key) => key === "enabled" || key === "active")
  );
}

/** Complete profile preferences that may be synchronized and exported. */
export interface ProfileSettings {
  readonly application: ProfileApplicationPreferences;
  readonly drawing: ProfileDrawingPreferences;
  readonly keyboardPanSpeedMultiplier: number;
  readonly toolbarHeight: number;
  readonly palmRejection: boolean;
  readonly drawingPalettes: ProfileDrawingPalettes;
  /**
   * The profile's favorite pages in this project, in the order they were added. Exports leave it
   * out because page IDs belong to one project.
   */
  readonly favoritePageIds?: readonly string[];
  readonly homeBoardPins?: readonly HomeBoardPin[];
  readonly diagramLibraryStates?: Readonly<Record<string, DiagramLibraryState>>;
  readonly diagramConnectorPreferences?: DiagramConnectorPreferences;
  readonly todo?: TodoData;
  /** Keyboard shortcut changes from the defaults; optional, and absent means all defaults. */
  readonly keyboardShortcuts?: ShortcutOverrides;
}

/** Canonical file contents for one profile under `profiles/<username>.json`. */
export interface ProfileSettingsRecord {
  readonly schemaVersion: typeof PROFILE_SETTINGS_SCHEMA_VERSION;
  readonly username: string;
  readonly settings: ProfileSettings;
}

/** Portable settings-only export; it deliberately contains no account credentials. */
export interface ProfileSettingsExport {
  readonly format: typeof PROFILE_SETTINGS_EXPORT_FORMAT;
  readonly schemaVersion: typeof PROFILE_SETTINGS_SCHEMA_VERSION;
  readonly settings: ProfileSettings;
}

/** Defaults used when initializing a new profile record. */
export const DEFAULT_PROFILE_SETTINGS: ProfileSettings = {
  application: {
    theme: "dark",
    pageBackground: "grid",
  },
  drawing: {
    lastTool: "select",
    pen: { color: "#9ca3af", width: 4, opacity: 1, highlighter: false, smoothing: 0.65 },
    highlighter: {
      color: "#9ca3af",
      width: 10,
      opacity: 0.35,
      highlighter: true,
      smoothing: 0.65,
    },
    penDrawsTouchNavigates: true,
    radialToolbarEnabled: true,
    minimapEnabled: false,
    leftHandedMode: false,
    eraserMode: "stroke",
    eraserWidth: 14,
    shape: { strokeColor: "#38245f", strokeWidth: 3, fillColor: null, opacity: 1 },
    table: {
      strokeColor: "#9ca3af",
      strokeWidth: 2,
      fillColor: null,
      opacity: 1,
      rows: 3,
      columns: 3,
      gap: 0,
      border: "sharp",
      cornerRadius: 8,
    },
  },
  keyboardPanSpeedMultiplier: DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER,
  toolbarHeight: 44,
  palmRejection: false,
  drawingPalettes: {
    pen: defaultPalette(4, 1),
    highlighter: defaultPalette(10, 0.35),
    shape: defaultPalette(3, 1),
  },
};

const OPTIONAL_PROFILE_FIELDS = [
  "favoritePageIds",
  "homeBoardPins",
  "diagramLibraryStates",
  "diagramConnectorPreferences",
  "keyboardShortcuts",
  "todo",
] as const;

/** Creates a settings-only export document from complete profile settings. */
export function createProfileSettingsExport(settings: ProfileSettings): ProfileSettingsExport {
  if (!isProfileSettings(settings)) throw new Error("Profile settings are invalid");
  const {
    favoritePageIds: _favoritePageIds,
    homeBoardPins: _homeBoardPins,
    diagramLibraryStates: _diagramLibraryStates,
    todo: _todo,
    ...portable
  } = settings;
  return {
    format: PROFILE_SETTINGS_EXPORT_FORMAT,
    schemaVersion: PROFILE_SETTINGS_SCHEMA_VERSION,
    settings: portable,
  };
}

/** Serializes a portable profile export deterministically for download. */
export function serializeProfileSettingsExport(settings: ProfileSettings): string {
  return serializeCanonicalJson(createProfileSettingsExport(settings));
}

/** Checks a complete profile settings object without coercing user input. */
export function isProfileSettings(value: unknown): value is ProfileSettings {
  return validateProfileSettings(value).success;
}

/** Validates one canonical profile settings object. */
export function validateProfileSettings(value: unknown): ValidationResult<ProfileSettings> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) return invalidRoot("profile settings must be an object");

  exactKeys(
    value,
    [
      "application",
      "drawing",
      "drawingPalettes",
      "palmRejection",
      "toolbarHeight",
      "keyboardPanSpeedMultiplier",
    ],
    "$",
    issues,
    OPTIONAL_PROFILE_FIELDS,
  );
  validateApplication(value.application, "$.application", issues);
  validateDrawing(value.drawing, "$.drawing", issues);
  validateDrawingPalettes(value.drawingPalettes, "$.drawingPalettes", issues);
  if (typeof value.palmRejection !== "boolean") {
    issues.push({ path: "$.palmRejection", message: "must be a boolean" });
  }
  if (
    typeof value.toolbarHeight !== "number" ||
    !Number.isSafeInteger(value.toolbarHeight) ||
    value.toolbarHeight < 24 ||
    value.toolbarHeight > 120
  ) {
    issues.push({ path: "$.toolbarHeight", message: "must be an integer between 24 and 120" });
  }
  if (
    typeof value.keyboardPanSpeedMultiplier !== "number" ||
    !Number.isFinite(value.keyboardPanSpeedMultiplier) ||
    value.keyboardPanSpeedMultiplier < KEYBOARD_PAN_SPEED_MULTIPLIER_MIN ||
    value.keyboardPanSpeedMultiplier > KEYBOARD_PAN_SPEED_MULTIPLIER_MAX
  ) {
    issues.push({
      path: "$.keyboardPanSpeedMultiplier",
      message: `must be between ${KEYBOARD_PAN_SPEED_MULTIPLIER_MIN} and ${KEYBOARD_PAN_SPEED_MULTIPLIER_MAX}`,
    });
  }
  if (value.keyboardShortcuts !== undefined) {
    validateShortcutOverrides(value.keyboardShortcuts, "$.keyboardShortcuts", issues);
  }
  if (value.favoritePageIds !== undefined && !isFavoritePageIds(value.favoritePageIds)) {
    issues.push({
      path: "$.favoritePageIds",
      message: `must list at most ${FAVORITE_PAGES_MAX} distinct page IDs`,
    });
  }
  if (value.homeBoardPins !== undefined && !isHomeBoardPins(value.homeBoardPins)) {
    issues.push({
      path: "$.homeBoardPins",
      message: "must list valid, distinct board pins and filters",
    });
  }
  if (
    value.diagramLibraryStates !== undefined &&
    (!isRecord(value.diagramLibraryStates) ||
      !Object.entries(value.diagramLibraryStates).every(
        ([id, state]) => isDiagramLibraryStateId(id) && isDiagramLibraryState(state),
      ))
  ) {
    issues.push({
      path: "$.diagramLibraryStates",
      message: "must contain valid diagram library preferences",
    });
  }
  if (value.todo !== undefined && !isTodoData(value.todo)) {
    issues.push({ path: "$.todo", message: "must contain valid personal task groups" });
  }
  if (
    value.diagramConnectorPreferences !== undefined &&
    !isDiagramConnectorPreferences(value.diagramConnectorPreferences)
  ) {
    issues.push({
      path: "$.diagramConnectorPreferences",
      message: "must contain a valid connector cycle and active type",
    });
  }
  return result<ProfileSettings>(value, issues);
}

/** A personal Home board tab, keyed by page and board so moves and renames keep its filter. */
export interface HomeBoardPin {
  readonly pageId: string;
  readonly boardId: string;
  readonly filter: BoardFilter;
}

export const HOME_BOARD_PINS_MAX = 100;

export function homeBoardPinKey(pin: Pick<HomeBoardPin, "pageId" | "boardId">): string {
  return `${pin.pageId}:${pin.boardId}`;
}

function isHomeBoardPins(value: unknown): value is readonly HomeBoardPin[] {
  return (
    Array.isArray(value) &&
    value.length <= HOME_BOARD_PINS_MAX &&
    value.every(isHomeBoardPin) &&
    new Set(value.map(homeBoardPinKey)).size === value.length
  );
}

function isHomeBoardPin(value: unknown): value is HomeBoardPin {
  if (
    !isRecord(value) ||
    typeof value.pageId !== "string" ||
    !PAGE_ID_PATTERN.test(value.pageId) ||
    typeof value.boardId !== "string" ||
    !PAGE_ID_PATTERN.test(value.boardId) ||
    !isRecord(value.filter)
  )
    return false;
  const filter = value.filter;
  const smallText = (text: unknown) => typeof text === "string" && text.length <= BOARD_TEXT_MAX;
  return (
    smallText(filter.text) &&
    (filter.labelId === undefined || smallText(filter.labelId)) &&
    (filter.assignee === undefined || filter.assignee === null || smallText(filter.assignee)) &&
    (filter.due === undefined ||
      ["overdue", "soon", "week", "none"].some((window) => window === filter.due)) &&
    (filter.priority === undefined ||
      BOARD_CARD_PRIORITIES.some((priority) => priority === filter.priority)) &&
    (filter.effort === undefined || isIntegerInRange(filter.effort, 1, 5)) &&
    (filter.columnIds === undefined ||
      (Array.isArray(filter.columnIds) &&
        filter.columnIds.length <= BOARD_COLUMN_MAX &&
        filter.columnIds.every(smallText))) &&
    (filter.field === undefined ||
      (isRecord(filter.field) &&
        smallText(filter.field.templateId) &&
        smallText(filter.field.fieldId) &&
        smallText(filter.field.optionId)))
  );
}

export function readHomeBoardPins(value: unknown): readonly HomeBoardPin[] {
  return isHomeBoardPins(value) ? value : [];
}

/** Checks a favorite page list: distinct page IDs, at most {@link FAVORITE_PAGES_MAX}. */
export function isFavoritePageIds(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= FAVORITE_PAGES_MAX &&
    value.every((id) => typeof id === "string" && PAGE_ID_PATTERN.test(id)) &&
    new Set(value).size === value.length
  );
}

/** Resolves a profile's favorite pages, keeping valid distinct IDs from a loose value. */
export function readFavoritePageIds(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  for (const id of value) {
    if (ids.size >= FAVORITE_PAGES_MAX) break;
    if (typeof id === "string" && PAGE_ID_PATTERN.test(id)) ids.add(id);
  }
  return [...ids];
}

/** Resolves the arrow-key pan multiplier, using the default for invalid or missing values. */
export function readKeyboardPanSpeedMultiplier(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < KEYBOARD_PAN_SPEED_MULTIPLIER_MIN ||
    value > KEYBOARD_PAN_SPEED_MULTIPLIER_MAX
  ) {
    return DEFAULT_KEYBOARD_PAN_SPEED_MULTIPLIER;
  }
  return value;
}

/** Checks a canonical per-profile file record without coercing user input. */
export function isProfileSettingsRecord(value: unknown): value is ProfileSettingsRecord {
  return validateProfileSettingsRecord(value).success;
}

/** Validates a canonical per-profile file record. */
export function validateProfileSettingsRecord(
  value: unknown,
): ValidationResult<ProfileSettingsRecord> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) return invalidRoot("profile settings record must be an object");
  exactKeys(value, ["schemaVersion", "settings", "username"], "$", issues);
  if (value.schemaVersion !== PROFILE_SETTINGS_SCHEMA_VERSION) {
    issues.push({
      path: "$.schemaVersion",
      message: `must equal ${PROFILE_SETTINGS_SCHEMA_VERSION}`,
    });
  }
  username(value.username, "$.username", issues);
  const settings = validateProfileSettings(value.settings);
  if (!settings.success)
    issues.push(
      ...settings.issues.map((issue) => ({
        path: `$.settings${issue.path.slice(1)}`,
        message: issue.message,
      })),
    );
  return result<ProfileSettingsRecord>(value, issues);
}

/** Repairs field additions and removals in saved profiles before validating them on load. */
export function repairProfileSettingsRecord(
  value: unknown,
): ValidationResult<ProfileSettingsRecord> {
  const validation = validateProfileSettingsRecord(value);
  if (validation.success || !isRecord(value)) return validation;

  const settings = matchProfileDefaults(value.settings, DEFAULT_PROFILE_SETTINGS);
  if (isRecord(settings) && isRecord(value.settings)) {
    for (const key of OPTIONAL_PROFILE_FIELDS) {
      if (Object.hasOwn(value.settings, key)) settings[key] = value.settings[key];
    }
    if (isRecord(settings.keyboardShortcuts)) {
      settings.keyboardShortcuts = Object.fromEntries(
        Object.entries(settings.keyboardShortcuts).filter(([id]) => isShortcutCommandId(id)),
      );
    }
  }
  return validateProfileSettingsRecord({
    schemaVersion: value.schemaVersion,
    username: value.username,
    settings,
  });
}

function matchProfileDefaults(value: unknown, defaults: unknown): unknown {
  if (value === undefined) return structuredClone(defaults);
  if (isRecord(value) && isRecord(defaults)) {
    return Object.fromEntries(
      Object.entries(defaults).map(([key, fallback]) => [
        key,
        matchProfileDefaults(Object.hasOwn(value, key) ? value[key] : undefined, fallback),
      ]),
    );
  }
  if (Array.isArray(value) && Array.isArray(defaults)) {
    // Palettes may have a custom slot count. Keep every saved slot.
    return value.map((entry, index) => matchProfileDefaults(entry, defaults[index] ?? defaults[0]));
  }
  return value;
}

/** Checks a settings-only export document without coercing user input. */
export function isProfileSettingsExport(value: unknown): value is ProfileSettingsExport {
  return validateProfileSettingsExport(value).success;
}

/** Validates a settings-only export document. */
export function validateProfileSettingsExport(
  value: unknown,
): ValidationResult<ProfileSettingsExport> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) return invalidRoot("profile settings export must be an object");
  exactKeys(value, ["format", "schemaVersion", "settings"], "$", issues);
  if (value.format !== PROFILE_SETTINGS_EXPORT_FORMAT) {
    issues.push({ path: "$.format", message: `must equal ${PROFILE_SETTINGS_EXPORT_FORMAT}` });
  }
  if (value.schemaVersion !== PROFILE_SETTINGS_SCHEMA_VERSION) {
    issues.push({
      path: "$.schemaVersion",
      message: `must equal ${PROFILE_SETTINGS_SCHEMA_VERSION}`,
    });
  }
  const settings = validateProfileSettings(value.settings);
  if (!settings.success)
    issues.push(
      ...settings.issues.map((issue) => ({
        path: `$.settings${issue.path.slice(1)}`,
        message: issue.message,
      })),
    );
  return result<ProfileSettingsExport>(value, issues);
}

/** Checks the stable profile identity used by canonical profile filenames. */
export function isProfileUsername(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._-]{2,31}$/.test(value);
}

/** Existing identities remain readable even when their filenames are Windows devices. */
export function isPortableProfileUsername(value: unknown): boolean {
  return isProfileUsername(value) && !isWindowsDeviceName(value);
}

export function isWindowsDeviceName(name: string): boolean {
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$) *(?:\.|$)/i.test(name);
}

function defaultPalette(width: number, opacity: number): ProfileDrawingPalettes["pen"] {
  const colors = ["#9ca3af", "#60a5fa", "#fb923c", "#4ade80", "#f87171", "#c4b5fd"];
  return {
    selectedIndex: 0,
    slots: colors.map((color) => ({ color, width, opacity })),
  };
}

function validateApplication(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(value, ["pageBackground", "theme"], path, issues);
  if (value.theme !== "light" && value.theme !== "dark") {
    issues.push({ path: `${path}.theme`, message: "must be light or dark" });
  }
  if (
    value.pageBackground !== "blank" &&
    value.pageBackground !== "ruled" &&
    value.pageBackground !== "grid"
  ) {
    issues.push({ path: `${path}.pageBackground`, message: "must be blank, ruled, or grid" });
  }
}

function validateDrawing(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(
    value,
    [
      "eraserMode",
      "eraserWidth",
      "highlighter",
      "lastTool",
      "pen",
      "penDrawsTouchNavigates",
      "radialToolbarEnabled",
      "shape",
      "leftHandedMode",
      "minimapEnabled",
      "table",
    ],
    path,
    issues,
  );
  if (!isDrawingTool(value.lastTool)) {
    issues.push({ path: `${path}.lastTool`, message: "must be a supported drawing tool" });
  }
  validateInkStyle(value.pen, `${path}.pen`, issues);
  validateInkStyle(value.highlighter, `${path}.highlighter`, issues);
  if (typeof value.penDrawsTouchNavigates !== "boolean") {
    issues.push({ path: `${path}.penDrawsTouchNavigates`, message: "must be a boolean" });
  }
  if (typeof value.radialToolbarEnabled !== "boolean") {
    issues.push({ path: `${path}.radialToolbarEnabled`, message: "must be a boolean" });
  }
  if (typeof value.minimapEnabled !== "boolean") {
    issues.push({ path: `${path}.minimapEnabled`, message: "must be a boolean" });
  }
  if (typeof value.leftHandedMode !== "boolean") {
    issues.push({ path: `${path}.leftHandedMode`, message: "must be a boolean" });
  }
  if (value.eraserMode !== "stroke" && value.eraserMode !== "segment") {
    issues.push({ path: `${path}.eraserMode`, message: "must be stroke or segment" });
  }
  if (
    typeof value.eraserWidth !== "number" ||
    !Number.isFinite(value.eraserWidth) ||
    value.eraserWidth <= 0
  ) {
    issues.push({ path: `${path}.eraserWidth`, message: "must be a positive finite number" });
  }
  validateShapeStyle(value.shape, `${path}.shape`, issues);
  validateTable(value.table, `${path}.table`, issues);
}

function validateTable(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(
    value,
    [
      "border",
      "columns",
      "cornerRadius",
      "fillColor",
      "gap",
      "opacity",
      "rows",
      "strokeColor",
      "strokeWidth",
    ],
    path,
    issues,
  );
  hexColor(value.strokeColor, `${path}.strokeColor`, issues);
  if (value.fillColor !== null) hexColor(value.fillColor, `${path}.fillColor`, issues);
  positiveFinite(value.strokeWidth, `${path}.strokeWidth`, issues);
  unitInterval(value.opacity, `${path}.opacity`, issues);
  integerInRange(value.rows, TABLE_DIMENSION_MIN, TABLE_DIMENSION_MAX, `${path}.rows`, issues);
  integerInRange(
    value.columns,
    TABLE_DIMENSION_MIN,
    TABLE_DIMENSION_MAX,
    `${path}.columns`,
    issues,
  );
  integerInRange(value.gap, TABLE_GAP_MIN, TABLE_GAP_MAX, `${path}.gap`, issues);
  integerInRange(
    value.cornerRadius,
    TABLE_CORNER_RADIUS_MIN,
    TABLE_CORNER_RADIUS_MAX,
    `${path}.cornerRadius`,
    issues,
  );
  if (value.border !== "sharp" && value.border !== "rounded") {
    issues.push({ path: `${path}.border`, message: "must be sharp or rounded" });
  }
}

function integerInRange(
  value: unknown,
  minimum: number,
  maximum: number,
  path: string,
  issues: ValidationIssue[],
): void {
  if (!isIntegerInRange(value, minimum, maximum)) {
    issues.push({ path, message: `must be an integer from ${minimum} to ${maximum}` });
  }
}

function validateInkStyle(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(value, ["color", "highlighter", "opacity", "width"], path, issues, ["smoothing"]);
  hexColor(value.color, `${path}.color`, issues);
  positiveFinite(value.width, `${path}.width`, issues);
  unitInterval(value.opacity, `${path}.opacity`, issues);
  if (typeof value.highlighter !== "boolean") {
    issues.push({ path: `${path}.highlighter`, message: "must be a boolean" });
  }
  if (value.smoothing !== undefined) unitInterval(value.smoothing, `${path}.smoothing`, issues);
}

function validateShapeStyle(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(value, ["fillColor", "opacity", "strokeColor", "strokeWidth"], path, issues);
  hexColor(value.strokeColor, `${path}.strokeColor`, issues);
  if (value.fillColor !== null) hexColor(value.fillColor, `${path}.fillColor`, issues);
  positiveFinite(value.strokeWidth, `${path}.strokeWidth`, issues);
  unitInterval(value.opacity, `${path}.opacity`, issues);
}

function validateDrawingPalettes(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must contain three valid palettes" });
    return;
  }
  exactKeys(value, ["highlighter", "pen", "shape"], path, issues);
  validatePalette(value.pen, `${path}.pen`, issues);
  validatePalette(value.highlighter, `${path}.highlighter`, issues);
  validatePalette(value.shape, `${path}.shape`, issues);
}

function validatePalette(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be a palette" });
    return;
  }
  exactKeys(value, ["selectedIndex", "slots"], path, issues);
  if (
    !Array.isArray(value.slots) ||
    value.slots.length < DRAWING_PALETTE_MIN_SLOTS ||
    value.slots.length > DRAWING_PALETTE_MAX_SLOTS
  ) {
    issues.push({
      path: `${path}.slots`,
      message: `must contain ${DRAWING_PALETTE_MIN_SLOTS} to ${DRAWING_PALETTE_MAX_SLOTS} slots`,
    });
    return;
  }
  if (
    typeof value.selectedIndex !== "number" ||
    !Number.isSafeInteger(value.selectedIndex) ||
    value.selectedIndex < 0 ||
    value.selectedIndex >= value.slots.length
  ) {
    issues.push({
      path: `${path}.selectedIndex`,
      message: `must be an integer between 0 and ${value.slots.length - 1}`,
    });
  }
  value.slots.forEach((slot, index) =>
    validatePaletteSlot(slot, `${path}.slots[${index}]`, issues),
  );
}

function validatePaletteSlot(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({ path, message: "must be a palette slot" });
    return;
  }
  exactKeys(value, ["color", "opacity", "width"], path, issues);
  hexColor(value.color, `${path}.color`, issues);
  positiveFinite(value.width, `${path}.width`, issues);
  unitInterval(value.opacity, `${path}.opacity`, issues);
}

function username(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isProfileUsername(value))
    issues.push({ path, message: "must be a valid lowercase profile name" });
}

function hexColor(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isHexColor(value)) {
    issues.push({ path, message: "must be a six-digit hexadecimal color" });
  }
}

function positiveFinite(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isPositiveFiniteNumber(value)) {
    issues.push({ path, message: "must be a positive finite number" });
  }
}

function unitInterval(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isUnitInterval(value)) {
    issues.push({ path, message: "must be between zero and one" });
  }
}

function isDrawingTool(value: unknown): value is ProfileDrawingTool {
  return (
    value === "select" ||
    value === "pan" ||
    value === "insert-space" ||
    value === "laser" ||
    value === "text" ||
    value === "pen" ||
    value === "highlighter" ||
    value === "eraser" ||
    value === "line" ||
    value === "arrow" ||
    value === "curved-arrow" ||
    value === "rectangle" ||
    value === "ellipse" ||
    value === "table"
  );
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
      issues.push({ path: `${path}.${key}`, message: "is not a recognized field" });
    }
  }
  for (const key of expected) {
    if (!(key in value)) issues.push({ path: `${path}.${key}`, message: "is required" });
  }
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
