import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";

/** A file's stable high-resolution identity and the SHA-256 digest of its exact bytes. */
export interface CanonicalFileObservation {
  readonly stamp: string;
  readonly digest: string;
}

interface CanonicalFileFingerprint {
  readonly digest: string;
  readonly observation?: CanonicalFileObservation;
}

/** SHA-256 of exact file bytes; text is digested as the UTF-8 bytes it is written as. */
export function contentDigest(contents: string | Uint8Array): string {
  return createHash("sha256")
    .update(typeof contents === "string" ? Buffer.from(contents, "utf8") : contents)
    .digest("hex");
}

/**
 * Kernels stamp files from a coarse clock, so two writes within one tick can share a ctime. A file
 * changed this recently is fingerprinted again rather than trusted by its identity.
 */
export const OBSERVATION_SETTLE_MS = 50;

/**
 * Fingerprints a canonical UTF-8 file without retaining its text. An unchanged stable identity
 * reuses the previous observation; the result carries one only when the identity held during the
 * read and had settled before it.
 */
export async function observeCanonicalFile(
  path: string,
  previous?: CanonicalFileObservation,
): Promise<CanonicalFileFingerprint> {
  const settledBefore = BigInt(Date.now() - OBSERVATION_SETTLE_MS) * 1_000_000n;
  const before = await fileIdentity(path);
  if (previous !== undefined && before?.stamp === previous.stamp) {
    return { digest: previous.digest, observation: previous };
  }
  const bytes = await readFile(path);
  if (!isUtf8(bytes)) throw new TypeError("The encoded data was not valid for encoding utf-8");
  const digest = contentDigest(bytes);
  if (
    before === undefined ||
    before.ctimeNs >= settledBefore ||
    before.stamp !== (await fileIdentity(path))?.stamp
  ) {
    return { digest };
  }
  return { digest, observation: { stamp: before.stamp, digest } };
}

/** Checks whether an observation still describes the file currently at the path. */
export async function canonicalObservationMatches(
  path: string,
  previous: CanonicalFileObservation,
): Promise<boolean> {
  return (await fileIdentity(path))?.stamp === previous.stamp;
}

async function fileIdentity(
  path: string,
): Promise<{ readonly stamp: string; readonly ctimeNs: bigint } | undefined> {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.ino === 0n || stat.ctimeNs % 1_000_000n === 0n)
    return undefined;
  return {
    stamp: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
    ctimeNs: stat.ctimeNs,
  };
}
