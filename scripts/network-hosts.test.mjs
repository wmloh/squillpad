import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

import {
  defaultProbePorts,
  isTrustedLanAddress,
  parseHostInput,
  probeHost,
  resolveLanAddress,
  validateHello,
} from "./network-hosts.mjs";

const hello = {
  service: "squillpad",
  version: 1,
  projectName: "Studio notes",
  machineName: "studio",
  passwordsRequired: false,
};

async function fakeHost(context, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return server.address().port;
}

test("parses addresses and limits probes to private IPv4 networks", async () => {
  assert.deepEqual(parseHostInput(" Studio.local "), { host: "studio.local", port: undefined });
  assert.deepEqual(parseHostInput("192.168.1.20:4180"), { host: "192.168.1.20", port: 4180 });
  assert.deepEqual(parseHostInput("192.168.1.20", 4180), { host: "192.168.1.20", port: 4180 });
  assert.throws(() => parseHostInput("192.168.1.20:4180", 4181), /different ports/);
  assert.throws(() => parseHostInput("fe80::1"), /IPv6/);
  assert.throws(() => parseHostInput("studio/notes"), /valid IPv4 address or hostname/);
  assert.throws(() => parseHostInput("studio", 0), /from 1 through 65535/);

  for (const address of [
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.1",
    "192.168.0.9",
    "169.254.1.1",
    "127.0.0.1",
  ])
    assert.ok(isTrustedLanAddress(address), address);
  for (const address of ["8.8.8.8", "172.32.0.1", "100.64.0.1", "studio.local"])
    assert.ok(!isTrustedLanAddress(address), address);

  const lookup = async (host) => ({
    address: host === "studio.local" ? "192.168.1.20" : "93.184.216.34",
  });
  assert.equal(await resolveLanAddress("studio.local", lookup), "192.168.1.20");
  await assert.rejects(resolveLanAddress("example.com", lookup), /not a private network address/);
  await assert.rejects(resolveLanAddress("1.1.1.1", lookup), /not a private network address/);
  await assert.rejects(
    resolveLanAddress("missing.local", () => Promise.reject(new Error("ENOTFOUND"))),
    /Could not find missing\.local/,
  );

  assert.deepEqual(defaultProbePorts([0, 4174, 5000, 5000]), [4173, 4174, 4175, 4176, 5000]);
});

test("validates the hello answer", () => {
  assert.deepEqual(validateHello({ ...hello, extra: "ignored" }), {
    projectName: "Studio notes",
    machineName: "studio",
    passwordsRequired: false,
  });
  assert.throws(() => validateHello({ ...hello, service: "other" }), /did not answer as SquillPad/);
  assert.throws(() => validateHello({ ...hello, version: 2 }), /unsupported/);
  assert.throws(() => validateHello({ ...hello, projectName: "" }), /invalid/);
  assert.throws(() => validateHello({ ...hello, machineName: "a\nb" }), /invalid/);
  assert.throws(() => validateHello({ ...hello, passwordsRequired: "no" }), /invalid/);
});

test("probes ports together, prefers list order and rejects invalid or slow hosts", async (context) => {
  const valid = await fakeHost(context, (_request, response) =>
    response.end(JSON.stringify(hello)),
  );
  const second = await fakeHost(context, (_request, response) =>
    response.end(JSON.stringify({ ...hello, projectName: "Second" })),
  );
  const notSquillPad = await fakeHost(context, (_request, response) => response.end("<html>"));
  const sharingOff = await fakeHost(context, (_request, response) => {
    response.statusCode = 404;
    response.end("{}");
  });
  const oversized = await fakeHost(context, (_request, response) =>
    response.end(JSON.stringify({ ...hello, padding: "x".repeat(8 * 1024) })),
  );
  const silent = await fakeHost(context, () => undefined);

  const found = await probeHost(
    { address: "127.0.0.1" },
    { ports: [silent, notSquillPad, second, valid], timeoutMs: 300 },
  );
  assert.equal(found.port, second);
  assert.equal(found.hello.projectName, "Second");
  assert.equal(found.address, "127.0.0.1");

  const started = Date.now();
  await assert.rejects(
    probeHost({ address: "127.0.0.1", port: silent }, { timeoutMs: 200 }),
    /did not answer in time/,
  );
  assert.ok(Date.now() - started < 1500);
  await assert.rejects(
    probeHost({ address: "127.0.0.1", port: notSquillPad }),
    /did not answer as SquillPad/,
  );
  await assert.rejects(
    probeHost({ address: "127.0.0.1", port: sharingOff }),
    /not sharing on the LAN/,
  );
  await assert.rejects(probeHost({ address: "127.0.0.1", port: oversized }), /too large/);
  await assert.rejects(
    probeHost({ address: "127.0.0.1" }, { ports: [silent, sharingOff], timeoutMs: 200 }),
    new RegExp(`No SquillPad host answered on ports ${silent}, ${sharingOff}`),
  );
  await assert.rejects(
    probeHost({ address: "8.8.8.8", port: valid }),
    /not a private network address/,
  );
});
