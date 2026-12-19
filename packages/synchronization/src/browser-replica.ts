import { PAGE_SYNC_SUBPROTOCOL } from "./index.js";

/** IndexedDB database name of a current page replica. */
export function browserReplicaName(roomId: string): string {
  return `${PAGE_SYNC_SUBPROTOCOL}:${roomId}`;
}
