# G3 checklist: create `gogocash-prod` on PlanetScale Postgres 18

Gate G3 ([zero-loss plan §2.1](./zero-loss-plan.md#21-gates), read through
[Amendment A1](./approved-program.md#amendment-a1-2026-10-02-database-vendor))
creates the production database, applies the SQL role manifest and proves the
roles match it. The founder runs every step; the agent drafted this checklist
(#3024).

The database was created from the Cloudflare Console on 2026-10-06 13:11 ICT
(Postgres 18.6, ap-southeast-1, PS-5 HA, $15/mo on the Cloudflare invoice,
status Initializing). Cloudflare Hyperdrive for `gogocash-prod` was created
the same day ~14:15 ICT (`planetscale-gogocash-prod-main-hg1x`,
`f05ce9ae15dc48da9c318a000f88beac`, branch `main`, placement
`aws:ap-southeast-1`, Default `postgres` admin role). Hyperdrive is no longer
unfinished. That is still not G3 PASS: C1–C9 have not been run, `roles.sql`
has not been applied, and **G3/#3024 is postponed**. After the cluster is
ready, Kunanon runs
[gogocash-prod-post-create.md](./gogocash-prod-post-create.md) for §4b through
step 6. Follow-up: re-point Hyperdrive to a least-privilege app role after
`roles.sql`, then reset the Default (`postgres`) admin password. Do not add a
Worker wrangler binding before cutover.

**CLI status.** A command counts as verified only when it appears in this
repository. Every other command is marked UNVERIFIED: run its `--help` first
and record the exact command you used in the ledger. The `pscale` CLI is not
installed where this checklist was written. The Console stays the default path
for creating the database. The only `pscale` commands given here are the
read-only evidence capture in step 7
([Capture the PlanetScale JSON evidence](#capture-the-planetscale-json-evidence))
and the sign-out that ends its session, and every one of them is UNVERIFIED.

## Leak warning (read first)

A database password or connection string is a production credential
([CLAUDE.md §8](../../CLAUDE.md)).

- Any command or Console page that prints a password or a connection string
  goes to the password manager or to a protected file, never to the terminal,
  a chat, a ticket, a screenshot or the ledger. For a command, redirect its
  output; do not let it reach the screen:

  ```sh
  # UNVERIFIED: replace the placeholder with the command you verified.
  ( umask 077; set +x; <command that prints a credential> > "$HOME/.g3-credential.tmp" )
  # Move the value into the password manager, then:
  rm -f "$HOME/.g3-credential.tmp"
  ```

  Deleting the file is not forensic erasure on an SSD; the password manager is
  the only lasting copy.

- Never put a password in a psql argument, a conninfo string, a URL, an
  exported environment variable or shell history. Let psql prompt for it.
- If a credential is shown, pasted or logged anywhere else, treat it as
  compromised: rotate it (a Gate-2 step) and record only that it was rotated.
- The only database output that becomes evidence is the role snapshot in
  step 6. It holds role names, attribute flags, whether each VALID UNTIL is
  unset, past or in the future, and membership options; it never selects
  `rolpassword`, `rolconfig` or the VALID UNTIL timestamp, and the role diff
  refuses a snapshot that carries any of them.

## 0. Preconditions

- [ ] G2 (#2785) is ledgered PASS, so the [P0 hard gate](./approved-program.md#p0-hard-gate)
      allows a new PlanetScale credential ([H0 step 3](./approved-program.md#h0-step-3)).
- [ ] G1 (#3031) is ledgered with the database vendor's DPA, and the founder
      has named the counterparty if the database is billed through Cloudflare
      ([A1.6](./approved-program.md#a16-pdpa)). Counsel is not a G1 gate
      (6 Oct 2026: the founder supplies the privacy-notice facts).
- [ ] [Decision 2](./zero-loss-plan.md#decision-2) is re-checked for
      PlanetScale: in a new agent session, no MCP server or tool can reach the
      production database (A1.3, Agent access row). Ledger the check.
- [x] The provisioning and billing route is decided
      ([A1.7](./approved-program.md#a17-open-decision-g3) /
      [A1.12](./approved-program.md#amendment-a112)): **Cloudflare-billed**
      (created from the Cloudflare dashboard, finished on PlanetScale's side).
      Hyperdrive for `gogocash-prod` is created (`planetscale-gogocash-prod-main-hg1x`,
      2026-10-06 ~14:15 ICT). It still uses the Default (`postgres`) admin
      role. Re-point to a least-privilege app role after `roles.sql`. Do not
      add a Worker wrangler binding before cutover. C1–C9 have not been run;
      G3/#3024 is postponed.
- [ ] The PlanetScale SLA terms for HA clusters are read (A1.3, Uptime SLA
      row: UNVERIFIED).

## 1. Create the database

Use the Console of the route chosen above. If you use `pscale` instead, it is
UNVERIFIED: record `pscale --version` and the exact command, and apply the
leak warning to its output.

| Setting       | Value                                                                                                                                          | Source                                                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Name          | `gogocash-prod`                                                                                                                                | Zero-loss plan G3                                                                                                                   |
| Engine        | Postgres                                                                                                                                       | Amendment A1                                                                                                                        |
| Major version | **18** (PlanetScale create-screen default **18.6**). Do not select 17. There is no in-place major upgrade.                                    | [A1.3](./approved-program.md#a13-mapping-neon-assumption-to-planetscale-postgres), Version row; [A1.10](./approved-program.md#amendment-a110) |
| Region        | AWS ap-southeast-1 (Singapore)                                                                                                                 | A1.3, Region row                                                                                                                    |
| Cluster       | HA: a primary plus two replicas across three availability zones. The smallest HA SKU that passes spike S3 for D3/D4; the P0-sized SKU at T-30. | A1.3, Availability row; [A1.5](./approved-program.md#a15-revised-cost-rows-monthly-list-prices-2026-10-02-replace-with-p0-invoices) |

- [x] Record the SKU and its monthly list price against the A1.5 row:
      founder Console 2026-10-06 13:11 ICT, **PS-5 HA** (primary + 2 replicas),
      EBS, x86-64, **$15/mo billed by Cloudflare**. Production during D3/D4
      may start on the smallest HA SKU (A1.5). P0-sized SKU still waits for
      T-30.
- [x] Do not create a branch, a service token or a password for any role other
      than the default `postgres` role at this step. None were created at
      13:11 ICT. The short-lived admin password is
      [gogocash-prod-post-create.md](./gogocash-prod-post-create.md) step 1,
      founder-only.

## 2. Administrators and branch deletion

- [ ] Record how many organization and database administrators exist. Only
      they can delete a production branch (A1.3, Branch protection row:
      verified). Names go to the private risk register, not the ledger.
- [ ] Record whether the production branch can be protected beyond the
      administrator-only deletion rule. **UNVERIFIED**; it replaces the plan's
      "`main` protected".
- [ ] Record whether a service token can be limited to this database, to
      creating and deleting a branch from a point in time, and to creating a
      role on that branch (A1.3, Compare key row: UNVERIFIED). Create no token
      at G3; #3017 creates it.

## 3. The default `postgres` role is break-glass only

The provider creates a default `postgres` role (A1.3, Roles row). No service
ever connects as it.

- [ ] Store its credential in the password manager as break-glass, following
      the leak warning. Whether the Console shows it once or on demand is
      UNVERIFIED.
- [ ] Record who can open that entry (G8 names the second holder).

## 4. Connect with TLS verification

Use the direct port, 5432 (A1.3, Endpoint and Long job rows). The conninfo
string carries no password, so psql prompts for it:

```sh
# UNVERIFIED (psql is not run anywhere in this repository): check psql --version
# (libpq 16 or later for sslrootcert=system) and psql --help first.
PGCONN='host=<host> port=5432 dbname=<database> user=postgres sslmode=verify-full sslrootcert=system'
psql "$PGCONN" -X -c 'SHOW server_version;'
```

- [ ] Record the point release that `SHOW server_version` prints (18.x).
- [ ] `sslmode=verify-full` must succeed. Whether PlanetScale's server
      certificate verifies against the system trust store is UNVERIFIED; if it
      does not, use the CA file PlanetScale documents, never a weaker sslmode.

### Clients assert `sslmode=verify-full`

The zero-loss plan's G3 row ([§2.1](./zero-loss-plan.md#21-gates)) requires
every client to assert `sslmode=verify-full` in its startup self-test. The two
services read their Postgres connection string from one environment variable
each and refuse it, before they open any connection, unless its query string
sets `sslmode=verify-full`. The refusal names the variable and the rule, never
the URL or any part of it. The founder's psql sets the same mode in its
conninfo.

| Client                   | Issue | Where it asserts                                                                                                                                                                                                                                                                                                                     | Refusal                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/sync-bridge`       | #3020 | `parsePgUrl` in [`apps/sync-bridge/src/config.ts`](../../apps/sync-bridge/src/config.ts), called through `parseConfig` before any connection. Tests: [`apps/sync-bridge/test/config.test.ts`](../../apps/sync-bridge/test/config.test.ts) and [`apps/sync-bridge/test/main.test.ts`](../../apps/sync-bridge/test/main.test.ts)       | `SYNC_BRIDGE_PG_URL` without `sslmode=verify-full`: code `PG_URL_SSLMODE`, exit 2. Also exit 2 (`PG_URL_INVALID`) for an encoded parameter name, a space, control character or malformed percent escape anywhere in the URL, or a relative `sslrootcert`, `sslcert` or `sslkey`; and exit 2 (`PG_TLS_VERIFY_DISABLED`) when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set |
| `apps/migration-compare` | #3017 | `verifiedPgUrlFromEnv` in `apps/migration-compare/src/sql/pg-url.ts`, called by `main()` in `apps/migration-compare/src/main.ts` before any connection. Tests: `apps/migration-compare/test/pg-url.test.ts` and `apps/migration-compare/test/main.test.ts`                                                                           | `COMPARE_PG_URL` without `sslmode=verify-full`: code `PG_URL_SSLMODE`, exit 2. Also exit 2 (`PG_URL_INVALID`) for an encoded parameter name, a space, control character or malformed percent escape anywhere in the URL, or a relative `sslrootcert`, `sslcert` or `sslkey`; and exit 2 (`PG_TLS_VERIFY_DISABLED`) when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set     |
| The founder's psql       | #3024 | The step 4 conninfo (`sslmode=verify-full sslrootcert=system`)                                                                                                                                                                                                                                                                       | The connection fails when the certificate or host name does not verify; never retry with a weaker sslmode                                                                                                                                                                                                                                                           |
| `migration-loader`       | #3022 | `assertConnectionEnv` in `apps/migration-loader/src/ports/psql.ts`, called by `psqlPort` before psql or the pg client connects; the pg client sets `rejectUnauthorized: true` and verifies against `PGSSLROOTCERT` (or the system roots), and psql enforces the same `PGSSLMODE` through libpq. Tests: `apps/migration-loader/test/` | A TCP `PGHOST` without `PGSSLMODE=verify-full`, a multi-host `PGHOST`, any `PGHOSTADDR`, or a missing `PGHOST`, `PGDATABASE` or `PGUSER`: code `connection-env`, before any connection. An absolute socket directory is the only host allowed without TLS                                                                                                           |

`sslrootcert=system` belongs to the psql row only. It is a libpq keyword
(libpq 16 or later); node-postgres reads `sslrootcert` as a file path relative
to the working directory, so in a service URL it fails to connect, or trusts a
file that happens to be called `system`. The two services use Node's default
trust store when the URL has no `sslrootcert`, or an absolute CA file path when
it has one. Both services refuse a relative path.

The test-only Postgres tiers (`npm run test:pg`, which read
`SYNC_BRIDGE_TEST_PG_URL` and `COMPARE_TEST_PG_URL`) call the database adapters
directly and never pass through these checks, so they can use a local plaintext
server. Neither service has a flag or variable of its own that skips the
checks. The process environment can still weaken TLS: with
`sslmode=verify-full`, node-postgres passes no `rejectUnauthorized` setting to
Node, so `NODE_TLS_REJECT_UNAUTHORIZED=0` turns certificate verification off
for every connection in that process. Both services refuse to start with it
set.

The two services enforce the same rules from two separate copies:
`parsePgUrl` in `apps/sync-bridge/src/config.ts` and `verifiedPgUrlFromEnv` in
`apps/migration-compare/src/sql/pg-url.ts`. The workspaces never import each
other, so a change to one is made to both in the same PR.
[`apps/sync-bridge/test/pg-url-copy.test.ts`](../../apps/sync-bridge/test/pg-url-copy.test.ts)
enforces this: it reads the migration-compare file as text and fails when the
shared constants or the order of the shared checks differ, and `ci.yml` and
`pre-push` run the sync-bridge suite when either file changes. Moving the rules
into a shared package is a later refactor.

- [ ] At the reviewed commit, `npm run test -w @gogocash/sync-bridge` and
      `npm run test -w @gogocash/migration-compare` pass. Both suites hold the
      refusal tests named above.

Any later Postgres client adds a row to this table and ships the same
assertion, with the migration-compare checks, before it first connects to
`gogocash-prod`.

<a id="4b-cursor-checks-immediately-after-create"></a>

## 4b. Cursor checks immediately after create

These can only run against the live `gogocash-prod` cluster. Vanilla
`postgres:18.6` CI (`pg18-proof.yml`) does not prove PlanetScale-only
behaviour. Cursor runs this list right after step 4 succeeds, before
applying `roles.sql`. No ledger is signed here. The leak warning applies:
never print a password, connection string, or hostname into chat, a ticket,
or the ledger.

Reuse the step-4 conninfo (`sslmode=verify-full`). If `sslrootcert=system`
fails, switch to the CA file PlanetScale documents and record that; never
weaken `sslmode`.

| # | Check | Exact command | Pass if |
| - | ----- | ------------- | ------- |
| C1 | Point release | `psql "$PGCONN" -X -At -c 'SHOW server_version;'` | Output starts with `18.6` |
| C2 | `postgres` is not SUPERUSER | `psql "$PGCONN" -X -At -c "SELECT rolsuper, rolcreaterole, rolcreatedb, rolinherit, rolcanlogin, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = 'postgres';"` | `f\|t\|t\|t\|t\|t\|t` (PlanetScale docs: `NOSUPERUSER CREATEDB CREATEROLE INHERIT LOGIN REPLICATION BYPASSRLS`). Any other tuple is recorded; do not invent an allowlist change from this row alone |
| C3 | Stock + provider roles vs allowlist | Same snapshot path as [step 6](#6-snapshot-the-roles-and-diff-them-against-the-manifest), **before** applying `roles.sql`: `npm run --silent roles:diff -w @gogocash/db -- --print-query > "$TMPDIR/g3-pre-roles.sql"` then `psql "$PGCONN" -X -At -f "$TMPDIR/g3-pre-roles.sql" > "$TMPDIR/g3-pre-roles.json"` then `npm run --silent roles:diff -w @gogocash/db -- --snapshot "$TMPDIR/g3-pre-roles.json" --json`. Exit **1** (FAIL) is expected: `missing_roles` is every manifest role. Read `allowlisted_roles`, `extra_roles`, and `extra_memberships` only | `allowlisted_roles` names include `postgres` and `pg_signal_autovacuum_worker`. `extra_roles` / `extra_memberships` hold PlanetScale-only names (PlanetScale docs grant stock `pg_*` roles to `pscale_superuser` WITH ADMIN OPTION). List those extras for a follow-up allowlist PR that cites this snapshot. Do not add them by guess before this JSON exists |
| C4 | Always-on PlanetScale extensions | `psql "$PGCONN" -X -c "SELECT extname FROM pg_extension WHERE extname IN ('pgextwlist','pginsights','pg_pscale_utils','pg_strict') ORDER BY 1;"` | All four names present (PlanetScale docs: PlanetScale Extensions, cannot be disabled) |
| C5 | Plan extensions available | `psql "$PGCONN" -X -c "SELECT name, default_version, installed_version FROM pg_available_extensions WHERE name IN ('pg_trgm','pgcrypto','uuid-ossp','citext','unaccent','pg_stat_statements') ORDER BY 1;"` | Six rows. Docs expect default_version pgcrypto 1.4, uuid-ossp 1.1, citext 1.8, pg_trgm 1.6, unaccent 1.1, pg_stat_statements 1.12 |
| C6 | `CREATE EXTENSION` for trusted plan set | `psql "$PGCONN" -X -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS "uuid-ossp"; CREATE EXTENSION IF NOT EXISTS citext; CREATE EXTENSION IF NOT EXISTS pg_trgm; CREATE EXTENSION IF NOT EXISTS unaccent;'` | Exit 0. `pg_stat_statements` is **not** in this command: dashboard enable + restart first (PlanetScale docs: pg_stat_statements), then `CREATE EXTENSION IF NOT EXISTS pg_stat_statements;` as C6b |
| C7 | `pg_strict` GUC exists | `psql "$PGCONN" -X -c "SELECT name FROM pg_settings WHERE name LIKE 'pg_strict.%' ORDER BY 1;"` | At least `pg_strict.require_where_on_update` and `pg_strict.require_where_on_delete`. Per-role `ALTER ROLE … SET` for SQL-created roles is S7, after step 5 |
| C8 | Collation / ICU | `psql "$PGCONN" -X -c "SELECT datcollate, datctype, datlocprovider FROM pg_database WHERE datname = current_database(); SHOW icu_validation_level;"` | Record the tuple. Nondeterministic ICU collations (Mongo index baseline) stay UNVERIFIED until S7; `COLLATE "C"` in DDL is unchanged |
| C9 | Protocol / checksums | `psql "$PGCONN" -X -c "SHOW server_version; SHOW data_checksums; SELECT version();"` | `data_checksums` is `on` (Postgres 18 default). Record wire protocol only if `SHOW` exposes it; libpq still defaults to 3.0 |

Copy-paste path for this section:
[gogocash-prod-post-create.md](./gogocash-prod-post-create.md) (`scripts/migration/g3-prod-post-create.mjs`).
C3 `roles:diff` is expected to FAIL before `roles.sql`. C6 is the trusted
`CREATE EXTENSION` set. Enable `pg_stat_statements` in the dashboard, wait
for restart, then C6b. Then apply `roles.sql`, then `roles:diff` must PASS.

After C1–C9, continue at [step 5](#5-apply-the-role-manifest). After the apply, step 6 `roles:diff` must PASS. If it FAIL on extra PlanetScale roles or memberships, add the observed names to `provider_only_roles` (and `roles` when you have evidence) in a reviewed PR that cites the snapshot; do not drop provider roles.

S7 (fence canary, `pg_terminate_backend` from the admin role, `pg_current_wal_insert_lsn()` from an app role, `pg_strict` on SQL-created roles, ICU) still waits for those roles to exist and is not part of this immediate list.

## 5. Apply the role manifest

[`packages/db/roles/roles.sql`](../../packages/db/roles/roles.sql) creates:

- the per-Worker roles of [approved program §4](./approved-program.md#s4-least-privilege),
  including the NOLOGIN break-glass role `ops_break_glass`;
- the zero-loss plan's loader and verify roles, `etl_loader` and `verify_ro`;
- `backup_ro` for the nightly `pg_dump`. The #3024 plan named it
  `pg_backup_ro`; PostgreSQL reserves the `pg_` prefix, so it was renamed;
- the reverse mirror's consumer role `bridge_reverse` and `mirror_fn_owner`,
  the NOLOGIN owner of its enqueue functions (zero-loss plan §8.1,
  ADR-0002). Their grants come from the sync bridge's grant generator
  ([`grants.ts`](../../apps/sync-bridge/src/flip/grants.ts)), not from this
  file. It first runs at the reverse-mirror install, with every group
  Mongo-owned, before the enqueue functions are handed to `mirror_fn_owner`,
  because every write to a mirrored table then runs them as that role. Until
  the V4 and V5 sync tables exist, the install runs only the owner's part. It
  runs again at each flip and at rollback step 5;
- `admin_fn_owner` (W1 S4a), the NOLOGIN owner of the admin read model's
  SECURITY DEFINER functions: the session snapshot and the fifteen W1 reads.
  It holds `SELECT` on exactly the columns they read, generated from their
  declarations; `admin_rw` holds only `EXECUTE` on the entry points. The
  hand-off of ownership is a separate file,
  [`admin-definer-owner.sql`](../../packages/db/roles/admin-definer-owner.sql);
- `public_fn_owner` (W1 S4b), the NOLOGIN owner of the W1 public reads: the
  ten SECURITY DEFINER functions the customer-api Worker's seven W1 public
  routes call. It holds `SELECT` on exactly the 65 `app_config` columns they
  read, generated from their declarations, and nothing in `sync` or
  `identity`; `customer_rw` holds only `EXECUTE` on those ten. It is a
  separate owner so that no admin function's reach becomes `customer_rw`'s.
  The same hand-off file gives it its functions;
- the NOLOGIN group `domain_usage`, which every other manifest role joins.
  It holds USAGE on the eight D1 draft schemas and nothing else;
- the eight D1 draft schemas themselves (`app_config`, `content`,
  `engagement`, `spend`, `identity`, `catalog`, `rewards`, `money_core`)
  plus `raw` and `sync` for the forward bridge, when they do not exist. The
  role that applies the file, `postgres`, owns them.

It grants `bridge_rw` the table and column privileges in
[`bridge-rw-grants.sql`](../../apps/sync-bridge/test/support/bridge-rw-grants.sql)
when those objects exist (generated into the manifest, codec columns
included; #3026). App and reporting roles still have no table privilege.
`GRANT EXECUTE` on `pg_catalog.pg_current_wal_insert_lsn()` is attempted
when that function exists and swallowed on `insufficient_privilege`;
`roles:diff` defers a missing `pg_catalog` privilege rather than FAIL,
because a non-superuser provider role may not hold GRANT OPTION on it.
`provider_only_roles` in
[`provider-roles.json`](../../packages/db/roles/provider-roles.json) is
empty until a ledgered G3 snapshot names PlanetScale-only roles such as
`pscale_superuser`; listing a name there accepts that extra role and its
ADMIN memberships onto other allowlisted non-manifest roles, so
`roles:diff` can PASS without dropping provider roles. No passwords;
credentials wait for the services that use them.

```sh
# UNVERIFIED psql flags; run from the repository root at the reviewed commit.
psql "$PGCONN" -X -v ON_ERROR_STOP=1 -f packages/db/roles/roles.sql
```

- [ ] Record the commit you applied. The role diff's `--json` report in step 6
      carries the manifest's SHA-256 (`inputs.manifest_sha256`).
- [ ] `ON_ERROR_STOP=1` stops at the first error. Read the manifest header on
      re-running before you apply it a second time.
- [ ] Set no password at G3. A login role stays unusable until its service
      exists and its credential is issued through the secure workflow: the
      loader and compare roles at #3022 and #3017, the bridge at #3020, the
      reverse-mirror consumer with the reverse-mirror wiring (#3016). When
      that happens, psql's `\password <role>` prompts without echo and sends
      a SCRAM verifier, not the password; whether PlanetScale accepts it for
      SQL-created roles is UNVERIFIED.
- [ ] If the `postgres` role is not a superuser, PostgreSQL 16 and later grant
      it each role it creates WITH ADMIN OPTION. The allowlist accounts for
      exactly those rows (`creator_admin_grants`, UNVERIFIED).
- [ ] PUBLIC keeps the PostgreSQL 18 defaults until D1 final (#3026):
      CONNECT and TEMPORARY on the database and USAGE on schema `public`. The
      manifest header says why; no step here revokes them.

## 6. Snapshot the roles and diff them against the manifest

`npm run roles:diff -w @gogocash/db` is the repository's role diff
([`packages/db/src/cli/role-diff.ts`](../../packages/db/src/cli/role-diff.ts)).
It never connects to a database: it prints the snapshot query, and it compares
a snapshot with `roles.sql` and the allowlist
[`packages/db/roles/provider-roles.json`](../../packages/db/roles/provider-roles.json).

```sh
# From the repository root. Only the psql line is UNVERIFIED.
npm run --silent roles:diff -w @gogocash/db -- --print-query > "$TMPDIR/g3-role-snapshot.sql"
psql "$PGCONN" -X -At -f "$TMPDIR/g3-role-snapshot.sql" > "$TMPDIR/g3-role-snapshot.json"
npm run --silent roles:diff -w @gogocash/db -- --snapshot "$TMPDIR/g3-role-snapshot.json"
npm run --silent roles:diff -w @gogocash/db -- --snapshot "$TMPDIR/g3-role-snapshot.json" --json > "$TMPDIR/g3-role-diff.json"
```

Paths given to `roles:diff` resolve from `packages/db`, so pass absolute paths.
`--snapshot -` reads the snapshot from stdin instead.

| Exit | Meaning                                                                                                                                        |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | PASS: every manifest role, attribute, membership and privilege matches (deferred privileges for absent objects or unapplied `pg_catalog` grants are accepted), and every other role is allowlisted |
| 1    | FAIL: a missing or extra role, an attribute drift, a missing/extra/changed membership, or a missing/extra/changed privilege                    |
| 2    | Bad input: an unreadable manifest, allowlist or snapshot, or a snapshot with a key the query never selects                                     |

- [ ] The result is PASS. A role created in the Console, or any role the
      allowlist does not name, fails the diff by design. Expect 16 manifest
      roles, including `erasure_orchestrator` (#3398).
- [ ] A PASS covers roles, attributes, memberships and privileges. A missing
      grant whose object is absent (or a `pg_catalog` grant the applying role
      cannot make) is deferred, not FAIL.
- [ ] A closed break-glass is not a failure. PostgreSQL cannot unset VALID
      UNTIL, so `ops_break_glass` keeps its bound after LOGIN is disabled
      again. The diff accepts a bound that has passed on a role that is
      NOLOGIN in the manifest and the database, and prints
      `expired VALID UNTIL on NOLOGIN role <role> (accepted)`. A bound still in
      the future fails until it passes.
- [ ] On FAIL, fix the database, not the evidence: drop the stray role or
      restore the attribute, then snapshot again. Add an entry to the
      allowlist only through a reviewed PR that cites this snapshot.
- [ ] The text output lists every allowlisted entry still labelled
      UNVERIFIED. A follow-up PR relabels the PlanetScale entries that this
      first snapshot proves, citing the ledger entry.
- [ ] Keep the snapshot and the `--json` report in the private evidence
      bucket. Both are value-free (role names, attribute names, options,
      counts and SHA-256 digests), but they describe production.

## 7. Record the remaining G3 facts

A1.7 lists what the G3 checklist records.

| Item                                                 | Status                                                                                                                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Major version (18) and point release                 | From `SHOW server_version` in step 4 and the version JSON (below)                                                                                               |
| Region (AWS ap-southeast-1, step 1)                  | From the region JSON (below)                                                                                                                                    |
| HA topology (a primary and two replicas, step 1)     | From the HA topology JSON (below)                                                                                                                               |
| Backup schedule and the resulting PITR window        | From the backup schedule JSON (below). Default: 2 days (verified). A custom schedule for the 30-day production history is decided here; it can add charges (S8) |
| SLA terms                                            | UNVERIFIED until read (step 0)                                                                                                                                  |
| Service-token scoping                                | UNVERIFIED (step 2)                                                                                                                                             |
| Audit log coverage of Postgres operations            | UNVERIFIED. Until it is proven, the ledger records CLI or API JSON output at each gate                                                                          |
| How and when updates are applied                     | UNVERIFIED. Maintenance windows are disabled for Postgres; image updates are optional                                                                           |
| Branch protection beyond administrator-only deletion | UNVERIFIED (step 2)                                                                                                                                             |
| Deleted-database recovery and residual copies        | UNVERIFIED; the retention budget (#3028) waits for it                                                                                                           |

### Capture the PlanetScale JSON evidence

The #3024 done-when for Amendment A1 asks for PlanetScale CLI or API JSON
output, not a reading from the Console, as the G3 evidence for four facts:
region, version, HA topology and backup schedule. Until the audit log is
proven to cover Postgres operations, the ledger records CLI or API JSON output
at each gate
([A1.3](./approved-program.md#a13-mapping-neon-assumption-to-planetscale-postgres),
Audit trail row). One rule follows: a fact read only in the Console does not
count toward G3. It is recorded as `source: console` and stays UNVERIFIED, and
G3 is not PASS while any of the four is in that state, unless the founder
decides otherwise for that fact (step 9).

- Use the CLI. Whether the PlanetScale API can be called without a service
  token is UNVERIFIED, and G3 creates no service token (steps 1 and 2), so the
  CLI's interactive sign-in is the route. Sign in the way `pscale --help`
  documents, never with a token in an argument.
- A signed-in CLI session is a production credential: it acts with the
  founder's PlanetScale permissions, which reach `gogocash-prod`. Whether `pscale` keeps
  the session on disk after the command ends is UNVERIFIED, so treat it as
  kept. Run the capture in a terminal that no agent session controls, on a
  machine account where no agent session runs until the sign-out below is
  confirmed. Otherwise an agent shell could reach production through `pscale`,
  which [Decision 2](./zero-loss-plan.md#decision-2) forbids, and the step 0
  re-check would no longer hold.
- Whether this output carries a hostname, a connection string or a credential
  is UNVERIFIED, so the leak warning applies to every file: never print it,
  paste it or attach it anywhere except the private evidence bucket.
- Each command only reads. Its stdout goes to a file under `umask 077`, never
  to the terminal.

```sh
# UNVERIFIED: pscale is not installed where this checklist was written, and no
# subcommand, flag or output field below is confirmed. Read each help output
# first and replace each placeholder with what it documents. If one command
# shows several facts, capture it once and cite that file for each of them.
( umask 077; mkdir -p "$HOME/.g3-evidence" ) && chmod 700 "$HOME/.g3-evidence"
pscale --version
pscale --help
pscale <subcommand that shows the fact> --help
( umask 077; set +x; pscale <subcommand that shows the region> <flags from --help: JSON output, database gogocash-prod> > "$HOME/.g3-evidence/region.json" )
( umask 077; set +x; pscale <subcommand that shows the version> <flags from --help: JSON output, database gogocash-prod> > "$HOME/.g3-evidence/version.json" )
( umask 077; set +x; pscale <subcommand that shows the HA topology> <flags from --help: JSON output, database gogocash-prod> > "$HOME/.g3-evidence/ha-topology.json" )
( umask 077; set +x; pscale <subcommand that shows the backup schedule> <flags from --help: JSON output, database gogocash-prod> > "$HOME/.g3-evidence/backup-schedule.json" )
```

To find the four facts without printing a file, list its key paths first. This
prints the dotted path of every value and never the value itself (array items
appear as `.0`, `.1`, and so on):

```sh
node -e '
const walk = (value, path) => {
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) walk(child, path === "" ? key : `${path}.${key}`);
  } else console.log(path === "" ? "(top level)" : path);
};
walk(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")), "");
' "$HOME/.g3-evidence/region.json"
```

A key can itself carry a value when an object is keyed by name. If a path
names a password, a secret, a token or a connection string, or contains a
hostname or an id, stop: do not upload that file, delete it, and rotate any
credential it held per the leak warning. The facts it held can then only be
read in the Console, so they stay UNVERIFIED under the rule above.

Then print the value at only the paths that hold the four facts, one path per
run. An object or array prints as `(not a single value)`:

```sh
node -e '
const [file, path] = process.argv.slice(1);
let value = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
for (const key of path.split(".")) value = value?.[key];
console.log(value !== null && typeof value === "object" ? "(not a single value)" : String(value));
' "$HOME/.g3-evidence/region.json" '<dotted path from the listing>'
```

These two `node -e` snippets use only Node's standard library and were tried on
a sample file, not on `pscale` output. jq is not used; a jq equivalent is
UNVERIFIED.

- [ ] Each fact is recorded from its JSON file. If the CLI cannot show a fact,
      it may be read in the Console for the record, labelled
      `source: console` and UNVERIFIED in the ledger body, with the reason. It
      does not count toward G3 (see the rule above).
- [ ] Record the digest of each file (`shasum -a 256 "$HOME/.g3-evidence/"*.json`),
      as the [G0-b census](./g0b-auth-census.md#3-merge-and-summarise) does.
- [ ] Upload each file to the private evidence bucket, for example under the
      key `g3/<date>/<fact>.json`, then delete the local copies:
      `rm -r "$HOME/.g3-evidence"`. Deleting a file on an SSD is not forensic
      erasure; if a file held a hostname or a credential, the leak warning
      applies to it.
- [ ] The ledger body cites each evidence key and its SHA-256 digest, never a
      hostname or an id.
- [ ] End the CLI session in the same terminal, the way `pscale --help`
      documents, then confirm it is over: one read command must now fail
      because the CLI is not signed in. Its stdout is discarded, so nothing is
      printed if the sign-out did not work.

      ```sh
      # UNVERIFIED: no sign-out subcommand, flag or error text is confirmed.
      # Read the help output and replace each placeholder with what it documents.
      pscale <sign-out subcommand from --help> --help
      ( set +x; pscale <sign-out subcommand from --help> )
      ( set +x; pscale <subcommand that shows the region> <flags from --help: database gogocash-prod> > /dev/null ); echo "exit $?"
      ```

      A non-zero exit with an error that says the CLI is not signed in
      confirms it. An exit of 0 means the session is still live: sign out
      again before any agent session starts on this machine account.

- [ ] The ledger body states that the CLI session was ended and the sign-out
      confirmed, and that Decision 2 holds again.

## 8. Decision: IP restrictions

PlanetScale IP restrictions take CIDR rules, optionally per role or schema.
Hyperdrive connects from Cloudflare's shared address ranges, so a rule can admit
Cloudflare as a whole but not this account alone; password plus
`sslmode=verify-full` remains the control (A1.3, Network access row).

| Option | Rule at G3                                                                     | Effect                                                                    | Main trade-off                                                                                                              |
| ------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| A      | None                                                                           | Password and TLS only, as the plan assumed for Neon                       | The break-glass role is reachable from any network that has its password                                                    |
| B      | A per-role rule that limits `postgres` to the founder's admin network          | Break-glass needs the password and the network; services are not affected | Per-role rules on the chosen plan and route are UNVERIFIED; a network change locks the founder out until the rule is edited |
| C      | A database-wide rule for Cloudflare's ranges, Railway's egress and the founder | Every role is limited by network                                          | Railway static egress is UNVERIFIED, and Cloudflare's range list needs upkeep                                               |

Recommendation: **B** if the Console offers per-role rules on this route,
otherwise **A**, and revisit at the first service credential. No service
connects at G3, so only the break-glass role is exposed.

- [ ] The founder records the option chosen, and why, in the ledger entry.

## 9. Ledger entry

- [ ] Copy [`ledger/templates/g3-create-prod-database.md`](./ledger/templates/g3-create-prod-database.md)
      (not the generic TEMPLATE) to
      `entries/<date>-g3-create-prod-database.md`: `environment: production`,
      `plan_digest: none`, `run_id: dashboard`, and `post_counts` from the
      role diff (manifest roles, observed roles, extra roles, drift). The
      unsigned paste file is
      [g3-create-prod-database-draft.md](./g3-create-prod-database-draft.md).
      Do not sign it in the post-create PR.
- [ ] `run_id` stays `dashboard`: the template allows only a Depot run id, a
      Railway deployment id or `dashboard`, and the `pscale` evidence capture
      is neither of the first two.
- [ ] `result: PASS` only when step 6 passes, each of the four facts
      (region, version, HA topology and backup schedule) comes from a captured
      JSON file, every other row of step 7 is recorded or labelled UNVERIFIED,
      and the `pscale` sign-out is confirmed. A fact read only in the Console
      blocks PASS. The one exception is a founder decision, quoted exactly in
      this entry's body, that accepts the Console reading for that named fact;
      without it, G3 stays open until the JSON is captured.
- [ ] The body names the route, the version, the SKU and the IP-restriction
      decision, and states that the role diff does not cover schema or table
      privileges until D1 final (#3026). It cites the evidence key and the
      SHA-256 digest of each JSON file from step 7. No hostname, connection
      string, credential, person or id.

## Out of scope

- Table-level grants and `SECURITY DEFINER` money functions: D1 final (#3026).
- A Worker wrangler Hyperdrive binding before cutover. After `roles.sql`,
  re-point `planetscale-gogocash-prod-main-hg1x` to a least-privilege app
  role; do not bind a Worker yet.
- Service credentials, branches and the compare token: #3017, #3020, #3022.
- A new Postgres client adds the `sslmode=verify-full` startup assertion
  (zero-loss plan G3) when it ships, and a row in the
  [step 4 table](#clients-assert-sslmodeverify-full), which lists every client
  on main.
- The Neon fallback: if A1 is reversed, the role diff is unchanged, and the
  allowlist gets reviewed Neon entries in place of the PlanetScale ones.
