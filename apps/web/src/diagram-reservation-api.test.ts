import { expect, it } from "vitest";
import {
  diagramCatalogEntry,
  instantiateDiagramPreset,
  nativeDiagramAdapter,
  projectDiagram,
  type ShapeCanvasRecord,
} from "@squillpad/core-model";
import {
  DiagramReservationRejectedError,
  diagramRequestId as randomUUID,
  type DiagramReservationCommand,
  type DiagramReservationResult,
  type PageSyncClient,
} from "@squillpad/synchronization";
import { openDiagramEditingReservation } from "./diagram-reservation-api";

it.each([
  { error: new Error("Connection interrupted"), retrySameRequest: true },
  { error: new DiagramReservationRejectedError("Reservation expired"), retrySameRequest: false },
])(
  "retries Apply after $error.message with the correct request identity",
  async ({ error, retrySameRequest }) => {
    const groupId = randomUUID();
    const revision = randomUUID();
    const document = {
      version: 1 as const,
      items: instantiateDiagramPreset(diagramCatalogEntry("rectangle")!).items,
    };
    const records: ShapeCanvasRecord[] = projectDiagram(
      document,
      [50, 80],
      nativeDiagramAdapter(document),
    ).map((member, z) => ({
      kind: "shape",
      ...member.native,
      id: randomUUID(),
      groupId,
      z,
      diagram: {
        partKey: member.partKey,
        ...(member.source ? { source: member.source, revision } : {}),
      },
    }));
    const mutations: { command: DiagramReservationCommand; requestId: string | undefined }[] = [];
    const connection = {
      subscribe: () => () => undefined,
      subscribeDiagramReservations: () => () => undefined,
      async requestDiagram(
        command: DiagramReservationCommand,
        requestId?: string,
      ): Promise<DiagramReservationResult> {
        if (command.action === "acquire" || command.action === "renew") {
          return {
            kind: "lease",
            lease: {
              groupId,
              revision,
              owner: "Profile",
              token: randomUUID(),
              expiresAt: Date.now() + 30_000,
            },
          };
        }
        if (command.action === "release") return { kind: "released" };
        if (command.action !== "mutate") throw new Error("Unexpected request");
        mutations.push({ command, requestId });
        if (mutations.length === 1) throw error;
        return {
          kind: "mutated",
          revisions: { [groupId]: randomUUID() },
          snapshot: { status: "saving", dirty: true, revision: 3, persistedRevision: 2 },
        };
      },
    } as unknown as PageSyncClient;
    const reservation = openDiagramEditingReservation(
      { id: groupId, revision, document },
      () => connection,
      () => records,
      () => undefined,
    );
    const draft = { document, baseRevision: revision };
    try {
      await expect(reservation.apply(draft)).rejects.toThrow(error.message);
      await reservation.apply(draft);
      expect(mutations).toHaveLength(2);
      if (retrySameRequest) expect(mutations[1]).toEqual(mutations[0]);
      else expect(mutations[1]?.requestId).not.toBe(mutations[0]?.requestId);
    } finally {
      reservation.close();
    }
  },
);
