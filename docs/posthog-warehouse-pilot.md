# PostHog Phase 5 — Sanitized Warehouse Pilot (PH-5.2)

Design record for a future PostHog Data Warehouse pilot. **No warehouse
source is connected by this doc.** This defines the guardrails that must
hold before any Mongo-backed data is exposed to PostHog's warehouse
integration.

## No direct production Mongo connection

- PostHog's Data Warehouse source connectors (Postgres/MySQL/generic SQL)
  must **never** point at the production Mongo cluster (Railway `rs0` — see
  `knowledge/platform/mongo-ops.md`) directly.
- Production Mongo is the money-path system of record
  (`knowledge/ledger/postback-pipeline.md`,
  `knowledge/ledger/reconciliation.md`). A warehouse pilot is an analytics
  convenience, not a second path allowed to read (or ever write) live
  transactional collections.
- If/when a connector is set up, it must read from a **replica or scheduled
  export**, never the primary that the API and cron read/write.

## Daily aggregate views only

- Only pre-aggregated, daily-refreshed views are eligible for the warehouse
  pilot — e.g. "conversions per day per offer category", "withdrawals
  completed per day", "quest completions per day". No per-document or
  per-transaction table is exposed.
- Aggregation must happen **before** data reaches PostHog — either as a
  materialized view/scheduled export job that already rolls up to daily
  granularity, or via the existing `conversion_volume_weekly`-style manifest
  insights (`packages/analytics-schema/posthog/manifest.ts`) which already
  operate on ingested events, not raw Mongo documents.
- Freshness requirement: daily is the ceiling, not a floor — do not wire a
  near-real-time or per-event sync into the warehouse pilot; that reintroduces
  the row-level exposure this doc exists to prevent.

## Excluded fields — no exceptions

The following must never appear in any view exposed to the warehouse pilot,
even in aggregate form if the aggregate's grouping key is one of them:

- **Person-level identifiers**: user id, distinct_id, email, phone, device
  id, IP address, or any column that lets someone re-identify a specific
  customer from the warehouse side.
- **Precise financial values**: exact wallet balances, exact withdrawal
  amounts, exact commission amounts per transaction. Aggregate *counts*
  (e.g. "142 withdrawals completed on 2026-07-20") are fine; aggregate
  *sums or averages of money* are not, because a sum over a small daily
  cohort can still leak an individual's approximate transaction size.
- Anything already classified as sensitive under
  `knowledge/practice/security-baseline.md` (PDPA/GDPR-scoped fields).

## Reconciliation stays first-party

- Financial reconciliation (`knowledge/ledger/reconciliation.md`) continues
  to run against production Mongo directly, through existing first-party
  tooling. The warehouse pilot is never a reconciliation source — it is
  read-only, aggregate-only, and lossy by design (that's the point), so it
  cannot be trusted to balance the ledger.
- If a discrepancy is ever noticed via a warehouse-pilot dashboard, the
  response is to go re-run the real reconciliation runbook against Mongo,
  not to "fix" the number in the warehouse view.

## Status

**Not built.** This is the accepted design for whoever picks up the pilot.
Before connecting anything:

1. [ ] Identify the specific daily aggregate views to expose (start with 1–2,
       not the whole schema).
2. [ ] Confirm the export/replica path never touches the primary write path.
3. [ ] Run the excluded-fields checklist above against the actual view SQL
       before connecting PostHog.
4. [ ] Get explicit founder/CTO sign-off (R1 — costly to reverse once
       external data-sharing habits form around a dashboard).
