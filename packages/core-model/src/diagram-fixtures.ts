import type { CanonicalPoint } from "./canonical-format.js";
import { diagramCatalogEntry } from "./diagram-catalog.js";
import {
  createDiagramMatrix,
  createDiagramMatrixSpec,
  updateDiagramMatrixCells,
  type DiagramMatrixSpec,
} from "./diagram-matrices.js";
import {
  DIAGRAM_DOCUMENT_VERSION,
  type DiagramConnector,
  type DiagramDocument,
  type DiagramEndpoint,
  type DiagramGeometry,
  type DiagramItem,
  type DiagramLabels,
  type DiagramRoute,
  type DiagramStyle,
  type DiagramTransform,
} from "./diagram-model.js";
import {
  DIAGRAM_LIGHT_PALETTE,
  diagramLabel,
  diagramShapeStyle,
  instantiateDiagramPreset,
  type DiagramPresetFragment,
  type DiagramPresetOptions,
} from "./diagram-preset-builder.js";
import { recommendedDiagramPorts } from "./diagram-anchors.js";
import { setDiagramStroke } from "./diagram-colors.js";
import { assertDiagramDocument } from "./diagram-validation.js";

/** Display target each acceptance figure is checked at in rendered browser cases. */
export type DiagramFixtureDisplay = "FHD" | "QHD" | "UWQHD";

export interface DiagramAcceptanceFixture {
  readonly name: string;
  readonly display: DiagramFixtureDisplay;
  readonly document: DiagramDocument;
  /** Root item ID for each fixture key; composites also expose their own prefixed internal IDs. */
  readonly ids: Readonly<Record<string, string>>;
}

const palette = DIAGRAM_LIGHT_PALETTE;
const line = (overrides: Partial<DiagramStyle> = {}) =>
  diagramShapeStyle(palette, null, { strokeWidth: 1.5, ...overrides });
const at = (x: number, y: number): DiagramTransform => [1, 0, 0, 1, x, y];

/** Collects deterministic, prefixed items for one acceptance figure. */
class Figure {
  readonly items: DiagramItem[] = [];
  readonly ids: Record<string, string> = {};

  constructor(private readonly prefix: string) {}

  private add(key: string, fragment: DiagramPresetFragment): string {
    if (this.ids[key] !== undefined) throw new Error(`Duplicate fixture key: ${key}`);
    this.items.push(...fragment.items);
    this.ids[key] = fragment.rootId;
    return fragment.rootId;
  }

  private newId(key: string) {
    return (local: string) => `${this.prefix}-${key}-${local}`;
  }

  /** Places a catalog preset; a two-number placement is a translation. */
  place(
    entryId: string,
    key: string,
    placement: CanonicalPoint | DiagramTransform,
    options: Omit<DiagramPresetOptions, "newId" | "transform"> = {},
  ): string {
    const entry = diagramCatalogEntry(entryId);
    if (!entry) throw new Error(`Unknown catalog entry: ${entryId}`);
    const transform = placement.length === 2 ? at(placement[0], placement[1]) : placement;
    return this.add(
      key,
      instantiateDiagramPreset(entry, { ...options, transform, newId: this.newId(key) }),
    );
  }

  matrix(key: string, spec: DiagramMatrixSpec, placement: CanonicalPoint): string {
    return this.add(
      key,
      createDiagramMatrix(spec, { transform: at(...placement), newId: this.newId(key) }),
    );
  }

  /** A custom node with recommended ports for its geometry. */
  node(
    key: string,
    geometry: DiagramGeometry,
    style: DiagramStyle,
    transform: DiagramTransform,
    labels: DiagramLabels = {},
  ): string {
    const id = `${this.prefix}-${key}`;
    this.items.push({
      kind: "node",
      id,
      parentId: null,
      transform,
      geometry,
      style,
      labels,
      ports: recommendedDiagramPorts(geometry),
    });
    this.ids[key] = id;
    return id;
  }

  junction(key: string, x: number, y: number, radius = 4): string {
    return this.node(
      key,
      { kind: "junction", radius },
      line({ fillColor: palette.stroke }),
      at(x, y),
    );
  }

  port(key: string, portId: string): DiagramEndpoint {
    return { kind: "port", itemId: this.id(key), portId };
  }

  perimeter(key: string, segment: number, t: number): DiagramEndpoint {
    return { kind: "perimeter", itemId: this.id(key), perimeter: { segment, t } };
  }

  connect(
    key: string,
    start: DiagramEndpoint,
    end: DiagramEndpoint,
    options: {
      readonly route?: DiagramRoute;
      readonly style?: Partial<DiagramStyle>;
      readonly startMarker?: DiagramConnector["startMarker"];
      readonly endMarker?: DiagramConnector["endMarker"];
      readonly label?: string;
      readonly labelAt?: number;
    } = {},
  ): string {
    const id = `${this.prefix}-${key}`;
    this.items.push({
      kind: "connector",
      id,
      parentId: null,
      transform: at(0, 0),
      start,
      end,
      route: options.route ?? { kind: "straight" },
      style: line(options.style),
      startMarker: options.startMarker ?? "none",
      endMarker: options.endMarker ?? "arrow",
      ...(options.label === undefined
        ? {}
        : {
            label: {
              text: diagramLabel(options.label, palette, 12, { fit: false }),
              t: options.labelAt ?? 0.5,
              offset: [0, -10] as CanonicalPoint,
            },
          }),
    });
    this.ids[key] = id;
    return id;
  }

  /** Changes an existing item, such as a composite's internal part. */
  update(id: string, change: (item: DiagramItem) => DiagramItem): void {
    const index = this.items.findIndex((item) => item.id === id);
    if (index < 0) throw new Error(`Unknown fixture item: ${id}`);
    this.items[index] = change(this.items[index]!);
  }

  id(key: string): string {
    const id = this.ids[key];
    if (id === undefined) throw new Error(`Unknown fixture key: ${key}`);
    return id;
  }

  finish(name: string, display: DiagramFixtureDisplay): DiagramAcceptanceFixture {
    const document = { version: DIAGRAM_DOCUMENT_VERSION, items: [...this.items] };
    assertDiagramDocument(document);
    return { name, display, document, ids: { ...this.ids } };
  }
}

const label = (source: string, fontSize = 13) => diagramLabel(source, palette, fontSize);

/** Encoder-decoder transformer with output head, math captions and directional cross-attention. */
export function encoderDecoderFixture(): DiagramAcceptanceFixture {
  const figure = new Figure("ed");
  const model = figure.place("ml-encoder-decoder", "model", [0, 0], { parameters: { layers: 6 } });
  figure.update(model, (item) =>
    item.kind === "group"
      ? { ...item, labels: { above: label("Transformer $\\mathcal{T}_\\theta$", 16) } }
      : item,
  );
  figure.update("ed-model-memory", (item) =>
    item.kind === "connector"
      ? {
          ...item,
          style: setDiagramStroke({ ...item.style, strokeWidth: 2 }, { color: palette.highlight }),
          label: {
            text: diagramLabel("$K, V$", palette, 12, { fit: false }),
            t: 0.5,
            offset: [0, -12],
          },
        }
      : item,
  );
  figure.update("ed-model-head-softmax", (item) =>
    item.kind === "node"
      ? { ...item, labels: { ...item.labels, above: label("$p(y_t \\mid y_{<t}, x)$") } }
      : item,
  );
  figure.update("ed-model-enc-layer", (item) =>
    item.kind === "group" ? { ...item, labels: { below: label("Encoder $\\times N$") } } : item,
  );
  return figure.finish("Encoder-decoder transformer", "QHD");
}

function projection(rows: number, fill: string, title: string): DiagramMatrixSpec {
  const spec = createDiagramMatrixSpec({
    rows,
    columns: 3,
    cellWidth: 20,
    cellHeight: 20,
    gap: 2,
    style: diagramShapeStyle(palette, fill, { strokeWidth: 1 }),
    title,
    rowAxisLabel: "tokens",
  });
  return updateDiagramMatrixCells(
    spec,
    { kind: "cell", row: 0, column: 0 },
    {
      fill: palette.highlight,
      text: "$q_1$",
    },
  );
}

/** Q/K/V projections with fan-out and fan-in, a causal mask and stacked attention heads. */
export function maskedAttentionFixture(): DiagramAcceptanceFixture {
  const figure = new Figure("mha");
  figure.place("data-token-row", "tokens", [0, 344], {
    parameters: { columns: 4, tokens: "the cat sat down" },
  });
  figure.junction("fan", 240, 360);
  figure.connect("embed", figure.port("tokens", "right"), figure.port("fan", "center"), {
    endMarker: "none",
  });
  const heads = [
    ["wq", "$W_Q$", 180, palette.attention, "Q"],
    ["wk", "$W_K$", 340, palette.feedForward, "K"],
    ["wv", "$W_V$", 500, palette.convolution, "V"],
  ] as const;
  for (const [key, math, y, fill, title] of heads) {
    figure.place("ml-linear", key, [320, y], { label: math, width: 110 });
    figure.matrix(title.toLowerCase(), projection(4, fill, title), [500, y - 30]);
    figure.connect(
      `${key}-out`,
      figure.port(key, "right"),
      figure.port(title.toLowerCase(), "left"),
    );
  }
  figure.connect("to-wq", figure.port("fan", "center"), figure.port("wq", "left"), {
    route: {
      kind: "curved",
      knots: [],
      controls: [
        [
          [270, 360],
          [270, 200],
        ],
      ],
    },
  });
  figure.connect("to-wk", figure.port("fan", "center"), figure.port("wk", "left"));
  figure.connect("to-wv", figure.port("fan", "center"), figure.port("wv", "left"), {
    route: {
      kind: "orthogonal",
      bends: [
        [280, 360],
        [280, 520],
      ],
    },
  });
  figure.place("ml-scaled-dot-product", "attention", [760, 210], { parameters: { masked: true } });
  for (const title of ["q", "k", "v"] as const) {
    figure.connect(`${title}-in`, figure.port(title, "right"), figure.port("attention", title), {
      route: { kind: "orthogonal", bends: [] },
      labelAt: 0.2,
      ...(title === "q" ? { label: "$Q$" } : {}),
    });
  }
  figure.place("data-attention-mask", "mask", [790, 560], {
    parameters: { rows: 4, mask: "causal" },
  });
  // Arbitrary perimeter anchors on both the mask and the attention group's lower edge.
  figure.connect(
    "mask-in",
    figure.perimeter("mask", 0, 0.5),
    figure.perimeter("attention", 2, 0.35),
    {
      style: { dash: [6, 4], strokeColor: palette.highlight },
      label: "mask $M_{ij}$",
      labelAt: 0.4,
    },
  );
  figure.place("data-tensor", "heads", [1080, 240], {
    parameters: { rows: 4, columns: 3, depth: 8, offset: 6 },
    label: "",
  });
  figure.connect("concat", figure.port("attention", "output"), figure.port("heads", "left"), {
    route: {
      kind: "curved",
      knots: [],
      controls: [
        [
          [960, 200],
          [1000, 300],
        ],
      ],
    },
    label: "heads $h = 8$",
  });
  figure.place("ml-linear", "wo", [1260, 280], { label: "$W_O$", width: 100 });
  figure.connect("project", figure.port("heads", "right"), figure.port("wo", "left"));
  return figure.finish("Masked multi-head attention", "UWQHD");
}

/** Mirrored down and up paths, stretched and scaled blocks, and long skips with manual bends. */
export function diffusionUNetFixture(): DiagramAcceptanceFixture {
  const figure = new Figure("unet");
  figure.place("ml-embedding", "noisy", [0, 0], { label: "$x_t$", width: 90 });
  figure.place("data-feature-maps", "enc1", [20, 80], { parameters: { depth: 4, offset: 6 } });
  figure.place("ml-downsample", "down1", [150, 240]);
  // Nonuniform stretch of a feature map stack.
  figure.place("data-feature-maps", "enc2", [1.3, 0, 0, 0.8, 170, 340], {
    parameters: { depth: 5, offset: 5 },
  });
  figure.place("ml-downsample", "down2", [320, 450]);
  // Proportional scale with matching typography.
  figure.place("ml-convolution", "mid", [1.25, 0, 0, 1.25, 430, 560], {
    label: "Bottleneck",
    fontSize: 17.5,
    width: 140,
  });
  figure.place("ml-upsample", "up2", [660, 450]);
  // The up path mirrors the down path's feature map stacks horizontally.
  figure.place("data-feature-maps", "dec2", [-1.3, 0, 0, 0.8, 900, 340], {
    parameters: { depth: 5, offset: 5 },
  });
  figure.place("ml-upsample", "up1", [840, 240]);
  figure.place("data-feature-maps", "dec1", [-1, 0, 0, 1, 1060, 80], {
    parameters: { depth: 4, offset: 6 },
  });
  figure.place("ml-linear", "predict", [960, 0], {
    label: "$\\epsilon_\\theta(x_t, t)$",
    width: 120,
  });
  const chain = ["noisy", "enc1", "down1", "enc2", "down2", "mid", "up2", "dec2", "up1", "dec1"];
  const exits: Record<string, string> = { noisy: "bottom", mid: "right", up2: "top", up1: "top" };
  const entries: Record<string, string> = { enc1: "top", mid: "left", dec1: "bottom" };
  for (let index = 1; index < chain.length; index++) {
    const from = chain[index - 1]!;
    const to = chain[index]!;
    figure.connect(
      `flow-${index}`,
      figure.port(from, exits[from] ?? "bottom"),
      figure.port(to, entries[to] ?? (index > 5 ? "bottom" : "top")),
    );
  }
  figure.connect("out", figure.port("dec1", "top"), figure.port("predict", "bottom"));
  // Long skip connections keep explicit manual waypoints above the U.
  figure.connect("skip-1", figure.port("enc1", "right"), figure.port("dec1", "left"), {
    route: {
      kind: "orthogonal",
      bends: [
        [140, 130],
        [140, 60],
        [930, 60],
        [930, 130],
      ],
    },
    style: { dash: [6, 4] },
    label: "skip",
  });
  figure.connect("skip-2", figure.port("enc2", "right"), figure.port("dec2", "left"), {
    route: {
      kind: "orthogonal",
      bends: [
        [300, 390],
        [300, 330],
        [770, 330],
        [770, 390],
      ],
    },
    style: { dash: [6, 4] },
    label: "skip",
  });
  figure.place("text", "timestep", [650, 640], { label: "time embedding $t$", width: 160 });
  figure.connect("time", { kind: "free", point: [660, 652] }, figure.perimeter("mid", 2, 0.5), {
    style: { strokeColor: palette.highlight },
  });
  return figure.finish("Diffusion U-Net", "FHD");
}

/** Token routing to experts through shared explicit junctions with an independent gate crossing. */
export function mixtureOfExpertsFixture(): DiagramAcceptanceFixture {
  const figure = new Figure("moe");
  figure.place("ml-embedding", "tokens", [0, 200], { label: "Token $x$", width: 120 });
  figure.place("ml-router", "router", [180, 60], { label: "Router $g(x)$", width: 140 });
  figure.junction("dispatch", 420, 220, 5);
  figure.connect("embed", figure.port("tokens", "right"), figure.port("dispatch", "center"), {
    endMarker: "none",
  });
  figure.connect("route", figure.port("tokens", "top"), figure.port("router", "bottom"));
  figure.junction("combine", 760, 220, 0);
  const active = new Set([0, 2]);
  for (let index = 0; index < 4; index++) {
    const key = `expert-${index}`;
    figure.place("ml-expert", key, [560, 20 + index * 100], {
      label: `Expert $E_${index + 1}$`,
      style: active.has(index)
        ? { fillColor: palette.attention, strokeColor: palette.highlight, strokeWidth: 2 }
        : { fillColor: palette.muted, dash: [4, 3] },
    });
    figure.connect(`out-${index}`, figure.port("dispatch", "center"), figure.port(key, "left"), {
      style: active.has(index) ? { strokeColor: palette.highlight } : { dash: [4, 3] },
    });
    figure.connect(`in-${index}`, figure.port(key, "right"), figure.port("combine", "center"), {
      endMarker: "none",
    });
  }
  figure.place("op-sum", "sum", [820, 204]);
  figure.connect("merge", figure.port("combine", "center"), figure.port("sum", "left"));
  // The gate weights pass over the dispatch fan-out without creating a junction.
  figure.connect("gate", figure.port("router", "right"), figure.port("sum", "top"), {
    route: { kind: "orthogonal", bends: [[836, 120]] },
    style: { strokeColor: palette.stroke, dash: [2, 3] },
    label: "top-$k$ weights",
    labelAt: 0.3,
  });
  figure.place("ml-linear", "output", [900, 200], { label: "$y$", width: 80 });
  figure.connect("result", figure.port("sum", "right"), figure.port("output", "left"));
  return figure.finish("Mixture-of-experts routing", "QHD");
}

/** Image and text streams fused through concatenation, a custom polygon and a residual add. */
export function multimodalFusionFixture(): DiagramAcceptanceFixture {
  const figure = new Figure("fuse");
  figure.place("ml-encoder", "image", [0, 0], { label: "Image encoder", width: 150 });
  figure.place("ml-encoder", "text", [0, 220], { label: "Text encoder", width: 150 });
  figure.place("op-concat", "concat", [260, 124]);
  figure.junction("residual", 210, 30, 3);
  figure.connect("image-split", figure.port("image", "right"), figure.port("residual", "center"), {
    endMarker: "none",
  });
  figure.connect("image-out", figure.port("residual", "center"), figure.port("concat", "top"), {
    route: { kind: "orthogonal", bends: [[276, 30]] },
    label: "$z_I$",
  });
  figure.connect("text-out", figure.port("text", "right"), figure.port("concat", "bottom"), {
    route: { kind: "orthogonal", bends: [[276, 250]] },
    label: "$z_T$",
  });
  // An irregular pentagon expresses a paper-specific fusion symbol.
  figure.node(
    "fusion",
    {
      kind: "polygon",
      points: [
        [0, 20],
        [70, 0],
        [130, 40],
        [100, 100],
        [20, 90],
      ],
    },
    diagramShapeStyle(palette, palette.routing),
    at(580, 90),
    { inside: label("Fusion $\\phi$") },
  );
  figure.connect("fuse-in", figure.port("concat", "right"), figure.port("fusion", "left"));
  figure.place("op-add", "residual-add", [800, 124]);
  figure.connect("fuse-out", figure.port("fusion", "right"), figure.port("residual-add", "left"));
  figure.connect("skip", figure.port("residual", "center"), figure.port("residual-add", "top"), {
    route: {
      kind: "curved",
      knots: [],
      controls: [
        [
          [500, -60],
          [816, -20],
        ],
      ],
    },
    label: "residual",
    style: { dash: [6, 4] },
  });
  figure.place("ml-linear", "head", [880, 120], { label: "Head", width: 100 });
  figure.connect("head-in", figure.port("residual-add", "right"), figure.port("head", "left"));
  figure.place("text", "equation", [580, 230], {
    label: "$h = x_I + \\phi([z_I; z_T])$",
    width: 220,
  });
  return figure.finish("Residual multimodal fusion", "UWQHD");
}

/** Ordinary training-loop flowchart with branch labels, a loop, a free endpoint and port override. */
export function trainingFlowchartFixture(): DiagramAcceptanceFixture {
  const figure = new Figure("flow");
  figure.place("flow-terminator", "start", [0, 0], { label: "Start" });
  figure.place("flow-process", "load", [0, 100], { label: "Load batch" });
  figure.place("flow-decision", "check", [-5, 200], { label: "Loss < $\\varepsilon$?" });
  figure.place("flow-process", "update", [220, 210], { label: "Update weights" });
  figure.place("flow-terminator", "end", [0, 340], { label: "Stop" });
  figure.connect("begin", figure.port("start", "bottom"), figure.port("load", "top"));
  figure.connect("evaluate", figure.port("load", "bottom"), figure.port("check", "top"));
  figure.connect("no", figure.port("check", "right"), figure.port("update", "left"), {
    label: "no",
  });
  // The loop's endpoint overrides the recommended port with a perimeter point.
  figure.connect("loop", figure.port("update", "top"), figure.perimeter("load", 1, 0.25), {
    route: { kind: "orthogonal", bends: [[280, 115]] },
  });
  figure.connect("yes", figure.port("check", "bottom"), figure.port("end", "top"), {
    label: "yes",
    labelAt: 0.4,
  });
  figure.connect(
    "log",
    figure.port("update", "right"),
    { kind: "free", point: [420, 240] },
    {
      style: { dash: [4, 3] },
      label: "log metrics",
    },
  );
  figure.place("text", "note", [160, 360], { label: "One epoch", width: 100 });
  return figure.finish("Training loop flowchart", "FHD");
}

/** All acceptance figures, in the order the plan lists them. */
export function diagramAcceptanceFixtures(): readonly DiagramAcceptanceFixture[] {
  return [
    encoderDecoderFixture(),
    maskedAttentionFixture(),
    diffusionUNetFixture(),
    mixtureOfExpertsFixture(),
    multimodalFusionFixture(),
    trainingFlowchartFixture(),
  ];
}
