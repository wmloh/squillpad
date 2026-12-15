import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { isIPv4 } from "node:net";
import { dirname } from "node:path";

/** Ports probed when the user gives none, before any local launcher defaults. */
export const BASE_PROBE_PORTS = [4173, 4174, 4175, 4176];
const MAXIMUM_PROBE_PORTS = 12;
export const PROBE_TIMEOUT_MS = 1500;
const MAXIMUM_HELLO_BYTES = 4 * 1024;
const MAXIMUM_SAVED_HOSTS = 64;
const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

/** Returns the default probe ports: the base range plus local launcher defaults, bounded. */
export function defaultProbePorts(launcherPorts = []) {
  const ports = [...BASE_PROBE_PORTS];
  for (const port of launcherPorts) {
    if (Number.isInteger(port) && port > 0 && port <= 65535 && !ports.includes(port))
      ports.push(port);
  }
  return ports.slice(0, MAXIMUM_PROBE_PORTS);
}

/**
 * Parses an IPv4 address or hostname with an optional port, given either inline as
 * `host:port` or separately. Returns `port: undefined` when none was given.
 */
export function parseHostInput(address, port) {
  if (typeof address !== "string") throw new Error("Enter an IP address or hostname.");
  let host = address.trim();
  let inlinePort;
  const inline = /^(.*):(\d{1,5})$/.exec(host);
  if (inline !== null) {
    host = inline[1];
    inlinePort = Number(inline[2]);
  }
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host === "") throw new Error("Enter an IP address or hostname.");
  if (!isIPv4(host) && !HOSTNAME_PATTERN.test(host)) {
    throw new Error(
      host.includes(":")
        ? "IPv6 addresses are not supported; enter an IPv4 address or hostname."
        : "Enter a valid IPv4 address or hostname.",
    );
  }
  const given = port === undefined || port === null || port === "" ? inlinePort : port;
  if (given !== undefined && (!Number.isInteger(given) || given < 1 || given > 65535)) {
    throw new Error("Port must be from 1 through 65535.");
  }
  if (inlinePort !== undefined && given !== inlinePort) {
    throw new Error("The address and the port field give different ports.");
  }
  return { host: host.toLowerCase(), port: given };
}

/** Returns whether an IPv4 address is private, link-local or loopback. */
export function isTrustedLanAddress(address) {
  if (!isIPv4(address)) return false;
  const [first, second] = address.split(".").map(Number);
  return (
    first === 10 ||
    first === 127 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  );
}

/** Resolves a host to an IPv4 address and rejects anything outside the trusted LAN ranges. */
export async function resolveLanAddress(host, resolve = lookup) {
  let address = host;
  if (!isIPv4(host)) {
    try {
      ({ address } = await resolve(host, { family: 4 }));
    } catch {
      throw new Error(`Could not find ${host} on the network.`);
    }
  }
  if (!isTrustedLanAddress(address)) {
    throw new Error(
      `${host === address ? address : `${host} (${address})`} is not a private network address.`,
    );
  }
  return address;
}

/** Validates a host hello body and returns only its known fields. */
export function validateHello(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The host did not answer as SquillPad.");
  }
  const { service, version, projectName, machineName, passwordsRequired } = value;
  if (service !== "squillpad") throw new Error("The host did not answer as SquillPad.");
  if (version !== 1) throw new Error("The host uses an unsupported SquillPad version.");
  const text = (field, maximum) =>
    typeof field === "string" &&
    field.trim() !== "" &&
    field.length <= maximum &&
    !/[\r\n]/.test(field);
  if (
    !text(projectName, 160) ||
    !text(machineName, 255) ||
    typeof passwordsRequired !== "boolean"
  ) {
    throw new Error("The host sent an invalid SquillPad identification.");
  }
  return { projectName, machineName, passwordsRequired };
}

/** Requests one host's hello with a short overall timeout and a bounded body. */
export function fetchHello(address, port, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolveHello, rejectHello) => {
    let settled = false;
    const finish = (error, hello) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      request.destroy();
      if (error === undefined) resolveHello(hello);
      else rejectHello(error);
    };
    const request = httpRequest(
      { host: address, port, path: "/api/host/hello", method: "GET", agent: false },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          finish(
            new Error(
              response.statusCode === 403 || response.statusCode === 404
                ? "SquillPad is not sharing on the LAN at this address."
                : `The host answered with status ${response.statusCode}.`,
            ),
          );
          return;
        }
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > MAXIMUM_HELLO_BYTES) finish(new Error("The host answer is too large."));
          else chunks.push(chunk);
        });
        response.on("end", () => {
          try {
            finish(undefined, validateHello(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
          } catch (error) {
            finish(
              error instanceof SyntaxError
                ? new Error("The host did not answer as SquillPad.")
                : error,
            );
          }
        });
        response.on("error", () => finish(new Error("The host connection failed.")));
      },
    );
    const timer = setTimeout(
      () => finish(new Error("The host did not answer in time.")),
      timeoutMs,
    );
    request.on("error", () => finish(new Error("No SquillPad host answered.")));
    request.end();
  });
}

/**
 * Finds a SquillPad host at an entered address. With a port only that port is tried;
 * otherwise `ports` are probed together and the first in list order that answers wins.
 */
export async function probeHost(input, options = {}) {
  const { host, port } = parseHostInput(input.address, input.port);
  const address = await resolveLanAddress(host, options.lookup);
  const ports = port === undefined ? (options.ports ?? defaultProbePorts()) : [port];
  const results = await Promise.allSettled(
    ports.map((candidate) => fetchHello(address, candidate, options.timeoutMs)),
  );
  const found = results.findIndex((result) => result.status === "fulfilled");
  if (found === -1) {
    if (ports.length === 1) throw results[0].reason;
    throw new Error(`No SquillPad host answered on ports ${ports.join(", ")}.`);
  }
  return { enteredAddress: host, address, port: ports[found], hello: results[found].value };
}

function validateSavedHost(value) {
  if (value === null || typeof value !== "object") return undefined;
  const { id, enteredAddress, address, port, lastSeenAt } = value;
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) return undefined;
  try {
    if (parseHostInput(enteredAddress).host !== enteredAddress) return undefined;
    if (!isTrustedLanAddress(address) || parseHostInput(address, port).port !== port)
      return undefined;
    const hello = validateHello({ ...value, service: "squillpad", version: 1 });
    return {
      id,
      enteredAddress,
      address,
      port,
      ...hello,
      lastSeenAt: typeof lastSeenAt === "string" ? lastSeenAt : null,
    };
  } catch {
    return undefined;
  }
}

/** Public shape of a host, with its sign-in URL and the latest probe result. */
function presentHost(host, status) {
  return {
    ...host,
    url: `http://${host.address}:${host.port}/`,
    online: status?.online ?? null,
    problem: status?.problem ?? null,
  };
}

/**
 * Keeps the network hosts list in a local JSON file. Online status is runtime-only;
 * saved entries keep the last identification and when the host last answered.
 */
export function createNetworkHostStore(file, options = {}) {
  const statuses = new Map();
  let queue = Promise.resolve();
  const exclusive = (operation) => {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  };
  const load = async () => {
    let document;
    try {
      document = JSON.parse(await readFile(file, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      throw new Error("The saved network hosts file is unreadable.");
    }
    if (document?.schemaVersion !== 1 || !Array.isArray(document.hosts)) {
      throw new Error("The saved network hosts file has an unsupported format.");
    }
    return document.hosts.map(validateSavedHost).filter((host) => host !== undefined);
  };
  const save = async (hosts) => {
    await mkdir(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, hosts }, null, 2)}\n`);
    await rename(temporary, file);
  };
  const present = (hosts) => hosts.map((host) => presentHost(host, statuses.get(host.id)));
  const probe = async (input) => probeHost(input, { ...options, ports: await options.ports?.() });
  const record = (host, found, now) => ({
    ...host,
    enteredAddress: found.enteredAddress,
    address: found.address,
    port: found.port,
    ...found.hello,
    lastSeenAt: now,
  });

  return {
    list: () => exclusive(async () => present(await load())),
    add: (input) =>
      exclusive(async () => {
        const found = await probe(input);
        const hosts = await load();
        const now = new Date().toISOString();
        const index = hosts.findIndex(
          (host) => host.address === found.address && host.port === found.port,
        );
        if (index === -1 && hosts.length >= MAXIMUM_SAVED_HOSTS)
          throw new Error(`At most ${MAXIMUM_SAVED_HOSTS} network hosts can be saved.`);
        const host = record(index === -1 ? { id: randomUUID() } : hosts[index], found, now);
        if (index === -1) hosts.push(host);
        else hosts[index] = host;
        await save(hosts);
        statuses.set(host.id, { online: true, problem: null });
        return { host: presentHost(host, statuses.get(host.id)), hosts: present(hosts) };
      }),
    refresh: () =>
      exclusive(async () => {
        const hosts = await load();
        const now = new Date().toISOString();
        const results = await Promise.allSettled(
          hosts.map((host) => probe({ address: host.enteredAddress, port: host.port })),
        );
        const refreshed = hosts.map((host, index) => {
          const result = results[index];
          if (result.status === "rejected") {
            statuses.set(host.id, { online: false, problem: result.reason.message });
            return host;
          }
          statuses.set(host.id, { online: true, problem: null });
          return record(host, result.value, now);
        });
        if (results.some((result) => result.status === "fulfilled")) await save(refreshed);
        return present(refreshed);
      }),
    remove: (id) =>
      exclusive(async () => {
        const hosts = await load();
        const remaining = hosts.filter((host) => host.id !== id);
        if (remaining.length === hosts.length) throw new Error("Network host was not found.");
        await save(remaining);
        statuses.delete(id);
        return present(remaining);
      }),
  };
}
