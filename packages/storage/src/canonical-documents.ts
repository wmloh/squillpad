import { readFile } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";

import {
  CANONICAL_SCHEMA_VERSION,
  type CanonicalDocumentKind,
  type CanonicalMigrationRegistry,
  type ValidationIssue,
  type ValidationResult,
} from "@squillpad/core-model";

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

/** Error raised when canonical project content or a requested path is unsafe. */
export class CanonicalStorageError extends Error {
  readonly filePath: string;
  readonly issues: readonly ValidationIssue[];

  constructor(message: string, filePath: string, issues: readonly ValidationIssue[] = []) {
    super(message);
    this.name = "CanonicalStorageError";
    this.filePath = filePath;
    this.issues = issues;
  }
}

/** Executes adjacent migrations without mutating the supplied document. */
export function migrateCanonicalDocument(
  documentKind: CanonicalDocumentKind,
  document: unknown,
  registry: CanonicalMigrationRegistry,
): unknown {
  let migrated = document;
  let version = readSchemaVersion(document, documentKind);
  if (version > CANONICAL_SCHEMA_VERSION) {
    throw new CanonicalStorageError(
      `Unsupported ${documentKind} schema version ${version}`,
      documentKind,
    );
  }

  while (version < CANONICAL_SCHEMA_VERSION) {
    const candidates = registry.filter(
      (step) => step.documentKind === documentKind && step.fromVersion === version,
    );
    const step = candidates[0];
    if (candidates.length !== 1 || step?.toVersion !== version + 1) {
      throw new CanonicalStorageError(
        `No unambiguous ${documentKind} migration from schema version ${version}`,
        documentKind,
      );
    }
    migrated = step.migrate(migrated);
    const nextVersion = readSchemaVersion(migrated, documentKind);
    if (nextVersion !== version + 1) {
      throw new CanonicalStorageError(
        `${documentKind} migration ${version} -> ${version + 1} produced version ${nextVersion}`,
        documentKind,
      );
    }
    version = nextVersion;
  }
  return migrated;
}

export function parseJsonLines(source: string, filePath: string): unknown[] {
  if (source === "") return [];
  const lines = source.endsWith("\n") ? source.slice(0, -1).split("\n") : source.split("\n");
  return lines.map((line, index) => {
    if (line.length === 0) {
      throw new CanonicalStorageError(`Blank JSONL record at line ${index + 1}`, filePath);
    }
    try {
      return JSON.parse(line) as unknown;
    } catch (error) {
      throw new CanonicalStorageError(
        `Malformed JSONL at line ${index + 1}: ${errorMessage(error)}`,
        filePath,
      );
    }
  });
}

export function decodeUtf8(bytes: Uint8Array): string {
  return UTF8_DECODER.decode(bytes);
}

export async function readUtf8(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  try {
    return UTF8_DECODER.decode(bytes);
  } catch (error) {
    throw new CanonicalStorageError(`File is not valid UTF-8: ${errorMessage(error)}`, filePath);
  }
}

export function validated<T>(filePath: string, result: ValidationResult<T>): T {
  if (result.success) return result.data;
  throw new CanonicalStorageError(
    `Canonical validation failed for ${filePath}`,
    filePath,
    result.issues,
  );
}

export function identityMismatch(
  filePath: string,
  requested: string,
  actual: string,
): CanonicalStorageError {
  return new CanonicalStorageError(
    `Manifest identity ${actual} does not match requested identity ${requested}`,
    filePath,
  );
}

export function isWithin(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate);
  return (
    pathFromRoot === "" ||
    (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== ".." && !isAbsolute(pathFromRoot))
  );
}

export function isMissingFileError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readSchemaVersion(document: unknown, documentKind: CanonicalDocumentKind): number {
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    throw new CanonicalStorageError(`${documentKind} document must be an object`, documentKind);
  }
  const version = (document as Record<string, unknown>).schemaVersion;
  if (!Number.isSafeInteger(version) || (version as number) < 0) {
    throw new CanonicalStorageError(
      `${documentKind} schema version must be a non-negative integer`,
      documentKind,
    );
  }
  return version as number;
}
