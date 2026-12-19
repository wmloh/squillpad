# Cross-page image asset sharing evaluation

Keep page-local image storage. Cross-page sharing saved 0–66.7% of asset bytes across the synthetic
mixes. The eight-page fixture with one shared large image saved 1.84 MB. These workloads measure
potential savings for particular mixes. The frequency of those mixes in everyday notebooks is
unknown. Page-local storage keeps the files needed to copy, recover, and restore a page together.

## Measurements

Run the fixture with Node 24.20.0. It generates deterministic 32 × 32 and 512 × 512 grayscale PNGs,
writes both layouts into a fresh temporary directory, and emits byte counts and scenario results as
JSON. It removes the directory at the end.

```sh
node scripts/image-asset-sharing-comparison.mjs
```

Each owner holds one local file per distinct SHA-256 digest, even with several image placements.
The shared layout writes one file per digest across all owners. The allocation column uses
`stat.blocks × 512` on the local WSL test filesystem. Both byte columns cover asset files only.
Directory entries, manifests and indexes, journal staging, Git objects, filesystem compression or
reflinks, and browser or network costs are outside this measurement.

| Fixture                                                         | Owners / placements | Local files / unique hashes / repeated hashes | Local → shared file bytes |  File bytes saved | Allocated bytes saved |
| --------------------------------------------------------------- | ------------------: | --------------------------------------------: | ------------------------: | ----------------: | --------------------: |
| Same-page repeats                                               |               1 / 8 |                                     1 / 1 / 0 |             1,124 → 1,124 |                 0 |                     0 |
| Three unique pages                                              |              3 / 24 |                                   24 / 24 / 0 |           26,976 → 26,976 |                 0 |                     0 |
| Three repeated pages                                            |              3 / 24 |                                     6 / 2 / 2 |             6,744 → 2,248 |     4,496 (66.7%) |                16,384 |
| One large image shared by eight pages, each with a unique image |              8 / 16 |                                    16 / 9 / 1 |     4,204,864 → 2,365,236 | 1,839,628 (43.8%) |             1,863,680 |
| Live page, archived page, two recycled pages, and template      |               5 / 8 |                                     8 / 4 / 2 |       1,840,752 → 789,536 | 1,051,216 (57.1%) |             1,064,960 |

The saved T-01 three-page repeated-image baseline had 204,078 asset bytes and 215,562 total
canonical bytes before editing. Counting the two hashes once projects 68,026 asset bytes and
136,052 bytes saved, or 63.1% of the canonical project before shared-store overhead. The unique
baseline had 830,399 asset bytes across 24 distinct images and zero projected savings.
[Baseline data](../workflows/memory/canvas-baseline.json)

## Portability and snapshots

| Operation                                      | Current page-local layout                                                                                                                   | Candidate notebook-local shared store                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Copy a page or template out of the notebook    | The directory carries its referenced image files.                                                                                           | A portable copy needs to materialize the referenced blobs. An import can verify and reuse existing digests.                                                                                                                                                                                                                           |
| Copy, move, or instantiate inside the notebook | Copy and template operations write scoped assets. A move carries the existing directory.                                                    | Copies add references while moves relocate them. Each operation needs protection between staging and publishing the destination.                                                                                                                                                                                                      |
| Recycle, restore, or purge                     | Recycled directories retain their own blobs. Purge removes that directory's files.                                                          | Recycled pages and sections remain owners. Purging drops that owner, and reclamation must account for every other owner and pending operation.                                                                                                                                                                                        |
| Snapshot, preview, merge, or restore           | Git trees carry regular page and template asset files, and Git stores identical bytes under one blob ID. The local recycle bin is excluded. | Each commit would need the verified blob closure of its tracked pages and templates. Preview would resolve blobs from the requested commit. Restore would stage its blobs before publishing references and preserve blobs reachable from the local recycle bin. Merge would verify the combined references against the combined tree. |

The shared fixture verifies image bytes after copy, cross-section move, page and section recycling,
restore, template capture and instantiation, and final-owner purge. It reopens moves interrupted at
staging, commit, directory rename, and manifest publication. It restores a snapshot after its blob
was reclaimed locally and checks a second interruption on each side of owner publication. The
restored live page and a recycled page with the same ID both keep their own references. An archived
page, a pending upload, and an unlisted trash directory also retain their blobs. A malformed owner
or missing referenced blob blocks collection before any deletion.

The shared layout uses a fixture journal, independent snapshot payloads, and simple reference
files. Recovery checkpoints are simulated. Production concurrency, fsync and power-loss
guarantees, Git integration for the candidate, and real notebook prevalence were outside the
evaluation. The existing page-local storage, template, and notebook health suites passed 64
checks. The existing Git snapshot synchronization suite passed 24 checks.

## Ownership if sharing is reconsidered

Use immutable, verified blobs within one notebook. Treat active and archived page records, recycled
pages and sections, and template records as ownership roots. Pin blobs used by live edits, accepted
uploads, and staged or recoverable operations until they are published or safely retired. Include
unlisted retained directories while they can still be recovered. A published snapshot needs its own
bytes and must remain independently restorable.

Prefer a serialized reachability scan after recovery over persisted reference counts. Stage and
verify bytes before publishing references, scan every root, and abort the sweep on missing,
unreadable, or conflicting state. Serialize the sweep with writes, restore, and recovery. An
interrupted update can temporarily leave multiple owners or staged references, so use an
idempotent journal and delay deletion while an operation or an accepted offline edit can still
introduce a reference. This ownership model would need implementation and verification before use.
