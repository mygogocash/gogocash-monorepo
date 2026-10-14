# D4-P checklist: create `gogocash-preview` on PlanetScale Postgres 18

Stage D4-P ([zero-loss plan §7.6](./zero-loss-plan.md#76-d4-p-preview-first-run-before-any-production-collmod-or-oplog-gate-2))
runs the whole live mirror on preview before any production collMod or oplog
Gate 2. Its target is `gogocash-preview`, which
[Amendment A1](./approved-program.md#amendment-a1) / [A1.10](./approved-program.md#amendment-a110) makes a PlanetScale Postgres
18 database (A1.8, #3014). This checklist covers what #3014 can draft now: the
founder steps that create the preview database and apply the production role
manifest, the preview Railway service plan as text, the preview-data
provenance decision, and the local workload proof. It follows the production
[G3 checklist](./g3-checklist.md) wherever the two match.

The founder runs every step. The agent drafted this checklist and holds no
PlanetScale role. Steps 3, 6 and 7 were run on 2026-10-07 (ledger
[`d4p-create-preview-database`](./ledger/entries/2026-10-07-d4p-create-preview-database.md),
PRs #3380, #3381, #3382). Step 8 (live `roles:diff` on a `--print-query`
snapshot) is still open, so that entry's `result` stays `PENDING-FOUNDER`.
K-D4 was required before create and is still not done — see the open
conflict under Preconditions.

## 0. CLI status

- A command counts as verified only when it appears in this repository's code
  or tests. Every other command is UNVERIFIED: run its `--help` first and
  record the exact command you used in the ledger.
- `pscale` is not installed where this checklist was written, and neither are
  `psql`, `mongosh` or `neonctl`. The PlanetScale Console is the default path
  for every PlanetScale step.
- If you use `pscale`, each command sits in a fenced block that says
  UNVERIFIED, after `pscale --version` and the matching `--help`. Flags are
  placeholders such as `<flags from --help: ...>`, never facts.
  `npm run check:links` fails any fenced block in `docs/migration` that runs
  `pscale` or `neonctl` without the word UNVERIFIED (rule `vendor-cli`).

## 1. Leak warning (read first)

A preview database password is still a credential: it writes to the mirror
under test, and preview is the one database that
[decision 2](./zero-loss-plan.md#decision-2) would let an agent tool reach. The
rules of [CLAUDE.md §8](../../CLAUDE.md) apply in full.

- Any command or Console page that prints a password or a connection string
  goes to the password manager or to a protected file, never to the terminal,
  a chat, a ticket, a screenshot or the ledger. For a command, redirect its
  output so it never reaches the screen:

  ```sh
  # UNVERIFIED: replace the placeholder with the command you verified.
  ( umask 077; set +x; <command that prints a credential> > "$HOME/.d4p-credential.tmp" )
  # Move the value into the password manager, then:
  rm -f "$HOME/.d4p-credential.tmp"
  ```

  Deleting the file is not forensic erasure on an SSD; the password manager is
  the only lasting copy.

- Never put a password in a command argument, a conninfo string, a URL, an
  exported environment variable or shell history. Let psql prompt for it.
- If a credential is shown, pasted or logged anywhere else, treat it as
  compromised: rotate it and record only that it was rotated.
- The only database output that becomes evidence is the value-free role
  snapshot and diff in step 8.

## 2. Preconditions

- [x] G1 (#3031) is ledgered PASS with the database vendor's DPA
      ([A1.6](./approved-program.md#a16-pdpa)), **or** W-1
      (`w-1-synthetic-only-preview-waiver`) is ledgered PASS for
      synthetic-only preview ([A1.13](./approved-program.md#amendment-a113)).
      Plan §7.6 gates D4-P on G1 and G2, with W-1 as the preview alternative.
      Production and any real customer data still require G1.
      **Done for preview:** W-1 PASS
      ([`2026-10-07-w-1-synthetic-only-preview-waiver`](./ledger/entries/2026-10-07-w-1-synthetic-only-preview-waiver.md)).
- [x] G2 (#2785) is ledgered PASS, **or** the same W-1 PASS covers this
      preview path. The [P0 hard gate](./approved-program.md#p0-hard-gate)
      still requires G2 / [H0 step 3](./approved-program.md#h0-step-3) for
      production credentials. A W-1 PASS never unlocks a production
      credential or a production Mongo dump.
      **Done for preview:** same W-1 PASS.
- [ ] [Decision 2](./zero-loss-plan.md#decision-2) / **K-D4** is founder-owned
      and pending ([A1.14](./approved-program.md#amendment-a114),
      `d4p-preview-decisions`). The founder scopes or disconnects the MCP
      connectors. Either no PlanetScale MCP at all, or one that can reach
      `gogocash-preview` and nothing else. In a new agent session, list the
      connected MCP servers and their tools. Ledger the server names, and
      whether any tool can create, delete or reach a database other than
      `gogocash-preview`. No agent touches production-derived data either
      way.
      **Open conflict (needs founder decision):** the checklist and
      `d4p-preview-decisions` required K-D4 before `gogocash-preview` is
      created. The database now exists (step 3, 2026-10-07) and K-D4 is
      still not done. Do not resolve this silently. K-D4 remains required
      before any production access and before any agent tool may reach
      production-derived data. Record the decision (complete K-D4 now,
      accept the ordering breach for synthetic preview only, or another
      founder path) in a ledger entry.
- [ ] G7 (#3035) is recorded before any Railway service in step 10 is
      created. The database itself is not a Railway service, so G7 does not
      block steps 3 to 9.
- [x] The provisioning and billing route is decided
      ([A1.7](./approved-program.md#a17-open-decision-g3)): Cloudflare-billed
      or a direct PlanetScale account. A1.7 decides it at G3. If this
      checklist runs first, the recommendation is to decide it here and have
      G3 follow the same route unless its ledger entry says why not.
      **Done for preview:** Cloudflare-billed
      ([`d4p-create-preview-database`](./ledger/entries/2026-10-07-d4p-create-preview-database.md)).
- [x] The cluster size is chosen (decision brief below) and recorded in the
      ledger entry. **K-D2** (2026-10-07 16:59 ICT) picks Option B: PS-5
      single node, Postgres 18, AWS ap-southeast-1. Recorded in
      `d4p-preview-decisions` ([A1.15](./approved-program.md#amendment-a115)).
      The D4-P exit failover drill needs HA, so resize preview to cluster A
      before that drill.

### Decision brief: preview cluster size

- **Recommended:** PS-5 HA, the A1.5 recommendation.
- **Expected output:** preview starts as the cheapest mirror. Failover is
  not rehearsed until preview is resized to HA (cluster A).
- **Main trade-off:** $10/mo less than HA; cannot rehearse failover on a
  single node.
- **Decision:** Option B (K-D2, 2026-10-07 16:59 ICT). Ledger
  `d4p-preview-decisions`. Resize to cluster A before the D4-P exit
  failover drill.

| Option          | Cluster                         | Monthly list | Expected output                           | Main trade-off                                                       |
| --------------- | ------------------------------- | ------------ | ----------------------------------------- | -------------------------------------------------------------------- |
| A (recommended) | PS-5 HA: primary + two replicas | $15          | Failover is rehearsed on preview          | Costs $10/mo more                                                    |
| B               | PS-5 single node                | $5           | The cheapest preview that runs the mirror | Cannot rehearse a failover until resized to HA (A) |

Source: [A1.5](./approved-program.md#a15-revised-cost-rows-monthly-list-prices-2026-10-02-replace-with-p0-invoices).
Reversibility: a size change is an explicit resize that terminates
connections (A1.3, Sizing changes row). Whether a single node can be resized
to HA in place is UNVERIFIED.

## 3. Create the database

Use the Console of the route chosen in step 2.

| Setting       | Value                                                                                                                    | Source                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Name          | `gogocash-preview`                                                                                                       | Zero-loss plan §7.6, Target                                                                          |
| Engine        | Postgres                                                                                                                 | Amendment A1                                                                                         |
| Major version | **18** (PlanetScale create-screen default **18.6**). Do not select 17. There is no in-place major upgrade. | [A1.3](./approved-program.md#a13-mapping-neon-assumption-to-planetscale-postgres), Version row; [A1.10](./approved-program.md#amendment-a110) |
| Region        | AWS ap-southeast-1 (Singapore)                                                                                           | A1.3, Region row                                                                                     |
| Cluster       | PS-5 single node (K-D2)                                                                                                  | A1.5; `d4p-preview-decisions`                                                                        |

- [x] Record the SKU and its monthly list price against the A1.5 preview row.
      **Done 2026-10-07:** PS-5 single node, Cloudflare-billed route
      ([`d4p-create-preview-database`](./ledger/entries/2026-10-07-d4p-create-preview-database.md),
      #3380).
- [x] Do not create a branch, a service token or a password for any role other
      than the default `postgres` role at this step.
      **Done 2026-10-07:** create used the default `postgres` role only
      (same ledger entry).

If you use `pscale` instead of the Console, sign in the way its `--help`
documents (never with a token in an argument), and apply the leak warning to
any output that carries a credential:

```sh
# UNVERIFIED: pscale is not installed where this checklist was written. Read
# the help output first and replace each placeholder with a documented flag.
pscale --version
pscale --help
pscale database create --help
pscale database create gogocash-preview <flags from --help: engine Postgres, major version 18, region aws-ap-southeast-1, cluster PS-5 single node>
```

## 4. Administrators and branch deletion rights

- [ ] Record how many organization and database administrators exist. Only
      they can delete a production branch (A1.3, Branch protection row:
      verified). Names go to the private risk register, not the ledger.
- [ ] Record whether the preview database's default branch is a production
      branch, and whether it can be protected beyond the administrator-only
      deletion rule. Both are **UNVERIFIED**. If it is not a production
      branch, record who can delete it.
- [ ] Record that the member list holds no agent or automation identity. The
      agent holds no PlanetScale role, service token or database password.
- [ ] Create no service token here. The compare token (A1.3, Compare key row)
      comes with the compare service (#3017).

## 5. The default `postgres` role is break-glass only

The provider creates a default `postgres` role (A1.3, Roles row). No service
ever connects as it.

- [ ] Store its credential in the password manager as break-glass, following
      the leak warning. Whether the Console shows it once or on demand is
      UNVERIFIED.
- [ ] Record who can open that entry.

## 6. Connect with TLS verification

Use the direct port, 5432 (A1.3, Endpoint and Long job rows). The conninfo
string carries no password, so psql prompts for it:

```sh
# UNVERIFIED (psql is not run anywhere in this repository): check psql --version
# (libpq 16 or later for sslrootcert=system) and psql --help first.
PGCONN='host=<host> port=5432 dbname=<database> user=postgres sslmode=verify-full sslrootcert=system'
psql "$PGCONN" -X -c 'SHOW server_version;'
```

- [x] Record the point release that `SHOW server_version` prints (18.x).
      **Done 2026-10-07:** `18.6 (Debian 18.6-1.pgdg12+2)`
      ([`d4p-create-preview-database`](./ledger/entries/2026-10-07-d4p-create-preview-database.md)).
- [x] `sslmode=verify-full` must succeed. Whether PlanetScale's server
      certificate verifies against the system trust store is UNVERIFIED; if it
      does not, use the CA file PlanetScale documents, never a weaker sslmode.
      **Done 2026-10-07:** `sslmode=verify-full sslrootcert=system` on the
      direct port 5432 (same ledger entry).

## 7. Apply the role manifest

Preview applies [`packages/db/roles/roles.sql`](../../packages/db/roles/roles.sql)
(#3151), the same manifest as production, so preview runs the production role
set. The file names no database, so it applies to preview unchanged. It
creates **18 roles** (the five per-Worker roles, `bridge_rw`, the
reverse-mirror consumer `bridge_reverse`, the NOLOGIN function owner
`mirror_fn_owner`, the NOLOGIN admin read-model function owner
`admin_fn_owner` from W1 S4a, the NOLOGIN owner of the customer-api read
functions from W1 S4b, `shadow_ro`, `ops_ro`, the NOLOGIN break-glass role
`ops_break_glass`, `etl_loader`, `verify_ro`, `backup_ro`, the erasure /
I9 role `erasure_orchestrator` from #3398, and the NOLOGIN group
`domain_usage`) and the eight D1 draft schemas plus `raw` and `sync`; it
grants `bridge_rw` and `erasure_orchestrator` table and column privileges
when those objects exist, and sets no password. `etl_loader` has USAGE only;
the D4-P load opens CREATE for the load window with
[`etl-load-open.sql`](../../packages/db/roles/etl-load-open.sql) /
[`etl-load-defaults.sql`](../../packages/db/roles/etl-load-defaults.sql) and
closes it with [`etl-load-close.sql`](../../packages/db/roles/etl-load-close.sql),
then re-applies `roles.sql` ([run runbook §5](./d4p-run-runbook.md#5-the-load-gate-2)).
[G3 step 5](./g3-checklist.md#5-apply-the-role-manifest) lists what each
role is for.

**Read-model owners (W1 S4a and S4b, applied in W1 S5).** After `roles.sql`,
apply [`admin-definer-owner.sql`](../../packages/db/roles/admin-definer-owner.sql),
which hands both read models' SECURITY DEFINER functions to their owners:
the admin read model's to `admin_fn_owner`, and the W1 S4b read functions
that `customer_rw` calls to their own NOLOGIN owner
([G3 step 5](./g3-checklist.md#5-apply-the-role-manifest) names it). It skips
a function that does not exist yet, so run it after every draft DDL file,
then check every function's `proowner`. Upgrade the bridge's schema first:
the admin owner's grant names `sync.checkpoint.caught_up_at`, and `roles.sql`
stops with 42703 on a checkpoint table without it.

**Re-sync before step 8 (after #3398).** If preview was created before the
16th role landed, re-apply
`apps/sync-bridge/src/state/sync-schema.sql` first (so existence-guarded
grants have objects), then `packages/db/roles/roles.sql`, then run step 8.
The founder runbook §2 has the exact commands.
[Decisions entry](./ledger/entries/2026-10-08-founder-delegated-decisions.md):
`roles:diff` PASS must hold **before any load**.

```sh
# UNVERIFIED psql flags; run from the repository root at the reviewed commit.
psql "$PGCONN" -X -v ON_ERROR_STOP=1 -f apps/sync-bridge/src/state/sync-schema.sql
psql "$PGCONN" -X -v ON_ERROR_STOP=1 -f packages/db/roles/roles.sql
```

- [x] Record the commit you applied. The role diff's `--json` report in step 8
      carries the manifest's SHA-256 (`inputs.manifest_sha256`).
      **Done 2026-10-07 (15-role manifest):** `roles.sql` blob
      `45394420b4807decaa02f37947544f7ce9bf834f`, then sync-schema and
      control-schema, then `roles.sql` again
      ([`d4p-create-preview-database`](./ledger/entries/2026-10-07-d4p-create-preview-database.md),
      #3380). Load-window CREATE companions landed in #3381.
      **Re-sync required before step 8 PASS:** after #3398, re-apply
      sync-schema then today's `roles.sql` (16 roles) as above; founder
      runbook §2.
- [x] Set no password. Each login role stays unusable until its preview
      service exists and its credential is issued through the secure
      workflow: `bridge_rw` with the sync bridge (#3020), `bridge_reverse`
      with the reverse-mirror wiring (#3016), `verify_ro` with the
      compare service (#3017), `ops_ro` with ops-run (#3042), `etl_loader`
      with the migration loader (#3022) and `erasure_orchestrator` with I9
      replay (#3390 / #3398).
      **Done 2026-10-07:** no passwords set (same ledger entry).
- [x] Until D1 final (#3026), the PostgreSQL 18 default grants stay in place
      (CONNECT and TEMPORARY on the database, USAGE on the default schema). The
      manifest header says why; no step here revokes them.
      **Done 2026-10-07:** defaults left in place (same ledger entry).

## 8. Snapshot the roles and diff them against the manifest

`npm run roles:diff -w @gogocash/db`
([`packages/db/src/cli/role-diff.ts`](../../packages/db/src/cli/role-diff.ts))
never connects to a database. It prints the snapshot query, and it compares a
snapshot with `roles.sql` and the allowlist
[`packages/db/roles/provider-roles.json`](../../packages/db/roles/provider-roles.json)
(target `planetscale-postgres-18`, the same for preview and production).
Run this **after** step 7's re-sync and **before any load** (decisions
entry). The digest `35621f87297e1dd4` in
[`g6-plan.lock.json`](./g6-plan.lock.json) is the Mongo G6 role-plan digest,
not a `roles:diff` output.

```sh
# From the repository root. Only the psql line is UNVERIFIED.
npm run --silent roles:diff -w @gogocash/db -- --print-query > "$TMPDIR/d4p-role-snapshot.sql"
psql "$PGCONN" -X -At -f "$TMPDIR/d4p-role-snapshot.sql" > "$TMPDIR/d4p-role-snapshot.json"
npm run --silent roles:diff -w @gogocash/db -- --snapshot "$TMPDIR/d4p-role-snapshot.json"
npm run --silent roles:diff -w @gogocash/db -- --snapshot "$TMPDIR/d4p-role-snapshot.json" --json > "$TMPDIR/d4p-role-diff.json"
```

Paths given to `roles:diff` resolve from `packages/db`, so pass absolute paths.

| Exit | Meaning                                                                                                                                         |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | PASS: every manifest role, attribute, membership and privilege matches (deferred privileges for absent objects or unapplied `pg_catalog` grants are accepted), and every other role is allowlisted |
| 1    | FAIL: a missing or extra role, an attribute drift, a missing/extra/changed membership, or a missing/extra/changed privilege                     |
| 2    | Bad input: an unreadable manifest, allowlist or snapshot, or a snapshot with a key the query never selects                                      |

- [ ] The result must be PASS. A role created in the Console, or any role the
      allowlist does not name, fails the diff by design. Expect 16 manifest
      roles, including `erasure_orchestrator`.
- [ ] A PASS covers roles, attributes, memberships **and** privileges. A
      missing grant whose object is absent from the snapshot (or a
      `pg_catalog` grant the applying role cannot make) is deferred, not
      FAIL. The ledger entry may note deferred counts.
- [ ] On FAIL, fix the database, not the evidence, then snapshot again.
- [ ] Keep the snapshot and the `--json` report in the private evidence
      bucket. Both are value-free, but they describe a live database.

## 9. Record the preview A1.7 facts

| Item                                          | Status                                                                                          |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Major version (18) and point release          | From step 6                                                                                     |
| Backup schedule and the resulting PITR window | Default: 2 days (verified). Preview keeps the default unless the founder records a reason       |
| How and when updates are applied              | UNVERIFIED. Maintenance windows are currently disabled for Postgres; image updates are optional |
| Branch protection beyond administrator-only   | UNVERIFIED (step 4)                                                                             |
| IP restrictions                               | Preview: none (founder decision, #3382 ledger). Production IP decision deferred to G3. |

- [x] IP restrictions: use the options of
      [G3 step 8](./g3-checklist.md#8-decision-ip-restrictions). The
      recommendation is the same: a per-role rule that limits `postgres` to
      the founder's admin network if the Console offers per-role rules on this
      route, otherwise none, revisited at the first service credential. Record
      the option chosen, and why, in the ledger entry.
      **Done for preview (2026-10-07):** no IP restriction by founder
      decision (synthetic data only under W-1), recorded in
      [`d4p-create-preview-database`](./ledger/entries/2026-10-07-d4p-create-preview-database.md)
      (#3382). Production IP restriction is decided separately at G3.

## 10. Preview Railway service plan (text only)

Nothing in this section is created. Each service waits for G7 (#3035) and,
where one exists, for its own issue, and follows the private-service rules of
[plan §2.3](./zero-loss-plan.md#23-where-things-run-control-surfaces):
digest-pinned images built by Depot from a provenance-checked main SHA,
private networking only with no generated domain, and watchPatterns and branch
auto-deploy off. Credentials are listed by name only.

| Service                    | Purpose                                                                                                | Issue                   | Credentials (names only)                                                                                                                                                                                                                       | Sleep                                                       | Schedule                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------- |
| `sync-bridge-preview`      | The forward change-stream mirror from mongo-preview into `gogocash-preview`                            | #3020                   | A mongo-preview principal with the `bridge_cdc` role (after the preview G6 split, #3015); `bridge_rw`; `SYNC_BRIDGE_DEADMAN_URL`                                                                                                               | Off: the dead-man pings every 60 s                          | Always on                               |
| `compare-preview`          | The exact nightly compare of plan §7.4 against a restore point                                         | #3017                   | An R2 read-only key for the preview archive bucket; `verify_ro`; a PlanetScale service token limited to `gogocash-preview` (A1.3, Compare key row: UNVERIFIED)                                                                                 | Decided with #3017                                          | Nightly, after the preview backup       |
| `ops-run-preview`          | Gate-2 steps on preview: the collMod, image and retention steps, by `railway ssh`                      | #3042                   | `OPS_RUN_MONGO_URI` (its principal is ops-run open decision 3); `ops_ro`                                                                                                                                                                       | Off, so `railway ssh` finds a running container             | On demand                               |
| `migration-loader-preview` | The D4-P seeding load and every preview re-seed (plan §2.3)                                            | #3022 builds the loader | An R2 read-only key for the preview archive bucket; `etl_loader`                                                                                                                                                                               | May sleep between loads (UNVERIFIED for a one-shot service) | On demand                               |
| `mongo-backup-preview`     | The preview archive source: the seeding archive (plan §6.1, T0) and the nightly compare archive (§7.4) | None: no issue owns it  | `MONGO_BACKUP_URI` (a backup-role principal on mongo-preview); `MONGO_BACKUP_R2_ACCOUNT_ID`, `MONGO_BACKUP_R2_ACCESS_KEY_ID`, `MONGO_BACKUP_R2_SECRET_ACCESS_KEY` and `MONGO_BACKUP_R2_BUCKET` for a preview-only bucket; `BACKUP_DEADMAN_URL` | Not applicable (cron)                                       | Nightly, like production `mongo-backup` |

Open items the founder records before D4-P starts:

- [ ] **`gogocash-api-preview` sleep contradiction.**
      [`apps/api/railway.preview.json`](../../apps/api/railway.preview.json)
      line 17 sets `sleepApplication` to true, but the drift contract in
      [`scripts/railway-config-drift.mjs`](../../scripts/railway-config-drift.mjs)
      (lines 12-29) maps `gogocash-api-preview` to `apps/api/railway.json`,
      where line 17 is false. Which file the live service uses is UNVERIFIED.
      Plan §7.6 needs sleep off on the preview API; record the live setting
      and the config path the service reads, and fix the file that is wrong in
      a separate PR.
- [ ] **mongo-preview sleep.** The repository holds no config-as-code for
      mongo-preview, so its sleep setting is known only from the dashboard.
      Plan §7.6 needs it off; record it.
- [ ] **mongo-preview topology and version.** Change streams need a replica
      set, and [the replica-set runbook](../railway-mongo-replica-set.md)
      records rs0 conversions for dev and staging only. Run a value-free check
      and ledger only the version, the set name, a member count and
      booleans:

  ```sh
  # UNVERIFIED: whether the mongo-preview image ships mongosh, and how
  # railway ssh quotes its argument, are unconfirmed. The script prints no
  # host, no address and no document. Never print hello().hosts or me.
  railway ssh --environment preview --service mongo-preview -- \
    'mongosh --quiet --eval "const h = db.hello(); let auth = false; try { db.adminCommand({ listDatabases: 1, nameOnly: true }) } catch (e) { auth = e.code === 13 } print(JSON.stringify({ version: db.version(), setName: h.setName || null, members: (h.hosts || []).length, writablePrimary: h.isWritablePrimary, authRequired: auth }))"'
  ```

  PASS means `setName` is `rs0`, `writablePrimary` is true and
  `authRequired` is true. Whether `db.version()` runs before
  authentication is UNVERIFIED; if it is refused, record the version from
  the dashboard image tag instead.

- [ ] **Drift rows.** A service is added to `scripts/railway-config-drift.mjs`
      only in the PR after that service exists: a contract row for a service
      that does not exist reports `service:missing`.

## 11. Decision: preview-data provenance

`gogocash-preview` never holds production-derived data
([plan §2.1, G3 row](./zero-loss-plan.md#21-gates)). Plan §7.6 reads from
preview Mongo `test` plus any stray `gogocash` database, and no record in
this repository shows where today's preview data came from.

- **Recommended:** Option A, a synthetic re-seed of mongo-preview.
- **Expected output:** preview `test` holds only synthetic documents generated
  from the committed code contracts, so nothing the mirror copies into
  `gogocash-preview` can be production-derived, and decision 2's agent scope
  stays clean.
- **Main trade-off:** the current preview data is replaced; preview testers
  lose their accounts and history.
- **Decision:** Option A (K-D3, 2026-10-07 16:51 ICT). Ledger
  `d4p-preview-decisions`
  ([A1.14](./approved-program.md#amendment-a114)). The private evidence
  bucket (#3048) must exist before the preview backup.

| Option          | Solution                                                                   | Expected output                                                         | Main trade-off                                                                                                                                                                        |
| --------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A (recommended) | Back up mongo-preview, then replace `test` with a seeded synthetic archive | Provenance is proven by construction: every document came from the seed | Preview data is replaced; the restore is a later preview step                                                                                                                         |
| B               | Keep today's preview data without a synthetic re-seed                      | Preview keeps its current data                                          | Refused. W-1 (`w-1-synthetic-only-preview-waiver`) is the ledgered preview alternative to G1/G2, and it requires synthetic data only (Option A). There is no accepted method to prove today's preview data was never copied from production |

Option A steps, run later as a ledgered preview step:

1. Record the database names that `listDatabases` returns (names only).
2. Back up mongo-preview first, into the private evidence bucket, never onto a
   laptop: until Option A is done, preview may hold production-derived data,
   and plan §2.3 bans laptops for that. The backup tool and its flags are
   UNVERIFIED.
3. Generate the archive with
   `node scripts/migration/synthetic-preview-seed.mjs --seed <uint32> --docs-per-collection 3 --db test --out <new file outside the repository>`.
   Record the seed, the commit and the printed summary in the ledger, never
   the archive. The archive omits `purge-before-migrate` paths (today
   `users.id_card`, `users.passport`, `usermycashbacks.withdrawalPassword`,
   `usermycashbacks.buyerToken`) so a D4-P load does not fail
   `purged-path-present`; production would already have run those D0.5
   purges. The archive carries every index the committed contracts
   declare, including the unique and idempotency indexes that only migration
   scripts build (the API builds only its autoIndex ones at boot). The
   summary's `indexes_left_out` names the indexes the archive leaves out
   because the server may refuse to build them; today that is only
   `mycashbackclaimotps.uniq_live_mycashback_claim_contact`, whose `$ne`
   filter MongoDB does not accept in a partial index.
4. Restore it into mongo-preview `test` as a replacement: once the backup is
   verified, drop the whole `test` database, then restore. A per-collection
   drop on restore is not enough, because it would keep every collection the
   archive does not hold. The restore tool and its flags are UNVERIFIED and
   run in a later preview step. Any stray database that step 1 found is
   backed up with the rest and then dropped or re-seeded in the same step;
   record which.
5. Before D4-P starts, prove index parity and ledger the counts only: the
   number of indexes `listIndexes` reports across `test` equals the summary's
   `namespaces` plus `indexes` (each collection also holds `_id_`), and no
   index named in `indexes_left_out` exists. Leave collections with a TTL
   index out of any document count: the synthetic dates start at 2026-01-01,
   so their documents can expire within minutes of the restore.

Reversibility: the step 2 backup restores today's preview data; its retention
follows the budget in #3028.

## 12. Local workload proof

The D4-P path on synthetic data, end to end, is
`node scripts/migration/d4p-dress-rehearsal.mjs` (Depot job
`d4p-dress-rehearsal.yml`): seed → dump → archive-meta → load/verify →
bridge schemas → init / run / lag 0. Loopback docker only.

The workload generator drives every (collection with a writer × insert,
update, replace, delete) from the committed code contracts against a throwaway
local replica set, and writes a value-free coverage report: collection names,
op names and counts only. By default it is loopback-only. The opt-in gate
(`--allow-preview` plus `D4P_WORKLOAD_ALLOW_PREVIEW=1`) permits a non-loopback
throwaway server but still refuses any server holding the application database
`test` (exit 4). It cannot replace founder-run mongo-preview application journeys
or the storage-impact sample; do not weaken the database guard.

```sh
# Set WORKLOAD_MONGO_URI first, to a mongod started for this run on the
# loopback interface with --replSet rs0 and an empty temporary dbpath under
# $TMPDIR (on macOS that is /var/folders/..., not /tmp), or set
# WORKLOAD_ALLOW_INITIATE=<port> to name the port --initiate may use.
node scripts/migration/d4p-workload.mjs --initiate --per-op 2 --out <file>
# Or let the tool start a container from a digest-pinned image
# (mongo:<x.y.z>@sha256:<digest>); it initiates rs0 itself:
WORKLOAD_IMAGE='<image pinned by digest>' node scripts/migration/d4p-workload.mjs --fresh-container --per-op 2 --out <file>
# Either form also writes the exit tracker's coverage file with
# --evidence-out <empty dir> (read the warning below first):
node scripts/migration/d4p-workload.mjs --initiate --per-op 2 --out <file> --evidence-out <empty dir>
```

| Exit | Meaning                                                                                                                                                                                                                        |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0    | PASS, or SKIPPED when no target is set                                                                                                                                                                                         |
| 1    | FAIL: the run or its coverage check failed                                                                                                                                                                                     |
| 2    | Usage error                                                                                                                                                                                                                    |
| 3    | No target while `WORKLOAD_REQUIRE_MONGO=1`                                                                                                                                                                                     |
| 4    | Refused: a target that is not loopback or not a replica set, or that holds a database other than admin, config, local or any `d4p_workload_*` database. A leftover workload database from another run is accepted, not refused |

- [ ] Keep the report out of the repository; attach it to the ledger entry by
      its evidence key.
- [ ] `--evidence-out <empty dir>` also writes `coverage-workload-preview.json`,
      the exit tracker's `d4-coverage/v1` file (`environment: preview`,
      `source: workload`), on a PASS run only. Pass that directory to
      `d4-exit-status.mjs --evidence` for the preview coverage exit. Despite
      its labels, the file counts this script's own change stream on the
      throwaway replica set, never the application database `test` or the
      bridge, and under `--env production` the tracker counts it as preview workload
      counts topping up production coverage. Until the founder decides whether
      production may count it (#3014), never put it in a production evidence
      directory.
- [ ] The 46 real transaction-site journeys are a follow-up.
      [`tx-sites.md`](./tx-sites.md) counts 47 sites, but site 47 is a
      spec-only test double that nothing ports.

## 13. Ledger entry

- [x] The preview defaults live in
      [`ledger/entries/2026-10-07-d4p-preview-decisions.md`](./ledger/entries/2026-10-07-d4p-preview-decisions.md)
      (`d4p-preview-decisions`, K-D2–K-D9). `result` is `PASS`. K-D4
      stays founder-owned and is not done. **Open conflict:** that entry
      required K-D4 before step 3 creates `gogocash-preview`; the database
      now exists and K-D4 is still not done (see Preconditions). K-D4 remains
      required before any production access.
- [x] Copy [`ledger/TEMPLATE.md`](./ledger/TEMPLATE.md) to
      `entries/<date>-d4p-create-preview-database.md`: `environment: preview`,
      `plan_digest: none`, `run_id: dashboard`, and `post_counts` from the
      role diff (manifest roles, observed roles, extra roles, drift).
      **Done:** [`2026-10-07-d4p-create-preview-database.md`](./ledger/entries/2026-10-07-d4p-create-preview-database.md)
      (#3380); founder approval fields filled in #3382. `post_counts` came
      from a manual catalog read; live step-8 `roles:diff` is still open.
- [ ] `result: PASS` only when step 8 passes and every row of step 9 is
      recorded or labelled UNVERIFIED.
      The create-preview entry's `result` is still `PENDING-FOUNDER` until
      step 8 passes on a live `--print-query` snapshot.
- [x] The body names the route, the version, the SKU, the IP-restriction
      decision and the provenance decision, and states that the role diff does
      not cover grants until D1 final (#3026). No hostname, connection string,
      credential, person or id.
      **Done** in the create-preview ledger body (#3380 / #3382).

## 14. Out of scope

- P4 to P6 of #3014: the preview collMod, the bridge with kill-and-resume, the
  freeze, flip and rollback drill, and the 7-day exit.
- Every Railway and PlanetScale action. The agent creates no service,
  database, branch, token or credential.
- The Mongo G6 role split on preview (#3015).
- The Nest driver fence that the drill needs, which no issue files yet.
