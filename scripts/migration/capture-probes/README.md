# Change-stream capture probes (plan §14.2-A, #3045)

Probes that measure the change-stream behaviour the migration bridge (#3020)
relies on, on the exact mongod version, before the bridge is built. Results
and what they mean: [docs/migration/phase0-evidence.md](../../../docs/migration/phase0-evidence.md).
Plan: [§14.2-A](../../../docs/migration/zero-loss-plan.md#142-conformance-and-chaos),
[§6.1](../../../docs/migration/zero-loss-plan.md#61-snapshot-point-and-t0),
[§7.1](../../../docs/migration/zero-loss-plan.md#71-apply-algorithm).

| Probe | File                                       | Asserts                                                                                                                                              | Status |
| ----- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1     | `probe-1-txn-contiguity.probe.mjs`         | A transaction's events share (lsid, txnNumber), are contiguous and one per operation.                                                                | runs   |
| 2     | `probe-2-start-straddle.probe.mjs`         | A transaction straddling `startAtOperationTime` is emitted all or nothing.                                                                           | runs   |
| 3     | `probe-3-insertmany-clustertime.probe.mjs` | How insertMany events share a clusterTime; concurrent writers never share one.                                                                       | runs   |
| 4     | `probe-4-split-large-event.probe.mjs`      | A > 16 MiB event splits into fragments that reassemble byte-exactly.                                                                                 | runs   |
| 5     | `probe-5-expanded-events.probe.mjs`        | Which DDL events `showExpandedEvents` reports, with operationDescription.                                                                             | runs   |
| 6     | `probe-6-dump-under-load.probe.mjs`        | mongodump `--oplog` under load: every write the scan missed has ts ≥ the archive's first oplog ts, and restore plus replay equals the writes ≤ its last. | runs   |

Each probe produces its condition and proves it with a negative control (a
multi-entry transaction read from the oplog, BSONObjectTooLarge without the
split stage, writers that really interleaved, a plain stream that still
delivers the window's insert, rename and drop, a write the dump's scan missed
inside its oplog window). A control that does not fire makes the probe FAIL
or INCONCLUSIVE, never PASS.

Other files: `harness.mjs` (targets, guards, the raw change-stream reader,
probe 6's database tools, the CLI), `analyze.mjs` (pure analyzers: group
contiguity, split reassembly, straddle classification, clusterTime
statistics, and probe 6's oplog-bound, dump-window, replay and archive-meta
checks), `report.mjs` (the value-free evidence table). Their tests
(`analyze.test.mjs`, `harness.test.mjs`, `report.test.mjs`) need no Mongo and
run in `npm run test:delivery-scripts`. The `*.probe.mjs` files need a replica
set and run only through the harness.

## Run

```bash
# Against an existing replica set on loopback (e.g. after `npm run e2e:up`).
PROBE_MONGO_URI='mongodb://localhost:27017/?replicaSet=rs0&directConnection=true' \
  PROBE_REQUIRE_MONGO=1 npm run probes:capture -- --probes 1-6 --out "${TMPDIR:-/tmp}/capture-probes.json"

# In a fresh container per image (what CI does).
PROBE_IMAGE='mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd' \
  npm run probes:capture -- --fresh-container --probes 1-6 --out "${TMPDIR:-/tmp}/capture-probes.json"

# Render the evidence table (stdout); --json-details adds the collapsed
# results JSON, as the step summary does. Or rewrite the doc's results
# region from every target's file (one --in takes several).
npm run probes:report -- --in "${TMPDIR:-/tmp}/capture-probes.json"
npm run probes:report -- --in "${TMPDIR:-/tmp}/capture-probes.json" "${TMPDIR:-/tmp}/capture-probes-linux.json" \
  --out docs/migration/phase0-evidence.md
```

A local `mongod --replSet rs0 --bind_ip <loopback> --port <port> --dbpath <tmp>`
that was never initiated works with `--initiate`, which runs replSetInitiate
only when `getCmdLineOpts` reports an absolute dbPath strictly under
`os.tmpdir()` (both sides resolved, so `/tmp` and `/private/tmp` agree), or
when `PROBE_ALLOW_INITIATE` is that node's port; otherwise it refuses (exit 4)
before writing anything. On macOS `os.tmpdir()` is `$TMPDIR`
(`/var/folders/…`), so either put the dbpath there or run the harness with
`TMPDIR=/tmp` for a `/tmp` dbpath. Set `PROBE_TARGET_LABEL` to
`local-binary-<target_os>-<target_arch>` from the server's `buildInfo`,
lowercased (the official macOS arm64 build is `local-binary-macos-arm64`); a
label that disagrees with `buildInfo` is refused (exit 4). Stop the mongod and
remove its dbpath afterwards.

| Variable              | Meaning                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| `PROBE_MONGO_URI`     | An existing replica set. Loopback hosts only.                                                       |
| `PROBE_IMAGE`         | The image for `--fresh-container`, `mongo:<x.y.z>@sha256:<digest>` only.                            |
| `PROBE_REQUIRE_MONGO` | `1` makes a run with no target exit 3 instead of SKIPPED.                                           |
| `PROBE_RUN_ID`        | The run id in the results (`[A-Za-z0-9._-]`, at most 64); CI uses `depot-<run id>-<attempt>`.       |
| `PROBE_TARGET_LABEL`  | `local-binary-<os>-<arch>` for a local binary, equal to `buildInfo`; else `existing-replica-set`.   |
| `PROBE_ALLOW_INITIATE`| The port of one node `--initiate` may initiate although its dbPath is not under `os.tmpdir()`.     |

Exit 0 every probe PASS or SKIPPED, 1 a probe FAIL or INCONCLUSIVE, 2 usage,
3 no target while required, 4 the target was refused, 130 / 143 interrupted
by SIGINT / SIGTERM.

`--fresh-container` runs `docker run --rm` with a tmpfs `/data/db`,
`GLIBC_TUNABLES=glibc.pthread.rseq=1` (SERVER-121912, see
[mongo-ops](../../../knowledge/platform/mongo-ops.md)), a unique name, a
random loopback port, `--oplogSize 1024` and a 1 GiB WiredTiger cache, then
initiates `rs0` through the driver. With probe 6 selected it also starts a
second container the same way, to restore probe 6's dump into; that one is
connected and initiated only when probe 6 first restores. Names are chosen
before `docker run`: a failed run removes every container started so far, and
SIGINT or SIGTERM remove them before the harness exits 130 or 143. It never
uses `docker-compose.e2e.yml`, whose container name, port and volume are
fixed.

## Probe 6 and the database tools

Probe 6 runs `mongodump` and `mongorestore` with `docker exec` inside the
probe containers, against each container's own mongod, so the tools are the
pinned image's database tools (the same source as the archive reader's rs0
tier, `.depot/workflows/archive-reader-rs0.yml`). The variant records
`mongodump --version`. Those are the image's bundled tools, which need not be
the producer's 100.17.0 (`scripts/backup/Dockerfile`); the evidence doc says
what that does and does not prove.

- **With `--fresh-container`** (what CI runs) a missing tool is a FAIL
  (`no-database-tools`), so CI cannot pass by skipping.
- **With `PROBE_MONGO_URI`** there are no tools: `ctx.tools` is null and
  probe 6 is SKIPPED (`no-database-tools`) without touching the target. The
  dev Mac has neither tool, so its rows show probe 6 SKIPPED.

How it runs:

1. It drops the run database (`--oplog` dumps the whole server, so what
   earlier probes left would be dumped too), seeds `p6_load` with 20 000
   documents of 512 random bytes, and starts 4 writer clients that each
   insert 512-byte documents in a loop. Waits are promises on the writers'
   counts, never sleeps.
2. Once every writer has done 500 inserts:
   `docker exec <probe> mongodump --archive --gzip --oplog --quiet --uri=mongodb://127.0.0.1:27017/?directConnection=true`,
   spawned asynchronously so the writers keep writing. stdout is collected in
   memory (at most 512 MiB); stderr is reduced to a class (`connection`,
   `not-found`, `other`, …) and never printed, because it can quote a URI or
   a value.
3. After it exits and every writer has done 500 more, the writers stop. The
   archive is piped to `packages/data-model/bin/archive-meta.ts -` (the #3046
   reader, run with this Node) for its first and last oplog ts, its oplog
   entry count and `p6_load`'s dumped count.
4. `docker exec -i <restore> mongorestore --archive --gzip --quiet --uri=…`
   without `--oplogReplay` gives the ids the dump's scan holds; then the
   database is dropped there and the archive restored again with
   `--oplogReplay`, and every restored document is hashed (SHA-256 of its raw
   BSON).
5. The writes are every insert into `p6_load` in the source oplog, including
   those nested in applyOps (8.0 writes an insertMany that way); the expected
   hashes are the source documents' after the writers stopped.

PASS needs no missed write before the first oplog ts, no scanned write after
the last, and the replayed set equal to exactly the writes with ts ≤ the last,
byte for byte. The controls: some missed write lies inside the oplog window
(else up to 3 dumps, then INCONCLUSIVE), some write lies after it, the dumped
count equals the scanned restore's, and the bound check flags a first ts moved
just past the earliest missed write. Cells carry counts and the tools version
only; `report.mjs` refuses a timestamp or an `id=` in any cell.

## Rules

- **Throwaway targets only.** The harness refuses a non-loopback host, a
  target that is not a replica set, and a target holding any database other
  than `admin`, `config`, `local`, `gogocash-e2e` or `capture_probes_*`. It
  writes only to `capture_probes_<run id>` and drops it at the end. Never
  point it at a tunnel to a real database: plan §15 forbids running anything
  against production Mongo.
- **No values.** Probes write synthetic documents. Events are reduced to
  metadata on read; lsids and document keys are hashed with a per-run salt;
  payloads are compared by SHA-256; errors are reported by codeName, never by
  message. `report.mjs` refuses a results file with a cell or metric that
  looks like a value.
- **No sleeps.** Streams open at `startAtOperationTime` from a marker write
  and read until an end-marker write. Readiness waits use server selection
  and awaitable `hello`.
- **Driver.** The root `mongodb` 7.5.0 devDependency. Probe 6 also runs
  `packages/data-model/bin/archive-meta.ts` with the running Node (type
  stripping, Node 24 or later). No new dependency.

## CI

`.depot/workflows/capture-probes.yml` runs probes 1–6 on every image in its
matrix (today the `docker-compose.e2e.yml` pin) on a PR that touches this
directory, the workflow, `docker-compose.e2e.yml`, `package-lock.json` or the
#3046 archive reader probe 6 depends on (`packages/data-model/src/archive/**`,
`packages/data-model/bin/archive-meta.ts`), and on dispatch. No schedule, no secrets, `contents: read` only, only
`actions/checkout` (no persisted credentials) and `actions/setup-node` (no
cache), the hidden-code scan before `npm ci --ignore-scripts`, and the
report into the step summary: the table, then the validated results JSON in
a collapsed block. No artifact carries results, so the step summary is the
only source of the Linux rows: save that JSON and pass it to
`probes:report --in` with the local file to regenerate the evidence doc.
`scripts/ci-workflows.test.mjs` pins all of this.

## Deferred

- **S9, the production `server_version`.** Needs decision D-0 and the drill's
  value-free prelude (#3038). Then add `mongo:<version>@sha256:<digest>` to
  the workflow matrix and re-run probes 1–6.
