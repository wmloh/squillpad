import { useEffect, useRef, useState } from "react";

import {
  HOST_STOPPED_CLOSE_CODE,
  HOST_STOPPED_CLOSE_REASON,
  PROJECT_EVENTS_PATH,
  PROJECT_EVENTS_SUBPROTOCOL,
  SESSION_REVOKED_CLOSE_REASON,
  type ProjectEvent,
  type ProjectPresenceMember,
} from "@squillpad/synchronization";

import { accessToken } from "./host-access";

interface ProjectPresence {
  readonly participants: readonly ProjectPresenceMember[];
  readonly currentMemberId?: string;
}

const EMPTY_PRESENCE: ProjectPresence = { participants: [] };

interface ProjectEventHandlers {
  readonly onEvent: (event: ProjectEvent) => void;
  readonly onClose: (event: CloseEvent) => void;
}

/** One project connection per mounted application, with full invalidation on reconnect. */
export function connectProjectEvents(handlers: ProjectEventHandlers): () => void {
  let disposed = false;
  let socket: WebSocket | undefined;
  let retry: number | undefined;
  let delay = 250;

  const connect = () => {
    const url = new URL(PROJECT_EVENTS_PATH, location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const protocols = [PROJECT_EVENTS_SUBPROTOCOL];
    if (accessToken !== undefined) protocols.push(`squillpad-token.${accessToken}`);
    const client = new WebSocket(url, protocols);
    socket = client;
    let revision = 0;
    client.onmessage = (message) => {
      if (disposed || socket !== client) return;
      let event: ProjectEvent;
      try {
        event = JSON.parse(String(message.data)) as ProjectEvent;
        if (
          !Number.isSafeInteger(event.revision) ||
          event.revision !== revision + 1 ||
          event.initial !== (revision === 0) ||
          !Array.isArray(event.domains)
        )
          throw new Error("Invalid project event sequence");
      } catch {
        client.close();
        return;
      }
      revision = event.revision;
      delay = 250;
      handlers.onEvent(event);
    };
    client.onclose = (event) => {
      if (disposed || socket !== client) return;
      handlers.onClose(event);
      if (event.code === HOST_STOPPED_CLOSE_CODE) return;
      retry = window.setTimeout(connect, delay);
      delay = Math.min(delay * 2, 5_000);
    };
  };

  connect();
  return () => {
    disposed = true;
    window.clearTimeout(retry);
    socket?.close();
  };
}

interface ProjectEventsOptions {
  readonly projectId: string | undefined;
  readonly username: string | undefined;
  readonly enabled: boolean;
  readonly onEvent?: (event: ProjectEvent) => void;
  readonly onSessionCheck: () => void;
  readonly onHostStopped: () => void;
}

export function useProjectEvents(options: ProjectEventsOptions): ProjectPresence {
  const { projectId, username, enabled } = options;
  const handlers = useRef(options);
  handlers.current = options;
  const [presence, setPresence] = useState(EMPTY_PRESENCE);

  useEffect(() => {
    setPresence(EMPTY_PRESENCE);
    if (!enabled || projectId === undefined) return;
    return connectProjectEvents({
      onEvent: (event) => {
        if (event.participants !== undefined) {
          setPresence((previous) => {
            const currentMemberId = event.initial
              ? event.currentMemberId
              : previous.currentMemberId;
            if (
              currentMemberId === previous.currentMemberId &&
              JSON.stringify(event.participants) === JSON.stringify(previous.participants)
            )
              return previous;
            return {
              participants: event.participants!,
              ...(currentMemberId === undefined ? {} : { currentMemberId }),
            };
          });
        }
        handlers.current.onEvent?.(event);
      },
      onClose: (event) => {
        setPresence(EMPTY_PRESENCE);
        if (event.reason === HOST_STOPPED_CLOSE_REASON) handlers.current.onHostStopped();
        else if (
          event.reason === SESSION_REVOKED_CLOSE_REASON ||
          event.code !== HOST_STOPPED_CLOSE_CODE
        ) {
          handlers.current.onSessionCheck();
        }
      },
    });
  }, [enabled, projectId, username]);
  return presence;
}
