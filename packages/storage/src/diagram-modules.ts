import { randomUUID } from "node:crypto";
import {
  assertDiagramModuleDefinition,
  DIAGRAM_MODULE_COUNT_MAX,
  type DiagramModuleDefinition,
  type DiagramModuleSummary,
} from "@squillpad/core-model";
import { HierarchyError } from "./hierarchy-error.js";
import type { ProjectSession } from "./project-lifecycle.js";

export class ProjectDiagramModuleService {
  constructor(
    private readonly session: ProjectSession,
    private readonly mutate: <T>(operation: () => Promise<T>) => Promise<T>,
  ) {}

  catalog(): Promise<readonly DiagramModuleSummary[]> {
    return this.mutate(() => this.readCatalog());
  }

  private async readCatalog(): Promise<readonly DiagramModuleSummary[]> {
    const ids = await this.session.listDiagramModuleIds();
    if (ids.length > DIAGRAM_MODULE_COUNT_MAX) throw new Error("Too many custom diagram modules");
    const summaries: DiagramModuleSummary[] = [];
    for (const id of ids) {
      const { name, revision } = await this.session.loadDiagramModule(id);
      summaries.push({ id, name, revision });
    }
    return summaries.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  load(id: string): Promise<DiagramModuleDefinition> {
    return this.mutate(() => this.readDefinition(id));
  }

  private async readDefinition(id: string): Promise<DiagramModuleDefinition> {
    if (!(await this.session.listDiagramModuleIds()).includes(id))
      throw new HierarchyError("not-found", "Module no longer exists");
    return this.session.loadDiagramModule(id);
  }

  save(
    name: unknown,
    document: unknown,
    replace?: { id: string; revision: unknown },
  ): Promise<DiagramModuleDefinition> {
    return this.mutate(async () => {
      const previous = replace ? await this.checkRevision(replace.id, replace.revision) : undefined;
      if (
        !previous &&
        (await this.session.listDiagramModuleIds()).length >= DIAGRAM_MODULE_COUNT_MAX
      )
        throw new HierarchyError(
          "conflict",
          `A project keeps at most ${DIAGRAM_MODULE_COUNT_MAX} custom modules`,
        );
      const definition: unknown = {
        version: 1,
        id: previous?.id ?? randomUUID(),
        revision: randomUUID(),
        name: typeof name === "string" ? name.trim() : name,
        document,
      };
      assertDiagramModuleDefinition(definition);
      await this.session.saveDiagramModule(definition);
      return definition;
    });
  }

  rename(id: string, revision: unknown, name: unknown): Promise<DiagramModuleDefinition> {
    return this.mutate(async () => {
      const previous = await this.checkRevision(id, revision);
      const definition: unknown = {
        ...previous,
        name: typeof name === "string" ? name.trim() : name,
        revision: randomUUID(),
      };
      assertDiagramModuleDefinition(definition);
      await this.session.saveDiagramModule(definition);
      return definition;
    });
  }

  delete(id: string, revision: unknown): Promise<void> {
    return this.mutate(async () => {
      await this.checkRevision(id, revision);
      await this.session.removeDiagramModule(id);
    });
  }

  private async checkRevision(id: string, revision: unknown) {
    const previous = await this.readDefinition(id);
    if (previous.revision !== revision)
      throw new HierarchyError(
        "conflict",
        "Module changed in another client. Refresh and try again.",
      );
    return previous;
  }
}
