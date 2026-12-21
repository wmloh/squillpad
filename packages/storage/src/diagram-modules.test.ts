import { randomUUID } from "node:crypto";
import {
  captureDiagramModule,
  diagramCatalogEntry,
  diagramModuleCatalogEntry,
  emptyDiagram,
  instantiateDiagramPreset,
} from "@squillpad/core-model";
import { afterEach, expect, it } from "vitest";
import { createProject, openProject, ProjectHierarchyService } from "./index.js";
import { removeTemporaryDirectories, temporaryProjectRoot } from "./test-support.js";

afterEach(removeTemporaryDirectories);

it("persists independent modules and fences concurrent replacements and deletes across sessions", async () => {
  const root = await temporaryProjectRoot("squillpad-modules-");
  const session = await createProject(root);
  const library = new ProjectHierarchyService(session).diagramModules;
  const fragment = instantiateDiagramPreset(diagramCatalogEntry("rectangle")!);
  const source = captureDiagramModule(
    { ...emptyDiagram(), items: fragment.items },
    [fragment.rootId],
    randomUUID,
  );
  const saved = await library.save("Projection", source);
  const instance = instantiateDiagramPreset(diagramModuleCatalogEntry(saved), {
    newId: () => randomUUID(),
  });
  expect(instance.items).toHaveLength(source.items.length);
  expect(
    instance.items.every((item) => !source.items.some((original) => original.id === item.id)),
  ).toBe(true);
  await expect(library.save("Invalid", emptyDiagram())).rejects.toThrow();
  const attempts = await Promise.allSettled([
    library.rename(saved.id, saved.revision, "Renamed"),
    library.delete(saved.id, saved.revision),
  ]);
  expect(attempts.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
  const renamed = await library.load(saved.id);
  expect(renamed.name).toBe("Renamed");
  expect(renamed.revision).not.toBe(saved.revision);
  await session.close();
  const reopened = await openProject(root);
  try {
    const next = new ProjectHierarchyService(reopened).diagramModules;
    expect(await next.catalog()).toEqual([
      { id: saved.id, name: "Renamed", revision: renamed.revision },
    ]);
    expect(await next.load(saved.id)).toEqual(renamed);
    await expect(next.delete(saved.id, saved.revision)).rejects.toMatchObject({ code: "conflict" });
    const replacement = await next.save("Replaced", source, {
      id: saved.id,
      revision: renamed.revision,
    });
    await next.delete(saved.id, replacement.revision);
    expect(await next.catalog()).toEqual([]);
    expect(instance.items).toHaveLength(source.items.length);
  } finally {
    await reopened.close();
  }
});
