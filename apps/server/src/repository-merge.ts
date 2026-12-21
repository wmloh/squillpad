import {
  serializeCanonicalJson,
  serializeCanvasJsonLines,
  validateCanvasLines,
  validateCanvasRecord,
  nativeDiagramGroups,
  DEFAULT_LAYERS,
  layerIdOf,
  type CanvasLayer,
  type CanvasRecord,
  type RepositoryMergeConflict,
} from "@squillpad/core-model";

export type { RepositoryMergeConflict, RepositoryMergeConflictKind } from "@squillpad/core-model";

export interface CanonicalMergeResult {
  readonly files: ReadonlyMap<string, Buffer>;
  readonly conflicts: readonly RepositoryMergeConflict[];
}

const MISSING = Symbol("missing canonical value");

/** Merges canonical files with a conservative three-way semantic policy. */
export function mergeCanonicalFiles(
  base: ReadonlyMap<string, Buffer>,
  local: ReadonlyMap<string, Buffer>,
  remote: ReadonlyMap<string, Buffer>,
): CanonicalMergeResult {
  const conflicts: RepositoryMergeConflict[] = [];
  const files = new Map<string, Buffer>();
  const paths = new Set([...base.keys(), ...local.keys(), ...remote.keys()]);

  for (const path of [...paths].sort()) {
    const merged = mergeFile(path, base.get(path), local.get(path), remote.get(path), conflicts);
    if (merged !== undefined) files.set(path, merged);
  }
  return { files, conflicts };
}

/**
 * Combines an unrelated local project on top of the fetched GitHub project.
 *
 * There is no common ancestor in this mode, so GitHub supplies the identity,
 * hierarchy metadata, and existing ordering. Local-only hierarchy entries are
 * appended, while same-ID canvas records and Markdown sources remain explicit
 * conflicts instead of being silently overwritten.
 */
export function mergeCanonicalFilesWithGitHubBase(
  local: ReadonlyMap<string, Buffer>,
  remote: ReadonlyMap<string, Buffer>,
): CanonicalMergeResult {
  const conflicts: RepositoryMergeConflict[] = [];
  const files = new Map<string, Buffer>();
  const paths = new Set([...local.keys(), ...remote.keys()]);

  for (const path of [...paths].sort()) {
    const merged = mergeGitHubBaseFile(path, local.get(path), remote.get(path), conflicts);
    if (merged !== undefined) files.set(path, merged);
  }
  return { files, conflicts };
}

function mergeFile(
  path: string,
  base: Buffer | undefined,
  local: Buffer | undefined,
  remote: Buffer | undefined,
  conflicts: RepositoryMergeConflict[],
): Buffer | undefined {
  if (path.endsWith("/canvas.jsonl")) {
    if (base !== undefined && local !== undefined && remote !== undefined) {
      return mergeCanvas(path, base, local, remote, conflicts);
    }
    if (sameCanvasFile(local, remote, path)) return cloneBytes(local);
    if (sameCanvasFile(local, base, path)) return cloneBytes(remote);
    if (sameCanvasFile(remote, base, path)) return cloneBytes(local);
  }
  if (path.startsWith("diagram-modules/")) return mergeBytes(path, base, local, remote, conflicts);
  if (path.endsWith(".json") && base !== undefined && local !== undefined && remote !== undefined) {
    return mergeJsonFile(path, base, local, remote, conflicts);
  }
  return mergeBytes(path, base, local, remote, conflicts);
}

function sameCanvasFile(
  left: Buffer | undefined,
  right: Buffer | undefined,
  path: string,
): boolean {
  if (sameBytes(left, right)) return true;
  if (left === undefined || right === undefined) return false;
  const canonical = (source: Buffer) => {
    const { records, layers, pageSlots } = canvasRecords(source, path);
    return serializeCanvasJsonLines([...records.values()], layers, undefined, pageSlots);
  };
  return canonical(left) === canonical(right);
}

function mergeBytes(
  path: string,
  base: Buffer | undefined,
  local: Buffer | undefined,
  remote: Buffer | undefined,
  conflicts: RepositoryMergeConflict[],
): Buffer | undefined {
  if (sameBytes(local, remote)) return cloneBytes(local);
  if (sameBytes(local, base)) return cloneBytes(remote);
  if (sameBytes(remote, base)) return cloneBytes(local);
  conflicts.push({
    kind: "canonical-file",
    path,
    message: `Both snapshots changed ${path}.`,
    editable: path.endsWith(".md") && local !== undefined && remote !== undefined,
  });
  return cloneBytes(local);
}

function mergeJsonFile(
  path: string,
  base: Buffer,
  local: Buffer,
  remote: Buffer,
  conflicts: RepositoryMergeConflict[],
): Buffer {
  const baseValue = JSON.parse(base.toString("utf8")) as unknown;
  const localValue = JSON.parse(local.toString("utf8")) as unknown;
  const remoteValue = JSON.parse(remote.toString("utf8")) as unknown;
  const merged = mergeJsonValue(baseValue, localValue, remoteValue, path, conflicts);
  return Buffer.from(serializeCanonicalJson(merged), "utf8");
}

function mergeCanvas(
  path: string,
  base: Buffer,
  local: Buffer,
  remote: Buffer,
  conflicts: RepositoryMergeConflict[],
): Buffer {
  const basePage = canvasRecords(base, path);
  if (base.equals(local) && base.equals(remote)) return Buffer.from(base);
  const baseRecords = basePage.records;
  const localPage = canvasRecords(local, path);
  const localRecords = localPage.records;
  const remotePage = canvasRecords(remote, path);
  const remoteRecords = remotePage.records;
  if (conflictingNativeDiagrams(baseRecords, localRecords, remoteRecords)) {
    conflicts.push({
      kind: "canonical-file",
      path,
      message:
        "Both snapshots changed the same attached diagram. Choose a complete canvas version.",
      editable: false,
    });
    return Buffer.from(local);
  }
  const ids = new Set([...baseRecords.keys(), ...localRecords.keys(), ...remoteRecords.keys()]);
  const records: CanvasRecord[] = [];

  for (const id of [...ids].sort()) {
    const merged = mergeCanvasRecord(
      baseRecords.get(id),
      localRecords.get(id),
      remoteRecords.get(id),
      `${path}#${id}`,
      conflicts,
    );
    if (merged !== MISSING) records.push(merged as CanvasRecord);
  }
  return mergeLayers(
    path,
    records,
    basePage.layers,
    localPage.layers,
    remotePage.layers,
    conflicts,
    mergePageSlots(path, basePage.pageSlots, localPage.pageSlots, remotePage.pageSlots, conflicts),
  );
}

/** A native diagram, including members detached on one side, is one snapshot merge unit. */
function conflictingNativeDiagrams(
  base: ReadonlyMap<string, CanvasRecord>,
  local: ReadonlyMap<string, CanvasRecord>,
  remote: ReadonlyMap<string, CanvasRecord>,
): boolean {
  const members = new Map<string, Set<string>>();
  for (const records of [base, local, remote]) {
    for (const [group, native] of nativeDiagramGroups([...records.values()])) {
      const ids = members.get(group) ?? new Set<string>();
      for (const record of native) ids.add(record.id);
      members.set(group, ids);
    }
  }
  for (const ids of members.values()) {
    const version = (records: ReadonlyMap<string, CanvasRecord>) =>
      [...ids].sort().flatMap((id) => {
        const record = records.get(id);
        return record === undefined ? [] : [record];
      });
    const a = version(base),
      b = version(local),
      c = version(remote);
    if (!sameJson(a, b) && !sameJson(a, c) && !sameJson(b, c)) return true;
  }
  return false;
}

function mergeCanvasRecord(
  base: CanvasRecord | undefined,
  local: CanvasRecord | undefined,
  remote: CanvasRecord | undefined,
  path: string,
  conflicts: RepositoryMergeConflict[],
): unknown {
  const baseValue = base === undefined ? MISSING : base;
  const localValue = local === undefined ? MISSING : local;
  const remoteValue = remote === undefined ? MISSING : remote;
  if (sameJson(localValue, remoteValue)) return cloneJson(localValue);
  if (sameJson(localValue, baseValue)) return cloneJson(remoteValue);
  if (sameJson(remoteValue, baseValue)) return cloneJson(localValue);
  if (base !== undefined && local !== undefined && remote !== undefined) {
    // Membership and locking can change independently of the object geometry or style.
    const [baseRest, localRest, remoteRest] = [base, local, remote].map((record) => {
      const { layerId: _layer, ...rest } = withoutLock(record);
      return rest;
    });
    const membership = layerIdOf(local) === layerIdOf(base) ? remote : local;
    const conflictingLayers =
      layerIdOf(local) !== layerIdOf(remote) &&
      layerIdOf(local) !== layerIdOf(base) &&
      layerIdOf(remote) !== layerIdOf(base);
    const locked = isLocked(local) === isLocked(base) ? isLocked(remote) : isLocked(local);
    let merged: CanvasRecord | undefined;
    if (sameJson(localRest, remoteRest) || sameJson(remoteRest, baseRest)) merged = localRest;
    else if (sameJson(localRest, baseRest)) merged = remoteRest;
    if (
      merged === undefined &&
      baseRest?.kind === "board" &&
      localRest?.kind === "board" &&
      remoteRest?.kind === "board"
    ) {
      // Boards merge per column and card, so independent card edits from both sides survive.
      const fieldConflicts: RepositoryMergeConflict[] = [];
      const board = mergeJsonValue(baseRest, localRest, remoteRest, path, fieldConflicts);
      if (fieldConflicts.length === 0 && validateCanvasRecord(board).success) {
        merged = board as CanvasRecord;
      }
    }
    if (merged !== undefined && !conflictingLayers)
      return cloneJson({
        ...merged,
        ...(locked ? { locked: true } : {}),
        ...(membership.layerId ? { layerId: membership.layerId } : {}),
      });
  }

  conflicts.push({
    kind: "canvas-record",
    path,
    message: `Both snapshots changed canvas element ${path}.`,
    editable: true,
  });
  return cloneJson(localValue);
}

function isLocked(record: CanvasRecord): boolean {
  return record.locked === true;
}

function withoutLock(record: CanvasRecord): CanvasRecord {
  const { locked: _locked, ...unlocked } = record;
  return unlocked;
}

function mergeGitHubBaseFile(
  path: string,
  local: Buffer | undefined,
  remote: Buffer | undefined,
  conflicts: RepositoryMergeConflict[],
): Buffer | undefined {
  if (local === undefined) return cloneBytes(remote);
  if (remote === undefined) return cloneBytes(local);
  if (sameBytes(local, remote)) return cloneBytes(remote);

  if (path.endsWith("/canvas.jsonl")) {
    return mergeGitHubBaseCanvas(path, local, remote, conflicts);
  }
  if (path === "notebook.json") {
    return mergeGitHubBaseNotebook(local, remote);
  }
  if (path.endsWith("/section.json")) {
    return mergeGitHubBaseSection(local, remote);
  }
  if (path.startsWith("diagram-modules/")) {
    conflicts.push({
      kind: "canonical-file",
      path,
      message: `Both snapshots changed ${path}.`,
      editable: false,
    });
  }
  if (path.startsWith("profiles/") && path.endsWith(".json")) {
    conflicts.push({
      kind: "canonical-file",
      path,
      message: `Both snapshots changed profile settings ${path}.`,
      editable: false,
    });
  }
  if (path.endsWith(".md")) {
    conflicts.push({
      kind: "canonical-file",
      path,
      message: `Both snapshots changed ${path}.`,
      editable: true,
    });
  }
  return cloneBytes(remote);
}

function mergeGitHubBaseCanvas(
  path: string,
  local: Buffer,
  remote: Buffer,
  conflicts: RepositoryMergeConflict[],
): Buffer {
  const localPage = canvasRecords(local, path);
  const localRecords = localPage.records;
  const remotePage = canvasRecords(remote, path);
  const remoteRecords = remotePage.records;
  if (conflictingNativeDiagrams(new Map(), localRecords, remoteRecords)) {
    conflicts.push({
      kind: "canonical-file",
      path,
      message:
        "Both snapshots contain different versions of the same attached diagram. Choose a complete canvas version.",
      editable: false,
    });
    return Buffer.from(remote);
  }
  const ids = new Set([...localRecords.keys(), ...remoteRecords.keys()]);
  const records: CanvasRecord[] = [];

  for (const id of [...ids].sort()) {
    const localRecord = localRecords.get(id);
    const remoteRecord = remoteRecords.get(id);
    if (localRecord === undefined) {
      records.push(remoteRecord!);
    } else if (remoteRecord === undefined) {
      records.push(localRecord);
    } else if (sameJson(localRecord, remoteRecord)) {
      records.push(localRecord);
    } else if (sameJson(withoutLock(localRecord), withoutLock(remoteRecord))) {
      // Without a common base, a lock on either side is kept.
      records.push({ ...remoteRecord, locked: true });
    } else {
      conflicts.push({
        kind: "canvas-record",
        path: `${path}#${id}`,
        message: `Both snapshots changed canvas element ${path}#${id}.`,
        editable: true,
      });
      records.push(remoteRecord);
    }
  }
  return mergeLayers(
    path,
    records,
    undefined,
    localPage.layers,
    remotePage.layers,
    conflicts,
    mergePageSlots(path, undefined, localPage.pageSlots, remotePage.pageSlots, conflicts),
  );
}

function mergeGitHubBaseNotebook(local: Buffer, remote: Buffer): Buffer {
  const localValue = JSON.parse(local.toString("utf8")) as Record<string, unknown>;
  const remoteValue = JSON.parse(remote.toString("utf8")) as Record<string, unknown>;
  return Buffer.from(
    serializeCanonicalJson({
      ...remoteValue,
      sectionIds: appendIds(remoteValue.sectionIds, localValue.sectionIds),
    }),
    "utf8",
  );
}

function mergeGitHubBaseSection(local: Buffer, remote: Buffer): Buffer {
  const localValue = JSON.parse(local.toString("utf8")) as Record<string, unknown>;
  const remoteValue = JSON.parse(remote.toString("utf8")) as Record<string, unknown>;
  return Buffer.from(
    serializeCanonicalJson({
      ...remoteValue,
      metadata: mergeSectionMetadata(localValue.metadata, remoteValue.metadata),
      pageIds: appendIds(remoteValue.pageIds, localValue.pageIds),
    }),
    "utf8",
  );
}

function mergeSectionMetadata(local: unknown, remote: unknown): Record<string, unknown> {
  return {
    ...(isJsonObject(local) ? local : {}),
    ...(isJsonObject(remote) ? remote : {}),
  };
}

function appendIds(remote: unknown, local: unknown): readonly unknown[] {
  const result: unknown[] = Array.isArray(remote) ? [...(remote as readonly unknown[])] : [];
  if (!Array.isArray(local)) return result;
  const seen = new Set(result);
  for (const value of local) {
    if (typeof value === "string" && !seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

function mergePageSlots(
  path: string,
  base: readonly string[] | undefined,
  local: readonly string[] | undefined,
  remote: readonly string[] | undefined,
  conflicts: RepositoryMergeConflict[],
): readonly string[] | undefined {
  const merged = mergeJsonValue(base, local, remote, path + ".pageSlots", conflicts);
  return merged === MISSING ? undefined : (merged as readonly string[]);
}

function mergeLayers(
  path: string,
  records: CanvasRecord[],
  base: readonly CanvasLayer[] | undefined,
  local: readonly CanvasLayer[] | undefined,
  remote: readonly CanvasLayer[] | undefined,
  conflicts: RepositoryMergeConflict[],
  pageSlots: readonly string[] | undefined,
) {
  if (!base && !local && !remote) {
    return Buffer.from(serializeCanvasJsonLines(records, undefined, undefined, pageSlots));
  }
  const index = (layers: readonly CanvasLayer[] = DEFAULT_LAYERS) =>
    Object.fromEntries(
      layers.map((layer) => [layer.id, { ...layer, inkReplayTakes: layer.inkReplayTakes ?? {} }]),
    );
  const left = index(local),
    right = index(remote);
  const merged = mergeJsonValue(index(base), left, right, path + ".layers", conflicts) as Record<
    string,
    CanvasLayer
  >;
  for (const record of records) {
    const id = layerIdOf(record);
    if (!merged[id]) {
      conflicts.push({
        kind: "canonical-field",
        path: path + ".layers." + id,
        message: "A deleted layer still contains objects.",
        editable: false,
      });
      merged[id] = (left[id] ?? right[id])!;
    }
  }
  const layers = Object.values(merged).map(({ inkReplayTakes, ...layer }) =>
    inkReplayTakes !== undefined && Object.keys(inkReplayTakes).length > 0
      ? { ...layer, inkReplayTakes }
      : layer,
  );
  return Buffer.from(serializeCanvasJsonLines(records, layers, undefined, pageSlots));
}
function canvasRecords(source: Buffer, path: string) {
  const text = source.toString("utf8");
  const lines =
    text === "" ? [] : text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const parsed = lines.map((line) => JSON.parse(line) as unknown);
  const result = validateCanvasLines(parsed);
  if (!result.success) throw new Error(`Cannot merge invalid canvas file ${path}`);
  return {
    layers: result.data.layers,
    pageSlots: result.data.pageSlots,
    records: new Map(result.data.canvas.map((record) => [record.id, record])),
  };
}

function mergeJsonValue(
  base: unknown,
  local: unknown,
  remote: unknown,
  path: string,
  conflicts: RepositoryMergeConflict[],
): unknown {
  const baseValue = base === undefined ? MISSING : base;
  const localValue = local === undefined ? MISSING : local;
  const remoteValue = remote === undefined ? MISSING : remote;
  if (sameJson(localValue, remoteValue)) return cloneJson(localValue);
  if (sameJson(localValue, baseValue)) return cloneJson(remoteValue);
  if (sameJson(remoteValue, baseValue)) return cloneJson(localValue);

  if (isJsonObject(baseValue) && isJsonObject(localValue) && isJsonObject(remoteValue)) {
    const keys = new Set([
      ...Object.keys(baseValue),
      ...Object.keys(localValue),
      ...Object.keys(remoteValue),
    ]);
    const merged: Record<string, unknown> = {};
    for (const key of [...keys].sort()) {
      const value = mergeJsonValue(
        baseValue[key],
        localValue[key],
        remoteValue[key],
        `${path}.${key}`,
        conflicts,
      );
      if (value !== MISSING) merged[key] = value;
    }
    return merged;
  }

  conflicts.push({
    kind: path.includes("/canvas.jsonl#") ? "canvas-record" : "canonical-field",
    path,
    message: `Both snapshots changed ${path}.`,
    editable: path.includes("/canvas.jsonl#") || path.endsWith(".md"),
  });
  return cloneJson(localValue);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameBytes(left: Buffer | undefined, right: Buffer | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left.equals(right);
}

function cloneBytes(value: Buffer | undefined): Buffer | undefined {
  return value === undefined ? undefined : Buffer.from(value);
}

function sameJson(left: unknown, right: unknown): boolean {
  if (left === MISSING || right === MISSING) return left === right;
  return serializeCanonicalJson(left) === serializeCanonicalJson(right);
}

function cloneJson(value: unknown): unknown {
  if (value === MISSING) return MISSING;
  return value === undefined ? MISSING : (JSON.parse(JSON.stringify(value)) as unknown);
}
