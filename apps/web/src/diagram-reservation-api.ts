import {
  nativeDiagramAdapter,
  projectDiagram,
  reconstructNativeDiagram,
  serializeCanonicalJson,
  type CanvasRecord,
  type ShapeCanvasRecord,
} from "@squillpad/core-model";
import {
  DIAGRAM_LEASE_RENEW_MS,
  DiagramReservationRejectedError,
  diagramRequestId,
  type DiagramLease,
  type DiagramReservationCommand,
  type PageSyncClient,
} from "@squillpad/synchronization";
import type { DiagramDraft, DiagramEditingReservation, DiagramEditTarget } from "@squillpad/ui";

/** Keep the lease as transient browser state. The editor's existing draft store owns the graph. */
export function openDiagramEditingReservation(
  target: DiagramEditTarget,
  client: () => PageSyncClient | undefined,
  canvas: () => readonly CanvasRecord[],
  onStatus: (status: string) => void,
): DiagramEditingReservation {
  let lease: DiagramLease | undefined;
  let closed = false;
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
    if (!closed && !applying && !pending) void ensure().catch(() => undefined);
  };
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
          const ids = new Map(
            original.members.map((member) => [member.diagram.partKey, member.id]),
          );
          const records: ShapeCanvasRecord[] = projectDiagram(
            draft.document,
            original.origin,
            nativeDiagramAdapter(draft.document),
          ).map((member, index) => ({
            kind: "shape",
            ...member.native,
            id: ids.get(member.partKey) ?? diagramRequestId(),
            groupId: target.id,
            layerId: original.layerId,
            z: original.members[0]!.z + index,
            diagram: {
              partKey: member.partKey,
              ...(member.source ? { source: member.source, revision: target.revision } : {}),
            },
          }));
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
        pending = undefined;
        lease = undefined;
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
      unsubscribe?.();
      unsubscribeReservations?.();
      if (lease) void release(lease);
      lease = undefined;
    },
  };
}
