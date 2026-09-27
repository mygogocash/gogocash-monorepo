# Mongo → Neon migration: P0 groundwork

Read-only tooling and maps for the approved Cloudflare Workers + Neon Postgres
migration. Nothing here writes to MongoDB, creates credentials, or touches Neon.

| Artifact                              | What it answers                                                                                                                                                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [tx-sites.md](./tx-sites.md)          | Every Mongo `withTransaction(` site: what it protects, what serializes it today, the Postgres approach and the concurrency test to write before its wave. Kept in sync with the code by `apps/api/src/audit/tx-sites-map.sweep.spec.ts`.               |
| `npm run export:mongo-index-baseline` | The live index inventory of every collection (key order, unique, sparse, partial, TTL, collation, multikey), plus the Postgres traits each index needs. Its `--json` output is the source for generating Postgres DDL and the index parity check.      |
| `npm run audit:money-precision`       | Counts only: for each money field, how many values are missing, null, non-numeric, negative, or carry more decimals than the target integer scale (THB 2, USD/USDT/cUSD 6, on-chain base units). This decides the money columns before any data moves. |

## Running the scripts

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

## Next (needs the gates in the migration plan)

The P0 spikes that need a Neon preview project — Hyperdrive latency from
Bangkok, 1,000 concurrent withdraws, change-stream kill and resume, Neon
`max_connections` and compute-restart time — wait for the #2785 credential
remediation and the DPA and privacy-notice update.
