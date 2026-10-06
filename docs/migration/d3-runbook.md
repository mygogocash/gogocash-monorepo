# D3 backfill rehearsal runbook (#3022)

D3 loads one mongodump archive into an empty Postgres 18 target, verifies the
load and records how long both took
([zero-loss plan §6](./zero-loss-plan.md#6-stage-d3-full-backfill-rehearsals--2--3-ew-repeatable)).
The loader is `apps/migration-loader` (`@gogocash/migration-loader`). Every
output holds names, counts, codes, SQLSTATEs, durations and per-run HMAC ids
only, never a document value
([§14.1](./zero-loss-plan.md#141-output-contract)).

**Status.** The loader, the verify suite and the timing harness are proven on
synthetic archives only, on PGlite. No rehearsal has run. Rehearsals 1 and 2
wait for the G1 (#3031), G2 (#2785) and
[decision 6](./zero-loss-plan.md#decision-6) ledger entries, the D0.5 applies
(#3027), [decision 3](./zero-loss-plan.md#decision-3) and an archive taken
after the last apply. Rehearsal 3 also waits for G3 (#3024), G7 (#3035),
[decision 7](./zero-loss-plan.md#decision-7) and a G4 restore-drill PASS no
older than 7 days.

## What one run does

1. **Load** (`migration-loader load`). It reads the archive with the #3046
   reader and takes T0 from the last oplog entry
   ([§6.1](./zero-loss-plan.md#61-snapshot-point-and-t0)). When the archive
   oplog is empty, T0 is the archive key's stamp minus 10 minutes, and every
   loaded parent row gets that start as its `_src_ts`. For each
   document it runs `applyDisposition` (#3164), then `toPg` (#3166), and
   loads the rows with COPY in `_id` order. Uniques and indexes are built
   after the load, from the #3155 deferral list. The first error fails the
   run, and no row is ever skipped. It writes `load-report.json`.
2. **Verify** (`migration-loader verify`). It reads the same archive again,
   applies the same disposition with the same HMAC key and compares the
   result with the loaded rows:
   - **I1**: per namespace, the archive document count against the parent
     table's `count(*)` and the load report. The link-owner and anomaly row
     counts must equal the `toPg` totals.
   - **I2**: every document, 100%, is rebuilt from its rows with `toMongo`
     and compared with the archive bytes under relation v1. A difference is
     reported as a value-free path and a diff kind.
   - **I3**: money exactness, compared with exact decimals
     (`packages/money` exact-decimal), never through a binary float or SQL
     `SUM`. Per value: every money double, int32 and int64 in the archive is
     checked against its numeric cell. A finite double must be its shortest
     round-trip decimal, -0 must be `'0'` with `<column>_neg_zero`, and NaN
     or an infinity must be `'NaN'`, `'Infinity'`, `'-Infinity'` or NULL. A
     value with no cell fails closed as `not-in-numeric`. Each double that is
     not exact at its asset scale must have its
     `sync.money_conversion_anomalies` row with the same `f8_bits`, and every
     other register row fails as `anomaly-extra`. Per sum: the values are
     summed per (document, user, currency as the runtime reads it with
     missing = THB, field), archive minus target, and any group that is not
     0 fails as `sum`. This refines the plan's (user, currency, field)
     groups. Money strings and Decimal128 stay under I2. A structured field's
     money copy is compared per value only.
   - **I6**: the constraint build and the sparse and partial unique counts.
     Every load-report constraint that failed is `build-failed`, and every
     post-load step the plan builds without a PASS entry is `build-missing`.
     For each built unique with a `WHERE` (sparse, partial or both), the
     index must exist on the parent table, unique and valid, with a
     predicate. Its `count(*)` under that predicate must equal the number
     of archive documents the census evaluator
     (`scripts/migration/lib/uniqueness.mjs`) says mongod indexes. Those are
     counted after the disposition, over the documents the load wrote,
     because the target holds disposed rows. A filter the evaluator cannot
     evaluate fails closed as `not-evaluated`. A unique the emitter still
     defers (SKIPPED in the load report) is not compared. The hinted mongod
     count on the restored copy belongs to the census mongod slice (#3029).
   - **I7**: the id sets. An archive id with no row is `missing` (its HMAC
     id); a row with no archive document is `extra` (an HMAC of its key).
   - **orphans**: the census's scan 7 (`scripts/migration/lib/references.mjs`,
     the user-key map) runs over the disposed archive documents the load
     wrote and again over the documents rebuilt from the target, extra rows
     included. For each (namespace, path, relation) the two sides must agree
     on the target collection's status and on references, resolvable,
     matched, orphans, orphan_targets and unresolvable. A difference fails
     as `<relation>:<field>`, and a source on one side only as
     `<relation>:archive-only` or `<relation>:target-only`. An orphan that
     is in the archive and on the target is not a failure. The report
     carries the archive side's totals and `oracle: "census-evaluator"`. No
     mongod is needed, because scan 7 reads only the documents.
   - **anomalies**: the anomaly reconciliation. The census's money rules
     (`scripts/migration/lib/money-rules.mjs`) run over the disposed
     archive documents the load wrote, and their residue buckets are compared
     with `sync.money_conversion_anomalies` per (collection, path,
     residue_class). The buckets count doubles only (`le_1e_7`, `le_1e_6`,
     `gt_1e_6`), and NaN and the infinities count against the rows with a
     NULL `residue_class`. Numeric strings and Decimal128 values are not
     compared, because the register never holds them. On a path where the
     census and `toPg` read every currency at one scale, each class must
     match exactly (founder decision on #3022, 2026-10-04). Some rows are
     read at two scales: a missing, null or unrecognised currency, a case or
     space variant such as `" thb"`, or a market currency such as VND. On a
     path with such rows, each class and the total may differ by at most
     their number, which the report gives as `currency_unjudged`; I3 still
     checks every register row one by one. A money path that the model keeps
     only in its ejson has no register rows by design. Its census counts are
     reported as `untyped`, and a register row on it fails. A difference
     fails as `<class>`, `<class>:unjudged-bound`, `total:unjudged-bound`,
     `non-finite`, `register-only` or `unknown-class`. The report carries
     `oracle: "census-evaluator"` and the counts in `reconciliation`.
   - **frozen-counts**: the counts recorded at load, asserted again at the
     end of the verify ([§6.1](./zero-loss-plan.md#61-snapshot-point-and-t0);
     founder decision on #3022, 2026-10-04, option B). Per loaded namespace
     these must be equal: the load report's `archive_documents` and the
     parent rows it says the load copied, the archive documents the verify
     reads again, the parent table's `count(*)` at verify start (before the
     first document is read), and the parent table's `count(*)` read again
     after the last check. The last one proves that no loaded namespace's
     parent-table row count changed while the verify ran. It does not see an
     UPDATE, a delete balanced by an insert, or a write to any other table (a
     child table, a table of a namespace nothing was loaded from, the
     link-owner table or the anomaly register). A difference fails as
     `load-report`, `load-rows`, `target-start` or `target-end`. With
     `--frozen-counts <file>`, a value-free `{"<db>.<collection>": count}` of
     the archive's raw documents, each loaded namespace must also match the
     file, and a namespace the file names that nothing was loaded from must
     match the archive's own documents in it; a difference fails as
     `frozen-file`. Count a mongod restored from the same archive **without**
     `--oplogReplay`, such as the copy `migration-census.yml` restores (it
     does not replay the oplog, #3029) or one restored with mongosh in
     rehearsal 3's image; when the archive's oplog is empty, either restore
     gives the same counts. A restore with `--oplogReplay` holds the state at
     the dump's end, while the load writes the archive's raw documents and
     the stream replays the dump-window oplog later
     ([§6.1](./zero-loss-plan.md#61-snapshot-point-and-t0)). So any
     namespace written during the dump fails `frozen-file` against a file
     counted on such a restore. A file that is not such an object is refused
     with exit 2. The census already cross-checks each restored collection's
     exact count against the archive's raw documents
     ([the census mongod checks](./census.md#the-mongod-checks-scan-9-and-the-restored-copy),
     blocker `count_mismatch`), and the rehearsal workflow does not change.
     The report carries the compared namespaces and documents in `frozen`.
   - **media** (non-gating): the media-reference report, in which dangling
     references must not increase (founder decision on #3022, 2026-10-04).
     It covers the stored-media fields of the api's
     `STORED_MEDIA_TARGET_SPECS` (`apps/api/scripts/stored-media-targets.ts`),
     which the loader mirrors in `src/media-targets.ts` with a drift test
     against the api, so the loader imports nothing from `apps/api` at run
     time. Each value is classified as the api's `classifyStoredMediaValue`
     classifies it (`empty`, `gcs`, `local`, `drive_id`, `other`), with a
     canonical R2 ref split out of `other` as `r2`: a URL under
     `https://media.gogocash.co/` whose object key has no backslash and no
     `.` or `..` segment. Dangling means anything but `empty` and `r2`, so a
     `media-staging.gogocash.co` URL counts as `other`. The kinds are counted
     per (namespace, field) over the disposed archive documents the load
     wrote and over the documents rebuilt from the target. A field fails as
     `dangling-increase` when the target has more dangling values than the
     archive. With `--previous-verify <verify-report.json>` from the previous
     rehearsal, it also fails as `dangling-increase:previous` when the target
     has more than that report's target. The check is `gating: false`: it
     never changes the verify's result or exit code, the rehearsal record
     prints it but leaves it out of the clean decision, and it is never
     SKIPPED. Whether each R2 object exists is not checked, because that
     needs a media-bucket list credential (a founder step). The report
     carries the per-field counts in `media`.

   No check is SKIPPED. It writes `verify-report.json`. Exit 0 means every
   gating check passed.

3. **Record** (`migration-loader runbook`). It renders the rehearsal record
   from both reports, with a Gating column for the verify checks and a line
   for the non-gating media report. It refuses to render without T_etl and
   T_verify.

## Ledger entries the workflow requires

The rehearsal workflow refuses to run until each step id below has a signed
`PASS` entry in [the ledger](./ledger/README.md) at the pinned main SHA. It
checks this before it installs anything or fetches an archive.

| Step id                        | Gate or decision                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `g1-processor-transfer-update` | G1 (#3031): the processor and transfer update is published, and the notice lists Depot               |
| `g2-branch-protection`         | G2 (#2785): actions 1–5 done, including GitHub Team and branch protection on main                    |
| `decision-6-relation-v1`       | [Decision 6](./zero-loss-plan.md#decision-6): the founder signs relation v1, the equivalence I2 uses |

The step ids are proposals until the founder records the entries. If an entry
is recorded under another id, change `LEDGER_STEP_IDS` in the workflow and
this table in the same reviewed PR (UNVERIFIED: the final ids).

## Timing record

Plan §6 step 4 sets one budget everywhere:
**T_etl + T_verify ≤ 1/3 of the freeze window**. Both routes use a 30-minute
window, so the budget is **10 min (600000 ms)**. The rehearsal record prints
these fields; copy them here after each run.

| Field                     | Meaning                                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| T_etl                     | `load-report.json` `timings.t_etl_ms`: from the first archive byte to the last post-load constraint step |
| T_verify                  | `verify-report.json` `timings.t_verify_ms`: the whole verify run                                         |
| T_etl + T_verify          | The sum the budget judges                                                                                |
| Budget                    | `floor(freeze window / 3)`: 10 min for a 30-minute window                                                |
| Budget result             | `PASS` when the sum is at most the budget, otherwise `FAIL`                                              |
| Branch creation time (S5) | Rehearsal 3 only: how long the restored rehearsal branch took to become usable (spike S5)                |
| Budget evidence           | `no` for `pglite-synthetic` runs: PGlite timings are never evidence for the budget                       |

| Rehearsal | Date | Archive key | Target kind | T_etl | T_verify | Sum | Budget result | Branch creation (S5) | Clean |
| --------- | ---- | ----------- | ----------- | ----- | -------- | --- | ------------- | -------------------- | ----- |
| 1         |      |             |             |       |          |     |               | n/a                  |       |
| 2         |      |             |             |       |          |     |               | n/a                  |       |
| 3         |      |             |             |       |          |     |               |                      |       |

### Synthetic timing (early feasibility only)

Plan §6 asks for an early measurement against the budget on synthetic data.
The harness generates users-, usermycashbacks- and withdraws-shaped documents
from a fixed seed, streams them as a mongodump archive and never holds the
archive in memory:

```sh
node apps/migration-loader/bench/d3-timing.ts --docs 2000 --target pglite --out <new empty dir outside the repo>
```

The roughly 1.5M-document run is manual and never runs in CI (with `CI`
set, more than 20,000 documents is refused). On PGlite its record says
`pglite-synthetic` and is not budget evidence; PGlite also holds the whole
database in memory, so the full-size run needs `--target psql`. The
feasibility number comes from `--target psql` against a local postgres 18
(builtin C.UTF-8) with synthetic data only. Not measured yet.

| Run (not budget evidence)      | Documents | T_etl | T_verify | Sum    |
| ------------------------------ | --------- | ----- | -------- | ------ |
| PGlite, one laptop, 2026-10-03 | 50,000    | 4.8 s | 5.8 s    | 10.6 s |

## Rehearsals 1 and 2: the Depot workflow

Rehearsals 1 and 2 run in `.depot/workflows/migration-rehearsal.yml`. It loads
into an ephemeral postgres 18 container with no network, inside the Depot job.
Depot never connects to `gogocash-prod`.

**Order.** Rehearsal 1, then rehearsal 2, each on the newest archive taken
after the last D0.5 apply ([§3.1](./zero-loss-plan.md#31-stage-d05-sensitive-field-disposition-gate-1--gate-2-before-full-snapshot-d2-d3-and-d4)).
Rehearsal 3 runs only after two clean Depot rehearsals.

**Dispatch** from `main` only, with these inputs:

| Input         | Value                                                                                |
| ------------- | ------------------------------------------------------------------------------------ |
| `archive_key` | The archive's exact key, `mongo/railway-<YYYY-MM-DDTHHMMSSZ>.archive.gz`             |
| `main_sha`    | The full 40-hex SHA of the main commit to run                                        |
| `ledger_ack`  | Typed exactly `G1 G2 decision-6 ledgered`, once the three ledger entries above exist |
| `rehearsal`   | `1` or `2`: the rehearsal this run records. Rehearsal 3 never runs here              |

The job runs these steps in order, and the order is the control
([§2.3](./zero-loss-plan.md#23-where-things-run-control-surfaces)):

1. Guard the dispatch inputs: main ref, the typed ack, a 40-hex SHA, the
   archive key pattern and a rehearsal of 1 or 2. Inputs reach scripts only
   through the environment.
2. Check out the pinned main SHA, prove it is on main, and prove its ledger
   matches main's.
3. Scan every branch for hidden code and verify lane commit provenance.
4. Require the signed G1, G2 and decision-6 ledger entries.
5. Switch to the repository's `packageManager` npm (12.0.1), installed from
   the runner's temporary directory outside the checkout and checked with
   `npm --version`, because which packages `--omit=dev` keeps is npm's own
   decision. Then install the loader workspaces
   (`@gogocash/migration-loader`, `@gogocash/data-model` and
   `@gogocash/db`) with `npm ci --ignore-scripts --omit=dev`, before any
   archive is on disk, and run
   `node scripts/migration/install-closure.mjs` with the same `--workspace`
   names. That check derives the expected closure from
   `package-lock.json`, using the root `.npmrc` setting
   `legacy-peer-deps=true` and npm's `os`, `cpu` and `libc` rules, and
   compares it with `node_modules/.package-lock.json` by path and version. It
   fails on any extra, missing or version-drifted package, on any denied
   package (`@electric-sql/pglite`, `typescript`, `vitest`, `vite`, `jest`,
   `ts-node` and `tsx`), matched by folder name and by the real package name
   that the lockfiles record for an npm alias, and on any installed package
   that declares install scripts.

   The closure is wider than what the loader needs at runtime, which is `pg`
   (decision 17), `bson` and `ajv` with their dependencies. The rest are
   packages that the workspaces' devDependencies reach and that other
   workspaces use at runtime, so the lockfile does not mark them dev and
   `--omit=dev` keeps them: `@types/pg`, which also brings `@types/node` and
   `undici-types`, then `postcss`, `lightningcss` with its platform binary,
   `tinyglobby`, `magic-string` and similar build tooling, and the `mongodb`
   driver with its dependencies (a data-model devDependency for its rs0 tier,
   #3046). The closure is 50 packages on darwin-arm64 and 51 on linux-x64. On linux-x64 npm installs
   both `lightningcss-linux-x64-gnu` and `lightningcss-linux-x64-musl`,
   because the lockfile records no `libc` for either.

6. Check the loader arguments at the pinned SHA (`load --check-args`), with a
   per-run disposition HMAC key. This applies the archive-age rule before any
   fetch.
7. Fetch the archive and verify its checksum. This is the only step that sees
   the read-only backup credentials.
8. Start postgres 18 with no network, builtin C.UTF-8.
9. Load, verify, write the rehearsal record and upload the value-free
   reports (kept 7 days). The loader's spool, which holds disposed rows in
   plaintext, lives under the archive's work directory (`TMPDIR`).
10. If the load or the verify reported FAIL, fail the job after the upload.
11. Always remove the container and its volumes, and shred the archive, the
    spool and the HMAC key.

A load or verify that reports FAIL (exit 1) still wrote its value-free
report: the job records the exit code, skips what needs a PASS (the verify
needs a PASS load), uploads the reports and then fails. Any other failed
step stops the job. Re-dispatch only after the cause is fixed on main, with
a new `main_sha`.

## Rehearsal 3: a PlanetScale branch (Amendment A1)

Rehearsal 3 runs in the private `migration-loader` Railway service
([§2.3](./zero-loss-plan.md#23-where-things-run-control-surfaces)). Under
[Amendment A1](./approved-program.md#amendment-a1) it loads into a
`rehearsal-<date>` branch of `gogocash-prod` on PlanetScale Postgres 18, not a
Neon branch. Every step marked **Founder** happens outside any agent, and no
agent or MCP server ever gets access to the branch.

1. **Founder: create the branch.** Create `rehearsal-<date>` restored from a
   backup of `gogocash-prod`. A restored branch has the parent's schema and
   data and inherits its cluster size unless another size is chosen. Record
   how long it took to become usable, in milliseconds; this is the branch
   creation time for spike S5. UNVERIFIED: the creation time (spike S5).
   UNVERIFIED: whether PlanetScale enforces a native branch expiry, so the
   daily age check in step 7 is the control.
2. **CREATE EXTENSION first.** A restored branch does not carry extensions.
   The loader runs `CREATE EXTENSION IF NOT EXISTS` for each extension its
   plan needs before any DDL. The list is `pg_trgm` today, for the
   `involve_shops` text index; it is verified available on PlanetScale
   Postgres 18.6 (A1.10), and the D1 exit record is in
   [data-contracts.md](./data-contracts.md#extensions-d1-exit-3026).
   UNVERIFIED: whether `etl_loader` may create it on the branch (spike S7);
   a refused CREATE EXTENSION fails the load before any table exists. A
   target that already holds any planned table is refused
   (`target-not-empty`).
3. **Founder: set the passwords.** A restore resets role passwords. Set the
   `etl_loader` and `verify_ro` passwords on the branch from your own terminal
   or the console, never through an agent, chat or a command argument. Store
   them only as `migration-loader` service variables, scoped to this one
   branch. The service holds exactly one rehearsal branch's credentials at a
   time. UNVERIFIED: whether `verify_ro` can read the loaded tables before
   the D1 final grants land (#3026).
4. **Check the image's ledger.** The image copies `docs/migration/ledger`
   when it is built, and the loader's archive rule reads that copy, so an
   apply ledgered after the build is invisible to it. Run only an image
   built from a main SHA whose `docs/migration/ledger` equals main's at run
   time (the Depot workflow proves the same of its checkout). If the ledger
   changed on main after the build, rebuild with
   `depot bake migration-loader` and repin the service. Record the image
   digest and its source SHA in the rehearsal's ledger entry.
5. **Run the loader** in the service: `load` as `etl_loader`, then `verify`
   as `verify_ro`, then `runbook` with `--rehearsal 3`,
   `--target-kind planetscale-branch` and `--branch-create-ms` set to the
   time from step 1. The connection comes from the libpq environment only,
   with `PGSSLMODE=verify-full` for a TCP host. UNVERIFIED: the CA bundle the
   branch presents.
6. **Record** the timings in the table above and attach the value-free
   reports to the rehearsal's ledger entry.
7. **Daily age check.** Any `rehearsal-*` branch older than 7 days fails
   the check. It replaces the plan's check for a missing `expires_at`
   (Amendment A1, Branches row). The checker is
   `scripts/migration/rehearsal-branch-age.mjs`: a value-free JSON list of
   `{ name, created_at }` (ISO UTC) and a frozen `--now`. It prints names
   and ages only. `--live` exits 4 because the PlanetScale branch-list API
   is UNVERIFIED (G3 / spike S5) and no request is made. The scheduled live
   run waits until the founder records the branch-list source at G3.
   `.depot/workflows/rehearsal-branch-age.yml` is dispatch-only and runs
   that refusal. Until then, run the checker by hand on a listing
   (`--branches-file`).
8. **Founder: delete the branch and the credentials.** Delete the branch,
   remove the `etl_loader` and `verify_ro` service variables, and record the
   deletion in the ledger. Do this after every rehearsal 3, clean or not.

## Done when

**3 consecutive clean rehearsals**, with this page's timing record filled
from their rehearsal records (plan §6 step 5). A rehearsal is clean when the
load and every constraint step pass and every gating verify check passes; a
SKIPPED check is not clean. The non-gating media report is printed and left
out of the decision. A failed rehearsal resets the count. The budget is judged separately for the route
decision ([§13a](./zero-loss-plan.md#13a-route-decision-criteria-decided-at-the-d3-exit)
criterion 1).

## UNVERIFIED items

- The ledger step ids `g1-processor-transfer-update`, `g2-branch-protection`
  and `decision-6-relation-v1` are proposals until the founder records them.
- The production archive's mongod version against the image's mongod 8.0.28.
- PlanetScale branch creation time (spike S5) and native branch expiry.
- Whether `verify_ro` can read the loaded tables before #3026's grants.
- The CA bundle for `PGSSLMODE=verify-full` on a PlanetScale branch.
- The scheduled live rehearsal-branch age run waits until the founder
  records the branch-list source at G3 (step 7). `--live` makes no request.
- Whether the 10-minute budget is feasible at about 1.5M documents. No
  postgres 18 synthetic run has been recorded.
