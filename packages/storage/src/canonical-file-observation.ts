import { lstat, readFile } from "node:fs/promises";

export interface CanonicalFileObservation {
  readonly stamp: string;
  readonly contents: string;
}

interface CanonicalFileRead {
  readonly contents: string;
  readonly observation?: CanonicalFileObservation;
}

const EXACT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Captures exact UTF-8 text when its path has a stable, high-resolution identity. */
export async function readCanonicalFile(
  path: string,
  previous?: CanonicalFileObservation,
): Promise<CanonicalFileRead> {
  const before = await fileStamp(path);
  if (previous !== undefined && before === previous.stamp) {
    return { contents: previous.contents, observation: previous };
  }
  const contents = EXACT_UTF8.decode(await readFile(path));
  if (before === undefined || before !== (await fileStamp(path))) return { contents };
  return { contents, observation: { stamp: before, contents } };
}

/** Checks whether an observation still describes the file currently at the path. */
export async function canonicalObservationMatches(
  path: string,
  previous: CanonicalFileObservation,
): Promise<boolean> {
  return (await fileStamp(path)) === previous.stamp;
}

async function fileStamp(path: string): Promise<string | undefined> {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.ino === 0n || stat.ctimeNs % 1_000_000n === 0n)
    return undefined;
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}
