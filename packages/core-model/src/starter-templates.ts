import type {
  BoardCanvasRecord,
  CanvasLayer,
  CanvasRecord,
  MarkdownCanvasRecord,
  ShapeCanvasRecord,
} from "./canonical-format.js";
import { spreadOrderKeys } from "./kanban-board.js";
import { TEMPLATE_SCHEMA_VERSION, type TemplateManifest } from "./templates.js";

/** A template as the library lists it; built-in starters ship with SquillPad and are read-only. */
export interface TemplateSummary extends TemplateManifest {
  readonly builtIn?: true;
}

/** A built-in starter template's page-shaped content. Starters use no images. */
export interface StarterTemplate {
  readonly manifest: TemplateManifest;
  readonly layers?: readonly CanvasLayer[];
  readonly canvas: readonly CanvasRecord[];
  readonly markdown: Readonly<Record<string, string>>;
}

const STARTER_TIME = "2026-12-14T00:00:00.000Z";
const LINE_STYLE = { strokeColor: "#8a8f98", strokeWidth: 2, fillColor: null, opacity: 1 };

/** Fixed IDs keep starters stable across hosts; the first group marks the starter namespace. */
function starterId(template: number, object: number): string {
  const hex = (value: number, width: number) => value.toString(16).padStart(width, "0");
  return `5a7e0000-${hex(template, 4)}-4000-8000-${hex(object, 12)}`;
}

function manifest(template: number, name: string): TemplateManifest {
  return {
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
    id: starterId(template, 0),
    name,
    scope: "page",
    createdAt: STARTER_TIME,
    updatedAt: STARTER_TIME,
  };
}

function markdownBlock(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  z: number,
): MarkdownCanvasRecord {
  return { id, kind: "markdown", position: [x, y], z, width, height, source: `markdown/${id}.md` };
}

function line(id: string, x: number, y: number, dx: number, dy: number, z: number) {
  return {
    id,
    kind: "shape",
    position: [x, y],
    z,
    geometry: { kind: "line", start: [0, 0], end: [dx, dy] },
    style: LINE_STYLE,
  } satisfies ShapeCanvasRecord;
}

function kanbanStarter(): StarterTemplate {
  const id = (object: number) => starterId(1, object);
  const [todo, doing, done] = [id(3), id(4), id(5)];
  const columnKeys = spreadOrderKeys(3);
  const cardKeys = spreadOrderKeys(2);
  const board: BoardCanvasRecord = {
    id: id(2),
    kind: "board",
    position: [0, 120],
    z: 1,
    title: "Board",
    columns: {
      [todo]: { name: "To do", order: columnKeys[0]! },
      [doing]: { name: "Doing", order: columnKeys[1]!, wipLimit: 3 },
      [done]: { name: "Done", order: columnKeys[2]!, done: true },
    },
    cards: {
      [id(6)]: { columnId: todo, order: cardKeys[0]!, title: "Drag cards between columns" },
      [id(7)]: { columnId: todo, order: cardKeys[1]!, title: "Open a card to add details" },
    },
  };
  return {
    manifest: manifest(1, "Kanban board"),
    canvas: [markdownBlock(id(1), 0, 0, 520, 96, 0), board],
    markdown: { [id(1)]: "# {{title}}\n\nStarted {{date}}\n" },
  };
}

function meetingNotesStarter(): StarterTemplate {
  const id = starterId(2, 1);
  return {
    manifest: manifest(2, "Meeting notes"),
    canvas: [markdownBlock(id, 0, 0, 640, 560, 0)],
    markdown: {
      [id]: [
        "# {{title}}",
        "",
        "**Date:** {{date}}  ",
        "**Attendees:** ",
        "",
        "## Agenda",
        "",
        "1. Topic",
        "",
        "## Notes",
        "",
        "- ",
        "",
        "## Decisions",
        "",
        "- ",
        "",
        "## Action items",
        "",
        "- [ ] Owner: task",
        "",
      ].join("\n"),
    },
  };
}

function cornellNotesStarter(): StarterTemplate {
  const id = (object: number) => starterId(3, object);
  return {
    manifest: manifest(3, "Cornell notes"),
    canvas: [
      markdownBlock(id(1), 0, 0, 900, 110, 0),
      line(id(2), 0, 130, 900, 0, 1),
      markdownBlock(id(3), 0, 150, 250, 220, 2),
      line(id(4), 270, 140, 0, 620, 3),
      markdownBlock(id(5), 290, 150, 610, 220, 4),
      line(id(6), 0, 780, 900, 0, 5),
      markdownBlock(id(7), 0, 800, 900, 140, 6),
    ],
    markdown: {
      [id(1)]: "# {{title}}\n\n{{date}}\n",
      [id(3)]: "## Cues\n\n- Key questions\n- Terms to recall\n",
      [id(5)]: "## Notes\n\nRecord ideas, facts and diagrams during the lecture or reading.\n",
      [id(7)]: "## Summary\n\nSum up the main ideas in a few sentences.\n",
    },
  };
}

/** Built-in read-only starters, offered beside the project's own templates. */
export const STARTER_TEMPLATES: readonly StarterTemplate[] = [
  kanbanStarter(),
  meetingNotesStarter(),
  cornellNotesStarter(),
];

/** Returns the built-in starter with this ID, if any. */
export function starterTemplate(templateId: string): StarterTemplate | undefined {
  return STARTER_TEMPLATES.find((template) => template.manifest.id === templateId);
}
