import type { IncomingMessage, ServerResponse } from "node:http";

const MAX_JSON_BODY_BYTES = 8 * 1024 * 1024;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Field-level request body as read by `readJsonObject`. */
export type JsonBody = Record<string, unknown>;

export function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

export function sendMethodNotAllowed(response: ServerResponse): void {
  sendJson(response, 405, { error: "Method not allowed" });
}

export function sendNotFound(response: ServerResponse): void {
  sendJson(response, 404, { error: "Not found" });
}

/** Iterates a body without closing the socket on an early exit, so the error can be sent. */
function requestChunks(request: IncomingMessage): AsyncIterable<Buffer | string> {
  return request.iterator({ destroyOnReturn: false });
}

export async function readJsonObject(
  request: IncomingMessage,
  maximumBytes = MAX_JSON_BODY_BYTES,
): Promise<JsonBody> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of requestChunks(request)) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > maximumBytes) throw new Error("Request body is too large");
    chunks.push(new Uint8Array(buffer));
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Request body must be a JSON object");
  }
  return value as JsonBody;
}

export async function readRequestBytes(
  request: IncomingMessage,
  maximumBytes: number,
  label = "Image asset",
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of requestChunks(request)) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.byteLength;
    if (length > maximumBytes) {
      throw new Error(`${label} exceeds the ${maximumBytes / (1024 * 1024)} MiB limit`);
    }
    chunks.push(bytes);
  }
  if (length === 0) throw new Error(`${label} is empty`);
  return new Uint8Array(Buffer.concat(chunks));
}

/** Reads a non-empty string; keys ending in `Id` must also be stable identifiers. */
export function requiredString(body: JsonBody, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || value.length === 0) throw new Error(`${key} must be a string`);
  if (key.endsWith("Id")) assertId(value);
  return value;
}

export function optionalString(body: JsonBody, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  return value;
}

/** Reads an array of strings; keys ending in `Ids` must contain stable identifiers. */
export function requiredStringArray(body: JsonBody, key: string): string[] {
  const value = body[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${key} must be an array of strings`);
  }
  if (key.endsWith("Ids")) for (const id of value) assertId(id as string);
  return value as string[];
}

export function requiredArray(body: JsonBody, key: string): unknown[] {
  const value = body[key];
  if (!Array.isArray(value)) throw new Error(`${key} must be an array`);
  return value;
}

export function requiredStringRecord(body: JsonBody, key: string): Record<string, string> {
  const value = body[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${key} must be an object`);
  }
  const entries = Object.entries(value);
  if (entries.some(([, item]) => typeof item !== "string")) {
    throw new Error(`${key} values must be strings`);
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

export function optionalInteger(body: JsonBody, key: string): number | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value)) throw new Error(`${key} must be an integer`);
  return value as number;
}

export function requiredBoolean(body: JsonBody, key: string): boolean {
  const value = body[key];
  if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
  return value;
}

export function assertId(value: string): void {
  if (!ID_PATTERN.test(value)) throw new Error("Invalid identifier");
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
