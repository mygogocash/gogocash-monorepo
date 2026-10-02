# Change-stream capture probes (plan §14.2-A, #3045)

Probes that measure the change-stream behaviour the migration bridge (#3020)
relies on, on the exact mongod version, before the bridge is built. Results
and what they mean: [docs/migration/phase0-evidence.md](../../../docs/migration/phase0-evidence.md).
Plan: [§14.2-A](../../../docs/migration/zero-loss-plan.md#142-conformance-and-chaos),
[§6.1](../../../docs/migration/zero-loss-plan.md#61-snapshot-point-and-t0),
[§7.1](../../../docs/migration/zero-loss-plan.md#71-apply-algorithm).

| Probe | File                                       | Asserts                                                                                   | Status        |
| ----- | ------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------- |
| 1     | `probe-1-txn-contiguity.probe.mjs`         | A transaction's events share (lsid, txnNumber), are contiguous and one per operation.     | runs          |
| 2     | `probe-2-start-straddle.probe.mjs`         | A transaction straddling `startAtOperationTime` is emitted all or nothing.                | runs          |
| 3     | `probe-3-insertmany-clustertime.probe.mjs` | How insertMany events share a clusterTime; concurrent writers never share one.            | runs          |
| 4     | `probe-4-split-large-event.probe.mjs`      | A > 16 MiB event splits into fragments that reassemble byte-exactly.                      | runs          |
| 5     | `probe-5-expanded-events.probe.mjs`        | Which DDL events `showExpandedEvents` reports, with operationDescription.                  | runs          |
| 6     | (not written)                              | mongodump `--oplog` under load: the archive's oplog bounds cover every missing write.    | deferred (S7) |

Each probe produces its condition and proves it with a negative control (a
multi-entry transaction read from the oplog, BSONObjectTooLarge without the
split stage, writers that really interleaved, a plain stream that still
delivers the window's insert, rename and drop). A control that does not fire
makes the probe FAIL or INCONCLUSIVE, never PASS.

Other files: `harness.mjs` (targets, guards, the raw change-stream reader,
the CLI), `analyze.mjs` (pure analyzers: group contiguity, split reassembly,
straddle classification, clusterTime statistics, the oplog-bound check probe 6
will use), `report.mjs` (the value-free evidence table). Their tests
(`analyze.test.mjs`, `harness.test.mjs`, `report.test.mjs`) need no Mongo and
run in `npm run test:delivery-scripts`. The `*.probe.mjs` files need a replica
set and run only through the harness.

## Run

```bash
# Against an existing replica set on loopback (e.g. after `npm run e2e:up`).
PROBE_MONGO_URI='mongodb://localhost:27017/?replicaSet=rs0&directConnection=true' \
  PROBE_REQUIRE_MONGO=1 npm run probes:capture -- --probes 1-5 --out "${TMPDIR:-/tmp}/capture-probes.json"

# In a fresh container per image (what CI does).
PROBE_IMAGE='mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd' \
  npm run probes:capture -- --fresh-container --probes 1-5 --out "${TMPDIR:-/tmp}/capture-probes.json"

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
initiates `rs0` through the driver. The name is chosen before `docker run`:
a failed run removes the container, and SIGINT or SIGTERM remove it before
the harness exits 130 or 143. It never uses `docker-compose.e2e.yml`, whose
container name, port and volume are fixed.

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
- **Driver.** The root `mongodb` 7.5.0 devDependency. No new dependency.

## CI

`.depot/workflows/capture-probes.yml` runs probes 1–5 on every image in its
matrix (today the `docker-compose.e2e.yml` pin) on a PR that touches this
directory, the workflow, `docker-compose.e2e.yml` or `package-lock.json`, and
on dispatch. No schedule, no secrets, `contents: read` only, only
`actions/checkout` (no persisted credentials) and `actions/setup-node` (no
cache), the hidden-code scan before `npm ci --ignore-scripts`, and the
report into the step summary: the table, then the validated results JSON in
a collapsed block. No artifact carries results, so the step summary is the
only source of the Linux rows: save that JSON and pass it to
`probes:report --in` with the local file to regenerate the evidence doc.
`scripts/ci-workflows.test.mjs` pins all of this.

## Deferred

- **S7, probe 6.** Needs `mongodump` and `mongorestore` on the runner.
  Neither is installed on the machine that produced the first rows, and
  whether the pinned `mongo` image bundles them is UNVERIFIED. Decide between
  the image's tools and database tools 100.17.0 (the producer's version,
  `scripts/backup/Dockerfile`) downloaded with a pinned SHA-256, never the
  drill's unchecked curl. The #3046 archive reader (`@gogocash/data-model`)
  provides the first and last oplog ts; `analyze.mjs` `checkOplogBounds` is
  the bound check, already tested.
- **S9, the production `server_version`.** Needs decision D-0 and the drill's
  value-free prelude (#3038). Then add `mongo:<version>@sha256:<digest>` to
  the workflow matrix and re-run probes 1–6.
