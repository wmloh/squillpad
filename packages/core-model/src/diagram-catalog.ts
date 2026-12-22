import {
  CONNECTOR_PRESETS,
  FLOWCHART_PRESETS,
  GENERAL_SHAPE_PRESETS,
  ML_BLOCK_PRESETS,
  OPERATOR_PRESETS,
} from "./diagram-catalog-shapes.js";
import type { DiagramConnection } from "./diagram-connection-commands.js";
import type { DiagramEndpoint } from "./diagram-model.js";
import { DATA_PRESETS } from "./diagram-matrices.js";
import { ICON_PRESETS } from "./diagram-icon-presets.js";
import { ML_COMPOSITE_PRESETS } from "./diagram-ml-presets.js";
import {
  DIAGRAM_LIGHT_PALETTE,
  diagramShapeStyle,
  type DiagramCatalogCategory,
  type DiagramCatalogEntry,
  type DiagramPalette,
} from "./diagram-preset-builder.js";
import { authoredDiagramStyle } from "./diagram-scale.js";

/** Built-in entries in library order. Project modules are supplied separately at search time. */
export const DIAGRAM_CATALOG: readonly DiagramCatalogEntry[] = [
  ...GENERAL_SHAPE_PRESETS,
  ...ICON_PRESETS,
  ...FLOWCHART_PRESETS,
  ...OPERATOR_PRESETS,
  ...ML_BLOCK_PRESETS,
  ...ML_COMPOSITE_PRESETS,
  ...DATA_PRESETS,
  ...CONNECTOR_PRESETS,
];

const BY_ID = new Map(DIAGRAM_CATALOG.map((entry) => [entry.id, entry]));

export function diagramCatalogEntry(id: string): DiagramCatalogEntry | undefined {
  return BY_ID.get(id);
}

export function diagramCatalogByCategory(
  category: DiagramCatalogCategory,
  catalog: readonly DiagramCatalogEntry[] = DIAGRAM_CATALOG,
): readonly DiagramCatalogEntry[] {
  return catalog.filter((entry) => entry.category === category);
}

function normalize(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Every query word must match a name, keyword, category or description word prefix.
 * Results rank exact and prefix name matches first and otherwise keep library order.
 */
export function searchDiagramCatalog(
  query: string,
  catalog: readonly DiagramCatalogEntry[] = DIAGRAM_CATALOG,
): readonly DiagramCatalogEntry[] {
  const terms = normalize(query).split(" ").filter(Boolean);
  if (terms.length === 0) return catalog;
  const phrase = terms.join(" ");
  const scored: { entry: DiagramCatalogEntry; score: number; index: number }[] = [];
  catalog.forEach((entry, index) => {
    const name = normalize(entry.name);
    const nameWords = name.split(" ");
    const keywords = entry.keywords.map(normalize);
    const keywordWords = keywords.flatMap((keyword) => keyword.split(" "));
    const otherWords = normalize(`${entry.category} ${entry.description}`).split(" ");
    let score = 0;
    for (const term of terms) {
      if (nameWords.some((word) => word.startsWith(term))) score += 4;
      else if (keywordWords.some((word) => word.startsWith(term))) score += 2;
      else if (otherWords.some((word) => word.startsWith(term))) score += 1;
      else return;
    }
    if (name === phrase) score += 20;
    else if (name.startsWith(phrase)) score += 10;
    else if (keywords.includes(phrase)) score += 6;
    scored.push({ entry, score, index });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map(({ entry }) => entry);
}

/** Connection data for the connect command using a connector preset's appearance. */
export function diagramPresetConnection(
  entry: DiagramCatalogEntry,
  connection: {
    readonly id: string;
    readonly parentId: string | null;
    readonly start: DiagramEndpoint;
    readonly end: DiagramEndpoint;
    readonly palette?: Partial<DiagramPalette>;
    /** Enlarges the stroke and dashes. */
    readonly scale?: number;
  },
): DiagramConnection {
  if (!entry.connector) throw new Error(`Not a connector preset: ${entry.id}`);
  const palette = { ...DIAGRAM_LIGHT_PALETTE, ...connection.palette };
  return {
    id: connection.id,
    parentId: connection.parentId,
    start: connection.start,
    end: connection.end,
    routeKind: entry.connector.routeKind,
    style: authoredDiagramStyle(
      diagramShapeStyle(palette, null, { dash: entry.connector.dash }),
      connection.scale ?? 1,
    ),
    startMarker: entry.connector.startMarker,
    endMarker: entry.connector.endMarker,
  };
}
