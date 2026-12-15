import type {
  CanvasLayer,
  CanvasRecord,
  TemplateManifest,
  TemplateSummary,
} from "@squillpad/core-model";

import { accessHeaders } from "./host-access";
import { requestJson } from "./host-api";

/** A template's page-shaped content as the host stores it. */
export interface TemplateContent {
  readonly manifest: TemplateManifest;
  readonly layers?: readonly CanvasLayer[];
  readonly canvas: readonly CanvasRecord[];
  readonly markdown: Readonly<Record<string, string>>;
}

export interface TemplateSaveBody {
  readonly name: string;
  readonly scope: TemplateManifest["scope"];
  readonly layers?: readonly CanvasLayer[];
  readonly canvas: readonly CanvasRecord[];
  readonly markdown: Readonly<Record<string, string>>;
  readonly source?: { readonly sectionId: string; readonly pageId: string };
  readonly replaceId?: string;
}

const JSON_HEADERS = { "content-type": "application/json" };

/** Lists the project's templates followed by the built-in read-only starters. */
export async function listTemplates(): Promise<readonly TemplateSummary[]> {
  return (await requestJson<{ templates: TemplateSummary[] }>("/api/templates", {})).templates;
}

export function loadTemplate(templateId: string): Promise<TemplateContent> {
  return requestJson<TemplateContent>(`/api/templates/${templateId}`, {});
}

export function saveTemplate(body: TemplateSaveBody): Promise<TemplateManifest> {
  return requestJson<TemplateManifest>("/api/templates", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}

export function renameTemplate(templateId: string, name: string): Promise<TemplateManifest> {
  return requestJson<TemplateManifest>(`/api/templates/${templateId}`, {
    method: "PATCH",
    headers: JSON_HEADERS,
    body: JSON.stringify({ name }),
  });
}

export async function deleteTemplate(templateId: string): Promise<void> {
  await requestJson(`/api/templates/${templateId}`, { method: "DELETE" });
}

/** Reads a template image asset, such as `assets/<hash>.png`. */
export async function loadTemplateAsset(templateId: string, asset: string): Promise<Blob> {
  const response = await fetch(`/api/templates/${templateId}/${asset}`, {
    headers: accessHeaders(),
  });
  if (!response.ok) throw new Error(`Template image could not be loaded (${response.status})`);
  return response.blob();
}
