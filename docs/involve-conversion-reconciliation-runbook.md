# Involve Conversion Reconciliation Runbook (#2092)

Operational runbook and architecture specification for auditing, reconciling, and backfilling historical Involve Asia affiliate conversion cohorts that are frozen in `pending` status.

---

## 1. Problem Context & Root Cause Analysis

In August 2026, an investigation into a perceived drop in affiliate cashback revealed two distinct factors:

1. **Commercial Reality (Shopee Commission Cut):**
   - Attribution is **98.8% healthy** with intact member `aff_sub1` sub-tracking IDs.
   - Gross affiliate commission plummeted because Shopee TH CPS reduced commission rates from **0.905%** (AMS tier) to **0.404%** (non-AMS standard tier) on GoGoCash's primary volume driver (~85% GMV).
   - In addition, comparing mid-month MTD snapshots against complete prior months created an optical trough.

2. **Technical Ingestion Defect (30-Day Hardcoded Lookback Window):**
   - Historical conversion statuses were only synchronized via incoming postback webhooks or the 12-hour Railway sync `JobService.syncConversion()`.
   - `JobService.syncConversion()` hardcoded a strict 30-day window (`new Date().setDate(new Date().getDate() - 30)`).
   - Involve merchants (particularly Shopee, Lazada, and travel brands) routinely take **30 to 90 days** to validate and settle e-commerce conversions.
   - Any conversion that did not receive a webhook or settle within 30 days aged out of the query window and became **permanently frozen in `pending` status**:
     - **June 2026:** 2,024 pending conversions
     - **July 2026:** 2,335 pending conversions
     - **August 2026:** 1,669 pending conversions
   - The legacy Cloud Scheduler cron `updateStatusConversionIsPending` was parked during the Railway platform cutover without an equivalent replacement.

---

## 2. Hard Invariants & Guardrails

1. **Authoritative Ingestion Only (No Bulk DB Mutations):**
   - Status transitions must route strictly through `ConversionIngestService.upsertFromAuthoritativePull()`.
   - Direct bulk database updates (e.g. `updateMany({ conversion_status: ... })`) are **strictly prohibited**. The authoritative ingest service manages attribution lineage, sanitizes internal fields, awards member points/wallet balances idempotently, and evaluates quarantine rules.
2. **Worker-Only Cron Execution:**
   - The daily cron job runs on `gogocash-worker` only (`CRON_ENABLED=true`), never on web API instances (`CRON_ENABLED=false`).
3. **Emergency Kill Switch:**
   - The environment variable `INVOLVE_RECONCILIATION_ENABLED=false` acts as an immediate circuit breaker. When set, both the daily cron and CLI runner safely abort without querying Involve or updating MongoDB.

---

## 3. Tooling & Usage

### 3.1. Read-Only Cohort Audit (`audit:involve-pending-cohorts`)

Scans MongoDB to identify frozen, settling, and resolved cohorts without writing or mutating any data:

```bash
# Human-readable table report across all cohorts:
npm --workspace=apps/api run audit:involve-pending-cohorts

# Target a specific cohort:
npm --workspace=apps/api run audit:involve-pending-cohorts -- --cohort=2026-06

# Structured JSON output for automation:
npm --workspace=apps/api run audit:involve-pending-cohorts -- --json
```

**Health Classifications:**

- `FROZEN`: Cohort is older than 60 days, holds pending conversions, and has had no status updates in the last 14 days.
- `SETTLING`: Cohort has pending conversions but is under 60 days old or has had updates within the last 14 days.
- `RESOLVED`: Zero pending conversions remaining in the cohort.

---

### 3.2. Reconciliation Runner (`reconcile:involve-pending-cohorts`)

Queries Involve's `conversions/range` endpoint for historical monthly date ranges and updates conversion statuses in MongoDB:

```bash
# Step 1: Dry-run preview (verifies targets and estimates backfill scope):
npm --workspace=apps/api run reconcile:involve-pending-cohorts:dry

# Step 2: Apply reconciliation across past 4 monthly cohorts (June, July, August, September):
MONGO_URI='<uri>' npm --workspace=apps/api run reconcile:involve-pending-cohorts:apply

# Custom lookback duration (e.g. past 6 months):
MONGO_URI='<uri>' npm --workspace=apps/api run reconcile:involve-pending-cohorts -- --apply --confirm --months=6
```

---

### 3.3. Automated Daily Cron (`TasksService.handleHistoricalReconciliation`)

- **Schedule:** Runs every day at 03:30 AM Asia/Bangkok (`0 30 3 * * *`).
- **Scope:** Sweeps the past 4 monthly cohorts (120-day trailing window) to continuously pull settled conversions.
- **Monitoring:** Heartbeat and execution duration are recorded under the `'purchase_pull'` scheduled flow health metric in MongoDB.

---

### 3.4. On-Demand API Route

Triggerable on the production worker or staging API:

```bash
curl -X GET "https://api.gogocash.co/tasks/reconcile-conversions/<FIREBASE_API_KEY>?months=4"
```

---

## 4. Verification & Handoff Checklist

1. [ ] Run `npm --workspace=apps/api run audit:involve-pending-cohorts` to verify current pending counts by cohort.
2. [ ] Execute dry-run preview: `npm --workspace=apps/api run reconcile:involve-pending-cohorts:dry`.
3. [ ] Perform apply backfill on staging environment first.
4. [ ] Verify that `approved` conversions have generated appropriate ledger point movements without duplicate credits.
5. [ ] Execute apply on production worker.
6. [ ] Re-run audit tool to confirm historical cohorts transition from `FROZEN` to `RESOLVED` / `SETTLING`.
