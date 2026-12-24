import {
  materializeNativeDiagram,
  nativeDiagramGroups,
  isNativeDiagramMember,
  diagramHeaderChanged,
  DEFAULT_LAYERS,
  reconstructNativeDiagram,
  serializeCanonicalJson,
  type CanvasRecord,
} from "@squillpad/core-model";
import {
  DIAGRAM_LEASE_RENEW_MS,
  DiagramReservationRejectedError,
  diagramRequestId,
  type DiagramLease,
  type DiagramGroupChange,
  type DiagramReservationCommand,
  type PageSyncClient,
} from "@squillpad/synchronization";
import type {
  DiagramCanvasState,
  DiagramDraft,
  DiagramEditingReservation,
  DiagramEditTarget,
} from "@squillpad/ui";

/** Keep the lease as transient browser state. The editor's existing draft store owns the graph. */
export function openDiagramEditingReservation(
  target: DiagramEditTarget,
  client: () => PageSyncClient | undefined,
  canvas: () => readonly CanvasRecord[],
  onStatus: (status: string) => void,
): DiagramEditingReservation {
  let lease: DiagramLease | undefined;
  let closed = false;
  let suspended = false;
  let refreshing: Promise<DiagramLease> | undefined;
  let pending:
    | {
        readonly graph: string;
        readonly requestId: string;
        readonly command: DiagramReservationCommand;
      }
    | undefined;
  let applying = false;

  const request = (command: DiagramReservationCommand, requestId?: string) => {
    const connection = client();
    if (!connection)
      return Promise.reject(new Error("The page is offline. Your draft remains local."));
    return connection.requestDiagram(command, requestId);
  };
  const release = (current: DiagramLease) =>
    request({ action: "release", groupId: target.id, token: current.token }).catch(() => undefined);
  function ensure(): Promise<DiagramLease> {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      if (closed) throw new Error("The diagram editor is closed.");
      const command: DiagramReservationCommand =
        lease && lease.expiresAt > Date.now()
          ? { action: "renew", groupId: target.id, token: lease.token }
          : { action: "acquire", groupId: target.id, revision: target.revision };
      try {
        const result = await request(command);
        if (result.kind !== "lease")
          throw new Error("The host did not return a diagram reservation.");
        if (closed) {
          void release(result.lease);
          throw new Error("The diagram editor is closed.");
        }
        lease = result.lease;
        onStatus("Diagram reserved for editing");
        return lease;
      } catch (error) {
        lease = undefined;
        if (!closed) onStatus(error instanceof Error ? error.message : "Reservation unavailable.");
        throw error;
      }
    })().finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  }

  const refresh = () => {
    if (!closed && !suspended && !applying && !pending) void ensure().catch(() => undefined);
  };
  // Release before a reload or navigation so the next tab need not wait for expiry. The host
  // answers with a change notice, which must not reacquire the lease for the departing page.
  const suspend = () => {
    suspended = true;
    if (lease) void release(lease);
    lease = undefined;
  };
  // A page restored from the back/forward cache is still editing.
  const resume = () => {
    if (!suspended) return;
    suspended = false;
    refresh();
  };
  window.addEventListener("pagehide", suspend);
  window.addEventListener("pageshow", resume);
  const timer = setInterval(refresh, DIAGRAM_LEASE_RENEW_MS);
  const unsubscribe = client()?.subscribe((status) => {
    if (status === "synchronized") refresh();
    else if (!closed)
      onStatus("Page offline. Continue editing your local draft and reconnect to apply.");
  });
  const unsubscribeReservations = client()?.subscribeDiagramReservations((notice) => {
    if (notice === undefined && !lease) refresh();
  });
  refresh();
  return {
    async apply(draft: DiagramDraft) {
      if (closed) throw new Error("The diagram editor is closed.");
      if (draft.baseRevision !== target.revision)
        throw new Error(
          "This draft is based on an earlier revision. Keep it locally and reopen the current diagram.",
        );
      const graph = serializeCanonicalJson(draft.document);
      // A timed-out response may already have committed. Repeat its exact request before trying
      // to acquire another lease. A different graph must wait for that outcome to be resolved.
      if (pending && pending.graph !== graph)
        throw new Error(
          "A previous Apply has an unknown result. Undo the newer draft changes or reopen the committed diagram before applying again.",
        );
      applying = true;
      try {
        if (!pending) {
          const current = await ensure();
          const original = reconstructNativeDiagram(
            canvas().filter((record) => record.groupId === target.id),
          );
          if (original.revision !== target.revision)
            throw new Error("The diagram changed. Keep the draft and reopen the current diagram.");
          const records = materializeNativeDiagram(draft.document, original.origin, {
            groupId: target.id,
            revision: target.revision,
            layerId: original.layerId,
            z: original.members[0]!.z,
            createId: diagramRequestId,
            previous: original.members,
          });
          pending = {
            graph,
            requestId: diagramRequestId(),
            command: {
              action: "mutate",
              changes: [
                { groupId: target.id, revision: target.revision, token: current.token, records },
              ],
            },
          };
        }
        const result = await request(pending.command, pending.requestId);
        if (result.kind !== "mutated")
          throw new Error("The host did not confirm the diagram change.");
        const accepted =
          pending.command.action === "mutate"
            ? pending.command.changes[0]!.records.map((record) =>
                record.diagram?.source
                  ? {
                      ...record,
                      diagram: { ...record.diagram, revision: result.revisions[target.id]! },
                    }
                  : record,
              )
            : [];
        pending = undefined;
        lease = undefined;
        return accepted;
      } catch (error) {
        if (error instanceof DiagramReservationRejectedError) {
          pending = undefined;
          lease = undefined;
        }
        throw error;
      } finally {
        applying = false;
      }
    },
    close() {
      closed = true;
      clearInterval(timer);
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", resume);
      unsubscribe?.();
      unsubscribeReservations?.();
      if (lease) void release(lease);
      lease = undefined;
    },
  };
}

/** Canvas operations share the same atomic reservation gate as editor Apply. */
export async function mutateDiagramCanvas(
  client: PageSyncClient | undefined,
  before: DiagramCanvasState,
  after: DiagramCanvasState,
): Promise<readonly CanvasRecord[]> {
  if (!client) throw new Error("The page is offline. Reconnect to change the diagram.");
  const oldGroups = nativeDiagramGroups(before.canvas);
  const newGroups = nativeDiagramGroups(after.canvas);
  const changes: DiagramGroupChange[] = [];
  const leases: DiagramLease[] = [];
  try {
    for (const id of new Set([...oldGroups.keys(), ...newGroups.keys()])) {
      const old = oldGroups.get(id);
      const next = newGroups.get(id);
      const headerChanged = diagramHeaderChanged((old?.[0] ?? next?.[0])!, before, after);
      if (
        !headerChanged &&
        old &&
        next &&
        old.length === next.length &&
        old.every((record, index) => record === next[index])
      )
        continue;
      const a = old && reconstructNativeDiagram(old);
      const b = next && reconstructNativeDiagram(next);
      const detached =
        !next && old
          ? after.canvas.filter((record) => old.some((member) => member.id === record.id))
          : [];
      if (
        !headerChanged &&
        serializeCanonicalJson(a?.members ?? []) === serializeCanonicalJson(b?.members ?? [])
      )
        continue;
      let token: string | undefined;
      if (a && b && serializeCanonicalJson(a.document) !== serializeCanonicalJson(b.document)) {
        const result = await client.requestDiagram({
          action: "acquire",
          groupId: id,
          revision: a.revision,
        });
        if (result.kind !== "lease") throw new Error("Diagram reservation unavailable.");
        leases.push(result.lease);
        token = result.lease.token;
      }
      const records = b?.members ?? detached;
      if (records.some((record) => record.kind !== "shape"))
        throw new Error("Invalid diagram replacement.");
      changes.push({
        groupId: id,
        revision: a?.revision ?? null,
        ...(token === undefined ? {} : { token }),
        records: records as DiagramGroupChange["records"],
      });
    }
    // Pure group commands need only native replacements. Mixed transfers and layout edits
    // additionally carry their ordinary canvas changes in the same host transaction.
    const old = new Map(before.canvas.map((record) => [record.id, record]));
    const next = new Map(after.canvas.map((record) => [record.id, record]));
    const replaced = new Set(
      changes.flatMap((change) => change.records.map((record) => record.id)),
    );
    const ordinaryChanged = [...new Set([...old.keys(), ...next.keys()])].some((id) => {
      const a = old.get(id);
      const b = next.get(id);
      if (a === b || (a && isNativeDiagramMember(a))) return false;
      if (!a && b && isNativeDiagramMember(b) && replaced.has(id)) return false;
      return serializeCanonicalJson(a ?? null) !== serializeCanonicalJson(b ?? null);
    });
    const pageChanged =
      ordinaryChanged ||
      serializeCanonicalJson(before.layers ?? DEFAULT_LAYERS) !==
        serializeCanonicalJson(after.layers ?? DEFAULT_LAYERS) ||
      serializeCanonicalJson(before.pageSlots ?? []) !==
        serializeCanonicalJson(after.pageSlots ?? []) ||
      serializeCanonicalJson(before.markdown) !== serializeCanonicalJson(after.markdown);
    const command: DiagramReservationCommand = {
      action: "mutate",
      changes,
      ...(pageChanged ? { page: { before, after } } : {}),
    };
    const requestId = diagramRequestId();
    let result;
    try {
      result = await client.requestDiagram(command, requestId);
    } catch (error) {
      if (error instanceof DiagramReservationRejectedError) throw error;
      result = await client.requestDiagram(command, requestId);
    }
    if (result.kind !== "mutated")
      throw new Error("The host did not confirm the canvas operation.");
    return after.canvas.map((record) => {
      const revision =
        isNativeDiagramMember(record) && record.diagram.source && result.revisions[record.groupId];
      return revision ? { ...record, diagram: { ...record.diagram, revision } } : record;
    });
  } finally {
    for (const lease of leases)
      void client
        .requestDiagram({ action: "release", groupId: lease.groupId, token: lease.token })
        .catch(() => undefined);
  }
}
