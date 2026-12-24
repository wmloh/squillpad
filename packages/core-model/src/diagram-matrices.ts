import type { CanonicalPoint } from "./canonical-format.js";
import { diagramEdgePorts } from "./diagram-catalog-shapes.js";
import { setDiagramFill } from "./diagram-colors.js";
import type { DiagramLabels, DiagramStyle } from "./diagram-model.js";
import {
  DIAGRAM_LIGHT_PALETTE,
  DIAGRAM_TEXT_STYLE_OVERRIDES,
  type DiagramFragmentBuilder,
  diagramShapeStyle,
  instantiateDiagramPreset,
  type DiagramCatalogEntry,
  type DiagramPalette,
  type DiagramPresetContext,
  type DiagramPresetFragment,
  type DiagramPresetOptions,
} from "./diagram-preset-builder.js";
import { isHexColor } from "./value-normalization.js";

export const DIAGRAM_MATRIX_LIMITS = { rows: 64, columns: 64, depth: 32, cells: 3600 } as const;

export type DiagramMaskPattern = "causal" | "upper" | "diagonal" | "band" | "block" | "prefix";

export interface DiagramMatrixMask {
  readonly pattern: DiagramMaskPattern;
  /** Band half-width, block size or prefix length; unused by the other patterns. */
  readonly size: number;
  /** Fill of attended (visible) cells; null leaves the underlying fill. */
  readonly activeFill: string | null;
  /** Fill of masked cells; null leaves the underlying fill. */
  readonly inactiveFill: string | null;
}

export interface DiagramMatrixCell {
  readonly row: number;
  readonly column: number;
  /** Undefined inherits; null removes the fill. */
  readonly fill?: string | null;
  readonly text?: string;
  readonly textColor?: string;
}

export interface DiagramMatrixSpec {
  readonly rows: number;
  readonly columns: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly gap: number;
  readonly cornerRadius: number;
  /** Stroke and base fill for every cell. */
  readonly style: DiagramStyle;
  readonly rowFills: readonly (string | null | undefined)[];
  readonly columnFills: readonly (string | null | undefined)[];
  /** Values in [0, 1] interpolate between low and high colors, row-major. */
  readonly heatmap?: {
    readonly low: string;
    readonly high: string;
    readonly values: readonly (readonly number[])[];
  };
  readonly mask?: DiagramMatrixMask;
  /** Sparse per-cell overrides, applied last. */
  readonly cells: readonly DiagramMatrixCell[];
  readonly rowLabels: readonly string[];
  readonly columnLabels: readonly string[];
  readonly rowAxisLabel: string;
  readonly columnAxisLabel: string;
  readonly title: string;
  readonly textColor: string;
  readonly fontSize: number;
}

export type DiagramMatrixRegion =
  | { readonly kind: "cell"; readonly row: number; readonly column: number }
  | { readonly kind: "row"; readonly row: number }
  | { readonly kind: "column"; readonly column: number }
  | {
      readonly kind: "range";
      /** Inclusive [first, last] indices. */
      readonly rows: readonly [number, number];
      readonly columns: readonly [number, number];
    }
  | { readonly kind: "all" };

export type DiagramMatrixCellPatch = Omit<DiagramMatrixCell, "row" | "column">;

export function createDiagramMatrixSpec(
  overrides: Partial<DiagramMatrixSpec> = {},
  palette: DiagramPalette = DIAGRAM_LIGHT_PALETTE,
): DiagramMatrixSpec {
  const spec: DiagramMatrixSpec = {
    rows: 4,
    columns: 4,
    cellWidth: 24,
    cellHeight: 24,
    gap: 0,
    cornerRadius: 0,
    style: diagramShapeStyle(palette, palette.data, { strokeWidth: 1 }),
    rowFills: [],
    columnFills: [],
    cells: [],
    rowLabels: [],
    columnLabels: [],
    rowAxisLabel: "",
    columnAxisLabel: "",
    title: "",
    textColor: palette.text,
    fontSize: 11,
    ...overrides,
  };
  assertDiagramMatrixSpec(spec);
  return spec;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Invalid matrix: ${message}`);
}

const integerIn = (value: number, minimum: number, maximum: number) =>
  Number.isInteger(value) && value >= minimum && value <= maximum;
const finiteIn = (value: number, minimum: number, maximum: number) =>
  Number.isFinite(value) && value >= minimum && value <= maximum;
const optionalFill = (value: unknown) => value === undefined || value === null || isHexColor(value);

export function assertDiagramMatrixSpec(spec: DiagramMatrixSpec): void {
  check(integerIn(spec.rows, 1, DIAGRAM_MATRIX_LIMITS.rows), "rows");
  check(integerIn(spec.columns, 1, DIAGRAM_MATRIX_LIMITS.columns), "columns");
  check(spec.rows * spec.columns <= DIAGRAM_MATRIX_LIMITS.cells, "too many cells");
  check(
    finiteIn(spec.cellWidth, 0.5, 10_000) && finiteIn(spec.cellHeight, 0.5, 10_000),
    "cell size",
  );
  check(finiteIn(spec.gap, 0, 10_000), "gap");
  check(
    finiteIn(spec.cornerRadius, 0, Math.min(spec.cellWidth, spec.cellHeight) / 2),
    "corner radius",
  );
  check(finiteIn(spec.fontSize, 1, 1_000) && isHexColor(spec.textColor), "typography");
  check(spec.rowFills.length <= spec.rows && spec.rowFills.every(optionalFill), "row fills");
  check(
    spec.columnFills.length <= spec.columns && spec.columnFills.every(optionalFill),
    "column fills",
  );
  check(spec.rowLabels.length <= spec.rows, "row labels");
  check(spec.columnLabels.length <= spec.columns, "column labels");
  if (spec.heatmap) {
    const { low, high, values } = spec.heatmap;
    check(isHexColor(low) && isHexColor(high), "heatmap colors");
    check(
      values.length <= spec.rows &&
        values.every(
          (row) => row.length <= spec.columns && row.every((value) => finiteIn(value, 0, 1)),
        ),
      "heatmap values",
    );
  }
  if (spec.mask) {
    check(
      ["causal", "upper", "diagonal", "band", "block", "prefix"].includes(spec.mask.pattern),
      "mask pattern",
    );
    check(integerIn(spec.mask.size, 0, 4096), "mask size");
    check(optionalFill(spec.mask.activeFill) && optionalFill(spec.mask.inactiveFill), "mask fills");
  }
  const seen = new Set<string>();
  for (const cell of spec.cells) {
    check(
      integerIn(cell.row, 0, spec.rows - 1) && integerIn(cell.column, 0, spec.columns - 1),
      "cell index",
    );
    const key = `${cell.row},${cell.column}`;
    check(!seen.has(key), "duplicate cell override");
    seen.add(key);
    check(optionalFill(cell.fill), "cell fill");
    check(cell.textColor === undefined || isHexColor(cell.textColor), "cell text color");
  }
}

/** True where a query row may attend to a key column. */
export function diagramMaskActive(mask: DiagramMatrixMask, row: number, column: number): boolean {
  switch (mask.pattern) {
    case "causal":
      return column <= row;
    case "upper":
      return column >= row;
    case "diagonal":
      return column === row;
    case "band":
      return Math.abs(row - column) <= mask.size;
    case "block": {
      const size = Math.max(1, mask.size);
      return Math.floor(row / size) === Math.floor(column / size);
    }
    case "prefix":
      return column < mask.size || column <= row;
  }
}

/** Color variables of the active and inactive cells for each mask pattern. */
export const DIAGRAM_MASK_VARIABLES: Readonly<
  Record<DiagramMaskPattern, { readonly active: string; readonly inactive: string }>
> = {
  causal: { active: "tril", inactive: "triu" },
  upper: { active: "triu", inactive: "tril" },
  diagonal: { active: "diagonal", inactive: "off-diagonal" },
  band: { active: "band", inactive: "outside" },
  block: { active: "block", inactive: "outside" },
  prefix: { active: "visible", inactive: "masked" },
};

/** The cell's fill with the variable it follows, when the mask or the base style supplies one. */
function matrixCellStyle(spec: DiagramMatrixSpec, row: number, column: number): DiagramStyle {
  const color = diagramMatrixCellFill(spec, row, column);
  if (color === null) return setDiagramFill(spec.style, null);
  const override = spec.cells.find((cell) => cell.row === row && cell.column === column);
  let variable: string | undefined;
  if (override?.fill === undefined) {
    const active = spec.mask && diagramMaskActive(spec.mask, row, column);
    if (spec.mask && (active ? spec.mask.activeFill : spec.mask.inactiveFill) !== null)
      variable = DIAGRAM_MASK_VARIABLES[spec.mask.pattern][active ? "active" : "inactive"];
    else if (
      spec.heatmap?.values[row]?.[column] === undefined &&
      spec.rowFills[row] === undefined &&
      spec.columnFills[column] === undefined
    )
      variable = spec.style.fillVariable;
  }
  return setDiagramFill(spec.style, { color, ...(variable === undefined ? {} : { variable }) });
}

function mix(low: string, high: string, t: number): string {
  const channel = (color: string, index: number) =>
    parseInt(color.slice(1 + index * 2, 3 + index * 2), 16);
  return `#${[0, 1, 2]
    .map((index) =>
      Math.round(channel(low, index) + (channel(high, index) - channel(low, index)) * t)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** Precedence: base, heatmap, row, column, mask, then the cell override. */
export function diagramMatrixCellFill(
  spec: DiagramMatrixSpec,
  row: number,
  column: number,
): string | null {
  let fill = spec.style.fillColor;
  const heat = spec.heatmap?.values[row]?.[column];
  if (heat !== undefined) fill = mix(spec.heatmap!.low, spec.heatmap!.high, heat);
  if (spec.rowFills[row] !== undefined) fill = spec.rowFills[row]!;
  if (spec.columnFills[column] !== undefined) fill = spec.columnFills[column]!;
  if (spec.mask) {
    const replacement = diagramMaskActive(spec.mask, row, column)
      ? spec.mask.activeFill
      : spec.mask.inactiveFill;
    if (replacement !== null) fill = replacement;
  }
  const cell = spec.cells.find((cell) => cell.row === row && cell.column === column);
  return cell?.fill !== undefined ? cell.fill : fill;
}

function regionContains(region: DiagramMatrixRegion, row: number, column: number): boolean {
  switch (region.kind) {
    case "cell":
      return region.row === row && region.column === column;
    case "row":
      return region.row === row;
    case "column":
      return region.column === column;
    case "range":
      return (
        row >= Math.min(...region.rows) &&
        row <= Math.max(...region.rows) &&
        column >= Math.min(...region.columns) &&
        column <= Math.max(...region.columns)
      );
    case "all":
      return true;
  }
}

/** Merge a patch into every cell of a region; `clear` removes the region's overrides instead. */
export function updateDiagramMatrixCells(
  spec: DiagramMatrixSpec,
  region: DiagramMatrixRegion,
  patch: DiagramMatrixCellPatch | "clear",
): DiagramMatrixSpec {
  const overrides = new Map(spec.cells.map((cell) => [`${cell.row},${cell.column}`, cell]));
  for (let row = 0; row < spec.rows; row++) {
    for (let column = 0; column < spec.columns; column++) {
      if (!regionContains(region, row, column)) continue;
      const key = `${row},${column}`;
      if (patch === "clear") overrides.delete(key);
      else overrides.set(key, { ...overrides.get(key), ...patch, row, column });
    }
  }
  const result = {
    ...spec,
    cells: [...overrides.values()].sort((a, b) => a.row - b.row || a.column - b.column),
  };
  assertDiagramMatrixSpec(result);
  return result;
}

/** Change dimensions, discarding overrides and labels outside the new grid. */
export function resizeDiagramMatrix(
  spec: DiagramMatrixSpec,
  rows: number,
  columns: number,
): DiagramMatrixSpec {
  const result: DiagramMatrixSpec = {
    ...spec,
    rows,
    columns,
    rowFills: spec.rowFills.slice(0, rows),
    columnFills: spec.columnFills.slice(0, columns),
    rowLabels: spec.rowLabels.slice(0, rows),
    columnLabels: spec.columnLabels.slice(0, columns),
    cells: spec.cells.filter((cell) => cell.row < rows && cell.column < columns),
    ...(spec.heatmap
      ? {
          heatmap: {
            ...spec.heatmap,
            values: spec.heatmap.values.slice(0, rows).map((row) => row.slice(0, columns)),
          },
        }
      : {}),
  };
  assertDiagramMatrixSpec(result);
  return result;
}

function textNode(
  builder: DiagramFragmentBuilder,
  key: string,
  parent: string,
  source: string,
  at: CanonicalPoint,
  size: readonly [number, number],
  spec: DiagramMatrixSpec,
  rotated = false,
): void {
  const [width, height] = size;
  builder.node(key, {
    parent,
    at: rotated ? [0, -1, 1, 0, at[0], at[1] + width] : at,
    geometry: { kind: "text", width, height },
    style: setDiagramFill({ ...spec.style, ...DIAGRAM_TEXT_STYLE_OVERRIDES }, null),
    labels: {
      inside: {
        source,
        color: spec.textColor,
        fontSize: spec.fontSize,
        minimumFontSize: Math.min(spec.fontSize, 4),
        alignment: "center",
        wrap: false,
        fit: true,
        rotateWithItem: rotated,
        padding: 1,
      },
    },
    ports: [],
  });
}

/** Approximate one-line label extent, used only to reserve axis-label space. */
function textExtent(labels: readonly string[], fontSize: number): number {
  const longest = Math.max(0, ...labels.map((label) => label.replace(/\$/gu, "").length));
  return longest === 0 ? 0 : Math.ceil(Math.max(fontSize * 1.4, longest * fontSize * 0.62 + 4));
}

interface MatrixPlan {
  readonly gridLeft: number;
  readonly gridTop: number;
  readonly gridWidth: number;
  readonly gridHeight: number;
}

function matrixPlan(spec: DiagramMatrixSpec): MatrixPlan {
  const line = Math.ceil(spec.fontSize * 1.6);
  const rowLabelWidth = textExtent(spec.rowLabels, spec.fontSize);
  const columnLabelHeight = spec.columnLabels.length ? line : 0;
  return {
    gridLeft: rowLabelWidth + (spec.rowAxisLabel ? line : 0),
    gridTop: columnLabelHeight + (spec.columnAxisLabel ? line : 0),
    gridWidth: spec.columns * spec.cellWidth + (spec.columns - 1) * spec.gap,
    gridHeight: spec.rows * spec.cellHeight + (spec.rows - 1) * spec.gap,
  };
}

/** Adds the cells and axis labels of a matrix as a group with ports on its grid edges. */
export function buildDiagramMatrix(
  builder: DiagramFragmentBuilder,
  key: string,
  spec: DiagramMatrixSpec,
  placement: {
    readonly parent?: string;
    readonly at?: CanonicalPoint;
    readonly cells?: boolean;
  } = {},
): string {
  assertDiagramMatrixSpec(spec);
  const plan = matrixPlan(spec);
  const labels: DiagramLabels = spec.title
    ? {
        above: {
          source: spec.title,
          color: spec.textColor,
          fontSize: spec.fontSize * 1.15,
          minimumFontSize: Math.min(spec.fontSize, 4),
          alignment: "center",
          wrap: true,
          fit: true,
          rotateWithItem: false,
          padding: 2,
        },
      }
    : {};
  const group = builder.group(key, {
    ...(placement.parent === undefined ? {} : { parent: placement.parent }),
    at: placement.at ?? [0, 0],
    labels,
    ports: diagramEdgePorts(plan.gridWidth, plan.gridHeight, plan.gridLeft, plan.gridTop),
  });
  const cellX = (column: number) => plan.gridLeft + column * (spec.cellWidth + spec.gap);
  const cellY = (row: number) => plan.gridTop + row * (spec.cellHeight + spec.gap);
  if (placement.cells === false) {
    builder.node(`${key}-plane`, {
      parent: group,
      at: [plan.gridLeft, plan.gridTop],
      geometry: {
        kind: "rectangle",
        width: plan.gridWidth,
        height: plan.gridHeight,
        radius: Math.min(spec.cornerRadius, plan.gridWidth / 2, plan.gridHeight / 2),
      },
      style: spec.style,
      ports: [],
    });
    return group;
  }
  for (let row = 0; row < spec.rows; row++) {
    for (let column = 0; column < spec.columns; column++) {
      const override = spec.cells.find((cell) => cell.row === row && cell.column === column);
      builder.node(`${key}-c${row}-${column}`, {
        parent: group,
        at: [cellX(column), cellY(row)],
        geometry: {
          kind: "rectangle",
          width: spec.cellWidth,
          height: spec.cellHeight,
          radius: spec.cornerRadius,
        },
        style: matrixCellStyle(spec, row, column),
        labels: override?.text
          ? {
              inside: {
                source: override.text,
                color: override.textColor ?? spec.textColor,
                fontSize: spec.fontSize,
                minimumFontSize: Math.min(spec.fontSize, 4),
                alignment: "center",
                wrap: false,
                fit: true,
                rotateWithItem: false,
                padding: 1,
              },
            }
          : {},
        ports: [],
      });
    }
  }
  const line = Math.ceil(spec.fontSize * 1.6);
  const rowLabelWidth = textExtent(spec.rowLabels, spec.fontSize);
  spec.rowLabels.forEach((source, row) => {
    if (source)
      textNode(
        builder,
        `${key}-r${row}`,
        group,
        source,
        [plan.gridLeft - rowLabelWidth, cellY(row)],
        [rowLabelWidth, spec.cellHeight],
        spec,
      );
  });
  spec.columnLabels.forEach((source, column) => {
    if (source)
      textNode(
        builder,
        `${key}-k${column}`,
        group,
        source,
        [cellX(column), plan.gridTop - line],
        [spec.cellWidth, line],
        spec,
      );
  });
  if (spec.rowAxisLabel)
    textNode(
      builder,
      `${key}-row-axis`,
      group,
      spec.rowAxisLabel,
      [0, plan.gridTop],
      [plan.gridHeight, line],
      spec,
      true,
    );
  if (spec.columnAxisLabel)
    textNode(
      builder,
      `${key}-column-axis`,
      group,
      spec.columnAxisLabel,
      [plan.gridLeft, 0],
      [plan.gridWidth, line],
      spec,
    );
  return group;
}

export interface DiagramTensorSpec {
  readonly matrix: DiagramMatrixSpec;
  readonly depth: number;
  /** Offset from each plane to the one behind it. */
  readonly offset: CanonicalPoint;
  /** Back planes as solid outlines or with all cells. */
  readonly backPlanes: "outline" | "cells";
}

/** Stacked matrix planes drawn back to front; the front plane keeps cells, labels and ports. */
export function buildDiagramTensor(
  builder: DiagramFragmentBuilder,
  key: string,
  tensor: DiagramTensorSpec,
  placement: { readonly parent?: string; readonly at?: CanonicalPoint } = {},
): string {
  const { matrix, depth, offset } = tensor;
  if (!integerIn(depth, 1, DIAGRAM_MATRIX_LIMITS.depth)) throw new Error("Invalid tensor depth");
  if (!offset.every((value) => finiteIn(value, -10_000, 10_000)))
    throw new Error("Invalid tensor offset");
  if (
    tensor.backPlanes === "cells" &&
    matrix.rows * matrix.columns * depth > DIAGRAM_MATRIX_LIMITS.cells
  )
    throw new Error("Invalid tensor: too many cells");
  const plan = matrixPlan(matrix);
  // Shift planes so the stack has non-negative local coordinates.
  const shiftX = Math.max(0, -offset[0] * (depth - 1));
  const shiftY = Math.max(0, -offset[1] * (depth - 1));
  const frontAt: CanonicalPoint = [shiftX, shiftY];
  const group = builder.group(key, {
    ...(placement.parent === undefined ? {} : { parent: placement.parent }),
    at: placement.at ?? [0, 0],
    ports: [
      builder.bound("top", "Top", "either", `${key}-p0`, "top", [0, -1]),
      builder.bound("right", "Right", "either", `${key}-p0`, "right", [1, 0]),
      builder.bound("bottom", "Bottom", "either", `${key}-p0`, "bottom", [0, 1]),
      builder.bound("left", "Left", "either", `${key}-p0`, "left", [-1, 0]),
    ],
  });
  const backSpec: DiagramMatrixSpec = {
    ...matrix,
    rowLabels: [],
    columnLabels: [],
    rowAxisLabel: "",
    columnAxisLabel: "",
    title: "",
    cells: matrix.cells.map(({ text: _text, ...cell }) => cell),
  };
  for (let plane = depth - 1; plane >= 1; plane--) {
    buildDiagramMatrix(builder, `${key}-p${plane}`, backSpec, {
      parent: group,
      at: [
        frontAt[0] + offset[0] * plane + plan.gridLeft,
        frontAt[1] + offset[1] * plane + plan.gridTop,
      ],
      cells: tensor.backPlanes === "cells",
    });
  }
  buildDiagramMatrix(builder, `${key}-p0`, matrix, { parent: group, at: frontAt });
  return group;
}

/** Stand-alone matrix fragment outside the catalog, for inspector-driven regeneration. */
export function createDiagramMatrix(
  spec: DiagramMatrixSpec,
  options: Omit<DiagramPresetOptions, "parameters"> = {},
): DiagramPresetFragment {
  return instantiateDiagramPreset(
    {
      ...MATRIX_ENTRY_BASE,
      id: "matrix",
      build: ({ builder }) => buildDiagramMatrix(builder, "matrix", spec),
    },
    options,
  );
}

export function createDiagramTensor(
  tensor: DiagramTensorSpec,
  options: Omit<DiagramPresetOptions, "parameters"> = {},
): DiagramPresetFragment {
  return instantiateDiagramPreset(
    {
      ...MATRIX_ENTRY_BASE,
      id: "tensor",
      build: ({ builder }) => buildDiagramTensor(builder, "tensor", tensor),
    },
    options,
  );
}

const MATRIX_ENTRY_BASE = {
  name: "Matrix",
  category: "data",
  description: "",
  keywords: [],
  kind: "module",
  defaultSize: { width: 96, height: 96 },
  defaultLabel: "",
  parameters: [],
} as const;

const rowsParameter = (value: number, maximum: number = DIAGRAM_MATRIX_LIMITS.rows) =>
  ({ kind: "integer", key: "rows", name: "Rows", default: value, minimum: 1, maximum }) as const;
const columnsParameter = (value: number) =>
  ({
    kind: "integer",
    key: "columns",
    name: "Columns",
    default: value,
    minimum: 1,
    maximum: DIAGRAM_MATRIX_LIMITS.columns,
  }) as const;
const maskParameter = (value: string) =>
  ({
    kind: "choice",
    key: "mask",
    name: "Mask",
    default: value,
    choices: [
      { value: "none", name: "None" },
      { value: "causal", name: "Causal" },
      { value: "upper", name: "Upper triangular" },
      { value: "diagonal", name: "Diagonal" },
      { value: "band", name: "Sliding window" },
      { value: "block", name: "Block diagonal" },
      { value: "prefix", name: "Prefix" },
    ],
  }) as const;
const maskSizeParameter = {
  kind: "integer",
  key: "maskSize",
  name: "Window, block or prefix size",
  default: 2,
  minimum: 0,
  maximum: 64,
} as const;

/** Cell sizes follow the requested overall size. */
function contextSpec(
  context: DiagramPresetContext,
  overrides: Partial<DiagramMatrixSpec> = {},
): DiagramMatrixSpec {
  const rows = (overrides.rows ?? context.values.rows) as number;
  const columns = (overrides.columns ?? context.values.columns) as number;
  const mask = context.values.mask as DiagramMaskPattern | "none" | undefined;
  return createDiagramMatrixSpec(
    {
      rows,
      columns,
      cellWidth: Math.max(0.5, context.width / columns),
      cellHeight: Math.max(0.5, context.height / rows),
      style: diagramShapeStyle(context.palette, context.palette.data, {
        strokeWidth: 1,
        fillVariable: "cell",
        ...context.style,
      }),
      textColor: context.palette.text,
      fontSize: Math.max(1, context.fontSize * 0.8),
      title: context.label,
      ...(mask && mask !== "none"
        ? {
            mask: {
              pattern: mask,
              size: context.values.maskSize as number,
              activeFill: context.palette.highlight,
              inactiveFill: context.palette.muted,
            },
          }
        : {}),
      ...overrides,
    },
    context.palette,
  );
}

function matrixEntry(
  id: string,
  name: string,
  description: string,
  keywords: readonly string[],
  size: readonly [number, number],
  parameters: DiagramCatalogEntry["parameters"],
  build: (context: DiagramPresetContext) => string,
  label = "",
): DiagramCatalogEntry {
  return {
    id,
    name,
    category: "data",
    description,
    keywords: ["data", ...keywords],
    kind: "module",
    defaultSize: { width: size[0], height: size[1] },
    defaultLabel: label,
    parameters,
    build,
  };
}

export const DATA_PRESETS: readonly DiagramCatalogEntry[] = [
  matrixEntry(
    "data-matrix",
    "Matrix",
    "Editable grid with per-cell colors and text, row and column fills and axis labels.",
    ["grid", "table", "weights", "cells"],
    [96, 96],
    [rowsParameter(4), columnsParameter(4), maskParameter("none"), maskSizeParameter],
    (context) => buildDiagramMatrix(context.builder, "matrix", contextSpec(context)),
  ),
  matrixEntry(
    "data-vector",
    "Vector",
    "Column vector of cells.",
    ["column", "array", "embedding", "hidden state"],
    [20, 100],
    [rowsParameter(5)],
    (context) =>
      buildDiagramMatrix(context.builder, "vector", contextSpec(context, { columns: 1 })),
  ),
  matrixEntry(
    "data-token-row",
    "Token row",
    "Row of labeled tokens.",
    ["sequence", "tokens", "row", "input", "words"],
    [200, 32],
    [
      columnsParameter(5),
      {
        kind: "text",
        key: "tokens",
        name: "Tokens (space separated)",
        default: "The cat sat on mats",
        maximumLength: 4096,
      },
    ],
    (context) => {
      const tokens = (context.values.tokens as string).split(/\s+/u).filter(Boolean);
      const columns = context.values.columns as number;
      const available = (context.width - 4 * (columns - 1)) / columns;
      const cellWidth = available >= 2 ? Math.floor(available / 2) * 2 : Math.max(0.5, available);
      const cellHeight = Math.max(0.5, context.height);
      let spec = contextSpec(context, {
        rows: 1,
        gap: 4,
        cellWidth,
        cellHeight,
        cornerRadius: Math.min(4, cellWidth / 2, cellHeight / 2),
      });
      spec = updateDiagramMatrixCells(spec, { kind: "all" }, { fill: context.palette.embedding });
      tokens.slice(0, columns).forEach((text, column) => {
        spec = updateDiagramMatrixCells(spec, { kind: "cell", row: 0, column }, { text });
      });
      return buildDiagramMatrix(context.builder, "tokens", spec);
    },
  ),
  matrixEntry(
    "data-attention-mask",
    "Attention mask",
    "Square mask with causal, sliding-window, block or prefix patterns.",
    ["causal", "mask", "attention", "triangular", "pattern"],
    [120, 120],
    [
      { ...rowsParameter(6, Math.floor(Math.sqrt(DIAGRAM_MATRIX_LIMITS.cells))), name: "Size" },
      maskParameter("causal"),
      maskSizeParameter,
    ],
    (context) =>
      buildDiagramMatrix(
        context.builder,
        "mask",
        contextSpec(context, { columns: context.values.rows as number }),
      ),
    "Mask",
  ),
  matrixEntry(
    "data-heatmap",
    "Heatmap",
    "Grid shaded by values, such as attention weights.",
    ["attention weights", "heat", "scores", "gradient", "map"],
    [120, 120],
    [rowsParameter(6), columnsParameter(6)],
    (context) => {
      const rows = context.values.rows as number;
      const columns = context.values.columns as number;
      // Deterministic, diagonal-peaked sample weights.
      const values = Array.from({ length: rows }, (_, row) =>
        Array.from({ length: columns }, (_, column) => {
          const distance = Math.abs(
            row / Math.max(1, rows - 1) - column / Math.max(1, columns - 1),
          );
          return Math.round(Math.exp(-6 * distance) * 1000) / 1000;
        }),
      );
      return buildDiagramMatrix(
        context.builder,
        "heatmap",
        contextSpec(context, {
          heatmap: { low: context.palette.fill, high: context.palette.highlight, values },
        }),
      );
    },
  ),
  matrixEntry(
    "data-tensor",
    "Tensor stack",
    "Stacked matrix planes with configurable depth and offset.",
    ["tensor", "stack", "3d", "batch", "heads", "planes"],
    [80, 80],
    [
      rowsParameter(4),
      columnsParameter(4),
      {
        kind: "integer",
        key: "depth",
        name: "Depth",
        default: 4,
        minimum: 1,
        maximum: DIAGRAM_MATRIX_LIMITS.depth,
      },
      {
        kind: "number",
        key: "offset",
        name: "Plane offset",
        default: 8,
        minimum: -200,
        maximum: 200,
      },
      { kind: "boolean", key: "backCells", name: "Show cells on back planes", default: false },
    ],
    (context) => {
      const offset = context.values.offset as number;
      return buildDiagramTensor(context.builder, "tensor", {
        matrix: contextSpec(context),
        depth: context.values.depth as number,
        offset: [offset, -offset],
        backPlanes: context.values.backCells ? "cells" : "outline",
      });
    },
  ),
  matrixEntry(
    "data-feature-maps",
    "Feature maps",
    "Stack of feature-map planes for convolutional networks.",
    ["feature map", "channels", "activation", "cnn", "stack", "unet"],
    [60, 90],
    [
      {
        kind: "integer",
        key: "depth",
        name: "Channels shown",
        default: 5,
        minimum: 1,
        maximum: DIAGRAM_MATRIX_LIMITS.depth,
      },
      {
        kind: "number",
        key: "offset",
        name: "Plane offset",
        default: 6,
        minimum: -200,
        maximum: 200,
      },
    ],
    (context) => {
      const offset = context.values.offset as number;
      return buildDiagramTensor(context.builder, "maps", {
        matrix: createDiagramMatrixSpec(
          {
            rows: 1,
            columns: 1,
            cellWidth: Math.max(0.5, context.width),
            cellHeight: Math.max(0.5, context.height),
            style: diagramShapeStyle(context.palette, context.palette.convolution, context.style),
            textColor: context.palette.text,
            fontSize: context.fontSize,
            title: context.label,
          },
          context.palette,
        ),
        depth: context.values.depth as number,
        offset: [offset, -offset],
        backPlanes: "outline",
      });
    },
  ),
];
