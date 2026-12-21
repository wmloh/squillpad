/** IndexedDB database name of a current page replica. */
export function browserReplicaName(roomId: string): string {
  // The reservation protocol changes admission, not existing Yjs structures. Retain offline edits.
  return `squillpad.3:${roomId}`;
}
