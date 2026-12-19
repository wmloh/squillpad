// y-websocket uses message types 0 through 3.
export const PAGE_PERSISTENCE_MESSAGE = 4;

export interface PagePersistenceSnapshot {
  readonly status: "saving" | "saved" | "error";
  readonly revision: number;
  readonly persistedRevision: number;
  readonly dirty: boolean;
  readonly error?: string;
}

export interface PagePersistenceRequest {
  readonly id: number;
  readonly action: "status" | "save";
}

export type PagePersistenceResponse = { readonly id: number } & (
  | { readonly snapshot: PagePersistenceSnapshot }
  | { readonly error: string }
);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodePagePersistenceMessage(
  message: PagePersistenceRequest | PagePersistenceResponse,
): Uint8Array {
  const payload = encoder.encode(JSON.stringify(message));
  const frame = new Uint8Array(payload.length + 1);
  frame[0] = PAGE_PERSISTENCE_MESSAGE;
  frame.set(payload, 1);
  return frame;
}

export function decodePagePersistencePayload(payload: Uint8Array): unknown {
  return JSON.parse(decoder.decode(payload));
}
