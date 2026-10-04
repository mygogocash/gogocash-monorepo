# Phase 0 evidence: change-stream capture probes

Value-free results of the plan [§14.2-A](./zero-loss-plan.md#142-conformance-and-chaos)
capture-assumption probes (#3045). Each probe measures one server behaviour
that the [§6.1](./zero-loss-plan.md#61-snapshot-point-and-t0) stream start or
the [§7.1](./zero-loss-plan.md#71-apply-algorithm) applier relies on. The
bridge (#3020) is built on these results, so a FAIL here means redesign
before #3020, not a retry.

The probes run on a throwaway replica set with synthetic data only. Rows
carry results, variant enums, counts, image digests and run ids. They never
carry a document value or an id: events are reduced to metadata on read,
lsids and document keys are hashed with a per-run salt, and payloads are
compared by SHA-256. `report.mjs` refuses to render a cell that looks like a
value. The harness, probes and rules are in
[scripts/migration/capture-probes/README.md](../../scripts/migration/capture-probes/README.md).

## Status (2026-10-04)

| Target                                                            | Probes 1–5          | Probe 6               | Source                                                                                   |
| ----------------------------------------------------------------- | ------------------- | --------------------- | ---------------------------------------------------------------------------------------- |
| mongod 8.0.28, official macOS arm64 build (`local-binary-macos-arm64`) | 5 PASS              | SKIPPED (no database tools on the host) | Local throwaway `rs0`, run `local-20261004-w1` on main after #3222; variants and controls identical to run `local-20261002-r2` and 4 further runs |
| `mongo:8.0.28@sha256:5351bff2…` (Linux, the `docker-compose.e2e.yml` pin) | 5 PASS              | PASS                  | Depot run `depot-21768054764691-1` of `.depot/workflows/capture-probes.yml` on PR #3222 (head `2ee2b10b7`), all six probes; probe 6 used the image's database tools. Probes 1–5 first passed in run `depot-96301432869453-1` on PR #3137; variants and controls are identical across both runs and the macOS rows |
| Production `server_version`                                       | blocked (S9)        | blocked (S9)          | Needs [decision D-0](./zero-loss-plan.md#d-0) and the drill's value-free prelude (#3038) |

The rows below come from both builds. A `.depot/workflows/capture-probes.yml`
run publishes its results only in the step summary (no artifact carries
them): the summary prints the table and, in a collapsed block, the validated
results JSON. The Linux rows were regenerated from that JSON for run
`depot-21768054764691-1` (see [Regenerate](#regenerate)). Both are the 8.0.28
server, but a different platform build is a different binary (the Build
column), so the Linux rows are the ones #3020 cites. Every variant and control
string matches across the two builds; only the memory figures differ.

## Results

<!-- capture-probes:results:begin -->
| Probe | Assumption | Target | Build | Server | Result | Observed variant | Negative control | Run |
| ----- | ---------- | ------ | ----- | ------ | ------ | ---------------- | ---------------- | --- |
| 1 | txn-contiguity | `local-binary-macos-arm64` | macos-arm64 | 8.0.28 | PASS | `txn-clustertime=shared, multi-entry-txn-ct=commit-entry, txnOpIndex-field=absent` | t4-oplog-entries=2; t4-foreign-in-span=0; shuffled-copy=flagged; getmore-cuts=4 | local-20261004-w1 |
| 1 | txn-contiguity | `mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd` | linux-x86_64 | 8.0.28 | PASS | `txn-clustertime=shared, multi-entry-txn-ct=commit-entry, txnOpIndex-field=absent` | t4-oplog-entries=2; t4-foreign-in-span=0; shuffled-copy=flagged; getmore-cuts=4 | depot-21768054764691-1 |
| 2 | start-straddle | `local-binary-macos-arm64` | macos-arm64 | 8.0.28 | PASS | `first-entry=all, middle-entry=all, commit=all, commit+1=none, group-ct=commit-entry` | oplog-entries=3; partial-entries=2 | local-20261004-w1 |
| 2 | start-straddle | `mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd` | linux-x86_64 | 8.0.28 | PASS | `first-entry=all, middle-entry=all, commit=all, commit+1=none, group-ct=commit-entry` | oplog-entries=3; partial-entries=2 | depot-21768054764691-1 |
| 3 | insertmany-clustertime | `local-binary-macos-arm64` | macos-arm64 | 8.0.28 | PASS | `unordered-retry=1ct, ordered-retry=1ct, unordered-plain=1ct, ordered-plain=1ct, padded-16KiB=32ct; lsid-in-events=absent; lsid-in-oplog: retry=present, plain=absent; txnNumber-in-oplog: retry=present, plain=absent; multiOpType: retry=1, plain=absent; txnOpIndex-field=absent` | concurrent-interleaved=round-1; shared-ct-across-writers=0; merged-copy=flagged; ct-group-per-applyOps=yes | local-20261004-w1 |
| 3 | insertmany-clustertime | `mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd` | linux-x86_64 | 8.0.28 | PASS | `unordered-retry=1ct, ordered-retry=1ct, unordered-plain=1ct, ordered-plain=1ct, padded-16KiB=32ct; lsid-in-events=absent; lsid-in-oplog: retry=present, plain=absent; txnNumber-in-oplog: retry=present, plain=absent; multiOpType: retry=1, plain=absent; txnOpIndex-field=absent` | concurrent-interleaved=round-1; shared-ct-across-writers=0; merged-copy=flagged; ct-group-per-applyOps=yes | depot-21768054764691-1 |
| 4 | split-large-event | `local-binary-macos-arm64` | macos-arm64 | 8.0.28 | PASS | `reset-shape=2-fragments, claim-shape=unsplit, post-image=present, ns-on-later-fragments=no; fragment-1-fields=_id+clusterTime+collectionUUID+documentKey+ns+operationType+splitEvent+updateDescription+wallTime; later-fragment-fields=_id+fullDocument+splitEvent` | no-split-stage=BSONObjectTooLarge(10334); updated-sha=match, post-image-sha=match; images-option=on | local-20261004-w1 |
| 4 | split-large-event | `mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd` | linux-x86_64 | 8.0.28 | PASS | `reset-shape=2-fragments, claim-shape=unsplit, post-image=present, ns-on-later-fragments=no; fragment-1-fields=_id+clusterTime+collectionUUID+documentKey+ns+operationType+splitEvent+updateDescription+wallTime; later-fragment-fields=_id+fullDocument+splitEvent` | no-split-stage=BSONObjectTooLarge(10334); updated-sha=match, post-image-sha=match; images-option=on | depot-21768054764691-1 |
| 5 | expanded-events | `local-binary-macos-arm64` | macos-arm64 | 8.0.28 | PASS | `implicit-create=emitted, drop-operationDescription=absent, modify-events=3, images-off-modify=emitted` | types-seen=6 of 6; without-showExpandedEvents=ddl-hidden; plain-stream=insert,rename,drop | local-20261004-w1 |
| 5 | expanded-events | `mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd` | linux-x86_64 | 8.0.28 | PASS | `implicit-create=emitted, drop-operationDescription=absent, modify-events=3, images-off-modify=emitted` | types-seen=6 of 6; without-showExpandedEvents=ddl-hidden; plain-stream=insert,rename,drop | depot-21768054764691-1 |
| 6 | dump-under-load | `local-binary-macos-arm64` | macos-arm64 | 8.0.28 | SKIPPED | `no-database-tools` | this target has no mongodump or mongorestore; probe 6 runs with --fresh-container | local-20261004-w1 |
| 6 | dump-under-load | `mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd` | linux-x86_64 | 8.0.28 | PASS | `missing-before-first=0, scanned-after-last=0, replay=exact, tools=mongodump 100.17.0` | in-window-missing=1677; after-last=2200; tightened-bound=flagged; scan-count=match; oplog-entries=1704 | depot-21768054764691-1 |

11 PASS, 0 FAIL, 1 SKIPPED
<!-- capture-probes:results:end -->

## What each result means

A probe is PASS only when its assertion holds **and** its negative control
shows the condition really occurred. A control that does not fire makes the
probe FAIL or INCONCLUSIVE, never PASS, because an observational probe can
pass trivially when the harness never produced the condition.

| Probe | Backs                                          | PASS                                                                                                                                          | Negative control                                                                                                                               | FAIL means                                                                     |
| ----- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1     | §7.1 groups by (lsid, txnNumber)               | Every transaction's events share (lsid, txnNumber), arrive as one contiguous run, and number one per operation, under concurrent writers, two of whose commits race a burst of writes. | The over-16 MiB transaction has ≥ 2 oplog entries; a shuffled copy of the stream is flagged; a consumer that cut at getMore boundaries is flagged. Recorded: foreign oplog entries inside T4's span (expected 0). | §7.1 grouping is unsound on this version.                                       |
| 2     | §6.1 skip only if group max clusterTime ≤ T0   | Every stream emits all or none of a straddling transaction, and all exactly when its start ≤ the group's max clusterTime.                      | The transaction has ≥ 3 oplog entries, so the first and middle starts fall inside it.                                                         | A partial group: §6.1 and §7.1 must be redesigned before #3020.                 |
| 3     | §7.1 non-lsid events group by clusterTime      | Every insertMany delivers all events; each clusterTime group is one applyOps entry; two concurrent writers never share a clusterTime.         | The writers interleaved in the stream (else INCONCLUSIVE); a copy with one forced shared clusterTime is flagged.                               | Identical-clusterTime grouping could merge unrelated writes.                    |
| 4     | §7 stream options; §7.1 split reassembly       | The failed-job reset arrives as ≥ 2 contiguous fragments that reassemble, payload SHA-256 equal in updatedFields and fullDocument; the claim arrives whole. | The same stream without `$changeStreamSplitLargeEvent` fails with BSONObjectTooLarge, so the event exceeds 16 MiB.                         | The bridge cannot carry the spend job, or loses bytes reassembling it.          |
| 5     | §7.1 expanded-event handlers                   | create, createIndexes, modify, dropIndexes, rename and drop all arrive, with operationDescription on every type the server documents it for. | Without `showExpandedEvents` the create, index and modify events are hidden, and the same window still delivers exactly the `p5_implicit` insert, the rename and the drop. | A DDL change could pass the bridge unseen.                                      |
| 6     | §6.1 T0 and invariant I4                       | No write the dump's scan missed has ts < the archive's first oplog ts; no scanned write has ts > its last; restore plus `--oplogReplay` equals exactly the writes with ts ≤ the last, byte for byte. | A missed write lies inside the oplog window (else up to 3 dumps, then INCONCLUSIVE); a write lies after it; the dumped count equals the scanned restore's; the bound check flags a first ts moved just past the earliest missed write. | The archive bounds do not cover the dump window, or T0 is not the snapshot point: §6.1 needs a new start rule.  |

## What 8.0.28 showed, and what the bridge must take from it

These observations hold on both builds: their variant and control strings are identical.

- **Transactions (probe 1).** All events of a transaction carry one
  clusterTime, the ts of its last (commit) applyOps entry, also when the
  transaction spans two entries. With batchSize 3, 4 getMore
  cuts fell inside transactions, and grouping across them held. T3's and
  T4's commits each raced a burst of 8 second-client writes; in every run
  some of T4's burst landed before its commit entries and some after
  (`t4BurstBeforeCommit` / `t4BurstAfterCommit` in the results), and none
  between T4's first and last entry (`t4-foreign-in-span=0`). No transaction
  event carries a top-level `txnOpIndex`.
- **Straddling start (probe 2).** The server emits a transaction atomically
  at its commit entry. Streams started at the first or a middle `partialTxn`
  entry, or at the commit entry, emitted all 12 events; at commit + 1 they
  emitted none. The §6.1 rule is sound on this version.
- **Batched inserts (probe 3).** Every insertMany, ordered or not, retryable
  or not, is written as `applyOps` entries. 500 small documents fit one
  entry (one clusterTime); 500 documents of 16 KiB took 32 entries. Only the
  retryable forms' entries carry lsid, txnNumber and `multiOpType: 1`; the
  non-retryable entries carry none of the three (`multiOpType: retry=1,
  plain=absent`). **No change event carries an lsid**, retryable or not, so
  the §7.1 non-lsid rule (group by identical clusterTime) applies to every
  batched insert. Each clusterTime group was exactly one applyOps entry, and
  two interleaving writers never shared a clusterTime. No insertMany event
  has a top-level `txnOpIndex`.
- **Split events (probe 4).** The reset arrives as 2 fragments. **Only
  fragment 1 carries `ns`, `operationType` and `documentKey`**, with
  `clusterTime`, `wallTime`, `collectionUUID` and `updateDescription`; the
  later fragment carries `_id`, `splitEvent` and `fullDocument` only
  (`fragment-1-fields`, `later-fragment-fields`). So the post-image arrives
  after the update description, in a fragment with no namespace: the bridge
  must reassemble before it routes by namespace or reads the post-image. A
  stream without the split stage fails with BSONObjectTooLarge (10334) at the
  first reset, so the stage is mandatory, not an optimisation. Memory
  high-water (process RSS, `maxRssMiB`) varies by run: in run
  `local-20261002-r2` probe 4 alone peaked at 207.6 MiB and the full run at
  420.3 MiB, most of it reached during probe 3's padded inserts; seven
  verification reruns peaked at 481.5–545.1 MiB for the full run and up to
  224.5 MiB for probe 4 alone.
- **DDL (probe 5).** Implicit creation by insert emits `create`. All three
  collMods (hide an index, images on, images off) emit `modify`; the
  images-off one is recorded directly, as the `modify` between its two
  markers (`images-off-modify=emitted`), so a collMod that turns images off
  is visible to the bridge. `drop` carries no `operationDescription`. Without
  `showExpandedEvents`, create, createIndexes, modify and dropIndexes are
  invisible; the insert, rename and drop arrive either way
  (`plain-stream=insert,rename,drop`).

| Event type      | Observed | operationDescription | §7.1 handler                    |
| --------------- | -------- | -------------------- | ------------------------------- |
| `create`        | yes (explicit and implicit) | present | alert, collMod via `ops-run`, contract |
| `createIndexes` | yes      | present              | index-drift alert (blocks flips) |
| `modify`        | yes (3)  | present              | index-drift alert (blocks flips) |
| `dropIndexes`   | yes      | present              | index-drift alert (blocks flips) |
| `rename`        | yes      | present              | halt with a written resume path |
| `drop`          | yes      | absent               | halt with a written resume path |

## Probe 6: what it asserts, and why

§6.1 seeds Postgres from a mongodump archive and opens the change stream at
the archive's **first** oplog ts, skipping a group only if its max clusterTime
is ≤ the archive's **last** oplog ts (T0). That rule is sound only if the
archive behaves like a snapshot at T0:

- every write the collection scan missed is at or after the first oplog ts,
  so the oplog section (or the stream) still carries it
  (`missing-before-first=0`);
- the scan holds no write after T0, so the restored state is not ahead of T0
  and every event the stream applies after T0 is new to it
  (`scanned-after-last=0`);
- restore plus `--oplogReplay` holds exactly the writes at or before T0, each
  byte-equal to its source (`replay=exact`), so skipping the groups at or
  before T0 loses nothing: invariant I4 ("no missed writes") for the seed.

Probe 6 produces that condition with 4 writers inserting throughout the dump,
reads the bounds with the #3046 reader (`archive-meta`), learns what the scan
held from a restore without `--oplogReplay`, and compares a second restore,
with `--oplogReplay`, against every insert in the source oplog (inserts nested
in applyOps included) and the SHA-256 of every source document. Its controls
show the oplog section mattered: at least one write the scan missed lies
inside [first, last] (`in-window-missing`), the load outlived the dump
(`after-last`), and `checkOplogBounds` on the real data flags a first ts moved
one increment past the earliest such write (`tightened-bound=flagged`). The
archive's dumped count must equal the scanned restore's (`scan-count=match`).

**Tools version.** CI runs the database tools bundled in the pinned `mongo`
image (the variant records `mongodump --version`), not the producer's own
download (`scripts/backup/Dockerfile`). In run `depot-21768054764691-1` the
image's tools reported mongodump 100.17.0, the release the producer pins in
`MONGO_TOOLS_VERSION`, but as the image's package build rather than the
producer's Debian 12 tarball. The PASS therefore proves the server's side of
the bound (what the oplog holds and when a write becomes visible to a scan)
and the 100.17.0 release's dump and replay under synthetic load. A digest bump
can change the bundled release; the variant records it on every run. It does
not prove the producer's binary on a production archive: the drill's
value-free prelude of a real archive (#3038) closes that.

**Linux result (run `depot-21768054764691-1`).** One dump under load was
enough: of 26,106 writes, the scan held 22,229 (the archive's dumped count, so
`scan-count=match`), 1,677 writes the scan missed lay inside [first, last] and
`--oplogReplay` restored every one of them byte-equal (23,906 documents), and
the 2,200 writes after the last ts were in neither the scan nor the replay.
The archive held 1,704 oplog entries. §6.1's T0 rule holds on this image.

## Proposed plan amendments (not applied here)

- §7 stream options: the oversized event is the failed-job reset, which
  re-`$set`s the 12 MiB payload (updatedFields plus post-image is about
  24 MiB). The claim update is about 12 MiB and arrives unsplit (probe 4).
- §14.2-A.4: "a > 16 MB change event", not "post-image": one BSON document
  cannot exceed 16 MiB.
- §7.1 split events: add that only fragment 1 carries `ns`, `operationType`
  and `documentKey`, and that `fullDocument` can arrive in a later fragment,
  after `updateDescription`.
- §7.1 groups: on 8.0.28, "events without an lsid" includes retryable
  insertMany, whose oplog entries do carry an lsid.
- The approved program specifies `fullDocument: 'required'`; plan v3 uses
  `'whenAvailable'`. Probe 4 exercised `'whenAvailable'` only.

## Deferred

- **S9, the production `server_version`.** Needs [decision D-0](./zero-loss-plan.md#d-0)
  and the drill's value-free prelude output (#3038). Then the version is
  pinned by digest in the workflow matrix and probes 1–6 re-run.

## Regenerate

```bash
# The local rows (PROBE_MONGO_URI, see the harness README for a throwaway mongod).
npm run probes:capture -- --initiate --probes 1-6 --out "${TMPDIR:-/tmp}/capture-probes.json"
# The Linux rows: save the collapsed results JSON from the Depot run's step
# summary as "${TMPDIR:-/tmp}/capture-probes-linux.json", then pass every file.
npm run probes:report -- --in "${TMPDIR:-/tmp}/capture-probes.json" "${TMPDIR:-/tmp}/capture-probes-linux.json" \
  --out docs/migration/phase0-evidence.md
```

`--out` rewrites only the region between the results markers, from exactly
the files given, so pass every target's file or its rows are dropped.
