---
step_id: d4p-create-preview-database
environment: preview
plan_digest: none
operator: founder (KunanonJ) created the database in the PlanetScale dashboard; Grok Bot applied the SQL files with psql
approver: founder (KunanonJ)
approval_quote: "for #3380 please do it for me"
approved_at: 2026-10-07T21:15:00+07:00
pre_counts: none
post_counts: manifest_roles=15 provider_pscale_roles=7 pg_predefined_roles=16 observed_roles=39 extra_roles=0 attribute_drift=0 membership_drift=0 (manual catalog read)
run_id: dashboard
result: PENDING-FOUNDER
---

The founder created `gogocash-preview` on 2026-10-07, after #3377 merged,
and the role manifest and sync-bridge state schemas were applied the same
day. Environment preview only, synthetic data only under W-1
(`w-1-synthetic-only-preview-waiver`). No hostname, user name, branch name
or credential is recorded here.

Route (D4-P checklist steps 3, 6 and 7): PlanetScale dashboard create,
billed through Cloudflare, then `psql -X -v ON_ERROR_STOP=1` on the direct
port 5432 with `sslmode=verify-full sslrootcert=system`, as the provider
default `postgres` role.

Database: PlanetScale Postgres 18.6 (`SHOW server_version` reports
`18.6 (Debian 18.6-1.pgdg12+2)`), PS-5 single node (K-D2), AWS
ap-southeast-1 (Singapore), x86-64 (aarch64 is not offered in that region),
EBS storage.

IP restrictions: not restricted for preview. This is the founder's call
(D4-P checklist step 9, G3 step 8 options).
Preview has no IP restriction by founder decision (synthetic data only
under W-1). Production IP restriction is decided separately at G3.

Apply, 2026-10-07 about 19:15 ICT, in this order; each exited 0:

1. `packages/db/roles/roles.sql`, blob 45394420b4807decaa02f37947544f7ce9bf834f
2. `apps/sync-bridge/src/state/sync-schema.sql`, blob 73dd00a149aa3bee0c3f2506ef8e127bd4060ace
3. `apps/sync-bridge/src/state/control-schema.sql`, blob 0b9d4d90f7383f9d0007c3a8326f9cc86bf8492f
4. `packages/db/roles/roles.sql` again (same blob), so the guarded bridge_rw
   grants on the new sync tables apply.

Provenance: each file was byte-verified against main by its git blob SHA
before it was applied.

The only warning was `no privileges were granted for
"pg_current_wal_insert_lsn"`: the default `postgres` role is not a superuser
on PlanetScale. It is harmless here, because `bridge_rw` already has EXECUTE
on that function through PUBLIC (`has_function_privilege` returned true).

Role check: a manual catalog read of `pg_roles` and `pg_auth_members`
after the apply. It covers roles, attributes and memberships only. All 15
manifest roles exist with exactly the manifest attributes (LOGIN or NOLOGIN
as listed, NOINHERIT, no SUPERUSER, CREATEROLE, CREATEDB, REPLICATION or
BYPASSRLS, no password). Each of the 14 member roles is in `domain_usage`
with INHERIT TRUE, SET FALSE, ADMIN FALSE. `roles:diff` was not run from a
repository checkout against a `--print-query` snapshot. The transcribed
roles and memberships are committed as
`packages/db/test/role-diff-fixtures/preview-2026-10-07.json`, and
`roles:diff` PASSes on that fixture in CI. That read did not select
`rolconnlimit`, so the fixture records -1 (the manifest sets no limit).

Grants, read separately (not part of the role check): `domain_usage` has
USAGE on the 8 D1 schemas. `bridge_rw` has USAGE on `raw` and `sync`;
SELECT, INSERT, UPDATE, DELETE on `raw.docs`; SELECT, INSERT, UPDATE on
`sync.checkpoint` and `sync.stream_counts`; SELECT, INSERT on
`sync.checkpoint_history` and `sync.unmapped_events`; INSERT on
`sync.delete_log` and `sync.image_rebuilds`; USAGE on both sync sequences.
`sync.checkpoint` has all 16 columns, including the 8 control columns.
`sync.money_conversion_anomalies` and the identity and money_core typed
tables do not exist yet, so their guarded grants were skipped, as designed.
The role diff does not cover grants until D1 final (#3026).

Provider facts from this first snapshot, now in
`packages/db/roles/provider-roles.json`:

- `postgres`: LOGIN, INHERIT, not SUPERUSER, CREATEROLE, CREATEDB,
  REPLICATION, BYPASSRLS. Member of `pscale_superuser` (ADMIN, INHERIT,
  SET). It reaches `pg_signal_backend` through `pscale_superuser`; the
  direct `postgres` to `pg_signal_backend` membership the allowlist listed
  as UNVERIFIED is not observed.
- Creator ADMIN grants: `postgres` holds ADMIN TRUE, INHERIT FALSE, SET
  FALSE on each of the 15 roles `roles.sql` created, the PostgreSQL 16+
  rule for a non-superuser creator.
- Provider roles: `pscale_admin`, `pscale_exporter`, `pscale_managed`,
  `pscale_pgbouncer`, `pscale_replication`, `pscale_replication_ops`,
  `pscale_superuser`. `pscale_exporter` is in `pg_monitor`.
  `pscale_superuser` (NOLOGIN, not SUPERUSER) holds ADMIN, INHERIT and SET
  in 12 predefined roles and in `pscale_replication_ops`.
- The 16 `pg_*` predefined roles and the 3 `pg_monitor` memberships match
  the allowlist exactly.

D4-P checklist step 9: version 18.6 is recorded above. Backup schedule and
PITR window, update policy and branch protection beyond administrator-only
are UNVERIFIED (not read on this run). K-D4 (MCP connector scope) stays
founder-owned and is not recorded by this entry.

`result` stays PENDING-FOUNDER: checklist step 13 allows PASS only after
step 8 (`roles:diff` on a `--print-query` snapshot) passes. Only step 8
remains. Founder merge of this pull request is the approval record (D5
waived).
