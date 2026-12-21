import { createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { emptyDiagram, diagramCatalogEntry, instantiateDiagramPreset } from "@squillpad/core-model";
import { SpatialCanvas, type DiagramDraft, type DiagramEditorServices } from "@squillpad/ui";

/** Supplies the later guarded commit boundary without touching a notebook. */
export function mountDiagramEditorFixture(): void {
  const root = document.createElement("div");
  root.id = "diagram-editor-fixture";
  root.style.cssText = "position:fixed;inset:0;z-index:500;background:var(--app-surface)";
  document.body.append(root);
  const reactRoot = createRoot(root);
  const drafts = new Map<string | null, DiagramDraft>();
  const rectangle = instantiateDiagramPreset(diagramCatalogEntry("rectangle")!);
  const attempts = new Map<string | null, number>();
  const services: DiagramEditorServices = {
    scope: "fixture",
    selectedDiagram: {
      id: "example",
      revision: "revision-1",
      document: { ...emptyDiagram(), items: rectangle.items },
    },
    drafts: {
      async load(id) {
        return drafts.get(id);
      },
      async save(id, draft) {
        drafts.set(id, draft);
        root.dataset.draft = "saved";
      },
      async discard(id) {
        drafts.delete(id);
        root.dataset.draft = "cleared";
      },
    },
    async commit(draft, id) {
      if (!drafts.has(id)) throw new Error("Draft must be recoverable before commit.");
      if (id === "example" && draft.baseRevision !== "revision-1")
        throw new Error("Missing base revision.");
      const count = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, count);
      if (count === 1) throw new Error("Simulated host rejection");
      root.dataset.accepted = id ?? "new";
    },
  };
  function render(readOnly: boolean) {
    reactRoot.render(
      createElement(
        Fragment,
        null,
        createElement("button", { type: "button", onClick: () => render(true) }, "Set read-only"),
        createElement(SpatialCanvas, {
          pageId: "fixture",
          diagrams: services,
          readOnly,
          allowLaserPointer: true,
        }),
      ),
    );
  }
  render(false);
}
