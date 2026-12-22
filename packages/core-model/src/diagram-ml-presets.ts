import type { CanonicalPoint } from "./canonical-format.js";
import type { DiagramPort } from "./diagram-model.js";
import {
  DIAGRAM_TEXT_STYLE_OVERRIDES,
  diagramLabel,
  diagramShapeStyle,
  type DiagramCatalogEntry,
  type DiagramPalette,
  type DiagramPresetContext,
  type DiagramPresetParameter,
} from "./diagram-preset-builder.js";

/*
 * Composite presets are ordinary nested groups of nodes and connectors, so every
 * internal block, label and route stays editable after insertion. Data flows upward
 * except where noted, matching common transformer figures.
 */

type Fill = keyof DiagramPalette;
const GAP = 22;
const LANE = 30;
const PAD = 16;
const OPERATOR = 28;

function linkStyle(context: DiagramPresetContext, dashed = false) {
  return diagramShapeStyle(context.palette, null, {
    strokeWidth: 1.5,
    ...(dashed ? { dash: [5, 4] } : {}),
  });
}

function block(
  context: DiagramPresetContext,
  key: string,
  parent: string,
  [x, y]: CanonicalPoint,
  [width, height]: readonly [number, number],
  text: string,
  fill: Fill,
  dashed = false,
): string {
  return context.builder.node(key, {
    parent,
    at: [x, y],
    geometry: { kind: "rectangle", width, height, radius: Math.min(6, width / 2, height / 2) },
    style: diagramShapeStyle(
      context.palette,
      context.palette[fill],
      dashed ? { dash: [5, 4] } : {},
    ),
    labels: text ? { inside: diagramLabel(text, context.palette, context.fontSize) } : {},
  });
}

function operator(
  context: DiagramPresetContext,
  key: string,
  parent: string,
  [cx, cy]: CanonicalPoint,
  symbol: string,
): string {
  return context.builder.node(key, {
    parent,
    at: [cx - OPERATOR / 2, cy - OPERATOR / 2],
    geometry: { kind: "ellipse", width: OPERATOR, height: OPERATOR },
    style: diagramShapeStyle(context.palette, context.palette.operator),
    labels: {
      inside: diagramLabel(symbol, context.palette, context.fontSize, { padding: 0 }),
    },
  });
}

function text(
  context: DiagramPresetContext,
  key: string,
  parent: string,
  [cx, cy]: CanonicalPoint,
  source: string,
  width = 40,
): string {
  const height = Math.max(1, Math.round(context.fontSize * 0.8)) * 2;
  return context.builder.node(key, {
    parent,
    at: [cx - width / 2, cy - height / 2],
    geometry: { kind: "text", width, height },
    style: diagramShapeStyle(context.palette, null, DIAGRAM_TEXT_STYLE_OVERRIDES),
    labels: { inside: diagramLabel(source, context.palette, context.fontSize, { wrap: false }) },
  });
}

function junction(
  context: DiagramPresetContext,
  key: string,
  parent: string,
  at: CanonicalPoint,
): string {
  return context.builder.node(key, {
    parent,
    at,
    geometry: { kind: "junction", radius: 3 },
    style: diagramShapeStyle(context.palette, context.palette.stroke),
  });
}

function link(
  context: DiagramPresetContext,
  key: string,
  parent: string,
  from: readonly [string, string],
  to: readonly [string, string],
  options: {
    readonly bends?: readonly CanonicalPoint[];
    readonly dashed?: boolean;
    readonly arrow?: boolean;
  } = {},
): string {
  return context.builder.connector(key, {
    parent,
    start: { key: from[0], port: from[1] },
    end: { key: to[0], port: to[1] },
    route: options.bends ? { kind: "orthogonal", bends: options.bends } : { kind: "straight" },
    style: linkStyle(context, options.dashed),
    endMarker: options.arrow === false ? "none" : "arrow",
  });
}

const groupLabels = (context: DiagramPresetContext) =>
  context.label
    ? { above: diagramLabel(context.label, context.palette, context.fontSize * 1.1) }
    : {};

interface StackBlock {
  readonly key: string;
  readonly text: string;
  readonly fill: Fill;
  readonly operator?: boolean;
  readonly dashed?: boolean;
}

interface StackLayout {
  readonly width: number;
  readonly height: number;
  readonly input: readonly [string, string];
  readonly output: readonly [string, string];
  readonly inputPoint: CanonicalPoint;
  readonly outputPoint: CanonicalPoint;
  readonly blockTop: ReadonlyMap<string, number>;
  readonly centerX: number;
}

/**
 * A bottom-up chain of blocks with residual paths from a junction below block `from` to the
 * side of block `to`, routed in a lane on one side.
 */
function residualStack(
  context: DiagramPresetContext,
  prefix: string,
  parent: string,
  [x0, y0]: CanonicalPoint,
  blocks: readonly StackBlock[],
  residuals: readonly (readonly [number, number])[],
  lane: "left" | "right" | "none" = "left",
): StackLayout {
  const width = context.width;
  const laneWidth = lane === "none" || residuals.length === 0 ? 0 : LANE;
  const left = x0 + (lane === "left" ? laneWidth : 0);
  const centerX = left + width / 2;
  const laneX = lane === "left" ? x0 + laneWidth * 0.4 : left + width + laneWidth * 0.6;
  const heights = blocks.map((entry) => (entry.operator ? OPERATOR : context.height));
  const tops: number[] = [];
  let y = y0;
  for (let index = blocks.length - 1; index >= 0; index--) {
    tops[index] = y;
    y += heights[index]! + GAP;
  }
  const bottom = tops[0]! + heights[0]! + (residuals.some(([from]) => from === 0) ? GAP : 0);
  const key = (index: number) => `${prefix}${blocks[index]!.key}`;
  blocks.forEach((entry, index) => {
    if (entry.operator)
      operator(context, key(index), parent, [centerX, tops[index]! + OPERATOR / 2], entry.text);
    else
      block(
        context,
        key(index),
        parent,
        [left, tops[index]!],
        [width, context.height],
        entry.text,
        entry.fill,
        entry.dashed,
      );
  });
  const junctions = new Map<number, string>();
  for (const [from, to] of residuals) {
    const junctionY = tops[from]! + heights[from]! + GAP / 2;
    const junctionKey = `${prefix}split-${from}`;
    if (!junctions.has(from)) junction(context, junctionKey, parent, [centerX, junctionY]);
    junctions.set(from, junctionKey);
    const targetY = tops[to]! + heights[to]! / 2;
    link(
      context,
      `${prefix}skip-${from}-${to}`,
      parent,
      [junctionKey, "center"],
      [key(to), lane === "right" ? "right" : "left"],
      {
        bends: [
          [laneX, junctionY],
          [laneX, targetY],
        ],
      },
    );
  }
  blocks.forEach((_, index) => {
    const split = junctions.get(index);
    if (index > 0) {
      const previous: readonly [string, string] = [key(index - 1), "top"];
      if (split)
        link(context, `${prefix}to-split-${index}`, parent, previous, [split, "center"], {
          arrow: false,
        });
      else link(context, `${prefix}flow-${index}`, parent, previous, [key(index), "bottom"]);
    }
    if (split)
      link(context, `${prefix}flow-${index}`, parent, [split, "center"], [key(index), "bottom"]);
  });
  const split0 = junctions.get(0);
  return {
    width: width + laneWidth,
    height: bottom - y0,
    input: split0 ? [split0, "center"] : [key(0), "bottom"],
    output: [key(blocks.length - 1), "top"],
    inputPoint: [centerX, split0 ? tops[0]! + heights[0]! + GAP / 2 : tops[0]! + heights[0]!],
    outputPoint: [centerX, y0],
    blockTop: new Map(blocks.map((_, index) => [key(index), tops[index]!])),
    centerX,
  };
}

interface LayerLayout {
  readonly root: string;
  readonly width: number;
  readonly height: number;
  readonly input: CanonicalPoint;
  readonly output: CanonicalPoint;
  readonly memory?: CanonicalPoint;
}

/** Transformer encoder or decoder layer inside a frame, with an `N×` repetition label. */
function transformerLayer(
  context: DiagramPresetContext,
  prefix: string,
  kind: "encoder" | "decoder",
  placement: { readonly parent?: string; readonly at: CanonicalPoint },
  layers: number,
  labels = groupLabels(context),
): LayerLayout {
  const blocks: StackBlock[] =
    kind === "encoder"
      ? [
          { key: "attention", text: "Multi-Head Attention", fill: "attention" },
          { key: "norm-1", text: "Add & Norm", fill: "normalization" },
          { key: "ffn", text: "Feed Forward", fill: "feedForward" },
          { key: "norm-2", text: "Add & Norm", fill: "normalization" },
        ]
      : [
          { key: "self-attention", text: "Masked Multi-Head Attention", fill: "attention" },
          { key: "norm-1", text: "Add & Norm", fill: "normalization" },
          { key: "cross-attention", text: "Multi-Head Attention", fill: "attention" },
          { key: "norm-2", text: "Add & Norm", fill: "normalization" },
          { key: "ffn", text: "Feed Forward", fill: "feedForward" },
          { key: "norm-3", text: "Add & Norm", fill: "normalization" },
        ];
  const residuals: [number, number][] =
    kind === "encoder"
      ? [
          [0, 1],
          [2, 3],
        ]
      : [
          [0, 1],
          [2, 3],
          [4, 5],
        ];
  const lane = kind === "encoder" ? "left" : "right";
  const { builder } = context;
  const root = `${prefix}layer`;
  const firstSplit = `${prefix}split-0`;
  const ports: DiagramPort[] = [
    builder.bound("input", "Input", "input", firstSplit, "center", [0, 1]),
    builder.bound("output", "Output", "output", `${prefix}${blocks.at(-1)!.key}`, "top", [0, -1]),
  ];
  if (kind === "decoder")
    ports.push(
      builder.bound(
        "memory",
        "Encoder memory",
        "input",
        `${prefix}cross-attention`,
        "left",
        [-1, 0],
      ),
    );
  builder.group(root, {
    ...(placement.parent ? { parent: placement.parent } : {}),
    at: placement.at,
    labels,
    ports,
  });
  const frame = builder.node(`${prefix}frame`, {
    parent: root,
    geometry: { kind: "rectangle", width: 1, height: 1, radius: 0 },
    style: diagramShapeStyle(context.palette, context.palette.container, { strokeWidth: 1 }),
    ports: [],
  });
  const stack = residualStack(context, prefix, root, [PAD, PAD], blocks, residuals, lane);
  const width = stack.width + 2 * PAD;
  const height = stack.height + 2 * PAD;
  const index = builder.items.findIndex((item) => item.id === builder.id(frame));
  const frameNode = builder.items[index]!;
  if (frameNode.kind === "node")
    builder.items[index] = {
      ...frameNode,
      geometry: { kind: "rectangle", width, height, radius: 12 },
    };
  const repeatX = kind === "encoder" ? -26 : width + 26;
  text(context, `${prefix}repeat`, root, [repeatX, height / 2], `${layers}×`);
  const memoryTop = stack.blockTop.get(`${prefix}cross-attention`);
  return {
    root,
    width,
    height,
    input: [stack.inputPoint[0], height],
    output: [stack.outputPoint[0], 0],
    ...(memoryTop === undefined
      ? {}
      : { memory: [0, memoryTop + context.height / 2] as CanonicalPoint }),
  };
}

const layersParameter: DiagramPresetParameter = {
  kind: "integer",
  key: "layers",
  name: "Repeated layers (N)",
  default: 6,
  minimum: 1,
  maximum: 1000,
};

/** Scaled dot-product attention with Q, K and V inputs at the bottom. */
function scaledDotProduct(context: DiagramPresetContext, prefix: string, parent?: string): string {
  const { builder } = context;
  const masked = context.values.masked as boolean;
  const blocks: StackBlock[] = [
    { key: "matmul-1", text: "MatMul", fill: "feedForward" },
    { key: "scale", text: "Scale", fill: "normalization" },
    ...(masked
      ? [{ key: "mask", text: "Mask (opt.)", fill: "embedding", dashed: true } as const]
      : []),
    { key: "softmax", text: "SoftMax", fill: "routing" },
    { key: "matmul-2", text: "MatMul", fill: "feedForward" },
  ];
  const root = `${prefix}attention`;
  builder.group(root, {
    ...(parent ? { parent } : {}),
    labels: groupLabels(context),
    ports: [
      builder.bound("q", "Q", "input", `${prefix}q`, "bottom", [0, 1]),
      builder.bound("k", "K", "input", `${prefix}k`, "bottom", [0, 1]),
      builder.bound("v", "V", "input", `${prefix}v`, "bottom", [0, 1]),
      builder.bound("output", "Output", "output", `${prefix}matmul-2`, "top", [0, -1]),
    ],
  });
  const stack = residualStack(context, prefix, root, [0, 0], blocks, [], "none");
  const inputY = stack.height + GAP + context.fontSize;
  text(context, `${prefix}q`, root, [stack.centerX - 28, inputY], "$Q$", 24);
  text(context, `${prefix}k`, root, [stack.centerX + 28, inputY], "$K$", 24);
  const vx = context.width + 34;
  text(context, `${prefix}v`, root, [vx, inputY], "$V$", 24);
  link(context, `${prefix}q-in`, root, [`${prefix}q`, "top"], [`${prefix}matmul-1`, "bottom"]);
  link(context, `${prefix}k-in`, root, [`${prefix}k`, "top"], [`${prefix}matmul-1`, "bottom"]);
  link(context, `${prefix}v-in`, root, [`${prefix}v`, "top"], [`${prefix}matmul-2`, "right"], {
    bends: [[vx, context.height / 2]],
  });
  return root;
}

/** A front block with offset copies behind it to suggest parallel heads. */
function stackedBlock(
  context: DiagramPresetContext,
  key: string,
  parent: string,
  at: CanonicalPoint,
  size: readonly [number, number],
  label: string,
  fill: Fill,
  copies: number,
): string {
  for (let copy = copies; copy >= 1; copy--)
    context.builder.node(`${key}-copy-${copy}`, {
      parent,
      at: [at[0] + copy * 5, at[1] - copy * 5],
      geometry: {
        kind: "rectangle",
        width: size[0],
        height: size[1],
        radius: Math.min(6, size[0] / 2, size[1] / 2),
      },
      style: diagramShapeStyle(context.palette, context.palette[fill]),
      ports: [],
    });
  return block(context, key, parent, at, size, label, fill);
}

function multiHeadAttention(
  context: DiagramPresetContext,
  prefix: string,
  parent?: string,
): string {
  const { builder, width, height } = context;
  const heads = context.values.heads as number;
  const copies = Math.min(heads - 1, 2);
  const root = `${prefix}mha`;
  builder.group(root, {
    ...(parent ? { parent } : {}),
    labels: groupLabels(context),
    ports: [
      builder.bound("v", "V", "input", `${prefix}v`, "bottom", [0, 1]),
      builder.bound("k", "K", "input", `${prefix}k`, "bottom", [0, 1]),
      builder.bound("q", "Q", "input", `${prefix}q`, "bottom", [0, 1]),
      builder.bound("output", "Output", "output", `${prefix}output`, "top", [0, -1]),
    ],
  });
  const step = height + GAP + 10;
  const attentionHeight = Math.max(1, Math.round(height * 0.7)) * 2;
  const linearWidth = (width - 2 * 12) / 3;
  block(context, `${prefix}output`, root, [0, 0], [width, height], "Linear", "feedForward");
  block(context, `${prefix}concat`, root, [0, step], [width, height], "Concat", "normalization");
  stackedBlock(
    context,
    `${prefix}sdpa`,
    root,
    [0, 2 * step],
    [width, attentionHeight],
    "Scaled Dot-Product Attention",
    "attention",
    copies,
  );
  text(
    context,
    `${prefix}heads`,
    root,
    [width + 44, 2 * step + attentionHeight / 2],
    `$h = ${heads}$`,
    56,
  );
  const linearY = 3 * step + attentionHeight - height;
  const inputY = linearY + height + GAP + context.fontSize;
  ["v", "k", "q"].forEach((name, index) => {
    const x = index * (linearWidth + 12);
    stackedBlock(
      context,
      `${prefix}linear-${name}`,
      root,
      [x, linearY],
      [linearWidth, height],
      "Linear",
      "feedForward",
      copies,
    );
    text(
      context,
      `${prefix}${name}`,
      root,
      [x + linearWidth / 2, inputY],
      `$${name.toUpperCase()}$`,
      24,
    );
    link(
      context,
      `${prefix}${name}-in`,
      root,
      [`${prefix}${name}`, "top"],
      [`${prefix}linear-${name}`, "bottom"],
    );
    link(
      context,
      `${prefix}${name}-project`,
      root,
      [`${prefix}linear-${name}`, "top"],
      [`${prefix}sdpa`, "bottom"],
    );
  });
  link(
    context,
    `${prefix}heads-out`,
    root,
    [`${prefix}sdpa`, "top"],
    [`${prefix}concat`, "bottom"],
  );
  link(
    context,
    `${prefix}concat-out`,
    root,
    [`${prefix}concat`, "top"],
    [`${prefix}output`, "bottom"],
  );
  return root;
}

function residualWrapper(context: DiagramPresetContext, prefix: string, parent?: string): string {
  const { builder } = context;
  const norm = context.values.norm as "none" | "pre" | "post";
  const sublayer = (context.values.sublayer as string) || "Sublayer";
  const blocks: StackBlock[] = [
    ...(norm === "pre"
      ? [{ key: "norm", text: "Layer Norm", fill: "normalization" } as const]
      : []),
    { key: "sublayer", text: sublayer, fill: "feedForward" },
    { key: "add", text: "+", fill: "operator", operator: true },
    ...(norm === "post"
      ? [{ key: "norm", text: "Layer Norm", fill: "normalization" } as const]
      : []),
  ];
  const addIndex = blocks.findIndex((entry) => entry.key === "add");
  const root = `${prefix}residual`;
  builder.group(root, {
    ...(parent ? { parent } : {}),
    labels: groupLabels(context),
    ports: [
      builder.bound("input", "Input", "input", `${prefix}split-0`, "center", [0, 1]),
      builder.bound("output", "Output", "output", `${prefix}${blocks.at(-1)!.key}`, "top", [0, -1]),
    ],
  });
  residualStack(context, prefix, root, [0, 0], blocks, [[0, addIndex]], "right");
  return root;
}

function feedForward(context: DiagramPresetContext, prefix: string, parent?: string): string {
  const { builder } = context;
  const blocks: StackBlock[] = [
    { key: "expand", text: "Linear", fill: "feedForward" },
    { key: "activation", text: (context.values.activation as string) || "GELU", fill: "routing" },
    ...(context.values.dropout
      ? [{ key: "dropout", text: "Dropout", fill: "muted", dashed: true } as const]
      : []),
    { key: "contract", text: "Linear", fill: "feedForward" },
  ];
  const root = `${prefix}mlp`;
  builder.group(root, {
    ...(parent ? { parent } : {}),
    labels: groupLabels(context),
    ports: [
      builder.bound("input", "Input", "input", `${prefix}expand`, "bottom", [0, 1]),
      builder.bound("output", "Output", "output", `${prefix}contract`, "top", [0, -1]),
    ],
  });
  residualStack(context, prefix, root, [0, 0], blocks, [], "none");
  return root;
}

function mixtureOfExperts(context: DiagramPresetContext, prefix: string, parent?: string): string {
  const { builder, width: expertWidth, height } = context;
  const experts = context.values.experts as number;
  const active = Math.min(experts, context.values.active as number);
  const spacing = 16;
  const total = experts * expertWidth + (experts - 1) * spacing;
  const routerWidth = Math.min(total, Math.max(expertWidth, 160));
  const centerX = total / 2;
  const combineY = OPERATOR / 2;
  const expertsTop = OPERATOR + 2 * GAP;
  const routerTop = expertsTop + height + 2 * GAP;
  const root = `${prefix}moe`;
  builder.group(root, {
    ...(parent ? { parent } : {}),
    labels: groupLabels(context),
    ports: [
      builder.bound("input", "Input", "input", `${prefix}router`, "bottom", [0, 1]),
      builder.bound("output", "Output", "output", `${prefix}combine`, "top", [0, -1]),
    ],
  });
  operator(context, `${prefix}combine`, root, [centerX, combineY], "Σ");
  block(
    context,
    `${prefix}router`,
    root,
    [centerX - routerWidth / 2, routerTop],
    [routerWidth, height],
    "Router",
    "routing",
  );
  const fanOutY = expertsTop + height + GAP;
  const fanInY = OPERATOR + GAP;
  for (let index = 0; index < experts; index++) {
    const x = index * (expertWidth + spacing);
    const expertCenter = x + expertWidth / 2;
    const selected = index < active;
    const expert = block(
      context,
      `${prefix}expert-${index}`,
      root,
      [x, expertsTop],
      [expertWidth, height],
      `Expert ${index + 1}`,
      selected ? "feedForward" : "muted",
    );
    link(
      context,
      `${prefix}dispatch-${index}`,
      root,
      [`${prefix}router`, "top"],
      [expert, "bottom"],
      {
        bends: [
          [centerX, fanOutY],
          [expertCenter, fanOutY],
        ],
        dashed: !selected,
      },
    );
    if (selected)
      link(
        context,
        `${prefix}gather-${index}`,
        root,
        [expert, "top"],
        [`${prefix}combine`, "bottom"],
        {
          bends: [
            [expertCenter, fanInY],
            [centerX, fanInY],
          ],
        },
      );
  }
  return root;
}

function fusion(context: DiagramPresetContext, prefix: string, parent?: string): string {
  const { builder, width, height } = context;
  const symbol = { concat: "‖", add: "+", multiply: "×" }[
    context.values.operation as "concat" | "add" | "multiply"
  ];
  const project = context.values.project as boolean;
  const root = `${prefix}fusion`;
  const output = project ? `${prefix}projection` : `${prefix}combine`;
  builder.group(root, {
    ...(parent ? { parent } : {}),
    labels: groupLabels(context),
    ports: [
      builder.bound("x", "Primary input", "input", `${prefix}x`, "bottom", [0, 1]),
      builder.bound("c", "Condition", "input", `${prefix}c`, "bottom", [0, 1]),
      builder.bound("output", "Output", "output", output, "top", [0, -1]),
    ],
  });
  const centerX = width / 2;
  if (project)
    block(context, `${prefix}projection`, root, [0, 0], [width, height], "Linear", "feedForward");
  const combineY = (project ? height + GAP : 0) + OPERATOR / 2;
  operator(context, `${prefix}combine`, root, [centerX, combineY], symbol);
  const inputY = combineY + OPERATOR / 2 + GAP * 2;
  text(context, `${prefix}x`, root, [centerX - width / 3, inputY], "$x$", 24);
  text(context, `${prefix}c`, root, [centerX + width / 3, inputY], "$c$", 24);
  link(context, `${prefix}x-in`, root, [`${prefix}x`, "top"], [`${prefix}combine`, "left"], {
    bends: [[centerX - width / 3, combineY]],
  });
  link(context, `${prefix}c-in`, root, [`${prefix}c`, "top"], [`${prefix}combine`, "right"], {
    bends: [[centerX + width / 3, combineY]],
  });
  if (project)
    link(
      context,
      `${prefix}project`,
      root,
      [`${prefix}combine`, "top"],
      [`${prefix}projection`, "bottom"],
    );
  return root;
}

/** Left-to-right convolution stages, optionally wrapped by a residual addition. */
function convolutionBlock(context: DiagramPresetContext, prefix: string, parent?: string): string {
  const { builder, height } = context;
  const repeats = context.values.repeats as number;
  const residual = context.values.residual as boolean;
  const width = context.width * 0.6;
  const spacing = 26;
  const stages = Array.from({ length: repeats }, (_, index) => [
    {
      key: `conv-${index}`,
      text: `Conv ${context.values.kernel as string}`,
      fill: "convolution" as const,
    },
    { key: `norm-${index}`, text: context.values.norm as string, fill: "normalization" as const },
    { key: `act-${index}`, text: context.values.activation as string, fill: "routing" as const },
  ])
    .flat()
    .filter((stage) => stage.text.trim());
  const root = `${prefix}conv-block`;
  const offset = residual ? spacing : 0;
  const last = `${prefix}${stages.at(-1)!.key}`;
  builder.group(root, {
    ...(parent ? { parent } : {}),
    labels: groupLabels(context),
    ports: [
      builder.bound(
        "input",
        "Input",
        "input",
        residual ? `${prefix}split` : `${prefix}${stages[0]!.key}`,
        residual ? "center" : "left",
        [-1, 0],
      ),
      builder.bound(
        "output",
        "Output",
        "output",
        residual ? `${prefix}add` : last,
        "right",
        [1, 0],
      ),
    ],
  });
  stages.forEach((stage, index) => {
    const key = `${prefix}${stage.key}`;
    block(
      context,
      key,
      root,
      [offset + index * (width + spacing), 0],
      [width, height],
      stage.text,
      stage.fill,
    );
    if (index > 0)
      link(
        context,
        `${prefix}flow-${index}`,
        root,
        [`${prefix}${stages[index - 1]!.key}`, "right"],
        [key, "left"],
      );
  });
  if (residual) {
    const end = offset + stages.length * (width + spacing) - spacing;
    const splitX = offset / 2;
    const below = height + GAP;
    junction(context, `${prefix}split`, root, [splitX, height / 2]);
    operator(context, `${prefix}add`, root, [end + spacing + OPERATOR / 2, height / 2], "+");
    link(
      context,
      `${prefix}flow-0`,
      root,
      [`${prefix}split`, "center"],
      [`${prefix}${stages[0]!.key}`, "left"],
    );
    link(context, `${prefix}to-add`, root, [last, "right"], [`${prefix}add`, "left"]);
    link(context, `${prefix}skip`, root, [`${prefix}split`, "center"], [`${prefix}add`, "bottom"], {
      bends: [
        [splitX, below],
        [end + spacing + OPERATOR / 2, below],
      ],
    });
  }
  return root;
}

/** The encoder and decoder presets combined with embeddings and an output head. */
function encoderDecoder(context: DiagramPresetContext): string {
  const { builder, width, height } = context;
  const layers = context.values.layers as number;
  const root = "transformer";
  builder.group(root, {
    labels: groupLabels(context),
    ports: [
      builder.bound("source", "Source tokens", "input", "enc-embedding", "bottom", [0, 1]),
      builder.bound("target", "Target tokens", "input", "dec-embedding", "bottom", [0, 1]),
      builder.bound("output", "Output probabilities", "output", "head-softmax", "top", [0, -1]),
    ],
  });
  const labelSpace = 40;
  const headHeight = 2 * (height + GAP) + GAP;
  const encoder = transformerLayer(
    context,
    "enc-",
    "encoder",
    { parent: root, at: [labelSpace, 0] },
    layers,
    {},
  );
  const decoderX = labelSpace + encoder.width + 70;
  const decoder = transformerLayer(
    context,
    "dec-",
    "decoder",
    { parent: root, at: [decoderX, 0] },
    layers,
    {},
  );
  // Align the layer tops after measuring both stacks.
  const decoderTop = headHeight;
  const encoderTop = decoderTop + decoder.height - encoder.height;
  const move = (key: string, at: CanonicalPoint) => {
    const index = builder.items.findIndex((item) => item.id === builder.id(key));
    builder.items[index] = { ...builder.items[index]!, transform: [1, 0, 0, 1, at[0], at[1]] };
  };
  move(encoder.root, [labelSpace, encoderTop]);
  move(decoder.root, [decoderX, decoderTop]);
  const layersBottom = decoderTop + decoder.height;
  const inputs = (side: "enc" | "dec", x: number, layer: LayerLayout, caption: string) => {
    const centerX = x + layer.input[0];
    const addY = layersBottom + GAP + OPERATOR / 2;
    const embeddingY = addY + OPERATOR / 2 + GAP;
    operator(context, `${side}-add`, root, [centerX, addY], "+");
    text(
      context,
      `${side}-position`,
      root,
      [centerX + (side === "enc" ? -46 : 46), addY],
      "PE",
      32,
    );
    block(
      context,
      `${side}-embedding`,
      root,
      [centerX - width / 2, embeddingY],
      [width, height],
      "Embedding",
      "embedding",
    );
    text(context, `${side}-caption`, root, [centerX, embeddingY + height + GAP], caption, width);
    link(context, `${side}-embed`, root, [`${side}-embedding`, "top"], [`${side}-add`, "bottom"]);
    link(
      context,
      `${side}-encode-position`,
      root,
      [`${side}-position`, side === "enc" ? "right" : "left"],
      [`${side}-add`, side === "enc" ? "left" : "right"],
    );
    link(context, `${side}-enter`, root, [`${side}-add`, "top"], [layer.root, "input"], {
      arrow: false,
    });
  };
  inputs("enc", labelSpace, encoder, "Inputs");
  inputs("dec", decoderX, decoder, "Outputs (shifted right)");
  const headX = decoderX + decoder.output[0] - width / 2;
  block(context, "head-softmax", root, [headX, 0], [width, height], "Softmax", "routing");
  block(
    context,
    "head-linear",
    root,
    [headX, height + GAP],
    [width, height],
    "Linear",
    "feedForward",
  );
  link(context, "head-project", root, [decoder.root, "output"], ["head-linear", "bottom"]);
  link(context, "head-normalize", root, ["head-linear", "top"], ["head-softmax", "bottom"]);
  const encoderOut: CanonicalPoint = [labelSpace + encoder.output[0], encoderTop];
  const memory: CanonicalPoint = [decoderX, decoderTop + decoder.memory![1]];
  const laneX = (labelSpace + encoder.width + decoderX) / 2;
  link(context, "memory", root, [encoder.root, "output"], [decoder.root, "memory"], {
    bends: [
      [encoderOut[0], encoderOut[1] - GAP],
      [laneX, encoderOut[1] - GAP],
      [laneX, memory[1]],
    ],
  });
  return root;
}

function composite(
  id: string,
  name: string,
  description: string,
  keywords: readonly string[],
  label: string,
  size: readonly [number, number],
  parameters: readonly DiagramPresetParameter[],
  build: (context: DiagramPresetContext) => string,
): DiagramCatalogEntry {
  return {
    id,
    name,
    category: "ml-composites",
    description,
    keywords: ["composite", "architecture", ...keywords],
    kind: "module",
    defaultSize: { width: size[0], height: size[1] },
    defaultLabel: label,
    parameters,
    build,
  };
}

export const ML_COMPOSITE_PRESETS: readonly DiagramCatalogEntry[] = [
  composite(
    "ml-encoder-layer",
    "Transformer encoder",
    "Encoder layer with multi-head attention, feed-forward, residual paths and Add & Norm.",
    ["encoder", "transformer", "attention", "residual", "bert", "vit"],
    "Encoder",
    [170, 38],
    [layersParameter],
    (context) =>
      transformerLayer(context, "", "encoder", { at: [0, 0] }, context.values.layers as number)
        .root,
  ),
  composite(
    "ml-decoder-layer",
    "Transformer decoder",
    "Decoder layer with masked self-attention, cross-attention on encoder memory and feed-forward.",
    ["decoder", "transformer", "cross-attention", "masked", "gpt", "autoregressive"],
    "Decoder",
    [170, 38],
    [layersParameter],
    (context) =>
      transformerLayer(context, "", "decoder", { at: [0, 0] }, context.values.layers as number)
        .root,
  ),
  composite(
    "ml-scaled-dot-product",
    "Scaled dot-product attention",
    "MatMul, scale, optional mask, softmax and value MatMul with Q, K and V inputs.",
    ["attention", "sdpa", "softmax", "qkv", "query", "key", "value"],
    "",
    [110, 30],
    [{ kind: "boolean", key: "masked", name: "Include mask", default: true }],
    (context) => scaledDotProduct(context, ""),
  ),
  composite(
    "ml-multi-head-attention",
    "Multi-head attention",
    "Parallel Q, K and V projections, stacked attention heads, concatenation and output projection.",
    ["attention", "mha", "heads", "qkv", "transformer"],
    "",
    [190, 34],
    [{ kind: "integer", key: "heads", name: "Heads (h)", default: 8, minimum: 1, maximum: 1024 }],
    (context) => multiHeadAttention(context, ""),
  ),
  composite(
    "ml-residual",
    "Residual block",
    "Sublayer with a skip connection into an addition, with optional pre- or post-normalization.",
    ["residual", "skip", "shortcut", "resnet", "add", "wrapper"],
    "",
    [150, 36],
    [
      { kind: "text", key: "sublayer", name: "Sublayer", default: "Sublayer", maximumLength: 256 },
      {
        kind: "choice",
        key: "norm",
        name: "Normalization",
        default: "pre",
        choices: [
          { value: "none", name: "None" },
          { value: "pre", name: "Pre-norm" },
          { value: "post", name: "Post-norm" },
        ],
      },
    ],
    (context) => residualWrapper(context, ""),
  ),
  composite(
    "ml-feed-forward",
    "Feed-forward network",
    "Expanding linear layer, activation, optional dropout and contracting linear layer.",
    ["mlp", "ffn", "feed forward", "perceptron", "dense"],
    "",
    [150, 34],
    [
      { kind: "text", key: "activation", name: "Activation", default: "GELU", maximumLength: 64 },
      { kind: "boolean", key: "dropout", name: "Include dropout", default: false },
    ],
    (context) => feedForward(context, ""),
  ),
  composite(
    "ml-mixture-of-experts",
    "Mixture of experts",
    "Router dispatching to experts with top-k selection and a weighted combination.",
    ["moe", "router", "experts", "gating", "switch", "sparse", "top-k"],
    "",
    [90, 36],
    [
      { kind: "integer", key: "experts", name: "Experts", default: 4, minimum: 2, maximum: 32 },
      {
        kind: "integer",
        key: "active",
        name: "Active experts (k)",
        default: 2,
        minimum: 1,
        maximum: 32,
      },
    ],
    (context) => mixtureOfExperts(context, ""),
  ),
  composite(
    "ml-fusion",
    "Conditioning fusion",
    "Combines a primary input with a condition by concatenation, addition or gating, then projects.",
    ["fusion", "conditioning", "multimodal", "film", "concat", "merge"],
    "",
    [150, 34],
    [
      {
        kind: "choice",
        key: "operation",
        name: "Operation",
        default: "concat",
        choices: [
          { value: "concat", name: "Concatenate" },
          { value: "add", name: "Add" },
          { value: "multiply", name: "Multiply" },
        ],
      },
      { kind: "boolean", key: "project", name: "Output projection", default: true },
    ],
    (context) => fusion(context, ""),
  ),
  composite(
    "ml-conv-block",
    "Convolution block",
    "Left-to-right convolution, normalization and activation stages with an optional residual.",
    ["cnn", "conv", "resnet", "unet", "convolution", "residual"],
    "",
    [150, 40],
    [
      { kind: "integer", key: "repeats", name: "Repeats", default: 2, minimum: 1, maximum: 8 },
      { kind: "text", key: "kernel", name: "Kernel", default: "3×3", maximumLength: 32 },
      { kind: "text", key: "norm", name: "Normalization", default: "BatchNorm", maximumLength: 64 },
      { kind: "text", key: "activation", name: "Activation", default: "ReLU", maximumLength: 64 },
      { kind: "boolean", key: "residual", name: "Residual connection", default: false },
    ],
    (context) => convolutionBlock(context, ""),
  ),
  composite(
    "ml-encoder-decoder",
    "Encoder-decoder transformer",
    "Encoder and decoder stacks with embeddings, positional encodings, cross-attention memory and an output head.",
    ["transformer", "seq2seq", "encoder", "decoder", "translation", "attention is all you need"],
    "",
    [170, 38],
    [layersParameter],
    encoderDecoder,
  ),
];
