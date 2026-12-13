import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { encodeAwarenessUpdate, type Awareness } from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import { WebSocket, type RawData } from "ws";
import type * as Y from "yjs";

// y-websocket message framing used on page room sockets.
export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
export const MESSAGE_QUERY_AWARENESS = 3;

const MAX_PENDING_OUTBOUND_BYTES = 8 * 1024 * 1024;

export function sendSyncStepOne(client: WebSocket, document: Y.Doc): void {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(encoder, document);
  send(client, encoding.toUint8Array(encoder));
}

export function syncUpdateMessage(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

export function sendAwareness(
  client: WebSocket,
  awareness: Awareness,
  ids: readonly number[],
): void {
  if (ids.length > 0) send(client, awarenessMessage(awareness, ids));
}

export function awarenessMessage(awareness: Awareness, ids: readonly number[]): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(encoder, encodeAwarenessUpdate(awareness, [...ids]));
  return encoding.toUint8Array(encoder);
}

/** Lists the awareness client IDs an update describes, so their owner can be tracked. */
export function awarenessClientIds(update: Uint8Array): readonly number[] {
  const decoder = decoding.createDecoder(update);
  const count = decoding.readVarUint(decoder);
  const ids: number[] = [];
  for (let index = 0; index < count; index += 1) {
    ids.push(decoding.readVarUint(decoder));
    decoding.readVarUint(decoder);
    decoding.readVarString(decoder);
  }
  return ids;
}

/** Sends to an open client, closing it instead when it is not draining its queue. */
export function send(client: WebSocket, message: Uint8Array): void {
  if (client.readyState !== WebSocket.OPEN) return;
  if (client.bufferedAmount + message.byteLength > MAX_PENDING_OUTBOUND_BYTES) {
    client.close(4408, "Too much pending outbound data");
    return;
  }
  client.send(message);
}

/** Closes an open client with a reason it can act on, or drops a socket that is not open. */
export function closeWithReason(client: WebSocket, code: number, reason: string): void {
  if (client.readyState === WebSocket.OPEN) client.close(code, reason);
  else client.terminate();
}

export function rawBytes(data: RawData): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

export function roomFromUrl(url: string | undefined): string | undefined {
  const match = /^\/sync\/([^/?]+)(?:\?.*)?$/.exec(url ?? "");
  try {
    return match?.[1] === undefined ? undefined : decodeURIComponent(match[1]);
  } catch {
    return undefined;
  }
}

export function rejectClientLimitUpgrade(socket: NodeJS.ReadWriteStream): void {
  socket.end(
    "HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nRetry-After: 1\r\nContent-Length: 0\r\n\r\n",
  );
}
