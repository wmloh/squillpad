import type { CanonicalPoint } from "./canonical-format.js";
import { createDiagramAnchorResolver, recommendedDiagramPorts } from "./diagram-anchors.js";
import {
  setDiagramFill,
  setDiagramLabelColor,
  setDiagramStroke,
  type DiagramColorChoice,
} from "./diagram-colors.js";
import {
  DIAGRAM_IDENTITY,
  emptyDiagram,
  type DiagramColorVariable,
  type DiagramConnector,
  type DiagramEndpoint,
  type DiagramGeometry,
  type DiagramItem,
  type DiagramLabel,
  type DiagramLabels,
  type DiagramMarker,
  type DiagramPort,
  type DiagramRoute,
  type DiagramStyle,
  type DiagramTransform,
} from "./diagram-model.js";
import { diagramPointBounds } from "./diagram-path.js";
import { authoredDiagramItem } from "./diagram-scale.js";
import { assertDiagramDocument, DIAGRAM_LIMITS } from "./diagram-validation.js";
import { isHexColor } from "./value-normalization.js";

/** Explicit diagram colors. Presets never depend on the UI theme after creation. */
export interface DiagramPalette {
  readonly stroke: string;
  readonly text: string;
  readonly fill: string;
  readonly muted: string;
  readonly container: string;
  readonly attention: string;
  readonly feedForward: string;
  readonly normalization: string;
  readonly embedding: string;
  readonly convolution: string;
  readonly routing: string;
  readonly operator: string;
  readonly data: string;
  readonly highlight: string;
}

export const DIAGRAM_LIGHT_PALETTE: DiagramPalette = {
  stroke: "#334155",
  text: "#1e293b",
  fill: "#ffffff",
  muted: "#e2e8f0",
  container: "#f8fafc",
  attention: "#fde2c4",
  feedForward: "#cfe3f7",
  normalization: "#fff3b0",
  embedding: "#f9d5e5",
  convolution: "#d5f0dc",
  routing: "#e4dcf7",
  operator: "#ffffff",
  data: "#dbeafe",
  highlight: "#f59e0b",
};

export const DIAGRAM_DARK_PALETTE: DiagramPalette = {
  stroke: "#cbd5e1",
  text: "#f1f5f9",
  fill: "#1e293b",
  muted: "#475569",
  container: "#0f172a",
  attention: "#7c4a1d",
  feedForward: "#1e4f7a",
  normalization: "#6b5a12",
  embedding: "#74304f",
  convolution: "#1f5a35",
  routing: "#4a3a7a",
  operator: "#1e293b",
  data: "#1e3a8a",
  highlight: "#fbbf24",
};

export type DiagramPresetParameter =
  | {
      readonly kind: "integer" | "number";
      readonly key: string;
      readonly name: string;
      readonly default: number;
      readonly minimum: number;
      readonly maximum: number;
    }
  | {
      readonly kind: "boolean";
      readonly key: string;
      readonly name: string;
      readonly default: boolean;
    }
  | {
      readonly kind: "choice";
      readonly key: string;
      readonly name: string;
      readonly default: string;
      readonly choices: readonly { readonly value: string; readonly name: string }[];
    }
  | {
      readonly kind: "text";
      readonly key: string;
      readonly name: string;
      readonly default: string;
      readonly maximumLength: number;
    };

export type DiagramPresetValue = number | boolean | string;
export type DiagramPresetValues = Readonly<Record<string, DiagramPresetValue>>;

/** Complete values for a preset, rejecting unknown keys and values outside the declared ranges. */
export function resolveDiagramPresetParameters(
  parameters: readonly DiagramPresetParameter[],
  values: DiagramPresetValues = {},
): Readonly<Record<string, DiagramPresetValue>> {
  const declared = new Map(parameters.map((parameter) => [parameter.key, parameter]));
  for (const key of Object.keys(values)) {
    if (!declared.has(key)) throw new Error(`Unknown preset parameter: ${key}`);
  }
  const result: Record<string, DiagramPresetValue> = {};
  for (const parameter of parameters) {
    const value = Object.hasOwn(values, parameter.key) ? values[parameter.key] : parameter.default;
    const valid =
      parameter.kind === "boolean"
        ? typeof value === "boolean"
        : parameter.kind === "choice"
          ? parameter.choices.some((choice) => choice.value === value)
          : parameter.kind === "text"
            ? typeof value === "string" && value.length <= parameter.maximumLength
            : typeof value === "number" &&
              Number.isFinite(value) &&
              value >= parameter.minimum &&
              value <= parameter.maximum &&
              (parameter.kind === "number" || Number.isInteger(value));
    if (!valid) throw new Error(`Invalid preset parameter: ${parameter.key}`);
    result[parameter.key] = value!;
  }
  return result;
}

export interface DiagramPresetOptions {
  /** Maps a preset-local key to a fresh diagram ID; defaults to `<preset>-<key>`. */
  readonly newId?: (key: string) => string;
  readonly parentId?: string | null;
  /** Placement of the root item in its parent coordinates. */
  readonly transform?: DiagramTransform;
  /** Primary dimensions; composites use them for their repeated blocks. */
  readonly width?: number;
  readonly height?: number;
  /** Primary label text; an empty string omits it. */
  readonly label?: string;
  /** Style override for the primary shape. */
  readonly style?: Partial<DiagramStyle>;
  readonly palette?: Partial<DiagramPalette>;
  readonly fontSize?: number;
  /** Enlarges the finished built-in preset, including text and strokes; saved modules ignore it. */
  readonly scale?: number;
  readonly parameters?: DiagramPresetValues;
  /** Set to false to leave colors unbound, for fragments merged into an existing module. */
  readonly colorVariables?: boolean;
}

export interface DiagramPresetFragment {
  readonly rootId: string;
  /** Independent items ready for an insert command; internal references use their new IDs. */
  readonly items: readonly DiagramItem[];
  /** Local root bounds before the placement transform. */
  readonly size: { readonly width: number; readonly height: number };
}

export interface DiagramPresetContext {
  readonly builder: DiagramFragmentBuilder;
  readonly width: number;
  readonly height: number;
  readonly label: string;
  readonly fontSize: number;
  readonly palette: DiagramPalette;
  readonly style: Partial<DiagramStyle>;
  readonly values: Readonly<Record<string, DiagramPresetValue>>;
}

export type DiagramCatalogCategory =
  | "general"
  | "icons"
  | "flowchart"
  | "operators"
  | "ml-blocks"
  | "ml-composites"
  | "data"
  | "connectors"
  | "custom";

export const DIAGRAM_CATALOG_CATEGORIES: readonly {
  readonly id: DiagramCatalogCategory;
  readonly name: string;
}[] = [
  { id: "custom", name: "Custom modules" },
  { id: "general", name: "General shapes" },
  { id: "icons", name: "Icons" },
  { id: "flowchart", name: "Flowchart" },
  { id: "operators", name: "Operators" },
  { id: "ml-blocks", name: "ML blocks" },
  { id: "ml-composites", name: "ML composites" },
  { id: "data", name: "Data representations" },
  { id: "connectors", name: "Connectors" },
];

export interface DiagramConnectorPresetStyle {
  readonly routeKind: DiagramRoute["kind"];
  readonly startMarker: DiagramMarker;
  readonly endMarker: DiagramMarker;
  readonly dash: readonly number[];
}

export interface DiagramCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly category: DiagramCatalogCategory;
  readonly description: string;
  readonly keywords: readonly string[];
  readonly kind: "module" | "connector";
  readonly defaultSize: { readonly width: number; readonly height: number };
  readonly defaultLabel: string;
  readonly parameters: readonly DiagramPresetParameter[];
  /** Connector presets also describe the appearance used by the connector tool. */
  readonly connector?: DiagramConnectorPresetStyle;
  /** Adds items through the context builder and returns the root key. */
  readonly build: (context: DiagramPresetContext) => string;
}

export function diagramLabel(
  source: string,
  palette: DiagramPalette,
  fontSize: number,
  overrides: Partial<DiagramLabel> = {},
): DiagramLabel {
  return {
    source,
    color: palette.text,
    fontSize,
    minimumFontSize: Math.min(fontSize, Math.max(4, fontSize * 0.6)),
    alignment: "center",
    wrap: true,
    fit: true,
    rotateWithItem: false,
    padding: Math.max(1, fontSize * 0.3),
    ...overrides,
  };
}

export function diagramShapeStyle(
  palette: DiagramPalette,
  fillColor: string | null,
  overrides: Partial<DiagramStyle> = {},
): DiagramStyle {
  return {
    strokeColor: palette.stroke,
    strokeWidth: 1.5,
    fillColor,
    opacity: 1,
    dash: [],
    ...overrides,
  };
}

export const DIAGRAM_TEXT_STYLE_OVERRIDES: Partial<DiagramStyle> = {
  strokeWidth: 0,
  fillColor: null,
};

export function diagramTranslation(x: number, y: number): DiagramTransform {
  return [1, 0, 0, 1, x, y];
}

type Placement = CanonicalPoint | DiagramTransform;

interface ModuleSpec {
  /** Builder key of the parent group; omitted for the preset root. */
  readonly parent?: string;
  readonly at?: Placement;
  readonly labels?: DiagramLabels;
  readonly ports?: readonly DiagramPort[];
}

export type DiagramBuilderEndpoint =
  | { readonly key: string; readonly port: string }
  | { readonly point: CanonicalPoint };

/** Builds a preset with local keys; one of its items is the root returned by the preset. */
export class DiagramFragmentBuilder {
  readonly items: DiagramItem[] = [];
  private readonly ids = new Map<string, string>();
  private readonly used = new Set<string>();

  constructor(private readonly newId: (key: string) => string) {}

  id(key: string): string {
    let id = this.ids.get(key);
    if (id === undefined) {
      id = this.newId(key);
      if (this.used.has(id)) throw new Error(`Preset ID collision: ${id}`);
      this.used.add(id);
      this.ids.set(key, id);
    }
    return id;
  }

  private base(key: string, spec: { readonly parent?: string; readonly at?: Placement }) {
    const at = spec.at ?? [0, 0];
    return {
      id: this.id(key),
      parentId: spec.parent === undefined ? null : this.id(spec.parent),
      transform: at.length === 2 ? diagramTranslation(at[0], at[1]) : at,
    };
  }

  node(
    key: string,
    spec: ModuleSpec & { readonly geometry: DiagramGeometry; readonly style: DiagramStyle },
  ): string {
    this.items.push({
      kind: "node",
      ...this.base(key, spec),
      geometry: spec.geometry,
      style: spec.style,
      labels: spec.labels ?? {},
      ports: spec.ports ?? recommendedDiagramPorts(spec.geometry),
    });
    return key;
  }

  group(key: string, spec: ModuleSpec = {}): string {
    this.items.push({
      kind: "group",
      ...this.base(key, spec),
      labels: spec.labels ?? {},
      ports: spec.ports ?? [],
    });
    return key;
  }

  /** A group port bound to a descendant module port. */
  bound(
    id: string,
    name: string,
    role: DiagramPort["role"],
    key: string,
    portId: string,
    direction?: CanonicalPoint,
  ): DiagramPort {
    return {
      id,
      name,
      role,
      location: { kind: "binding", itemId: this.id(key), portId },
      ...(direction ? { direction } : {}),
    };
  }

  endpoint(endpoint: DiagramBuilderEndpoint): DiagramEndpoint {
    return "point" in endpoint
      ? { kind: "free", point: endpoint.point }
      : { kind: "port", itemId: this.id(endpoint.key), portId: endpoint.port };
  }

  connector(
    key: string,
    spec: {
      readonly parent?: string;
      readonly start: DiagramBuilderEndpoint;
      readonly end: DiagramBuilderEndpoint;
      readonly style: DiagramStyle;
      readonly route?: DiagramRoute;
      readonly startMarker?: DiagramMarker;
      readonly endMarker?: DiagramMarker;
      readonly label?: DiagramConnector["label"];
    },
  ): string {
    this.items.push({
      kind: "connector",
      ...this.base(key, spec),
      start: this.endpoint(spec.start),
      end: this.endpoint(spec.end),
      route: spec.route ?? { kind: "straight" },
      style: spec.style,
      startMarker: spec.startMarker ?? "none",
      endMarker: spec.endMarker ?? "arrow",
      ...(spec.label ? { label: spec.label } : {}),
    });
    return key;
  }
}

function presetContext(
  entry: DiagramCatalogEntry,
  options: DiagramPresetOptions,
  builder: DiagramFragmentBuilder,
): DiagramPresetContext {
  const palette = { ...DIAGRAM_LIGHT_PALETTE, ...options.palette };
  for (const color of Object.values(palette)) {
    if (!isHexColor(color)) throw new Error("Invalid preset palette color");
  }
  const dimension = (value: number | undefined, fallback: number): number => {
    const result = value ?? fallback;
    const maximum = entry.category === "custom" ? DIAGRAM_LIMITS.coordinate * 2 : 100_000;
    if (!Number.isFinite(result) || result < 0 || result > maximum)
      throw new Error("Invalid preset dimension");
    return result;
  };
  const fontSize = options.fontSize ?? 14;
  if (!Number.isFinite(fontSize) || fontSize < 1 || fontSize > 1_000)
    throw new Error("Invalid preset font size");
  const label = options.label ?? entry.defaultLabel;
  if (label.length > 16_384) throw new Error("Preset label too long");
  return {
    builder,
    width: dimension(options.width, entry.defaultSize.width),
    height: dimension(options.height, entry.defaultSize.height),
    label,
    fontSize,
    palette,
    style: options.style ?? {},
    values: resolveDiagramPresetParameters(entry.parameters, options.parameters),
  };
}

const fillRoles: readonly (readonly [keyof DiagramPalette, string])[] = [
  ["fill", "fill"],
  ["muted", "muted"],
  ["container", "container"],
  ["attention", "attention"],
  ["feedForward", "feed-forward"],
  ["normalization", "normalization"],
  ["embedding", "embedding"],
  ["convolution", "convolution"],
  ["routing", "routing"],
  ["data", "data"],
  ["highlight", "highlight"],
];

/**
 * Declares a group preset's color variables on its root. Builders may name a variable explicitly;
 * other colors taken from the palette are named after their role. Custom colors stay fixed.
 */
function bindPresetColors(
  items: readonly DiagramItem[],
  rootId: string,
  palette: DiagramPalette,
): readonly DiagramItem[] {
  const names = new Map<string, string>();
  const colors: DiagramColorVariable[] = [];
  const bind = (color: string, explicit: string | undefined, role?: string): DiagramColorChoice => {
    const wanted = explicit ?? role;
    if (wanted === undefined) return { color };
    const key = `${wanted} ${color}`;
    let name = names.get(key);
    if (name === undefined) {
      name = wanted;
      for (let copy = 2; colors.some((variable) => variable.name === name); copy++)
        name = `${wanted}-${copy}`;
      names.set(key, name);
      colors.push({ name, color });
    }
    return { color, variable: name };
  };
  const role = (color: string) => fillRoles.find(([key]) => palette[key] === color)?.[1];
  const label = (value: DiagramLabel): DiagramLabel =>
    setDiagramLabelColor(
      value,
      bind(value.color, value.colorVariable, value.color === palette.text ? "text" : undefined),
    );
  const bound = items.map((item): DiagramItem => {
    let result = item;
    if (result.kind !== "group") {
      let style = result.style;
      if (result.kind === "node" && style.fillColor !== null)
        style = setDiagramFill(
          style,
          bind(style.fillColor, style.fillVariable, role(style.fillColor)),
        );
      if (style.strokeWidth > 0)
        style = setDiagramStroke(
          style,
          bind(
            style.strokeColor,
            style.strokeVariable,
            style.strokeColor === palette.stroke ? "stroke" : undefined,
          ),
        );
      result = { ...result, style };
    }
    if (result.kind === "connector")
      return result.label
        ? { ...result, label: { ...result.label, text: label(result.label.text) } }
        : result;
    return {
      ...result,
      labels: Object.fromEntries(
        Object.entries(result.labels).map(([slot, value]) => [slot, label(value)]),
      ),
    };
  });
  // Fills are the usual targets, so list them before the shared stroke and text colors.
  const rank = ({ name }: DiagramColorVariable) =>
    name.startsWith("text") ? 2 : name.startsWith("stroke") ? 1 : 0;
  colors.sort((a, b) => rank(a) - rank(b));
  return colors.length
    ? bound.map((item) =>
        item.id === rootId && item.kind === "group" ? { ...item, colors } : item,
      )
    : bound;
}

/** Creates an independent, validated snapshot of a catalog entry. */
export function instantiateDiagramPreset(
  entry: DiagramCatalogEntry,
  options: DiagramPresetOptions = {},
): DiagramPresetFragment {
  const builder = new DiagramFragmentBuilder(options.newId ?? ((key) => `${entry.id}-${key}`));
  const context = presetContext(entry, options, builder);
  const rootKey = entry.build(context);
  const rootId = builder.id(rootKey);
  const rootIndex = builder.items.findIndex((item) => item.id === rootId);
  // Saved modules already carry the variables they were captured with.
  const bound =
    builder.items[rootIndex]?.kind === "group" &&
    entry.category !== "custom" &&
    options.colorVariables !== false
      ? bindPresetColors(builder.items, rootId, context.palette)
      : builder.items;
  const scale = entry.category === "custom" ? 1 : (options.scale ?? 1);
  const contents = scale === 1 ? bound : bound.map((item) => authoredDiagramItem(item, scale));
  const root = contents[rootIndex];
  if (!root || root.parentId !== null) throw new Error("Preset root must be a top-level item");
  if (builder.items.some((item) => item.parentId === null && item.id !== rootId))
    throw new Error("Preset items must descend from its root");
  // Validate in isolation before the caller's parent and placement are applied.
  const local = { ...emptyDiagram(), items: contents };
  assertDiagramDocument(local);
  let size: DiagramPresetFragment["size"];
  if (root.kind === "connector") {
    const resolved = [root.start, root.end].map((endpoint) =>
      endpoint.kind === "free" ? endpoint.point : ([0, 0] as CanonicalPoint),
    );
    const { left, top, right, bottom } = diagramPointBounds(resolved);
    size = { width: right - left, height: bottom - top };
  } else {
    const { left, top, right, bottom } = createDiagramAnchorResolver(local).bounds(rootId);
    size = { width: right - left, height: bottom - top };
  }
  const placed = {
    ...root,
    parentId: options.parentId ?? null,
    transform: options.transform ?? DIAGRAM_IDENTITY,
  };
  const items = contents.map((item, index) => (index === rootIndex ? placed : item));
  return { rootId, items, size };
}
