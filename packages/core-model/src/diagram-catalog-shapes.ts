import type { CanonicalPoint } from "./canonical-format.js";
import type {
  DiagramGeometry,
  DiagramLabel,
  DiagramLabels,
  DiagramPathSegment,
  DiagramPort,
} from "./diagram-model.js";
import {
  DIAGRAM_TEXT_STYLE_OVERRIDES,
  diagramLabel,
  diagramShapeStyle,
  type DiagramCatalogCategory,
  type DiagramCatalogEntry,
  type DiagramConnectorPresetStyle,
  type DiagramPalette,
  type DiagramPresetContext,
  type DiagramPresetParameter,
} from "./diagram-preset-builder.js";

/** Cubic handle distance for a quarter circle. */
const KAPPA = 0.5522847498;

function scaled(points: readonly CanonicalPoint[], width: number, height: number) {
  return points.map(([x, y]): CanonicalPoint => [x * width, y * height]);
}

export function diagramRectangle(width: number, height: number, radius = 0): DiagramGeometry {
  return {
    kind: "rectangle",
    width,
    height,
    radius: Math.max(0, Math.min(radius, width / 2, height / 2)),
  };
}

export function diagramPolygon(
  normalized: readonly CanonicalPoint[],
  width: number,
  height: number,
): DiagramGeometry {
  return { kind: "polygon", points: scaled(normalized, width, height) };
}

export function diagramRegularPolygon(sides: number, width: number, height: number) {
  const points = Array.from({ length: sides }, (_, index): CanonicalPoint => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / sides;
    return [0.5 + 0.5 * Math.cos(angle), 0.5 + 0.5 * Math.sin(angle)];
  });
  return diagramPolygon(points, width, height);
}

/** Top, right, bottom and left ports at fixed points of a group's local box. */
export function diagramEdgePorts(width: number, height: number, left = 0, top = 0): DiagramPort[] {
  const cx = left + width / 2,
    cy = top + height / 2;
  const port = (id: string, name: string, point: CanonicalPoint, direction: CanonicalPoint) =>
    ({ id, name, role: "either", location: { kind: "point", point }, direction }) as const;
  return [
    port("top", "Top", [cx, top], [0, -1]),
    port("right", "Right", [left + width, cy], [1, 0]),
    port("bottom", "Bottom", [cx, top + height], [0, 1]),
    port("left", "Left", [left, cy], [-1, 0]),
  ];
}

function insideLabels(
  context: DiagramPresetContext,
  fontSize = context.fontSize,
  overrides: Partial<DiagramLabel> = {},
): DiagramLabels {
  return context.label
    ? { inside: diagramLabel(context.label, context.palette, fontSize, overrides) }
    : {};
}

interface ShapeDefinition {
  readonly id: string;
  readonly name: string;
  readonly category: DiagramCatalogCategory;
  readonly description: string;
  readonly keywords: readonly string[];
  readonly size: readonly [number, number];
  readonly label?: string;
  readonly fill: (palette: DiagramPalette) => string | null;
  readonly geometry: (
    width: number,
    height: number,
    values: DiagramPresetContext["values"],
  ) => DiagramGeometry;
  readonly parameters?: readonly DiagramPresetParameter[];
  readonly fontScale?: number;
  /** Inset of the inside label region; defaults to a fraction of the font size. */
  readonly labelPadding?: number;
  readonly dash?: readonly number[];
  readonly labelSlot?: "inside" | "above";
}

function shape(definition: ShapeDefinition): DiagramCatalogEntry {
  return {
    id: definition.id,
    name: definition.name,
    category: definition.category,
    description: definition.description,
    keywords: definition.keywords,
    kind: "module",
    defaultSize: { width: definition.size[0], height: definition.size[1] },
    defaultLabel: definition.label ?? "",
    parameters: definition.parameters ?? [],
    build(context) {
      const fontSize = context.fontSize * (definition.fontScale ?? 1);
      const labels: DiagramLabels =
        definition.labelSlot === "above" && context.label
          ? {
              above: diagramLabel(context.label, context.palette, fontSize, {
                alignment: "left",
              }),
            }
          : insideLabels(
              context,
              fontSize,
              definition.labelPadding === undefined ? {} : { padding: definition.labelPadding },
            );
      return context.builder.node("shape", {
        geometry: definition.geometry(context.width, context.height, context.values),
        style: diagramShapeStyle(context.palette, definition.fill(context.palette), {
          ...(definition.dash ? { dash: definition.dash } : {}),
          ...context.style,
        }),
        labels,
      });
    },
  };
}

const ratio = (key: string, name: string, value: number, maximum = 0.45) =>
  ({ kind: "number", key, name, default: value, minimum: 0, maximum }) as const;

/** A closed body under a separate top ellipse, labeled in the body. */
function cylinder(
  id: string,
  name: string,
  category: DiagramCatalogCategory,
  keywords: readonly string[],
  label: string,
): DiagramCatalogEntry {
  return {
    id,
    name,
    category,
    description: "Cylinder for storage, databases and datasets.",
    keywords,
    kind: "module",
    defaultSize: { width: 90, height: 100 },
    defaultLabel: label,
    parameters: [ratio("cap", "Cap height", 0.15, 0.4)],
    build(context) {
      const { builder, width: w, height: h, palette } = context;
      const ry = Math.max(1, h * (context.values.cap as number));
      const k = KAPPA * (w / 2);
      const kr = KAPPA * ry;
      const halfArc = (from: number, to: number, y: number, sign: 1 | -1): DiagramPathSegment[] => {
        const mid = w / 2;
        const direction = Math.sign(to - from);
        return [
          {
            kind: "cubic",
            control1: [from, y + sign * kr],
            control2: [mid - direction * k, y + sign * ry],
            to: [mid, y + sign * ry],
          },
          {
            kind: "cubic",
            control1: [mid + direction * k, y + sign * ry],
            control2: [to, y + sign * kr],
            to: [to, y],
          },
        ];
      };
      const style = diagramShapeStyle(palette, palette.data, context.style);
      const root = builder.group("cylinder", { ports: diagramEdgePorts(w, h) });
      builder.node("body", {
        parent: root,
        geometry: {
          kind: "path",
          start: [0, ry],
          segments: [
            { kind: "line", to: [0, h - ry] },
            ...halfArc(0, w, h - ry, 1),
            { kind: "line", to: [w, ry] },
            ...halfArc(w, 0, ry, 1),
          ],
          closed: true,
        },
        style,
        labels: insideLabels(context),
      });
      builder.node("cap", {
        parent: root,
        geometry: { kind: "ellipse", width: w, height: 2 * ry },
        style,
        ports: [],
      });
      return root;
    },
  };
}

const stroke = (palette: DiagramPalette) => palette.stroke;
const plain = (palette: DiagramPalette) => palette.fill;

export const GENERAL_SHAPE_PRESETS: readonly DiagramCatalogEntry[] = [
  shape({
    id: "rectangle",
    name: "Rectangle",
    category: "general",
    description: "Plain rectangle.",
    keywords: ["box", "square", "block"],
    size: [120, 60],
    fill: plain,
    geometry: (w, h) => diagramRectangle(w, h),
  }),
  shape({
    id: "rounded-rectangle",
    name: "Rounded rectangle",
    category: "general",
    description: "Rectangle with adjustable corner radius.",
    keywords: ["box", "rounded", "block", "card"],
    size: [120, 60],
    fill: plain,
    parameters: [
      {
        kind: "number",
        key: "radius",
        name: "Corner radius",
        default: 10,
        minimum: 0,
        maximum: 500,
      },
    ],
    geometry: (w, h, values) => diagramRectangle(w, h, values.radius as number),
  }),
  shape({
    id: "ellipse",
    name: "Ellipse",
    category: "general",
    description: "Ellipse inscribed in its bounds.",
    keywords: ["oval"],
    size: [120, 70],
    fill: plain,
    geometry: (w, h) => ({ kind: "ellipse", width: w, height: h }),
  }),
  shape({
    id: "circle",
    name: "Circle",
    category: "general",
    description: "Circle; stretch to make an ellipse.",
    keywords: ["round", "node", "dot"],
    size: [60, 60],
    fill: plain,
    geometry: (w, h) => ({ kind: "ellipse", width: w, height: h }),
  }),
  shape({
    id: "triangle",
    name: "Triangle",
    category: "general",
    description: "Isosceles triangle pointing up.",
    keywords: ["arrowhead", "warning"],
    size: [80, 70],
    fill: plain,
    geometry: (w, h) =>
      diagramPolygon(
        [
          [0.5, 0],
          [1, 1],
          [0, 1],
        ],
        w,
        h,
      ),
  }),
  shape({
    id: "diamond",
    name: "Diamond",
    category: "general",
    description: "Rhombus.",
    keywords: ["rhombus", "decision"],
    size: [90, 90],
    fill: plain,
    geometry: (w, h) =>
      diagramPolygon(
        [
          [0.5, 0],
          [1, 0.5],
          [0.5, 1],
          [0, 0.5],
        ],
        w,
        h,
      ),
  }),
  shape({
    id: "trapezoid",
    name: "Trapezoid",
    category: "general",
    description: "Trapezoid with an adjustable top inset.",
    keywords: ["funnel", "taper"],
    size: [120, 60],
    fill: plain,
    parameters: [ratio("inset", "Top inset", 0.2)],
    geometry: (w, h, values) => {
      const inset = values.inset as number;
      return diagramPolygon(
        [
          [inset, 0],
          [1 - inset, 0],
          [1, 1],
          [0, 1],
        ],
        w,
        h,
      );
    },
  }),
  shape({
    id: "parallelogram",
    name: "Parallelogram",
    category: "general",
    description: "Parallelogram with adjustable slant.",
    keywords: ["slanted", "skew"],
    size: [120, 60],
    fill: plain,
    parameters: [ratio("slant", "Slant", 0.2, 0.8)],
    geometry: (w, h, values) => {
      const slant = values.slant as number;
      return diagramPolygon(
        [
          [slant, 0],
          [1, 0],
          [1 - slant, 1],
          [0, 1],
        ],
        w,
        h,
      );
    },
  }),
  shape({
    id: "regular-polygon",
    name: "Polygon",
    category: "general",
    description: "Regular polygon with a configurable number of vertices.",
    keywords: ["hexagon", "pentagon", "octagon", "vertices", "custom"],
    size: [80, 80],
    fill: plain,
    parameters: [
      { kind: "integer", key: "sides", name: "Sides", default: 6, minimum: 3, maximum: 24 },
    ],
    geometry: (w, h, values) => diagramRegularPolygon(values.sides as number, w, h),
  }),
  shape({
    id: "chevron",
    name: "Chevron",
    category: "general",
    description: "Notched arrow segment for stages and pipelines.",
    keywords: ["arrow", "stage", "step", "pipeline"],
    size: [120, 50],
    fill: plain,
    parameters: [ratio("depth", "Notch depth", 0.2)],
    geometry: (w, h, values) => {
      const depth = values.depth as number;
      return diagramPolygon(
        [
          [0, 0],
          [1 - depth, 0],
          [1, 0.5],
          [1 - depth, 1],
          [0, 1],
          [depth, 0.5],
        ],
        w,
        h,
      );
    },
  }),
  cylinder("cylinder", "Cylinder", "general", ["database", "storage", "drum"], ""),
  shape({
    id: "container",
    name: "Container",
    category: "general",
    description: "Dashed frame with a title for grouping related modules.",
    keywords: ["frame", "group", "region", "boundary", "box"],
    size: [240, 160],
    label: "Container",
    fill: (palette) => palette.container,
    dash: [6, 4],
    labelSlot: "above",
    geometry: (w, h) => diagramRectangle(w, h, 10),
  }),
  {
    id: "text",
    name: "Text",
    category: "general",
    description: "Free-standing text with inline or display math.",
    keywords: ["label", "annotation", "caption", "math", "latex"],
    kind: "module",
    defaultSize: { width: 120, height: 30 },
    defaultLabel: "Text",
    parameters: [],
    build: (context) =>
      context.builder.node("text", {
        geometry: { kind: "text", width: context.width, height: context.height },
        style: diagramShapeStyle(context.palette, null, {
          ...DIAGRAM_TEXT_STYLE_OVERRIDES,
          ...context.style,
        }),
        labels: insideLabels(context),
      }),
  },
];

export const FLOWCHART_PRESETS: readonly DiagramCatalogEntry[] = [
  shape({
    id: "flow-process",
    name: "Process",
    category: "flowchart",
    description: "Flowchart process step.",
    keywords: ["step", "action", "task"],
    size: [120, 60],
    label: "Process",
    fill: plain,
    geometry: (w, h) => diagramRectangle(w, h),
  }),
  shape({
    id: "flow-decision",
    name: "Decision",
    category: "flowchart",
    description: "Flowchart branch on a condition.",
    keywords: ["condition", "if", "branch", "choice", "diamond"],
    size: [130, 80],
    label: "Decision?",
    fill: plain,
    geometry: (w, h) =>
      diagramPolygon(
        [
          [0.5, 0],
          [1, 0.5],
          [0.5, 1],
          [0, 0.5],
        ],
        w,
        h,
      ),
  }),
  shape({
    id: "flow-terminator",
    name: "Start / end",
    category: "flowchart",
    description: "Rounded terminator for the start or end of a flow.",
    keywords: ["start", "end", "begin", "stop", "terminal", "stadium"],
    size: [120, 50],
    label: "Start",
    fill: plain,
    geometry: (w, h) => diagramRectangle(w, h, h / 2),
  }),
  shape({
    id: "flow-data",
    name: "Data",
    category: "flowchart",
    description: "Input or output data.",
    keywords: ["input", "output", "io", "parallelogram"],
    size: [130, 60],
    label: "Data",
    fill: plain,
    geometry: (w, h) =>
      diagramPolygon(
        [
          [0.18, 0],
          [1, 0],
          [0.82, 1],
          [0, 1],
        ],
        w,
        h,
      ),
  }),
  shape({
    id: "flow-manual-input",
    name: "Manual input",
    category: "flowchart",
    description: "Data entered manually.",
    keywords: ["input", "keyboard", "entry"],
    size: [120, 60],
    label: "Input",
    fill: plain,
    geometry: (w, h) =>
      diagramPolygon(
        [
          [0, 0.3],
          [1, 0],
          [1, 1],
          [0, 1],
        ],
        w,
        h,
      ),
  }),
  shape({
    id: "flow-document",
    name: "Document",
    category: "flowchart",
    description: "Document with a wavy lower edge.",
    keywords: ["file", "report", "paper", "output"],
    size: [120, 70],
    label: "Document",
    fill: plain,
    geometry: (w, h) => ({
      kind: "path",
      start: [0, 0],
      segments: [
        { kind: "line", to: [w, 0] },
        { kind: "line", to: [w, h * 0.85] },
        {
          kind: "cubic",
          control1: [w * 0.75, h * 0.62],
          control2: [w * 0.25, h * 1.08],
          to: [0, h * 0.85],
        },
      ],
      closed: true,
    }),
  }),
  cylinder(
    "flow-database",
    "Database",
    "flowchart",
    ["storage", "store", "cylinder", "dataset"],
    "Database",
  ),
  shape({
    id: "flow-preparation",
    name: "Preparation",
    category: "flowchart",
    description: "Setup or initialization step.",
    keywords: ["hexagon", "setup", "initialize", "loop"],
    size: [130, 60],
    label: "Prepare",
    fill: plain,
    geometry: (w, h) =>
      diagramPolygon(
        [
          [0.15, 0],
          [0.85, 0],
          [1, 0.5],
          [0.85, 1],
          [0.15, 1],
          [0, 0.5],
        ],
        w,
        h,
      ),
  }),
  shape({
    id: "flow-delay",
    name: "Delay",
    category: "flowchart",
    description: "Wait or delay step.",
    keywords: ["wait", "pause", "half round"],
    size: [110, 60],
    label: "Delay",
    fill: plain,
    geometry: (w, h) => {
      const r = Math.min(h / 2, w);
      const x = w - r;
      return {
        kind: "path",
        start: [0, 0],
        segments: [
          { kind: "line", to: [x, 0] },
          {
            kind: "cubic",
            control1: [x + KAPPA * r, 0],
            control2: [w, h / 2 - KAPPA * r],
            to: [w, h / 2],
          },
          {
            kind: "cubic",
            control1: [w, h / 2 + KAPPA * r],
            control2: [x + KAPPA * r, h],
            to: [x, h],
          },
          { kind: "line", to: [0, h] },
        ],
        closed: true,
      };
    },
  }),
  shape({
    id: "flow-merge",
    name: "Merge",
    category: "flowchart",
    description: "Downward triangle where flows merge.",
    keywords: ["combine", "join", "triangle"],
    size: [70, 55],
    fill: plain,
    geometry: (w, h) =>
      diagramPolygon(
        [
          [0, 0],
          [1, 0],
          [0.5, 1],
        ],
        w,
        h,
      ),
  }),
  shape({
    id: "flow-connector",
    name: "On-page connector",
    category: "flowchart",
    description: "Small labeled circle that links distant parts of a flow.",
    keywords: ["reference", "jump", "circle", "link"],
    size: [32, 32],
    label: "A",
    fill: plain,
    geometry: (w, h) => ({ kind: "ellipse", width: w, height: h }),
  }),
  shape({
    id: "flow-off-page",
    name: "Off-page connector",
    category: "flowchart",
    description: "Continuation on another page.",
    keywords: ["reference", "continue", "pentagon", "link"],
    size: [44, 50],
    label: "1",
    fill: plain,
    geometry: (w, h) =>
      diagramPolygon(
        [
          [0, 0],
          [1, 0],
          [1, 0.65],
          [0.5, 1],
          [0, 0.65],
        ],
        w,
        h,
      ),
  }),
  shape({
    id: "flow-fork",
    name: "Fork / join bar",
    category: "flowchart",
    description: "Filled synchronization bar where flows fork or join.",
    keywords: ["fork", "join", "parallel", "synchronize", "bar", "split"],
    size: [140, 8],
    fill: stroke,
    geometry: (w, h) => diagramRectangle(w, h),
  }),
];

function operator(
  id: string,
  name: string,
  symbol: string,
  description: string,
  keywords: readonly string[],
): DiagramCatalogEntry {
  return shape({
    id,
    name,
    category: "operators",
    description,
    keywords: ["operator", "symbol", ...keywords],
    size: [32, 32],
    label: symbol,
    fontScale: 1,
    // Single-glyph operators use the full inscribed label region.
    labelPadding: 0,
    fill: (palette) => palette.operator,
    geometry: (w, h) => ({ kind: "ellipse", width: w, height: h }),
  });
}

export const OPERATOR_PRESETS: readonly DiagramCatalogEntry[] = [
  operator("op-add", "Addition", "+", "Element-wise addition, as in residual connections.", [
    "add",
    "plus",
    "sum",
    "residual",
    "oplus",
  ]),
  operator("op-multiply", "Multiplication", "×", "Element-wise or gating multiplication.", [
    "multiply",
    "times",
    "product",
    "hadamard",
    "gate",
    "otimes",
  ]),
  operator("op-concat", "Concatenate", "‖", "Concatenation of features or sequences.", [
    "concat",
    "concatenate",
    "join",
    "stack",
  ]),
  operator("op-sum", "Summation", "Σ", "Sum over inputs or a weighted combination.", [
    "sum",
    "sigma",
    "aggregate",
    "weighted",
  ]),
  operator("op-dot", "Dot product", "·", "Inner or matrix product.", [
    "dot",
    "inner",
    "matmul",
    "product",
  ]),
  operator("op-activation", "Activation", "σ", "Nonlinear activation function.", [
    "sigmoid",
    "nonlinearity",
    "relu",
    "gelu",
    "tanh",
  ]),
  shape({
    id: "op-split",
    name: "Split",
    category: "operators",
    description: "Splits one tensor into several outputs.",
    keywords: ["operator", "split", "chunk", "branch", "fork"],
    size: [56, 32],
    label: "Split",
    fontScale: 0.85,
    labelPadding: 1,
    fill: (palette) => palette.operator,
    geometry: (w, h) => diagramRectangle(w, h, 6),
  }),
];

function block(
  id: string,
  name: string,
  label: string,
  fill: (palette: DiagramPalette) => string,
  description: string,
  keywords: readonly string[],
  size: readonly [number, number] = [150, 40],
): DiagramCatalogEntry {
  return shape({
    id,
    name,
    category: "ml-blocks",
    description,
    keywords: ["layer", "block", ...keywords],
    size,
    label,
    fill,
    geometry: (w, h) => diagramRectangle(w, h, 6),
  });
}

const attention = (palette: DiagramPalette) => palette.attention;
const feedForward = (palette: DiagramPalette) => palette.feedForward;
const normalization = (palette: DiagramPalette) => palette.normalization;
const embedding = (palette: DiagramPalette) => palette.embedding;
const convolution = (palette: DiagramPalette) => palette.convolution;
const routing = (palette: DiagramPalette) => palette.routing;

export const ML_BLOCK_PRESETS: readonly DiagramCatalogEntry[] = [
  block(
    "ml-encoder",
    "Encoder",
    "Encoder",
    feedForward,
    "Single-block encoder.",
    ["transformer", "backbone"],
    [160, 60],
  ),
  block(
    "ml-decoder",
    "Decoder",
    "Decoder",
    attention,
    "Single-block decoder.",
    ["transformer", "generator"],
    [160, 60],
  ),
  block("ml-embedding", "Embedding", "Embedding", embedding, "Token or patch embedding.", [
    "token",
    "lookup",
    "patch",
    "input",
  ]),
  shape({
    id: "ml-positional-encoding",
    name: "Positional encoding",
    category: "ml-blocks",
    description: "Positional encoding added to embeddings.",
    keywords: ["layer", "position", "sinusoidal", "rope", "pe"],
    size: [36, 36],
    label: "PE",
    fontScale: 0.8,
    fill: plain,
    geometry: (w, h) => ({ kind: "ellipse", width: w, height: h }),
  }),
  block("ml-linear", "Linear", "Linear", feedForward, "Linear projection.", [
    "projection",
    "dense",
    "fully connected",
    "fc",
  ]),
  block("ml-mlp", "Feed forward", "Feed Forward", feedForward, "MLP or feed-forward network.", [
    "mlp",
    "ffn",
    "perceptron",
  ]),
  block(
    "ml-norm",
    "Normalization",
    "Layer Norm",
    normalization,
    "Layer, RMS or batch normalization.",
    ["layernorm", "rmsnorm", "batchnorm", "normalize"],
  ),
  block(
    "ml-add-norm",
    "Add & norm",
    "Add & Norm",
    normalization,
    "Residual addition and normalization.",
    ["residual", "layernorm"],
  ),
  block(
    "ml-attention",
    "Attention",
    "Multi-Head Attention",
    attention,
    "Multi-head attention.",
    ["self-attention", "mha", "transformer", "heads"],
    [150, 50],
  ),
  block("ml-self-attention", "Self-attention", "Self-Attention", attention, "Self-attention.", [
    "attention",
    "transformer",
  ]),
  block(
    "ml-cross-attention",
    "Cross-attention",
    "Cross-Attention",
    attention,
    "Cross-attention over an external sequence.",
    ["attention", "encoder-decoder", "conditioning"],
  ),
  block(
    "ml-masked-attention",
    "Masked attention",
    "Masked Multi-Head Attention",
    attention,
    "Causally masked attention.",
    ["causal", "attention", "autoregressive"],
    [150, 50],
  ),
  block("ml-softmax", "Softmax", "Softmax", plain, "Softmax normalization.", [
    "probability",
    "output",
  ]),
  block(
    "ml-activation",
    "Activation block",
    "GELU",
    plain,
    "Activation function block.",
    ["relu", "gelu", "silu", "swish", "nonlinearity"],
    [100, 36],
  ),
  block("ml-convolution", "Convolution", "Conv 3×3", convolution, "Convolution layer.", [
    "conv",
    "cnn",
    "kernel",
  ]),
  block("ml-pooling", "Pooling", "Max Pool", convolution, "Pooling layer.", [
    "max pool",
    "average pool",
    "downsample",
  ]),
  shape({
    id: "ml-downsample",
    name: "Downsample",
    category: "ml-blocks",
    description: "Tapering block for reduced resolution.",
    keywords: ["layer", "encoder", "stride", "unet", "pool", "trapezoid"],
    size: [90, 70],
    label: "Down",
    fill: convolution,
    geometry: (w, h) =>
      diagramPolygon(
        [
          [0, 0],
          [1, 0.2],
          [1, 0.8],
          [0, 1],
        ],
        w,
        h,
      ),
  }),
  shape({
    id: "ml-upsample",
    name: "Upsample",
    category: "ml-blocks",
    description: "Widening block for increased resolution.",
    keywords: ["layer", "decoder", "transpose", "unet", "interpolate", "trapezoid"],
    size: [90, 70],
    label: "Up",
    fill: convolution,
    geometry: (w, h) =>
      diagramPolygon(
        [
          [0, 0.2],
          [1, 0],
          [1, 1],
          [0, 0.8],
        ],
        w,
        h,
      ),
  }),
  block(
    "ml-expert",
    "Expert",
    "Expert",
    feedForward,
    "Mixture-of-experts expert network.",
    ["moe", "ffn", "mixture"],
    [100, 40],
  ),
  block("ml-router", "Router", "Router", routing, "Gating network for routing tokens.", [
    "gate",
    "moe",
    "mixture",
    "switch",
  ]),
  block(
    "ml-conditioning",
    "Conditioning",
    "Conditioning",
    routing,
    "Conditioning input such as a timestep or class embedding.",
    ["film", "timestep", "class", "context", "fusion"],
  ),
];

function connectorPreset(
  id: string,
  name: string,
  description: string,
  keywords: readonly string[],
  connector: DiagramConnectorPresetStyle,
): DiagramCatalogEntry {
  return {
    id,
    name,
    category: "connectors",
    description,
    keywords: ["connector", "edge", "link", ...keywords],
    kind: "connector",
    defaultSize: { width: 120, height: connector.routeKind === "straight" ? 0 : 60 },
    defaultLabel: "",
    parameters: [],
    connector,
    build(context) {
      const { width: w, height: h, palette } = context;
      const start: CanonicalPoint = [0, 0];
      const end: CanonicalPoint = [w, h];
      return context.builder.connector("connector", {
        start: { point: start },
        end: { point: end },
        route:
          connector.routeKind === "straight"
            ? { kind: "straight" }
            : connector.routeKind === "orthogonal" || connector.routeKind === "polyline"
              ? {
                  kind: connector.routeKind,
                  bends: [
                    [w / 2, 0],
                    [w / 2, h],
                  ],
                }
              : {
                  kind: "curved",
                  knots: [],
                  controls: [
                    [
                      [w / 2, 0],
                      [w / 2, h],
                    ],
                  ],
                },
        style: diagramShapeStyle(palette, null, { dash: connector.dash, ...context.style }),
        startMarker: connector.startMarker,
        endMarker: connector.endMarker,
        ...(context.label
          ? {
              label: {
                text: diagramLabel(context.label, palette, context.fontSize * 0.85),
                t: 0.5,
                offset: [0, -10],
              },
            }
          : {}),
      });
    },
  };
}

export const CONNECTOR_PRESETS: readonly DiagramCatalogEntry[] = [
  connectorPreset(
    "connector-arrow",
    "Arrow",
    "Straight directional arrow.",
    ["arrow", "straight", "directed"],
    {
      routeKind: "straight",
      startMarker: "none",
      endMarker: "arrow",
      dash: [],
    },
  ),
  connectorPreset(
    "connector-elbow",
    "Elbow arrow",
    "Automatically routed arrow with freely editable bends.",
    ["orthogonal", "elbow", "right angle", "step"],
    {
      routeKind: "polyline",
      startMarker: "none",
      endMarker: "arrow",
      dash: [],
    },
  ),
  connectorPreset(
    "connector-curved",
    "Curved arrow",
    "Curved arrow with editable handles.",
    ["curve", "bezier", "skip"],
    {
      routeKind: "curved",
      startMarker: "none",
      endMarker: "arrow",
      dash: [],
    },
  ),
  connectorPreset(
    "connector-bidirectional",
    "Bidirectional arrow",
    "Arrowheads at both ends.",
    ["double", "two-way", "both"],
    {
      routeKind: "straight",
      startMarker: "arrow",
      endMarker: "arrow",
      dash: [],
    },
  ),
  connectorPreset(
    "connector-dashed",
    "Dashed arrow",
    "Dashed arrow for optional or auxiliary flow.",
    ["dashed", "dotted", "optional", "gradient"],
    {
      routeKind: "straight",
      startMarker: "none",
      endMarker: "arrow",
      dash: [6, 4],
    },
  ),
  connectorPreset(
    "connector-line",
    "Line",
    "Plain undirected line.",
    ["line", "undirected", "plain", "edge"],
    {
      routeKind: "straight",
      startMarker: "none",
      endMarker: "none",
      dash: [],
    },
  ),
  {
    id: "connector-junction",
    name: "Junction",
    category: "connectors",
    description: "Branch point shared by several connections; radius 0 is unmarked.",
    keywords: ["connector", "junction", "branch", "fork", "split", "dot", "node"],
    kind: "module",
    defaultSize: { width: 8, height: 8 },
    defaultLabel: "",
    parameters: [],
    build: (context) =>
      context.builder.node("junction", {
        geometry: { kind: "junction", radius: context.width / 2 },
        style: diagramShapeStyle(context.palette, context.palette.stroke, context.style),
      }),
  },
];
