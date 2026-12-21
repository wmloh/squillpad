import type { CanonicalPoint } from "./canonical-format.js";
import type { DiagramGeometry } from "./diagram-model.js";
import { diagramEdgePorts } from "./diagram-catalog-shapes.js";
import { transformDiagramPath } from "./diagram-path.js";
import {
  diagramLabel,
  diagramShapeStyle,
  type DiagramCatalogEntry,
} from "./diagram-preset-builder.js";

type IconPath = Extract<DiagramGeometry, { kind: "path" }>;

function line(points: readonly CanonicalPoint[], closed = false): IconPath {
  return {
    kind: "path",
    start: points[0]!,
    segments: points.slice(1).map((to) => ({ kind: "line", to })),
    closed,
  };
}

interface IconDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly keywords: readonly string[];
  readonly paths: readonly IconPath[];
  readonly stroke?: string;
  readonly fill?: string;
}

/** Editable native paths drawn on a 24-unit icon grid. */
function icon(definition: IconDefinition): DiagramCatalogEntry {
  return {
    id: `icon-${definition.id}`,
    name: definition.name,
    category: "icons",
    kind: "module",
    description: definition.description,
    keywords: ["icon", "symbol", ...definition.keywords],
    defaultSize: { width: 32, height: 32 },
    defaultLabel: "",
    parameters: [],
    build({ builder, width, height, palette, style, label, fontSize }) {
      const ports = diagramEdgePorts(width, height);
      const labels = label ? { below: diagramLabel(label, palette, fontSize) } : {};
      const grouped = definition.paths.length > 1;
      if (grouped) builder.group("icon", { ports, labels });
      definition.paths.forEach((path, index) => {
        builder.node(grouped ? `part-${index}` : "icon", {
          ...(grouped ? { parent: "icon", ports: [] } : { ports, labels }),
          geometry: {
            ...path,
            ...transformDiagramPath(path, [width / 24, 0, 0, height / 24, 0, 0]),
          },
          style: diagramShapeStyle(palette, path.closed ? (definition.fill ?? null) : null, {
            strokeColor: definition.stroke ?? palette.stroke,
            strokeWidth: 2,
            ...style,
          }),
        });
      });
      return "icon";
    },
  };
}

export const ICON_PRESETS: readonly DiagramCatalogEntry[] = [
  icon({
    id: "snowflake",
    name: "Snowflake",
    description: "Frozen model weights or a fixed module.",
    keywords: ["ice", "frozen", "freeze", "cold", "fixed", "nontrainable", "weights"],
    stroke: "#0284c7",
    paths: [
      line([
        [12, 1],
        [12, 23],
      ]),
      line([
        [2.5, 6.5],
        [21.5, 17.5],
      ]),
      line([
        [2.5, 17.5],
        [21.5, 6.5],
      ]),
      line([
        [8, 3],
        [12, 7],
        [16, 3],
      ]),
      line([
        [8, 21],
        [12, 17],
        [16, 21],
      ]),
      line([
        [3, 11],
        [8.5, 10],
        [7, 4.5],
      ]),
      line([
        [17, 19.5],
        [15.5, 14],
        [21, 13],
      ]),
      line([
        [3, 13],
        [8.5, 14],
        [7, 19.5],
      ]),
      line([
        [17, 4.5],
        [15.5, 10],
        [21, 11],
      ]),
    ],
  }),
  icon({
    id: "flame",
    name: "Flame",
    description: "Trainable or fine-tuned model weights.",
    keywords: ["fire", "trainable", "training", "learnable", "unfrozen", "weights", "fine tuning"],
    stroke: "#c2410c",
    fill: "#fb923c",
    paths: [
      {
        kind: "path",
        closed: true,
        start: [12, 1],
        segments: [
          { kind: "cubic", control1: [12, 7], control2: [21, 8], to: [21, 15] },
          { kind: "cubic", control1: [21, 20], control2: [17, 23], to: [12, 23] },
          { kind: "cubic", control1: [7, 23], control2: [3, 20], to: [3, 15] },
          { kind: "cubic", control1: [3, 11], control2: [6, 8], to: [8, 7] },
          { kind: "cubic", control1: [7, 12], control2: [12, 12], to: [12, 1] },
        ],
      },
    ],
  }),
  icon({
    id: "lock",
    name: "Lock",
    description: "Locked parameters or restricted access.",
    keywords: ["frozen", "fixed", "security", "private", "protected"],
    paths: [
      line(
        [
          [4, 10],
          [20, 10],
          [20, 22],
          [4, 22],
        ],
        true,
      ),
      {
        kind: "path",
        closed: false,
        start: [7, 10],
        segments: [
          { kind: "line", to: [7, 6] },
          { kind: "cubic", control1: [7, 0], control2: [17, 0], to: [17, 6] },
          { kind: "line", to: [17, 10] },
        ],
      },
      line([
        [12, 15],
        [12, 18],
      ]),
    ],
  }),
  icon({
    id: "unlock",
    name: "Unlock",
    description: "Unlocked parameters or open access.",
    keywords: ["trainable", "unfrozen", "security", "open"],
    paths: [
      line(
        [
          [4, 10],
          [20, 10],
          [20, 22],
          [4, 22],
        ],
        true,
      ),
      {
        kind: "path",
        closed: false,
        start: [7, 10],
        segments: [
          { kind: "line", to: [7, 6] },
          { kind: "cubic", control1: [7, 0], control2: [17, 0], to: [17, 6] },
        ],
      },
      line([
        [12, 15],
        [12, 18],
      ]),
    ],
  }),
  icon({
    id: "lightning",
    name: "Lightning",
    description: "Fast computation, acceleration or energy.",
    keywords: ["bolt", "speed", "compute", "power", "electric"],
    stroke: "#b45309",
    fill: "#fbbf24",
    paths: [
      line(
        [
          [13, 1],
          [3, 14],
          [11, 14],
          [10, 23],
          [21, 10],
          [13, 10],
        ],
        true,
      ),
    ],
  }),
  icon({
    id: "chip",
    name: "Chip",
    description: "Processor, accelerator or hardware.",
    keywords: ["gpu", "cpu", "tpu", "compute", "hardware", "inference"],
    paths: [
      line(
        [
          [5, 5],
          [19, 5],
          [19, 19],
          [5, 19],
        ],
        true,
      ),
      line(
        [
          [9, 9],
          [15, 9],
          [15, 15],
          [9, 15],
        ],
        true,
      ),
      ...[8, 12, 16].flatMap((p) => [
        line([
          [p, 1],
          [p, 5],
        ]),
        line([
          [p, 19],
          [p, 23],
        ]),
        line([
          [1, p],
          [5, p],
        ]),
        line([
          [19, p],
          [23, p],
        ]),
      ]),
    ],
  }),
  icon({
    id: "image",
    name: "Image",
    description: "Image input, visual features or generated output.",
    keywords: ["photo", "vision", "picture", "multimodal", "input", "output"],
    paths: [
      line(
        [
          [2, 2],
          [22, 2],
          [22, 22],
          [2, 22],
        ],
        true,
      ),
      line([
        [2, 17],
        [8, 11],
        [13, 16],
        [17, 12],
        [22, 17],
      ]),
      line(
        [
          [15, 6],
          [17, 6],
          [17, 8],
          [15, 8],
        ],
        true,
      ),
    ],
  }),
  icon({
    id: "document",
    name: "Text file",
    description: "Text, prompt, file or document input.",
    keywords: ["text", "document", "prompt", "file", "language", "input", "output"],
    paths: [
      line(
        [
          [5, 1],
          [15, 1],
          [21, 7],
          [21, 23],
          [5, 23],
        ],
        true,
      ),
      line([
        [15, 1],
        [15, 7],
        [21, 7],
      ]),
      line([
        [9, 12],
        [17, 12],
      ]),
      line([
        [9, 16],
        [17, 16],
      ]),
      line([
        [9, 20],
        [14, 20],
      ]),
    ],
  }),
  icon({
    id: "check",
    name: "Check mark",
    description: "Accepted result, correct answer or completed step.",
    keywords: ["success", "yes", "done", "tick", "correct", "pass"],
    stroke: "#15803d",
    paths: [
      line([
        [2, 12],
        [9, 19],
        [22, 5],
      ]),
    ],
  }),
  icon({
    id: "cross",
    name: "Cross mark",
    description: "Rejected result, incorrect answer or disabled step.",
    keywords: ["failure", "no", "wrong", "error", "reject", "disabled"],
    stroke: "#dc2626",
    paths: [
      line([
        [4, 4],
        [20, 20],
      ]),
      line([
        [20, 4],
        [4, 20],
      ]),
    ],
  }),
  icon({
    id: "warning",
    name: "Warning",
    description: "Caution, risk or an exceptional condition.",
    keywords: ["alert", "error", "caution", "attention"],
    stroke: "#b45309",
    paths: [
      line(
        [
          [12, 2],
          [23, 22],
          [1, 22],
        ],
        true,
      ),
      line([
        [12, 9],
        [12, 15],
      ]),
      line([
        [12, 18],
        [12, 19],
      ]),
    ],
  }),
];
