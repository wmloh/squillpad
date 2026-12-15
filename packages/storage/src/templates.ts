import { randomUUID } from "node:crypto";

import {
  TEMPLATE_COUNT_MAX,
  TEMPLATE_SCHEMA_VERSION,
  normalizeTemplateName,
  starterTemplate,
  STARTER_TEMPLATES,
  type CanvasLayer,
  type CanvasRecord,
  type TemplateManifest,
  type TemplateSummary,
} from "@squillpad/core-model";

import { HierarchyError } from "./hierarchy-error.js";
import type { StoredTemplate } from "./page-content.js";
import type { ProjectSession } from "./project-lifecycle.js";

/** Content and options for saving a new template or replacing an existing one. */
export interface TemplateSaveRequest {
  readonly name: string;
  readonly scope: TemplateManifest["scope"];
  readonly layers?: readonly CanvasLayer[];
  readonly canvas: readonly CanvasRecord[];
  readonly markdown: Readonly<Record<string, string>>;
  /** Page whose image assets the content references. */
  readonly source?: { readonly sectionId: string; readonly pageId: string };
  /** Existing template to overwrite, keeping its ID and creation time. */
  readonly replaceId?: string;
}

/** Shared project templates under `templates/<id>/`. */
export class ProjectTemplateService {
  readonly #session: ProjectSession;
  readonly #mutate: <T>(operation: () => Promise<T>) => Promise<T>;

  /** `mutate` serializes changes, normally with the hierarchy service's other mutations. */
  constructor(session: ProjectSession, mutate: <T>(operation: () => Promise<T>) => Promise<T>) {
    this.#session = session;
    this.#mutate = mutate;
  }

  /** Lists valid templates by name; a damaged template is left out rather than failing the list. */
  async list(): Promise<readonly TemplateManifest[]> {
    const manifests = await Promise.all(
      (await this.#session.listTemplateIds()).map((id) =>
        this.#session.loadTemplate(id).then(
          (template) => template.manifest,
          () => undefined,
        ),
      ),
    );
    return manifests
      .filter((manifest) => manifest !== undefined)
      .sort(
        (left, right) =>
          left.name.localeCompare(right.name, undefined, { sensitivity: "base" }) ||
          (left.id < right.id ? -1 : 1),
      );
  }

  /** Lists the project's templates followed by the built-in starters. */
  async catalog(): Promise<readonly TemplateSummary[]> {
    return [
      ...(await this.list()),
      ...STARTER_TEMPLATES.map(({ manifest }) => ({ ...manifest, builtIn: true as const })),
    ];
  }

  /** Loads a project template or a built-in starter. */
  async load(templateId: string): Promise<StoredTemplate> {
    const starter = starterTemplate(templateId);
    if (starter !== undefined) return starter;
    return this.#session.loadTemplate(templateId).catch((error: unknown) => {
      throw notFound(error, templateId);
    });
  }

  loadAsset(templateId: string, asset: string): Promise<Uint8Array> {
    return this.#session.loadTemplateAsset(templateId, asset);
  }

  save(request: TemplateSaveRequest): Promise<TemplateManifest> {
    return this.#mutate(async () => {
      if (request.replaceId !== undefined) assertEditable(request.replaceId);
      const name = requiredName(request.name);
      const existing = await this.list();
      const replaced =
        request.replaceId === undefined
          ? undefined
          : existing.find((manifest) => manifest.id === request.replaceId);
      if (request.replaceId !== undefined && replaced === undefined) {
        throw new HierarchyError("not-found", "The template to replace no longer exists");
      }
      assertUniqueName(existing, name, replaced?.id);
      if (replaced === undefined && existing.length >= TEMPLATE_COUNT_MAX) {
        throw new HierarchyError(
          "conflict",
          `A project keeps at most ${TEMPLATE_COUNT_MAX} templates`,
        );
      }
      const now = new Date().toISOString();
      const manifest: TemplateManifest = {
        schemaVersion: TEMPLATE_SCHEMA_VERSION,
        id: replaced?.id ?? randomUUID(),
        name,
        scope: request.scope,
        createdAt: replaced?.createdAt ?? now,
        updatedAt: now,
      };
      const assets = new Map<string, Uint8Array>();
      for (const record of request.canvas) {
        if (record.kind !== "image" || assets.has(record.asset)) continue;
        assets.set(record.asset, await this.#copyAsset(record.asset, request.source, replaced?.id));
      }
      await this.#session.saveTemplate(
        {
          manifest,
          ...(request.layers === undefined ? {} : { layers: request.layers }),
          canvas: request.canvas,
          markdown: request.markdown,
        },
        assets,
      );
      return manifest;
    });
  }

  rename(templateId: string, name: string): Promise<TemplateManifest> {
    return this.#mutate(async () => {
      assertEditable(templateId);
      const nextName = requiredName(name);
      const { manifest } = await this.load(templateId);
      assertUniqueName(await this.list(), nextName, templateId);
      const renamed = { ...manifest, name: nextName, updatedAt: new Date().toISOString() };
      await this.#session.saveTemplateManifest(renamed);
      return renamed;
    });
  }

  delete(templateId: string): Promise<void> {
    return this.#mutate(async () => {
      assertEditable(templateId);
      await this.load(templateId);
      await this.#session.removeTemplate(templateId);
    });
  }

  /** Reads an asset from the source page, falling back to the template being replaced. */
  async #copyAsset(
    asset: string,
    source: TemplateSaveRequest["source"],
    replacedId: string | undefined,
  ): Promise<Uint8Array> {
    if (source !== undefined) {
      try {
        return await this.#session.loadImageAsset(source.sectionId, source.pageId, asset);
      } catch (error) {
        if (replacedId === undefined) throw error;
      }
    }
    if (replacedId !== undefined) return this.#session.loadTemplateAsset(replacedId, asset);
    throw new HierarchyError("conflict", "Template images need the page they came from");
  }
}

function assertEditable(templateId: string): void {
  if (starterTemplate(templateId) !== undefined) {
    throw new HierarchyError("conflict", "Starter templates are read-only");
  }
}

function requiredName(value: string): string {
  const name = normalizeTemplateName(value);
  if (name === undefined) throw new HierarchyError("conflict", "A template needs a name");
  return name;
}

function assertUniqueName(
  templates: readonly TemplateManifest[],
  name: string,
  exceptId: string | undefined,
): void {
  const key = name.toLocaleLowerCase();
  if (
    templates.some(
      (manifest) => manifest.id !== exceptId && manifest.name.toLocaleLowerCase() === key,
    )
  ) {
    throw new HierarchyError("conflict", `A template named “${name}” already exists`);
  }
}

function notFound(error: unknown, templateId: string): unknown {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
    ? new HierarchyError("not-found", `Template ${templateId} was not found`)
    : error;
}
