import {
  markdownSourceIds,
  serializeCanvasJsonLines,
  validateCanvasContent,
  type CanvasRecord,
  type CanvasLayer,
  type PageManifest,
  type TemplateManifest,
  type ValidationIssue,
} from "@squillpad/core-model";

import { canvasPath, markdownPath } from "./canonical-paths.js";
import type { CanonicalFileObservation } from "./canonical-file-observation.js";

/** Exact text, its SHA-256 digest and source IDs from the last successfully saved canvas. */
export interface SavedCanvasRevision {
  readonly contents: string;
  readonly digest: string;
  readonly sourceIds: readonly string[];
  readonly canvas: StoredPageContent["canvas"];
  readonly layers: StoredPageContent["layers"];
  readonly pageSlots?: readonly string[] | undefined;
}

/** Optional revision-scoped inputs for saves from an open live room. */
export interface CanonicalPageSaveOptions {
  readonly previousCanvas?: SavedCanvasRevision | undefined;
  readonly serializeRecord?: Parameters<typeof serializeCanvasJsonLines>[2];
  readonly observedFile: (path: string) => CanonicalFileObservation | undefined;
  readonly onPlan: (
    changes: readonly {
      readonly path: string;
      readonly after: string | undefined;
      /** SHA-256 of `after`'s UTF-8 bytes, when already computed. */
      readonly afterDigest?: string;
    }[],
  ) => void;
}

/** Fully loaded page data, with Markdown source keyed by permanent object ID. */
export interface StoredPage {
  readonly manifest: PageManifest;
  readonly layers?: readonly CanvasLayer[];
  readonly pageSlots?: readonly string[];
  readonly canvas: readonly CanvasRecord[];
  readonly markdown: Readonly<Record<string, string>>;
}

/** A shared template: its manifest and page-shaped content. Assets are stored beside it. */
export interface StoredTemplate {
  readonly manifest: TemplateManifest;
  readonly layers?: readonly CanvasLayer[];
  readonly canvas: readonly CanvasRecord[];
  readonly markdown: Readonly<Record<string, string>>;
}

/** Editable page content that can be persisted without rewriting its manifest. */
export interface StoredPageContent {
  readonly layers?: readonly CanvasLayer[];
  readonly pageSlots?: readonly string[];
  readonly canvas: readonly CanvasRecord[];
  readonly markdown: Readonly<Record<string, string>>;
}

/** Result of checking page content that is about to be written by any save path. */
export type PageContentValidation =
  | { readonly success: true; readonly data: StoredPageContent }
  | {
      readonly success: false;
      /** `canvas` for invalid records; `markdown` for sources that do not match them. */
      readonly field: "canvas" | "markdown";
      readonly message: string;
      readonly issues: readonly ValidationIssue[];
    };

/** Validates canvas records and requires exactly one Markdown source per block or card notes. */
export function validatePageContent(content: {
  readonly layers?: unknown;
  readonly pageSlots?: unknown;
  readonly canvas: unknown;
  readonly markdown: unknown;
}): PageContentValidation {
  const canvasResult = validateCanvasContent(content.canvas, content.layers, content.pageSlots);
  if (!canvasResult.success) {
    return {
      success: false,
      field: "canvas",
      message: "Canvas records are invalid",
      issues: canvasResult.issues,
    };
  }
  const { canvas } = canvasResult.data;
  const markdown = content.markdown;
  if (typeof markdown !== "object" || markdown === null || Array.isArray(markdown)) {
    return markdownFailure("Markdown sources must be an object keyed by object ID");
  }
  const sources = markdown as Readonly<Record<string, unknown>>;
  const markdownIds = markdownRecordIds(canvas);
  const suppliedIds = Object.keys(sources).sort();
  if (
    markdownIds.length !== suppliedIds.length ||
    markdownIds.some((id, index) => suppliedIds[index] !== id)
  ) {
    return markdownFailure(
      "Markdown sources must exactly match the page's Markdown blocks and card notes",
    );
  }
  for (const objectId of markdownIds) {
    if (typeof sources[objectId] !== "string") {
      return markdownFailure(`Markdown source ${objectId} must be a string`);
    }
  }
  return {
    success: true,
    data: { ...canvasResult.data, markdown: sources as Readonly<Record<string, string>> },
  };
}

/** Normalizes Markdown source to its canonical on-disk text. */
export function canonicalMarkdown(markdown: string): string {
  const withoutBom = markdown.startsWith("﻿") ? markdown.slice(1) : markdown;
  return withoutBom.replace(/\r\n?/g, "\n");
}

/**
 * Serializes validated page content to project-relative canonical files: Markdown sources in
 * object ID order, then the canvas, so a reader never sees a canvas without its sources.
 */
export function serializePageContentFiles(
  sectionId: string,
  pageId: string,
  content: StoredPageContent,
): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  for (const objectId of markdownRecordIds(content.canvas)) {
    files.set(
      markdownPath(sectionId, pageId, objectId),
      canonicalMarkdown(content.markdown[objectId] as string),
    );
  }
  files.set(
    canvasPath(sectionId, pageId),
    serializeCanvasJsonLines(content.canvas, content.layers, undefined, content.pageSlots),
  );
  return files;
}

/** Serializes validated content to paths relative to its own directory, as templates store it. */
export function serializeStoredContentFiles(
  content: StoredPageContent,
): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  for (const objectId of markdownRecordIds(content.canvas)) {
    files.set(`markdown/${objectId}.md`, canonicalMarkdown(content.markdown[objectId] as string));
  }
  files.set(
    "canvas.jsonl",
    serializeCanvasJsonLines(content.canvas, content.layers, undefined, content.pageSlots),
  );
  return files;
}

/** Returns the sorted IDs of Markdown blocks and card notes, which name the page's Markdown files. */
export function markdownRecordIds(canvas: readonly CanvasRecord[]): string[] {
  return markdownSourceIds(canvas);
}

function markdownFailure(message: string): PageContentValidation {
  return { success: false, field: "markdown", message, issues: [{ path: "markdown", message }] };
}
