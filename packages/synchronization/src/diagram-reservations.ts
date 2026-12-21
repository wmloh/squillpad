import type { ShapeCanvasRecord } from "@squillpad/core-model";
import type { SynchronizedPageContent } from "./index.js";
import type { PagePersistenceSnapshot } from "./page-persistence.js";

export const DIAGRAM_RESERVATION_MESSAGE = 5;
export const DIAGRAM_LEASE_DURATION_MS = 30_000;
export const DIAGRAM_LEASE_RENEW_MS = 10_000;

/** The host definitively declined a command; transport failures have an unknown outcome. */
export class DiagramReservationRejectedError extends Error {}

export interface DiagramReservation {
  readonly groupId: string;
  readonly revision: string;
  readonly owner: string;
  readonly expiresAt: number;
}

export interface DiagramLease extends DiagramReservation {
  readonly token: string;
}

/** Replace the group atomically; an empty replacement deletes it. Detached records omit metadata. */
export interface DiagramGroupChange {
  readonly groupId: string;
  readonly revision: string | null;
  readonly token?: string;
  readonly records: readonly ShapeCanvasRecord[];
}

export type DiagramReservationCommand =
  | { readonly action: "status"; readonly groupId: string }
  | { readonly action: "acquire"; readonly groupId: string; readonly revision: string }
  | { readonly action: "renew"; readonly groupId: string; readonly token: string }
  | { readonly action: "release"; readonly groupId: string; readonly token: string }
  | {
      readonly action: "mutate";
      readonly changes: readonly DiagramGroupChange[];
      /** A mixed canvas operation can include ordinary records and layer/page headers. */
      readonly page?: {
        readonly before: SynchronizedPageContent;
        readonly after: SynchronizedPageContent;
      };
    };

export type DiagramReservationRequest = DiagramReservationCommand & {
  readonly requestId: string;
  readonly tabId: string;
};

export type DiagramReservationResult =
  | {
      readonly kind: "status";
      readonly revision: string | null;
      readonly reservation?: DiagramReservation;
    }
  | { readonly kind: "lease"; readonly lease: DiagramLease }
  | { readonly kind: "released" }
  | {
      readonly kind: "mutated";
      readonly revisions: Readonly<Record<string, string | null>>;
      readonly snapshot: PagePersistenceSnapshot;
    };

export type DiagramReservationResponse =
  | { readonly requestId: string; readonly result: DiagramReservationResult }
  | { readonly requestId: string; readonly error: string }
  | { readonly notice: string }
  | { readonly reservationsChanged: true };

export function encodeDiagramReservationMessage(
  message: DiagramReservationRequest | DiagramReservationResponse,
): Uint8Array {
  const bytes = new TextEncoder().encode(JSON.stringify(message));
  const frame = new Uint8Array(bytes.length + 1);
  frame[0] = DIAGRAM_RESERVATION_MESSAGE;
  frame.set(bytes, 1);
  return frame;
}

export function decodeDiagramReservationMessage(payload: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(payload));
}
