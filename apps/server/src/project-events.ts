import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";

import {
  HOST_STOPPED_CLOSE_CODE,
  HOST_STOPPED_CLOSE_REASON,
  PROJECT_EVENTS_PATH,
  PROJECT_EVENTS_SUBPROTOCOL,
  PROJECT_EVENT_DOMAINS,
  SESSION_REVOKED_CLOSE_REASON,
  type ProjectEvent,
  type ProjectEventDomain,
  type ProjectPresenceMember,
} from "@squillpad/synchronization";
import { WebSocket, WebSocketServer } from "ws";

import type { AuthenticationService } from "./authentication.js";
import { isLoopbackAddress } from "./security.js";

interface Subscription {
  readonly socket: WebSocket;
  readonly local: boolean;
  readonly host: boolean;
  readonly username: string | undefined;
  readonly member: ProjectPresenceMember | undefined;
  readonly unsubscribe: () => void;
  readonly pending: Set<ProjectEventDomain>;
  revision: number;
  alive: boolean;
}

const HEARTBEAT_MS = 15_000;
const MAX_BUFFERED_BYTES = 256 * 1024;

/** Delivers bounded invalidations and maintains presence from authenticated socket lifetimes. */
export class ProjectEvents {
  readonly #subscriptions = new Map<WebSocket, Subscription>();
  readonly #server = new WebSocketServer({
    noServer: true,
    maxPayload: 1024,
    perMessageDeflate: false,
    handleProtocols: (protocols) =>
      protocols.has(PROJECT_EVENTS_SUBPROTOCOL) ? PROJECT_EVENTS_SUBPROTOCOL : false,
  });
  readonly #onLanBrowsersChange: ((count: number) => void) | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #scheduled = false;
  #closed = false;

  constructor(options: { readonly onLanBrowsersChange?: (count: number) => void } = {}) {
    this.#onLanBrowsersChange = options.onLanBrowsersChange;
  }

  attach(
    server: Server,
    guard: (request: IncomingMessage, websocket: boolean) => number | undefined,
    authentication?: AuthenticationService,
  ): void {
    server.on("upgrade", (request, socket, head) => {
      if (request.url !== PROJECT_EVENTS_PATH) return;
      socket.on("error", () => undefined);
      const rejected = guard(request, true);
      const protocols = request.headers["sec-websocket-protocol"]?.split(/\s*,\s*/) ?? [];
      if (
        this.#closed ||
        rejected !== undefined ||
        !protocols.includes(PROJECT_EVENTS_SUBPROTOCOL)
      ) {
        socket.end(
          `HTTP/1.1 ${rejected ?? 403} Request denied\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        );
        return;
      }
      this.#server.handleUpgrade(request, socket, head, (client) => {
        const local = isLoopbackAddress(request.socket.remoteAddress);
        const host = authentication?.isHostRequest(request, true) ?? local;
        const username = authentication?.sessionUsername(request, true);
        const ipAddress = (request.socket.remoteAddress ?? "unknown").replace(/^::ffff:/, "");
        const unsubscribe =
          authentication?.onSessionsRevoked(() => {
            if (!authentication.acceptsRequest(request, true)) {
              this.#disconnect(client, SESSION_REVOKED_CLOSE_REASON);
            }
          }) ?? (() => undefined);
        const subscription: Subscription = {
          socket: client,
          local,
          host,
          username,
          member: username === undefined ? undefined : { id: randomUUID(), username, ipAddress },
          unsubscribe,
          pending: new Set(),
          revision: 0,
          alive: true,
        };
        client.on("error", () => this.#disconnect(client));
        client.on("close", () => this.#disconnect(client));
        client.on("pong", () => {
          subscription.alive = true;
        });
        client.on("message", () => this.#disconnect(client));
        this.#subscriptions.set(client, subscription);
        this.#startHeartbeat();
        if (subscription.member !== undefined) this.invalidate(["presence"]);
        if (!subscription.local) {
          this.invalidate(["sharing"]);
          this.#onLanBrowsersChange?.(this.connectedLanBrowsers);
        }
        // Admission and initial state are synchronous, with no gap for mutations.
        this.#send(subscription, PROJECT_EVENT_DOMAINS, true);
        subscription.pending.clear();
      });
    });
  }

  get connectedLanBrowsers(): number {
    return [...this.#subscriptions.values()].filter((entry) => !entry.local).length;
  }

  participants(): readonly ProjectPresenceMember[] {
    return [...this.#subscriptions.values()].flatMap((entry) =>
      entry.member === undefined ? [] : [entry.member],
    );
  }

  /** Private profile changes are delivered only to sockets for that profile. */
  invalidate(domains: readonly ProjectEventDomain[], username?: string): void {
    if (this.#closed) return;
    for (const subscription of this.#subscriptions.values()) {
      if (username !== undefined && username !== subscription.username) continue;
      for (const domain of domains) {
        if (this.#accessible(subscription, domain)) subscription.pending.add(domain);
      }
    }
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      for (const subscription of this.#subscriptions.values()) {
        if (subscription.pending.size === 0) continue;
        const domains = [...subscription.pending];
        subscription.pending.clear();
        this.#send(subscription, domains, false);
      }
    });
  }

  disconnectRemote(): void {
    for (const entry of this.#subscriptions.values()) {
      if (!entry.local) this.#disconnect(entry.socket, HOST_STOPPED_CLOSE_REASON);
    }
  }

  close(notifyClients = true): void {
    this.#closed = true;
    for (const entry of this.#subscriptions.values()) {
      this.#disconnect(entry.socket, notifyClients ? HOST_STOPPED_CLOSE_REASON : undefined);
    }
    this.#server.close();
    const timer = setTimeout(() => {
      for (const client of this.#server.clients) client.terminate();
    }, 1000);
    timer.unref();
  }

  #accessible(subscription: Subscription, domain: ProjectEventDomain): boolean {
    if (domain === "sharing" || domain === "repository") return subscription.host;
    if (domain === "todo" || domain === "profile") return subscription.username !== undefined;
    return true;
  }

  #send(
    subscription: Subscription,
    domains: readonly ProjectEventDomain[],
    initial: boolean,
  ): void {
    const socket = subscription.socket;
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.#disconnect(socket);
      return;
    }
    const accessible = domains.filter((domain) => this.#accessible(subscription, domain));
    const event: ProjectEvent = {
      revision: ++subscription.revision,
      initial,
      domains: accessible,
      ...(initial && subscription.member !== undefined
        ? { currentMemberId: subscription.member.id }
        : {}),
      ...(accessible.includes("presence") ? { participants: this.participants() } : {}),
      ...(accessible.includes("sharing")
        ? { connectedLanBrowsers: this.connectedLanBrowsers }
        : {}),
    };
    socket.send(JSON.stringify(event), (error) => {
      if (error) this.#disconnect(socket);
    });
  }

  #disconnect(socket: WebSocket, reason?: string): void {
    const entry = this.#subscriptions.get(socket);
    if (entry === undefined) return;
    this.#subscriptions.delete(socket);
    entry.unsubscribe();
    if (reason !== undefined && socket.readyState === WebSocket.OPEN) {
      socket.close(HOST_STOPPED_CLOSE_CODE, reason);
    } else socket.terminate();
    if (this.#subscriptions.size === 0) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    if (entry.member !== undefined) this.invalidate(["presence"]);
    if (!entry.local) {
      this.invalidate(["sharing"]);
      this.#onLanBrowsersChange?.(this.connectedLanBrowsers);
    }
  }

  #startHeartbeat(): void {
    if (this.#timer !== undefined) return;
    this.#timer = setInterval(() => {
      for (const subscription of this.#subscriptions.values()) {
        if (!subscription.alive || subscription.socket.readyState !== WebSocket.OPEN) {
          this.#disconnect(subscription.socket);
          continue;
        }
        subscription.alive = false;
        subscription.socket.ping();
      }
    }, HEARTBEAT_MS);
    this.#timer.unref();
  }
}
