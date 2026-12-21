import { createHash, randomUUID } from "node:crypto";
import {
  DEFAULT_LAYERS,
  fitElementsInLayout,
  elementFitsLayout,
  isNativeDiagramMember,
  nativeDiagramGroups,
  diagramHeaderChanged,
  markdownSourceIds,
  validateCanvasContent,
  pageCountForSlots,
  reconstructNativeDiagram,
  serializeCanonicalJson,
  validateCanvasRecord,
  type CanvasRecord,
  type ShapeCanvasRecord,
} from "@squillpad/core-model";
import {
  DIAGRAM_LEASE_DURATION_MS,
  reconcilePageContentById,
  type DiagramGroupChange,
  type DiagramLease,
  type DiagramReservationRequest,
  type DiagramReservationResult,
  type SynchronizedPageContent,
} from "@squillpad/synchronization";
import { capturePageRevision, pagePersistenceSnapshot, type HostPageRoom } from "./page-room.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RETRY_RETENTION_MS = 10 * 60_000;

interface OwnedLease {
  readonly identity: string;
  readonly lease: DiagramLease;
  readonly fingerprint: string;
}

export interface DiagramMutationReceipt {
  readonly command: string;
  readonly result: DiagramReservationResult;
  readonly expiresAt: number;
}

/** Ephemeral page-scoped lease and command state. All checks and writes run synchronously. */
export class DiagramReservations {
  readonly #leases = new Map<string, OwnedLease>();
  #expiryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly changed: () => void,
    readonly receipts = new Map<string, DiagramMutationReceipt>(),
    readonly now = Date.now,
  ) {}

  handle(
    room: HostPageRoom,
    session: string,
    editor: string | null,
    value: unknown,
    writable = true,
  ): DiagramReservationResult {
    const request = parseRequest(value);
    const identity = `${session}:${request.tabId}`;
    this.#expire();
    if (request.action !== "status" && !writable)
      throw new Error("Read-only access cannot edit diagrams.");
    if (request.action === "mutate") return this.#mutate(room, identity, editor, request);
    const groupId = request.groupId;
    const active = this.#leases.get(groupId);
    if (request.action === "release") {
      if (active?.identity === identity && active.lease.token === request.token) {
        this.#leases.delete(groupId);
        this.#scheduleExpiry();
        this.changed();
      }
      return { kind: "released" };
    }
    const records = capturePageRevision(room).content.canvas.filter(
      (record) => record.groupId === groupId,
    );
    const diagram = records.some(isNativeDiagramMember)
      ? reconstructNativeDiagram(records)
      : undefined;
    const revision = diagram?.revision ?? null;
    const fingerprint = diagram === undefined ? undefined : fingerprintOf(diagram.members);
    if (active && (active.lease.revision !== revision || active.fingerprint !== fingerprint)) {
      this.#leases.delete(groupId);
      this.#scheduleExpiry();
      this.changed();
    }
    const current = this.#leases.get(groupId);
    if (request.action === "status") {
      if (!current) return { kind: "status", revision };
      const { token: _private, ...reservation } = current.lease;
      return { kind: "status", revision, reservation };
    }
    if (!diagram)
      throw new Error(
        "The diagram is no longer on this page. Keep the draft or insert it as a new diagram.",
      );
    if (diagram.locked || this.#layerLocked(room, diagram.layerId))
      throw new Error("Unlock the diagram and its layer before editing.");
    if (request.action === "renew") {
      if (current?.identity !== identity || current.lease.token !== request.token)
        throw new Error(
          "The diagram reservation has expired or been lost. Reacquire it before applying.",
        );
      const lease = { ...current.lease, expiresAt: this.now() + DIAGRAM_LEASE_DURATION_MS };
      this.#leases.set(groupId, { ...current, lease });
      this.#scheduleExpiry();
      return { kind: "lease", lease };
    }
    if (request.revision !== revision)
      throw new Error("The diagram has changed. Reload it or keep the draft for a new insertion.");
    if (current && current.identity !== identity)
      throw new Error(
        `This diagram is reserved by ${current.lease.owner}. Retry after the reservation ends.`,
      );
    const lease: DiagramLease = {
      groupId,
      revision: diagram.revision,
      owner: editor ?? "Host",
      token: current?.lease.token ?? randomUUID(),
      expiresAt: this.now() + DIAGRAM_LEASE_DURATION_MS,
    };
    this.#leases.set(groupId, { identity, lease, fingerprint: fingerprint! });
    this.#scheduleExpiry();
    this.changed();
    return { kind: "lease", lease };
  }

  #mutate(
    room: HostPageRoom,
    identity: string,
    editor: string | null,
    request: Extract<DiagramReservationRequest, { action: "mutate" }>,
  ): DiagramReservationResult {
    const key = `${room.roomId}:${identity}:${request.requestId}`;
    const command = createHash("sha256")
      .update(
        serializeCanonicalJson({
          changes: request.changes,
          ...(request.page ? { page: request.page } : {}),
        }),
      )
      .digest("hex");
    const previous = this.receipts.get(key);
    if (previous) {
      if (previous.command !== command)
        throw new Error("This diagram request ID has already been used for a different change.");
      return previous.result.kind === "mutated"
        ? { ...previous.result, snapshot: pagePersistenceSnapshot(room) }
        : previous.result;
    }
    const before = capturePageRevision(room).content;
    const patch = request.page;
    const candidate = patch ? mergeCanvasPatch(before, patch.before, patch.after) : before;
    const replacements: ShapeCanvasRecord[] = [];
    const removed = new Set<string>();
    const revisions: Record<string, string | null> = {};
    const claimedGroups = new Set<string>();
    for (const change of request.changes) {
      if (claimedGroups.has(change.groupId))
        throw new Error("Duplicate diagram group in mutation.");
      claimedGroups.add(change.groupId);
      const current = before.canvas.filter((record) => record.groupId === change.groupId);
      const old = current.some(isNativeDiagramMember)
        ? reconstructNativeDiagram(current)
        : undefined;
      if ((!old && current.length) || (old?.revision ?? null) !== change.revision)
        throw new Error(
          "The diagram changed or no longer exists. Keep your draft and reload the diagram.",
        );
      const active = this.#leases.get(change.groupId);
      if (
        active &&
        (!old ||
          active.lease.revision !== old.revision ||
          active.fingerprint !== fingerprintOf(old.members))
      )
        throw new Error("The diagram revision has changed. Reacquire the reservation.");
      if (active && (active.identity !== identity || active.lease.token !== change.token))
        throw new Error(`This diagram is reserved by ${active.lease.owner}.`);
      if (
        change.token !== undefined &&
        (!active || active.lease.token !== change.token || active.identity !== identity)
      )
        throw new Error("The diagram reservation has expired. Reacquire it before applying.");
      const records = checkedRecords(change);
      if (room.canvasSize) {
        const layout = {
          size: room.canvasSize,
          flow: room.canvasFlow,
          pageCount: pageCountForSlots(candidate.pageSlots),
        };
        if (fitElementsInLayout(records, layout) !== records)
          throw new Error("The diagram does not fit within one page. Adjust the draft and retry.");
      }
      const next = records.some(isNativeDiagramMember)
        ? reconstructNativeDiagram(records)
        : undefined;
      if (next && next.members[0]!.groupId !== change.groupId)
        throw new Error("Diagram group identity cannot change.");
      if (!old && !next) throw new Error("A new diagram requires a complete native projection.");
      const unchanged = old && next && fingerprintOf(old.members) === fingerprintOf(next.members);
      if (old && !unchanged && this.#layerLocked(room, old.layerId))
        throw new Error("The diagram layer is locked.");
      if (
        next &&
        !unchanged &&
        !(candidate.layers ?? DEFAULT_LAYERS).some(
          (layer) => layer.id === next.layerId && !layer.locked,
        )
      )
        throw new Error("The destination diagram layer is locked or missing.");
      if (
        old &&
        next &&
        !active &&
        serializeCanonicalJson(old.document) !== serializeCanonicalJson(next.document)
      )
        throw new Error("Acquire an editing reservation before changing the diagram graph.");
      if (old && next) {
        const priorIds = new Map(old.members.map((member) => [member.diagram.partKey, member.id]));
        if (
          next.members.some(
            (member) =>
              priorIds.has(member.diagram.partKey) &&
              priorIds.get(member.diagram.partKey) !== member.id,
          )
        )
          throw new Error("Existing diagram parts must retain their native identities.");
      }
      if (
        old?.locked &&
        !unchanged &&
        (!next || next.locked || !sameExceptUnlock(old.members, next.members))
      )
        throw new Error("Unlock the diagram before making changes.");
      if (old && !next && records.length && !isDetachment(old.members, records))
        throw new Error("Detachment must preserve every diagram shape.");
      for (const record of current) removed.add(record.id);
      const revision = next ? randomUUID() : null;
      revisions[change.groupId] = revision;
      for (const record of records) {
        replacements.push(
          record.diagram?.source
            ? { ...record, diagram: { ...record.diagram, revision: revision! } }
            : record,
        );
      }
    }
    // Every affected group must have passed reservation and revision checks, including header-only edits.
    if (patch) {
      const oldGroups = nativeDiagramGroups(before.canvas);
      const nextGroups = nativeDiagramGroups(candidate.canvas);
      for (const group of new Set([...oldGroups.keys(), ...nextGroups.keys()])) {
        const a = oldGroups.get(group) ?? [];
        const b = nextGroups.get(group) ?? [];
        if (
          (diagramHeaderChanged((a[0] ?? b[0])!, before, candidate) ||
            fingerprintOf(a) !== fingerprintOf(b)) &&
          !claimedGroups.has(group)
        )
          throw new Error("A diagram affected by the canvas operation was omitted.");
      }
      for (const change of request.changes) {
        const expected =
          nextGroups.get(change.groupId) ??
          candidate.canvas.filter((record) =>
            oldGroups.get(change.groupId)?.some((member) => member.id === record.id),
          );
        if (fingerprintOf(expected) !== fingerprintOf(change.records))
          throw new Error("The diagram replacement does not match the canvas operation.");
      }
    }
    const replacementIds = new Set(replacements.map((record) => record.id));
    const canvas = [
      ...candidate.canvas.filter(
        (record) => !removed.has(record.id) && (!patch || !replacementIds.has(record.id)),
      ),
      ...replacements,
    ];
    const ids = new Set<string>();
    for (const record of canvas) {
      if (ids.has(record.id)) throw new Error("A diagram record ID is already in use.");
      ids.add(record.id);
    }
    if (patch && room.canvasSize) {
      const layout = {
        size: room.canvasSize,
        flow: room.canvasFlow,
        pageCount: pageCountForSlots(candidate.pageSlots),
      };
      const priorRecords = new Map(before.canvas.map((record) => [record.id, record]));
      const slotsChanged = !same(before.pageSlots ?? [], candidate.pageSlots ?? []);
      if (
        canvas.some(
          (record) =>
            (slotsChanged || !same(priorRecords.get(record.id), record)) &&
            !elementFitsLayout(record, layout),
        )
      )
        throw new Error("The canvas operation would extend beyond the page edge.");
    }
    // The authoritative page remains unchanged if validation fails. Unrelated records and
    // Markdown sources retain their existing CRDT identities through this reconciliation.
    const priorEditor = room.lastEditor;
    room.lastEditor = editor;
    try {
      reconcilePageContentById(
        room.document,
        before,
        {
          ...candidate,
          canvas,
          markdown: Object.fromEntries(
            markdownSourceIds(canvas).map((id) => [id, candidate.markdown[id] ?? ""]),
          ),
        },
        "guarded-diagram-mutation",
      );
    } catch (error) {
      if (priorEditor === undefined) delete room.lastEditor;
      else room.lastEditor = priorEditor;
      throw error;
    }
    for (const groupId of claimedGroups) this.#leases.delete(groupId);
    const result: DiagramReservationResult = {
      kind: "mutated",
      revisions,
      snapshot: pagePersistenceSnapshot(room),
    };
    this.receipts.set(key, { command, result, expiresAt: this.now() + RETRY_RETENTION_MS });
    if (this.receipts.size > 4096) this.receipts.delete(this.receipts.keys().next().value!);
    this.#scheduleExpiry();
    this.changed();
    return result;
  }

  #layerLocked(room: HostPageRoom, id: string): boolean {
    const layer = (capturePageRevision(room).content.layers ?? DEFAULT_LAYERS).find(
      (layer) => layer.id === id,
    );
    return layer === undefined || layer.locked;
  }

  #expire(): void {
    const now = this.now();
    let changed = false;
    for (const [id, value] of this.#leases) {
      if (value.lease.expiresAt <= now) {
        this.#leases.delete(id);
        changed = true;
      }
    }
    for (const [id, receipt] of this.receipts)
      if (receipt.expiresAt <= now) this.receipts.delete(id);
    if (changed) this.changed();
  }

  #scheduleExpiry(): void {
    clearTimeout(this.#expiryTimer);
    const next = Math.min(...[...this.#leases.values()].map(({ lease }) => lease.expiresAt));
    if (!Number.isFinite(next)) return;
    this.#expiryTimer = setTimeout(
      () => {
        this.#expire();
        this.#scheduleExpiry();
      },
      Math.max(0, next - this.now()),
    );
    this.#expiryTimer.unref();
  }

  dispose(): void {
    clearTimeout(this.#expiryTimer);
    this.#leases.clear();
  }

  hasActiveLease(): boolean {
    this.#expire();
    return this.#leases.size > 0;
  }

  invalidateGroups(groupIds: ReadonlySet<string>): void {
    let changed = false;
    for (const id of groupIds) if (this.#leases.delete(id)) changed = true;
    if (changed) {
      this.#scheduleExpiry();
      this.changed();
    }
  }
}

function fingerprintOf(records: readonly CanvasRecord[]): string {
  return createHash("sha256")
    .update(serializeCanonicalJson([...records].sort((a, b) => a.id.localeCompare(b.id))))
    .digest("hex");
}

/** Canonical file edits are trusted host changes, but must still fence prior edit drafts. */
export function fenceExternalDiagramChanges(
  previous: SynchronizedPageContent,
  next: SynchronizedPageContent,
) {
  const groups = new Set(
    [...previous.canvas, ...next.canvas]
      .filter(isNativeDiagramMember)
      .map((record) => record.groupId),
  );
  const changedGroups = new Set<string>();
  const revisions = new Map<string, string>();
  for (const group of groups) {
    const before = previous.canvas.filter((record) => record.groupId === group);
    const after = next.canvas.filter((record) => record.groupId === group);
    if (fingerprintOf(before) === fingerprintOf(after)) continue;
    changedGroups.add(group);
    const oldSource = before.find(
      (record) => isNativeDiagramMember(record) && record.diagram.source !== undefined,
    );
    const newSource = after.find(
      (record) => isNativeDiagramMember(record) && record.diagram.source !== undefined,
    );
    if (
      oldSource &&
      isNativeDiagramMember(oldSource) &&
      newSource &&
      isNativeDiagramMember(newSource) &&
      oldSource.diagram.revision === newSource.diagram.revision
    )
      revisions.set(newSource.id, randomUUID());
  }
  const content: SynchronizedPageContent =
    revisions.size === 0
      ? next
      : {
          ...next,
          canvas: next.canvas.map((record) => {
            const revision = revisions.get(record.id);
            return revision && isNativeDiagramMember(record)
              ? { ...record, diagram: { ...record.diagram, revision } }
              : record;
          }),
        };
  return { content, changedGroups };
}

function parseRequest(value: unknown): DiagramReservationRequest {
  if (!value || typeof value !== "object") throw new Error("Invalid diagram request.");
  const request = value as DiagramReservationRequest;
  if (
    typeof request.tabId !== "string" ||
    !UUID.test(request.tabId) ||
    typeof request.requestId !== "string" ||
    !UUID.test(request.requestId)
  )
    throw new Error("Invalid diagram request identity.");
  if (request.action === "mutate") {
    if (!Array.isArray(request.changes) || !request.changes.length || request.changes.length > 128)
      throw new Error("Invalid diagram mutation.");
    const changes: readonly unknown[] = request.changes;
    for (const candidate of changes) {
      if (!candidate || typeof candidate !== "object")
        throw new Error("Invalid diagram group change.");
      const change = candidate as Partial<DiagramGroupChange>;
      if (
        !change ||
        typeof change.groupId !== "string" ||
        !UUID.test(change.groupId) ||
        (change.revision !== null &&
          (typeof change.revision !== "string" || !UUID.test(change.revision))) ||
        (change.token !== undefined &&
          (typeof change.token !== "string" || !UUID.test(change.token))) ||
        !Array.isArray(change.records)
      )
        throw new Error("Invalid diagram group change.");
    }
  } else {
    if (typeof request.groupId !== "string" || !UUID.test(request.groupId))
      throw new Error("Invalid diagram group identity.");
    switch (request.action) {
      case "status":
        break;
      case "acquire":
        if (typeof request.revision !== "string" || !UUID.test(request.revision))
          throw new Error("Invalid diagram revision.");
        break;
      case "renew":
      case "release":
        if (typeof request.token !== "string" || !UUID.test(request.token))
          throw new Error("Invalid diagram reservation token.");
        break;
      default:
        throw new Error("Unknown diagram request.");
    }
  }
  return request;
}

function checkedRecords(change: DiagramGroupChange): ShapeCanvasRecord[] {
  return change.records.map((record) => {
    const checked = validateCanvasRecord(record);
    if (!checked.success || checked.data.kind !== "shape")
      throw new Error("Invalid diagram native record.");
    return checked.data;
  });
}

function withoutRevision(record: ShapeCanvasRecord) {
  const { revision: _revision, ...diagram } = record.diagram ?? {};
  return { ...record, diagram };
}

function sameExceptUnlock(
  before: readonly ShapeCanvasRecord[],
  after: readonly ShapeCanvasRecord[],
): boolean {
  return (
    serializeCanonicalJson(
      before.map((record) => ({ ...withoutRevision(record), locked: false })),
    ) ===
    serializeCanonicalJson(after.map((record) => ({ ...withoutRevision(record), locked: false })))
  );
}

function isDetachment(
  before: readonly ShapeCanvasRecord[],
  after: readonly ShapeCanvasRecord[],
): boolean {
  const native = (record: ShapeCanvasRecord) => {
    const { diagram: _diagram, groupId: _group, ...shape } = record;
    return shape;
  };
  return (
    after.every((record) => record.groupId === undefined && record.diagram === undefined) &&
    serializeCanonicalJson(before.map(native)) ===
      serializeCanonicalJson([...after].sort((a, b) => a.z - b.z).map(native))
  );
}

function same(a: unknown, b: unknown): boolean {
  return (
    a === b ||
    (a !== undefined && b !== undefined && serializeCanonicalJson(a) === serializeCanonicalJson(b))
  );
}

function mergeCanvasPatch(
  current: SynchronizedPageContent,
  before: SynchronizedPageContent,
  after: SynchronizedPageContent,
): SynchronizedPageContent {
  for (const page of [before, after]) {
    if (
      !page ||
      !validateCanvasContent(page.canvas, page.layers, page.pageSlots).success ||
      !page.markdown ||
      typeof page.markdown !== "object" ||
      Object.values(page.markdown).some((source) => typeof source !== "string")
    )
      throw new Error("Invalid canvas operation.");
  }
  const records = new Map(current.canvas.map((record) => [record.id, record]));
  const prior = new Map(before.canvas.map((record) => [record.id, record]));
  const next = new Map(after.canvas.map((record) => [record.id, record]));
  for (const id of new Set([...prior.keys(), ...next.keys()])) {
    const a = prior.get(id);
    const b = next.get(id);
    if (same(a, b)) continue;
    if (!same(records.get(id), a)) throw new Error("The canvas changed. Retry the operation.");
    if (b) records.set(id, b);
    else records.delete(id);
  }
  const headers = { layers: current.layers ?? DEFAULT_LAYERS, pageSlots: current.pageSlots ?? [] };
  for (const key of ["layers", "pageSlots"] as const) {
    const a = before[key] ?? (key === "layers" ? DEFAULT_LAYERS : []);
    const b = after[key] ?? (key === "layers" ? DEFAULT_LAYERS : []);
    if (same(a, b)) continue;
    if (!same(headers[key], a)) throw new Error("The canvas layout changed. Retry the operation.");
  }
  const markdown = { ...current.markdown };
  for (const id of new Set([...Object.keys(before.markdown), ...Object.keys(after.markdown)])) {
    if (before.markdown[id] === after.markdown[id]) continue;
    if (markdown[id] !== before.markdown[id])
      throw new Error("Markdown changed. Retry the operation.");
    const source = after.markdown[id];
    if (source === undefined) delete markdown[id];
    else markdown[id] = source;
  }
  return {
    canvas: [...records.values()],
    markdown,
    layers: same(before.layers ?? DEFAULT_LAYERS, after.layers ?? DEFAULT_LAYERS)
      ? headers.layers
      : (after.layers ?? DEFAULT_LAYERS),
    pageSlots: same(before.pageSlots ?? [], after.pageSlots ?? [])
      ? headers.pageSlots
      : (after.pageSlots ?? []),
  };
}
