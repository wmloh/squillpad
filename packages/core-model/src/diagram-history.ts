import { applyDiagramCommand, type DiagramCommand } from "./diagram-commands.js";
import type { DiagramDocument } from "./diagram-model.js";
import { assertDiagramDocument } from "./diagram-validation.js";

/** Immutable document snapshots, one entry per committed semantic edit. */
export interface DiagramHistory {
  readonly document: DiagramDocument;
  readonly past: readonly DiagramDocument[];
  readonly future: readonly DiagramDocument[];
  readonly limit: number;
}

export function createDiagramHistory(document: DiagramDocument, limit = 100): DiagramHistory {
  assertDiagramDocument(document);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new Error("Invalid diagram history limit");
  return { document, past: [], future: [], limit };
}

/** Allows a multi-command gesture to commit as one undo step, or fail atomically. */
export function commitDiagramCommands(
  history: DiagramHistory,
  commands: readonly DiagramCommand[],
): DiagramHistory {
  const document = commands.reduce(applyDiagramCommand, history.document);
  if (
    document === history.document ||
    JSON.stringify(document) === JSON.stringify(history.document)
  )
    return history;
  return {
    ...history,
    document,
    past: [...history.past, history.document].slice(-history.limit),
    future: [],
  };
}

export function undoDiagram(history: DiagramHistory): DiagramHistory {
  const document = history.past.at(-1);
  if (!document) return history;
  return {
    ...history,
    document,
    past: history.past.slice(0, -1),
    future: [history.document, ...history.future],
  };
}

export function redoDiagram(history: DiagramHistory): DiagramHistory {
  const document = history.future[0];
  if (!document) return history;
  return {
    ...history,
    document,
    past: [...history.past, history.document],
    future: history.future.slice(1),
  };
}
