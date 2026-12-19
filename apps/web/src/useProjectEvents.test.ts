import { afterEach, expect, it, vi } from "vitest";

import {
  HOST_STOPPED_CLOSE_CODE,
  PROJECT_EVENTS_PATH,
  PROJECT_EVENTS_SUBPROTOCOL,
  SESSION_REVOKED_CLOSE_REASON,
  type ProjectEvent,
} from "@squillpad/synchronization";

import { connectProjectEvents } from "./useProjectEvents";

class TestSocket {
  static readonly instances: TestSocket[] = [];
  onmessage?: (event: MessageEvent) => void;
  onclose?: (event: CloseEvent) => void;
  readonly close = vi.fn();

  constructor(
    readonly url: URL,
    readonly protocols: string[],
  ) {
    TestSocket.instances.push(this);
  }

  deliver(event: ProjectEvent): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(event) }));
  }

  disconnect(code = 1006, reason = ""): void {
    this.onclose?.(new CloseEvent("close", { code, reason }));
  }
}

afterEach(() => {
  TestSocket.instances.length = 0;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("reconnects with an initial invalidation and ignores stale socket events", () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", TestSocket);
  const events: ProjectEvent[] = [];
  const close = vi.fn();
  const disconnect = connectProjectEvents({
    onEvent: (event) => events.push(event),
    onClose: close,
  });
  try {
    const first = TestSocket.instances[0]!;
    expect(first.url.pathname).toBe(PROJECT_EVENTS_PATH);
    expect(first.url.search).toBe("");
    expect(first.protocols).toContain(PROJECT_EVENTS_SUBPROTOCOL);
    const initial: ProjectEvent = {
      revision: 1,
      initial: true,
      domains: ["hierarchy", "presence"],
    };
    const changed: ProjectEvent = { revision: 2, initial: false, domains: ["hierarchy"] };
    first.deliver(initial);
    first.deliver(changed);
    first.disconnect();
    vi.advanceTimersByTime(250);
    const second = TestSocket.instances[1]!;
    first.deliver({ ...changed, revision: 3 });
    first.disconnect();
    second.deliver(initial);
    expect(events).toEqual([initial, changed, initial]);

    // A sequence gap requires a fresh connection and full invalidation.
    second.deliver({ ...changed, revision: 3 });
    expect(second.close).toHaveBeenCalledOnce();
    second.disconnect();
    vi.advanceTimersByTime(250);
    const third = TestSocket.instances[2]!;
    third.deliver(initial);
    third.disconnect(HOST_STOPPED_CLOSE_CODE, SESSION_REVOKED_CLOSE_REASON);
    vi.advanceTimersByTime(10_000);
    expect(TestSocket.instances).toHaveLength(3);
    expect(events).toEqual([initial, changed, initial, initial]);
    expect(close).toHaveBeenLastCalledWith(
      expect.objectContaining({ reason: SESSION_REVOKED_CLOSE_REASON }),
    );
  } finally {
    disconnect();
  }
  expect(TestSocket.instances[2]?.close).toHaveBeenCalledOnce();
});
