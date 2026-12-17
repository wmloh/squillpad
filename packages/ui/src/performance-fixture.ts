import {
  DEFAULT_LAYER,
  addBoardCard,
  canonicalCoordinate,
  createBoardRecord,
  type CanvasElement,
  type CanvasLayer,
} from "@squillpad/core-model";

export interface SyntheticStressPageOptions {
  readonly strokeCount?: number;
  readonly markdownCount?: number;
  readonly shapeCount?: number;
  readonly pointsPerStroke?: number;
  readonly offscreen?: boolean;
  readonly visibleStrokes?: number;
  readonly boardCount?: number;
  readonly imageAssets?: readonly string[];
}

export interface SyntheticStressPage {
  readonly elements: readonly CanvasElement[];
  readonly layers?: readonly CanvasLayer[];
  readonly markdownSources: Readonly<Record<string, string>>;
}

const DEFAULT_OPTIONS: Required<SyntheticStressPageOptions> = {
  strokeCount: 2000,
  markdownCount: 320,
  shapeCount: 96,
  pointsPerStroke: 32,
  offscreen: false,
  visibleStrokes: 0,
  boardCount: 0,
  imageAssets: [],
};

/** Builds a deterministic large page fixture for repeatable culling and storage checks. */
export function createSyntheticStressPage(
  options: SyntheticStressPageOptions = {},
): SyntheticStressPage {
  const values = { ...DEFAULT_OPTIONS, ...options };
  assertNonNegativeInteger(values.strokeCount, "strokeCount");
  assertNonNegativeInteger(values.markdownCount, "markdownCount");
  assertNonNegativeInteger(values.shapeCount, "shapeCount");
  assertNonNegativeInteger(values.pointsPerStroke, "pointsPerStroke");

  assertNonNegativeInteger(values.visibleStrokes, "visibleStrokes");
  assertNonNegativeInteger(values.boardCount, "boardCount");
  const offset = values.offscreen ? 20_000 : 0;
  const layerId = stressId("7", 0);
  const elements: CanvasElement[] = [];
  const markdownSources: Record<string, string> = {};
  let z = 0;

  for (let index = 0; index < values.strokeCount; index += 1) {
    const id = stressId("1", index);
    const row = Math.floor(index / 50);
    const column = index % 50;
    const visible = index < values.visibleStrokes;
    const length = visible ? 10 : Math.max(1, values.pointsPerStroke);
    elements.push({
      id,
      kind: "ink",
      position: visible
        ? [40 + (index % 5) * 70, 40 + Math.floor(index / 5) * 40]
        : [offset + column * 180, row * 120],
      z: z++,
      points: Array.from(
        { length },
        (_point, pointIndex) =>
          [
            pointIndex * 4,
            canonicalCoordinate(Math.sin(pointIndex / 2) * 12 + (index % 7)),
          ] as const,
      ),
      style: {
        color: index % 2 === 0 ? "#38245f" : "#176b45",
        width: 4,
        opacity: 1,
        highlighter: false,
        smoothing: 0.65,
      },
    });
  }

  for (let index = 0; index < values.markdownCount; index += 1) {
    const id = stressId("2", index);
    elements.push({
      id,
      kind: "markdown",
      position: [offset + (index % 20) * 640, Math.floor(index / 20) * 360],
      z: z++,
      width: 480,
      height: 220,
      source: `markdown/${id}.md`,
    });
    markdownSources[id] = `## Stress block ${index}\n\nThis block measures viewport culling.\n`;
  }

  for (let index = 0; index < values.shapeCount; index += 1) {
    const id = stressId("3", index);
    const x = offset + (index % 16) * 720;
    const y = Math.floor(index / 16) * 420;
    elements.push({
      id,
      kind: "shape",
      ...(values.boardCount > 0 && index % 2 === 0 ? { layerId } : {}),
      position: [x, y],
      z: z++,
      geometry:
        index % 3 === 0
          ? { kind: "ellipse", width: 180, height: 120 }
          : { kind: "rectangle", width: 180, height: 120 },
      style: {
        strokeColor: "#1d5fa7",
        strokeWidth: 3,
        fillColor: index % 4 === 0 ? "#d9e8fa" : null,
        opacity: 1,
      },
    });
  }

  let boardChild = 0;
  for (let index = 0; index < values.boardCount; index += 1) {
    const board = createBoardRecord(
      stressId("4", index),
      { x: offset + index * 800, y: 360 },
      () => stressId("5", boardChild++),
      `Stress board ${index}`,
    );
    const cardId = stressId("5", boardChild++);
    const columnId = Object.keys(board.columns)[0]!;
    const withCard = addBoardCard(board, columnId, cardId, "Fixture card with notes");
    elements.push({
      ...withCard,
      z: z++,
      layerId,
      cards: { [cardId]: { ...withCard.cards[cardId]!, notes: true } },
    });
    markdownSources[cardId] = `Notes for stress board ${index}.\n`;
  }

  for (const [index, asset] of values.imageAssets.entries()) {
    elements.push({
      id: stressId("6", index),
      kind: "image",
      position: [offset + (index % 8) * 180, 820 + Math.floor(index / 8) * 140],
      z: z++,
      width: 128,
      height: 96,
      asset,
    });
  }

  const layers =
    values.boardCount === 0
      ? undefined
      : [
          DEFAULT_LAYER,
          { id: layerId, name: "Fixture layer", visible: true, locked: false, order: 1 },
        ];
  return { elements, markdownSources, ...(layers === undefined ? {} : { layers }) };
}

function stressId(prefix: string, index: number): string {
  return `00000000-0000-4000-8000-${prefix}${index.toString(16).padStart(11, "0")}`;
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative safe integer`);
  }
}
