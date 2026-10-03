# Mongo → Neon migration

The plans, maps and read-only tooling for the approved Cloudflare Workers + Neon
Postgres migration. Nothing here writes to MongoDB, creates credentials, or
touches Neon.

## Plans

Every migration issue cites these by section. Passages that name credentials,
hostnames, buckets or unremediated exposures live in the private risk register,
not in git. `npm run check:links` fails when a section link stops resolving, or
when either plan gains a known sensitive shape: a URL, a hostname on its TLD
allowlist, a host:port pair, an IP, an email, a 32-hex or Neon id, a credential
pattern, the issue's exposure wording, or a deny-listed bucket or project name
(`scripts/check-migration-docs.mjs`). It is a deny-list, not a proof, so review
any new gate evidence by hand before it lands here.

| Document                                     | What it answers                                                                                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [zero-loss-plan.md](./zero-loss-plan.md)     | The reviewed zero-data-loss plan v3 (2026-09-30): the invariants, gates, stages D0–D4, the three routes and the founder decisions, with errata for anything found after review. |
| [approved-program.md](./approved-program.md) | The program approved on 2026-09-27: the Workers rewrite on Neon, its phases and waves, and the Gate-1 decisions.                                                                |

## Ledger

[ledger/README.md](./ledger/README.md): one signed, PII-free entry per Gate-2 step and per "signed" item (plan §2.2). Each entry carries the founder's detached signature, checked by `node scripts/check-migration-ledger.mjs` in the DevSecOps provenance job. Automerge refuses any PR that touches the ledger.

## Runbooks

[g0b-auth-census.md](./g0b-auth-census.md): gate G0-b, the 7-day census of which principals authenticate to production MongoDB and from which appName. `scripts/migration/mongo-auth-census.mjs` reduces Railway log lines to value-free `(user, appName)` pairs as they stream through it; raw lines are never saved.

[g3-checklist.md](./g3-checklist.md): gate G3, creating `gogocash-prod` on PlanetScale Postgres 17 (Amendment A1): version 17 selected explicitly, Singapore, the HA cluster, administrator-only branch deletion, the IP-restriction decision and the A1.7 facts to record. It applies `packages/db/roles/roles.sql` (roles with no passwords) and proves the result with `npm run roles:diff -w @gogocash/db`, a value-free diff of a `pg_roles` / `pg_auth_members` snapshot against the manifest and the provider allowlist `packages/db/roles/provider-roles.json`. The diff covers roles, attributes and memberships; schema and table privileges join it with D1 final (#3026). Issue #3024.

[apps/ops-run/README.md](../../apps/ops-run/README.md): the digest-gated runner for Gate-2 MongoDB steps (#3042): `images-on`, `images-off`, `oplog-retention` (G5) and `purge-identity-documents` (D0.5), plus the read-only `oplog-window` check (#3013). A dry-run is the default and sends reads only; apply needs the `plan_digest` of a plan recomputed from live state and a scheduled restore-drill PASS no older than 7 days (G4), then prints a draft ledger entry. Not deployed yet, and apply fails closed until the founder decides the G4 evidence source.

[g5-runbook.md](./g5-runbook.md): gate G5 (#3013), the 72 h oplog and pre-image retention horizon. The reviewed start-command change adding `--oplogMinRetentionHours 72`, the §7.6 order (preview D4-P first; no production oplog change before #3014), the read-only `oplog-window` check (exit 0 PASS, 6 FAIL; the weekly record needs an observed 72 h window, and `--post-apply` judges the configuration alone), a disk-headroom sizing worksheet (formulas only) and the open discrepancies, including that no issue owns mongo-preview's retention.

[maintenance-contract.md](./maintenance-contract.md): the refusal the API sends during a maintenance window (#3040) and how the customer app handles it (#3041). The code is `MAINTENANCE`, with 503 for writes and 504 for the mint and click-out family. The page lists what each flow shows and records the OTA decision: JavaScript only, so it ships as an OTA update that reaches only runtime 1.0.10 binaries, and older binaries get the 504's retryable provider state.

## Evidence

[phase0-evidence.md](./phase0-evidence.md): value-free results of the §14.2-A change-stream capture probes (#3045), one row per probe and pinned image, what each PASS means, and what the bridge must take from them. Probes 1–5 PASS on mongod 8.0.28 (local macOS build); the Linux image rows exist only in the step summary of `.depot/workflows/capture-probes.yml` until its collapsed results JSON is fed back to `probes:report --in`. Probe 6 and the production `server_version` run are deferred. The harness is `scripts/migration/capture-probes/` (`npm run probes:capture`, `npm run probes:report`).

## Maps

| Map                                                  | What it answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [tx-sites.md](./tx-sites.md)                         | Every Mongo `withTransaction(` site: what it protects, what serializes it today, the Postgres approach and the concurrency test to write before its wave. Kept in sync with the code by `apps/api/src/audit/tx-sites-map.sweep.spec.ts`.                                                                                                                                                                                                                                                                                                    |
| [inbound-manifest.json](./inbound-manifest.json)     | Every inbound provider route (postbacks, payment and billing webhooks, bank-link callbacks, chat webhooks, the rewarded-ads SSV, partner events) with its cutover strategy from plan §9.1: edge hold, provider retry, enforce-then-hold, hold or stop issuance, plus its preconditions and unverified provider behaviour. Generated by `npm run audit:inbound-manifest -w gogocash-api`; `apps/api/src/audit/api-route-inventory.spec.ts` fails when a public, internal or partner write route, or a raw-body route, is classified nowhere. |
| [data-contracts.md](./data-contracts.md)             | One code-derived contract per collection (`packages/db/contracts/code`), versioned by fingerprint, and the D1 draft DDL generated from them (`packages/db/ddl/draft`), with what the draft defers and why. `apps/api/src/audit/data-contract-drift.sweep.spec.ts` fails when a schema or raw collection name changes without a version bump.                                                                                                                                                                                                |
| [d1-index-parity.md](./d1-index-parity.md)           | The D1 index-parity check and catalog lints (#3026): every Mongo index recreated in the applied draft or left out under a recorded waiver, read from the Postgres catalog on PGlite, plus the identifier, reserved-column and money-column lints, the waiver policy and the one-off #3033 baseline run that keeps live baselines and reports out of git.                                                                                                                                                                                    |
| [disposition-register.md](./disposition-register.md) | Plan §3.1 (D0.5): one row per sensitive path (national IDs, passwords, credentials and tokens, payout accounts, raw provider payloads, GoGoTrack observations) with its data class, legal basis, proposed decision, and, once signed, approver, counts and ledger id. It never holds a value. `npm run check:disposition-register`, run on every push in CI and pre-push, fails when a code-contract path its patterns tag has no row or exemption, or a row is malformed, overlaps another or names nothing.                               |
| [data-inventory.md](./data-inventory.md)             | Every store that holds or will hold migration-relevant personal data (plan §11.2): its status, max age against the §11.1 budget, reader, erasure path and owner, with each window marked as configured, not yet configured, UNVERIFIED or waiting for decision 5.                                                                                                                                                                                                                                                                           |

## Read-only scripts

| Script                                                         | What it answers                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run export:mongo-index-baseline`                          | The live index inventory of every collection (key order, unique, sparse, partial, TTL, collation, multikey), plus the Postgres traits each index needs. Its `--json` output is the source for generating Postgres DDL and the index parity check.                                                                                                   |
| `npm run audit:money-precision`                                | Counts only: for each money field, how many values are missing, null, non-numeric, negative, or carry more decimals than the target integer scale (THB 2, USD/USDT/cUSD 6, on-chain base units). This decides the money columns before any data moves.                                                                                              |
| `npm run archive:meta -w @gogocash/data-model -- <archive.gz>` | Value-free evidence for one mongodump archive (`archive-meta/v1`): server and tool versions, per-namespace counts, sizes and EOFs, and the oplog section's first and last timestamps, the T0 source of plan §6.1. It never prints a document value, field name, index or collection option. The reader behind it is `@gogocash/data-model/archive`. |
| `node scripts/migration/census.mjs --fixture --source preview --out <dir>` | The D0 census (#3029): namespaces, keys, BSON edges, ids, dates, money rules, the writer map and one live contract per namespace, as counts, paths, BSON types and per-run HMAC ids only. Proven on the synthetic fixture; real archives run only in the dispatch-only `migration-census.yml` after G1, G2 and decision 1. [Runbook](./census.md).  |

### Running the scripts

Both scripts print the target as host and database name only, never the
connection string, credentials, document values or ids. A Mongo user with the
built-in `read` role is enough. The database name comes from `MONGO_URI`; with no
path the driver default `test` applies, which is the real preview database name,
and the output says which source was used.

The Railway API image has no `npm` and `MONGO_URI` resolves only on Railway's
private network, so run them inside the container:

```bash
railway ssh --environment preview --service gogocash-api-preview -- \
  'node -r ./scripts/register-swc-runtime.cjs scripts/export-mongo-index-baseline.ts --json 2>/dev/null' \
  > mongo-index-baseline.preview.json && jq empty mongo-index-baseline.preview.json

railway ssh --environment preview --service gogocash-api-preview -- \
  'node -r ./scripts/register-swc-runtime.cjs scripts/audit-money-precision.ts --json 2>/dev/null' \
  > money-precision.preview.json && jq empty money-precision.preview.json
```

Start on preview. Run against production only with explicit approval: both
scripts are read-only, but the money audit scans each money collection once
(`--max-time-ms`, default 120000 per query) and the index export's multikey probe
can scan a collection that has no array values (`--no-multikey-probe` skips it).
Useful flags: `--collection=a,b`, `--inventory` (money field list, no database),
`--fail-on-findings` (exit 3), `--help`.

Keep the outputs out of the repository: they describe production data shape.
Store them with the migration evidence, not in git.

## Next (needs the gates in the [zero-loss plan](./zero-loss-plan.md#21-gates))

The P0 spikes that need a Neon preview project — Hyperdrive latency from
Bangkok, 1,000 concurrent withdraws, change-stream kill and resume, Neon
`max_connections` and compute-restart time — wait for the #2785 credential
remediation and the DPA and privacy-notice update.
