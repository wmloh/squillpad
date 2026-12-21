import { readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  elementFitsLayout,
  assertDiagramModuleDefinition,
  DIAGRAM_MODULE_COUNT_MAX,
  pageCountForSlots,
  isWindowsDeviceName,
  markdownSourceIds,
  serializeCanonicalJson,
  validateCanvasLines,
  validateNotebookManifest,
  validatePageManifest,
  validateProfileSettingsRecord,
  validateSectionManifest,
  validateTemplateManifest,
  type CanvasContent,
  type NotebookHierarchy,
  type PageManifest,
  type ValidationResult,
} from "@squillpad/core-model";
import {
  serializePageContentFiles,
  validatePageContent,
  type StoredPage,
} from "@squillpad/storage";

import type { GitRepository } from "./git-repository.js";

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface RepositoryMergePageOverride {
  readonly sectionId: string;
  readonly pageId: string;
  readonly page: unknown;
}

/** Validates a whole snapshot tree as a dedicated SquillPad project and returns its hierarchy. */
export async function loadSnapshotHierarchy(
  git: GitRepository,
  commit: string,
): Promise<NotebookHierarchy> {
  const entries = await git.treeEntries(commit);
  const paths = new Set(entries.map((entry) => entry.path));
  // Different asset extensions can name the same file on a case-insensitive Windows volume.
  if (
    process.platform === "win32" &&
    new Set(entries.map((entry) => entry.path.toLowerCase())).size !== paths.size
  ) {
    throw new Error(
      "GitHub snapshot contains paths that differ only in case and cannot be applied on Windows.",
    );
  }
  for (const entry of entries) {
    if (entry.type !== "blob" || entry.mode !== "100644") {
      throw new Error(`GitHub snapshot contains an unsupported link or object: ${entry.path}`);
    }
    if (!isAllowedProjectPath(entry.path)) {
      throw new Error(
        `GitHub repository is not a dedicated SquillPad project; unexpected path: ${entry.path}`,
      );
    }
  }
  const notebook = await readValidated(
    git,
    commit,
    "notebook.json",
    "notebook",
    validateNotebookManifest,
  );
  const profilePaths = [...paths].filter(isProfileSettingsPath);
  await Promise.all(
    profilePaths.map(async (path) => {
      const record = await readValidated(
        git,
        commit,
        path,
        "profile settings",
        validateProfileSettingsRecord,
      );
      if (path !== `profiles/${record.username}.json`) {
        throw new Error(`Profile settings identity mismatch in ${path}`);
      }
    }),
  );
  const expected = new Set(["notebook.json", ...profilePaths]);
  const pageIds = new Set<string>();
  const sections = await Promise.all(
    notebook.sectionIds.map(async (sectionId) => {
      const sectionPath = `sections/${sectionId}/section.json`;
      const manifest = await readValidated(
        git,
        commit,
        sectionPath,
        "section",
        validateSectionManifest,
      );
      if (manifest.id !== sectionId) throw new Error(`Section identity mismatch in ${sectionPath}`);
      expected.add(sectionPath);
      const pages = await Promise.all(
        manifest.pageIds.map(async (pageId) => {
          if (pageIds.has(pageId)) throw new Error(`Page ${pageId} is referenced more than once`);
          pageIds.add(pageId);
          const page = await loadSnapshotPage(git, commit, sectionId, pageId);
          assertSnapshotPageBounds(page.manifest, page);
          expected.add(`sections/${sectionId}/pages/${pageId}/page.json`);
          expected.add(`sections/${sectionId}/pages/${pageId}/canvas.jsonl`);
          for (const objectId of Object.keys(page.markdown)) {
            expected.add(`sections/${sectionId}/pages/${pageId}/markdown/${objectId}.md`);
          }
          return page.manifest;
        }),
      );
      return { manifest, pages };
    }),
  );
  const unreferenced = [...paths].filter(
    (path) => path.startsWith("sections/") && !path.includes("/assets/") && !expected.has(path),
  );
  if (unreferenced.length > 0) {
    throw new Error(
      `GitHub snapshot contains unreferenced project files: ${unreferenced.join(", ")}`,
    );
  }
  await validateSnapshotTemplates(git, commit, paths);
  const modules = [...paths].filter((path) => path.startsWith("diagram-modules/"));
  if (modules.length > DIAGRAM_MODULE_COUNT_MAX)
    throw new Error("Too many diagram module definitions in snapshot");
  for (const path of modules) {
    const value: unknown = JSON.parse(await git.showText(commit, path));
    assertDiagramModuleDefinition(value);
    if (path !== `diagram-modules/${value.id}.json`)
      throw new Error(`Module identity mismatch in ${path}`);
  }
  return { notebook, sections };
}

/**
 * Requires every `templates/<id>/` directory to be a complete template: a manifest naming its
 * directory, valid canvas records and exactly their Markdown files. Assets are optional extras.
 */
async function validateSnapshotTemplates(
  git: GitRepository,
  commit: string,
  paths: ReadonlySet<string>,
): Promise<void> {
  const byTemplate = new Map<string, string[]>();
  for (const path of paths) {
    if (!path.startsWith("templates/")) continue;
    const id = path.split("/")[1] as string;
    byTemplate.set(id, [...(byTemplate.get(id) ?? []), path]);
  }
  for (const [id, files] of byTemplate) {
    const directory = `templates/${id}`;
    const manifest = await readValidated(
      git,
      commit,
      `${directory}/template.json`,
      "template",
      validateTemplateManifest,
    );
    if (manifest.id !== id) throw new Error(`Template identity mismatch in ${directory}`);
    const canvasPath = `${directory}/canvas.jsonl`;
    const content = validated(
      canvasPath,
      validateCanvasLines(parseJsonLines(await git.showText(commit, canvasPath), canvasPath)),
    );
    const expected = new Set([`${directory}/template.json`, canvasPath]);
    for (const objectId of markdownSourceIds(content.canvas)) {
      const path = `${directory}/markdown/${objectId}.md`;
      if (!paths.has(path)) throw new Error(`Template ${id} is missing ${path}`);
      expected.add(path);
    }
    const unexpected = files.filter((path) => !expected.has(path) && !path.includes("/assets/"));
    if (unexpected.length > 0) {
      throw new Error(`Snapshot contains unreferenced template files: ${unexpected.join(", ")}`);
    }
  }
}

export async function loadSnapshotPage(
  git: GitRepository,
  commit: string,
  sectionId: string,
  pageId: string,
): Promise<StoredPage> {
  const manifest = await readSnapshotPageManifest(git, commit, sectionId, pageId);
  if (manifest.id !== pageId) throw new Error(`Page identity mismatch for ${pageId}`);
  const canvasPath = `sections/${sectionId}/pages/${pageId}/canvas.jsonl`;
  const source = await git.showText(commit, canvasPath);
  const content = validated(canvasPath, validateCanvasLines(parseJsonLines(source, canvasPath)));
  const markdownEntries = await Promise.all(
    markdownSourceIds(content.canvas).map(
      async (objectId) =>
        [
          objectId,
          await git.showText(
            commit,
            `sections/${sectionId}/pages/${pageId}/markdown/${objectId}.md`,
          ),
        ] as const,
    ),
  );
  return { manifest, ...content, markdown: Object.fromEntries(markdownEntries) };
}

export function readSnapshotPageManifest(
  git: GitRepository,
  commit: string,
  sectionId: string,
  pageId: string,
): Promise<PageManifest> {
  const path = `sections/${sectionId}/pages/${pageId}/page.json`;
  return readValidated(git, commit, path, "page", validatePageManifest);
}

function assertSnapshotPageBounds(manifest: PageManifest, content: CanvasContent): void {
  const size = manifest.canvasSize;
  const layout =
    size === undefined
      ? undefined
      : {
          size,
          flow: manifest.canvasFlow,
          pageCount: pageCountForSlots(content.pageSlots),
        };
  if (
    layout !== undefined &&
    content.canvas.some((element) => !elementFitsLayout(element, layout))
  ) {
    throw new Error(`Canvas objects on page “${manifest.title}” must fit inside the page`);
  }
}

/** Reads every file of a snapshot, rejecting links and paths outside the project layout. */
export async function readSnapshotFiles(
  git: GitRepository,
  commit: string,
): Promise<ReadonlyMap<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const entry of await git.treeEntries(commit)) {
    if (entry.type !== "blob" || entry.mode !== "100644") {
      throw new Error(`Git snapshot contains an unsupported link or object: ${entry.path}`);
    }
    if (!isAllowedProjectPath(entry.path)) {
      throw new Error(`Git snapshot contains an unexpected project path: ${entry.path}`);
    }
    files.set(entry.path, await git.showBytes(commit, entry.path));
  }
  return files;
}

/** Replaces one page's canonical files with a reviewed page, using the storage page rules. */
export function applyMergePageOverride(
  files: Map<string, Buffer>,
  override: RepositoryMergePageOverride,
): void {
  assertId(override.sectionId, "section ID");
  assertId(override.pageId, "page ID");
  if (!isRecord(override.page)) throw new Error("Combined page override must be an object");
  const rawPage = override.page;
  const pagePrefix = `sections/${override.sectionId}/pages/${override.pageId}`;
  const manifest = validated(`${pagePrefix}/page.json`, validatePageManifest(rawPage.manifest));
  if (manifest.id !== override.pageId) {
    throw new Error(`Combined page override has the wrong page identity: ${override.pageId}`);
  }
  const content = validatePageContent({
    layers: rawPage.layers,
    pageSlots: rawPage.pageSlots,
    canvas: rawPage.canvas,
    markdown: rawPage.markdown,
  });
  if (!content.success) {
    if (content.field === "canvas") {
      throw new Error(
        `Invalid canonical file ${pagePrefix}/canvas.jsonl: ${describeIssues(content.issues)}`,
      );
    }
    throw new Error(`Combined page is invalid: ${content.message}`);
  }
  assertSnapshotPageBounds(manifest, content.data);

  files.set(`${pagePrefix}/page.json`, Buffer.from(serializeCanonicalJson(manifest), "utf8"));
  for (const path of files.keys()) {
    if (path.startsWith(`${pagePrefix}/markdown/`)) files.delete(path);
  }
  for (const [path, contents] of serializePageContentFiles(
    override.sectionId,
    override.pageId,
    content.data,
  )) {
    files.set(path, Buffer.from(contents, "utf8"));
  }
}

/**
 * Lists local root entries that would make the project directory unsafe to snapshot. Runtime
 * state and the recycle bin are local-only and excluded from Git.
 */
export async function unexpectedLocalPaths(projectRoot: string): Promise<readonly string[]> {
  const unexpected: string[] = [];
  const visit = async (directory: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      if (
        prefix.length === 0 &&
        (entry.name === ".git" || entry.name === ".squillpad-runtime" || entry.name === "trash")
      ) {
        continue;
      }
      if (entry.isSymbolicLink()) {
        unexpected.push(`${path} (symbolic link)`);
      } else if (entry.isDirectory()) {
        if (!isAllowedProjectDirectory(path)) unexpected.push(`${path}/`);
        else await visit(join(directory, entry.name), path);
      } else if (!entry.isFile() || !isAllowedProjectPath(path)) {
        unexpected.push(path);
      }
    }
  };
  await visit(projectRoot, "");
  return unexpected;
}

export function isAllowedProjectPath(path: string): boolean {
  if (path === ".gitignore" || path === "notebook.json") return true;
  if (isProfileSettingsPath(path)) {
    assertNativeSnapshotPath(path);
    return true;
  }
  if (path.startsWith("diagram-modules/") && path.endsWith(".json"))
    return ID_PATTERN.test(path.slice("diagram-modules/".length, -5));
  if (/^assets\/(?:[0-9a-f-]{36}|[0-9a-f]{64})\.[A-Za-z0-9]+$/.test(path)) return true;
  if (/^sections\/[0-9a-f-]{36}\/section\.json$/.test(path)) return true;
  if (
    /^templates\/[0-9a-f-]{36}\/(?:template\.json|canvas\.jsonl|markdown\/[0-9a-f-]{36}\.md|assets\/[0-9a-f]{64}\.(?:png|jpe?g|gif|webp))$/.test(
      path,
    )
  ) {
    return true;
  }
  return /^sections\/[0-9a-f-]{36}\/pages\/[0-9a-f-]{36}\/(?:page\.json|canvas\.jsonl|markdown\/[0-9a-f-]{36}\.md|assets\/(?:[0-9a-f-]{36}|[0-9a-f]{64})\.[A-Za-z0-9]+)$/.test(
    path,
  );
}

export function assertId(value: string, label: string): void {
  if (!ID_PATTERN.test(value)) throw new Error(`Invalid ${label}`);
}

function isAllowedProjectDirectory(path: string): boolean {
  return (
    path === "assets" ||
    path === "profiles" ||
    path === "sections" ||
    path === "templates" ||
    path === "diagram-modules" ||
    /^templates\/[0-9a-f-]{36}(?:\/(?:markdown|assets))?$/.test(path) ||
    /^sections\/[0-9a-f-]{36}$/.test(path) ||
    /^sections\/[0-9a-f-]{36}\/pages$/.test(path) ||
    /^sections\/[0-9a-f-]{36}\/pages\/[0-9a-f-]{36}$/.test(path) ||
    /^sections\/[0-9a-f-]{36}\/pages\/[0-9a-f-]{36}\/(?:markdown|assets)$/.test(path)
  );
}

function assertNativeSnapshotPath(path: string): void {
  if (process.platform === "win32" && isWindowsDeviceName(path.slice("profiles/".length))) {
    throw new Error(
      "Windows reserves the profile filename " + path + ". Open this snapshot on a POSIX host.",
    );
  }
}

function isProfileSettingsPath(path: string): boolean {
  return /^profiles\/[a-z0-9][a-z0-9._-]{2,31}\.json$/.test(path);
}

async function readValidated<T>(
  git: GitRepository,
  commit: string,
  path: string,
  label: string,
  validator: (value: unknown) => ValidationResult<T>,
): Promise<T> {
  const source = await git.showText(commit, path);
  let value: unknown;
  try {
    value = JSON.parse(source) as unknown;
  } catch (error) {
    throw new Error(`${label} file ${path} contains malformed JSON: ${errorMessage(error)}`);
  }
  return validated(path, validator(value));
}

function parseJsonLines(source: string, path: string): readonly unknown[] {
  if (source === "") return [];
  const lines = source.endsWith("\n") ? source.slice(0, -1).split("\n") : source.split("\n");
  return lines.map((line, index) => {
    if (line.length === 0) throw new Error(`Blank JSONL record in ${path} at line ${index + 1}`);
    try {
      return JSON.parse(line) as unknown;
    } catch (error) {
      throw new Error(`Malformed JSONL in ${path} at line ${index + 1}: ${errorMessage(error)}`);
    }
  });
}

function validated<T>(path: string, result: ValidationResult<T>): T {
  if (result.success) return result.data;
  throw new Error(`Invalid canonical file ${path}: ${describeIssues(result.issues)}`);
}

function describeIssues(issues: readonly { path: string; message: string }[]): string {
  return issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
