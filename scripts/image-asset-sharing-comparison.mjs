// Usage: node scripts/image-asset-sharing-comparison.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const put = (file, bytes) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
};

function chunk(type, data) {
  const name = Buffer.from(type);
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length);
  name.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

function image(seed, side) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side);
  header.writeUInt32BE(side, 4);
  header[8] = 8;
  const pixels = Buffer.alloc(side * (side + 1));
  let state = seed;
  for (let y = 0; y < side; y += 1) {
    for (let x = 1; x <= side; x += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      pixels[y * (side + 1) + x] = state >>> 24;
    }
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const assetPath = (directory, digest) => join(directory, "assets", `${digest}.png`);
const refsPath = (directory) => join(directory, "refs.json");

function filesIn(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? filesIn(file) : [file];
  });
}

function fileSizes(files) {
  return files.reduce(
    (total, file) => {
      const { size, blocks } = statSync(file);
      return { bytes: total.bytes + size, allocatedBytes: total.allocatedBytes + blocks * 512 };
    },
    { bytes: 0, allocatedBytes: 0 },
  );
}

function measure(root, owners) {
  const local = join(root, "local");
  const shared = join(root, "shared");
  mkdirSync(local, { recursive: true });
  mkdirSync(shared, { recursive: true });
  const counts = new Map();
  let placements = 0;
  for (const [owner, images] of Object.entries(owners)) {
    placements += images.length;
    const assets = new Map(images.map((bytes) => [hash(bytes), bytes]));
    for (const [digest, bytes] of assets) {
      put(assetPath(join(local, owner), digest), bytes);
      if (!counts.has(digest)) put(assetPath(shared, digest), bytes);
      counts.set(digest, (counts.get(digest) ?? 0) + 1);
    }
  }
  const pageLocalFiles = filesIn(local);
  const sharedFiles = filesIn(shared);
  const pageLocal = fileSizes(pageLocalFiles);
  const sharedStore = fileSizes(sharedFiles);
  assert.equal(sharedFiles.length, counts.size);
  assert.equal(
    pageLocalFiles.length,
    [...counts.values()].reduce((total, copies) => total + copies, 0),
  );
  return {
    owners: Object.keys(owners).length,
    placements,
    pageLocalFiles: pageLocalFiles.length,
    uniqueHashes: counts.size,
    repeatedHashes: [...counts.values()].filter((copies) => copies > 1).length,
    pageLocal,
    sharedStore,
    saved: {
      bytes: pageLocal.bytes - sharedStore.bytes,
      allocatedBytes: pageLocal.allocatedBytes - sharedStore.allocatedBytes,
    },
  };
}

function writeRefs(owner, hashes) {
  put(refsPath(owner), JSON.stringify(hashes));
}

function readRefs(file) {
  const hashes = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(Array.isArray(hashes));
  assert.ok(hashes.every((digest) => typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest)));
  return hashes;
}

function readAsset(root, digest) {
  const bytes = readFileSync(assetPath(root, digest));
  assert.equal(hash(bytes), digest);
  return bytes;
}

function verifyOwner(root, owner, expected) {
  const hashes = readRefs(refsPath(owner));
  assert.deepEqual(hashes, expected);
  for (const digest of hashes) readAsset(root, digest);
}

function reclaim(root) {
  const reachable = new Set(
    filesIn(join(root, "owners"))
      .filter((file) => basename(file) === "refs.json")
      .flatMap(readRefs),
  );
  // Verify every mark before making any deletions.
  for (const digest of reachable) readAsset(root, digest);
  const removed = filesIn(join(root, "assets"))
    .map((file) => basename(file, ".png"))
    .filter((digest) => !reachable.has(digest));
  for (const digest of removed) rmSync(assetPath(root, digest));
  return removed.sort();
}

function exerciseInterruptedMove(root, bytes) {
  const digest = hash(bytes);
  for (const phase of ["staged", "committed", "renamed", "published"]) {
    const project = join(root, phase);
    const from = join(project, "owners", "live", "first", "page");
    const to = join(project, "owners", "live", "second", "page");
    const journal = join(project, "owners", "recovery", "move");
    const commit = join(journal, "commit");
    const sectionIndex = join(project, "section-index");
    put(assetPath(project, digest), bytes);
    writeRefs(from, [digest]);
    put(sectionIndex, "first");
    writeRefs(journal, [digest]);
    mkdirSync(dirname(to), { recursive: true });

    if (phase !== "staged") put(commit, "");
    if (phase === "renamed" || phase === "published") renameSync(from, to);
    if (phase === "published") put(sectionIndex, "second");
    assert.deepEqual(reclaim(project), []);

    const destination = phase === "staged" ? from : to;
    for (let reopen = 0; reopen < 2; reopen += 1) {
      if (existsSync(commit)) {
        if (existsSync(from)) renameSync(from, to);
        put(sectionIndex, "second");
      }
      rmSync(journal, { recursive: true, force: true });
      assert.equal(existsSync(from), phase === "staged");
      assert.equal(existsSync(to), phase !== "staged");
      assert.equal(readFileSync(sectionIndex, "utf8"), phase === "staged" ? "first" : "second");
      assert.deepEqual(reclaim(project), []);
      verifyOwner(project, destination, [digest]);
    }
  }
  return "interrupted move at stage, commit, directory rename and manifest publication";
}

function exerciseLifecycle(root, images) {
  const [common, historical, trashOnly, archived, upload] = images.map(hash);
  const [a, b, copy, trash, trashedSection, template, instance, archive, pending] = [
    "live/first/a",
    "live/second/a",
    "live/first/copy",
    "trash/pages/a",
    "trash/sections/b/copy",
    "templates/t",
    "live/first/instance",
    "archived/s/page",
    "recovery/pending",
  ].map((owner) => join(root, "owners", owner));

  put(assetPath(root, common), images[0]);
  writeRefs(a, [common]);
  writeRefs(copy, readRefs(refsPath(a)));
  writeRefs(template, readRefs(refsPath(a)));
  writeRefs(instance, readRefs(refsPath(template)));

  // Relocate the same owner before and after the move becomes visible.
  mkdirSync(dirname(b), { recursive: true });
  assert.deepEqual(reclaim(root), []);
  renameSync(a, b);
  assert.deepEqual(reclaim(root), []);
  verifyOwner(root, b, [common]);

  mkdirSync(dirname(trash), { recursive: true });
  renameSync(b, trash);
  mkdirSync(dirname(trashedSection), { recursive: true });
  renameSync(copy, trashedSection);
  assert.deepEqual(reclaim(root), []);
  verifyOwner(root, trashedSection, [common]);
  renameSync(trashedSection, copy);
  verifyOwner(root, copy, [common]);
  renameSync(copy, trashedSection);
  renameSync(trash, b);
  verifyOwner(root, b, [common]);
  rmSync(trashedSection, { recursive: true });
  rmSync(b, { recursive: true });
  rmSync(instance, { recursive: true });
  assert.deepEqual(reclaim(root), []);
  verifyOwner(root, template, [common]);
  writeRefs(instance, readRefs(refsPath(template)));
  rmSync(template, { recursive: true });
  assert.deepEqual(reclaim(root), []);
  verifyOwner(root, instance, [common]);
  rmSync(instance, { recursive: true });
  assert.deepEqual(reclaim(root), [common]);

  // Snapshot payload is independent of the current store and the local recycle bin.
  const snapshot = join(root, "snapshot");
  writeRefs(join(snapshot, "page"), [historical]);
  put(assetPath(snapshot, historical), images[1]);
  const portable = join(root, "portable-page");
  writeRefs(portable, readRefs(refsPath(join(snapshot, "page"))));
  assert.throws(() => verifyOwner(portable, portable, [historical]), { code: "ENOENT" });
  put(assetPath(portable, historical), readAsset(snapshot, historical));
  verifyOwner(portable, portable, [historical]);

  for (const [owner, digest, bytes] of [
    [b, historical, images[1]],
    [trash, trashOnly, images[2]],
    [archive, archived, images[3]],
    [pending, upload, images[4]],
  ]) {
    put(assetPath(root, digest), bytes);
    writeRefs(owner, [digest]);
  }
  rmSync(b, { recursive: true });
  assert.deepEqual(reclaim(root), [historical]);
  assert.throws(() => readAsset(root, historical), { code: "ENOENT" });

  // Stop after staging the restore payload and again after publishing the new owner.
  const staged = join(root, "owners", "recovery", "restore");
  put(assetPath(root, historical), readAsset(snapshot, historical));
  writeRefs(staged, readRefs(refsPath(join(snapshot, "page"))));
  assert.deepEqual(reclaim(root), []);
  writeRefs(b, readRefs(refsPath(staged)));
  assert.deepEqual(reclaim(root), []);
  rmSync(staged, { recursive: true });
  verifyOwner(root, b, [historical]);
  verifyOwner(root, trash, [trashOnly]);
  verifyOwner(root, archive, [archived]);
  verifyOwner(root, pending, [upload]);

  // An interrupted purge can leave an unlisted directory, or an unreadable owner.
  const orphan = join(root, "owners", "trash", "unlisted");
  renameSync(trash, orphan);
  assert.deepEqual(reclaim(root), []);
  const marker = refsPath(orphan);
  put(marker, "[");
  rmSync(pending, { recursive: true });
  assert.throws(() => reclaim(root), SyntaxError);
  readAsset(root, upload);
  writeRefs(orphan, ["0".repeat(64)]);
  assert.throws(() => reclaim(root), { code: "ENOENT" });
  readAsset(root, upload);
  writeRefs(orphan, [trashOnly]);
  rmSync(orphan, { recursive: true });
  assert.deepEqual(reclaim(root), [trashOnly, upload].sort());
  verifyOwner(root, b, [historical]);
  verifyOwner(root, archive, [archived]);
  return [
    "copy, template capture, instantiation and deletion",
    "cross-section move before and after directory rename",
    "page and section recycling, restore and last-reference purge",
    "page hydration for portable copy",
    "snapshot restore after last local copy was reclaimed",
    "restore interruption before and after owner publication",
    "archived page, pending upload and unlisted trash retained",
    "malformed owner and missing blob each block sweep before deletion",
  ];
}

const root = mkdtempSync(join(tmpdir(), "squillpad-image-sharing-"));
try {
  const small = Array.from({ length: 24 }, (_, index) => image(index + 1, 32));
  const large = Array.from({ length: 9 }, (_, index) => image(index + 1, 512));
  const mixes = {
    "same-page repeat": { a: Array(8).fill(small[0]) },
    "three unique pages": Object.fromEntries(
      [0, 1, 2].map((page) => [page, small.slice(page * 8, page * 8 + 8)]),
    ),
    "three repeated pages": Object.fromEntries(
      [0, 1, 2].map((page) => [page, [...small.slice(0, 2), ...Array(6).fill(small[page % 2])]]),
    ),
    "one large shared image": Object.fromEntries(
      Array.from({ length: 8 }, (_, page) => [page, [large[0], large[page + 1]]]),
    ),
    "live, archive, trash and template": {
      live: [large[0], large[1]],
      archived: [large[0], large[2]],
      "trash/pages": [large[0]],
      "trash/sections": [large[1]],
      template: [large[0], small[0]],
    },
  };
  const storage = Object.fromEntries(
    Object.entries(mixes).map(([name, owners], index) => [
      name,
      measure(join(root, `${index}`), owners),
    ]),
  );
  assert.equal(storage["same-page repeat"].saved.bytes, 0);
  assert.equal(storage["three unique pages"].saved.bytes, 0);
  assert.equal(
    storage["three repeated pages"].saved.bytes,
    2 * (small[0].length + small[1].length),
  );
  const scenarios = exerciseLifecycle(join(root, "lifecycle"), small.slice(0, 5));
  scenarios.push(exerciseInterruptedMove(join(root, "move"), small[0]));
  process.stdout.write(`${JSON.stringify({ storage, scenarios }, null, 2)}\n`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
