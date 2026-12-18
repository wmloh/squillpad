import type { ProjectPresenceMember } from "@squillpad/synchronization";
export type { ProjectPresenceMember } from "@squillpad/synchronization";

const PROJECT_PRESENCE_STALE_AFTER_MS = 15_000;

interface ProjectPresenceEntry extends ProjectPresenceMember {
  readonly lastSeenAt: number;
}

/** Named project clients that have sent a heartbeat recently. Independent of page rooms. */
export class ProjectPresenceRoster {
  readonly #entries = new Map<string, ProjectPresenceEntry>();

  update(id: string, username: string, ipAddress: string): readonly ProjectPresenceMember[] {
    this.#expire();
    this.#entries.set(id, { id, username, ipAddress, lastSeenAt: Date.now() });
    return this.list();
  }

  remove(id: string): readonly ProjectPresenceMember[] {
    this.#entries.delete(id);
    return this.list();
  }

  list(): readonly ProjectPresenceMember[] {
    this.#expire();
    return [...this.#entries.values()].map(({ id, username, ipAddress }) => ({
      id,
      username,
      ipAddress,
    }));
  }

  clear(): void {
    this.#entries.clear();
  }

  #expire(now = Date.now()): void {
    for (const [id, entry] of this.#entries) {
      if (now - entry.lastSeenAt > PROJECT_PRESENCE_STALE_AFTER_MS) this.#entries.delete(id);
    }
  }
}
