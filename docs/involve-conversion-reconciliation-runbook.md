# Involve Conversion Reconciliation Runbook (#2092, #3098)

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
   - The environment variable `INVOLVE_RECONCILIATION_ENABLED=false` acts as an immediate circuit breaker. When set, the daily cron, the CLI runner and the Super Admin break-glass that runs it by hand (`GET /tasks/reconcile-conversions/:id`, which answers 200 with `skipped: true`) abort without querying Involve or updating MongoDB; the admin re-reads and the Super Admin break-glass `GET /tasks/update-status-conversions-is-pending/:id` answer 403; and the quest provisional-score re-read skips its ticks. It does not stop the 12-hour pull, or the month previews, which still read Involve but write no conversion (#5211; set it on both `gogocash-worker` and `gogocash-api`, see `knowledge/delivery/kill-switches.md`).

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

Queries Involve's `conversions/range` endpoint for historical monthly date ranges and updates conversion statuses in MongoDB.

**Default is dry-run** (read-only). `--apply` refuses without `--confirm`. Do **not** run apply against production from an agent VM; production apply is founder-authorized ops only.

```bash
# Step 1: Dry-run preview (verifies targets and estimates backfill scope):
npm --workspace=apps/api run reconcile:involve-pending-cohorts:dry

# Step 1b: Dry-run the Jan-May 2026 stuck-Pending backlog (#3098):
npm --workspace=apps/api run reconcile:involve-pending-cohorts -- --dry-run --from=2026-01 --to=2026-05

# Step 2: Apply reconciliation across past 4 monthly cohorts (fixed window):
MONGO_URI='<uri>' npm --workspace=apps/api run reconcile:involve-pending-cohorts:apply

# Step 2b: Apply an exact month range, e.g. Jan-May 2026 (founder-authorized production only):
MONGO_URI='<uri>' npm --workspace=apps/api run reconcile:involve-pending-cohorts -- --apply --confirm --from=2026-01 --to=2026-05

# Apply the nightly rule (4 months + older months that still have Pending rows):
MONGO_URI='<uri>' npm --workspace=apps/api run reconcile:involve-pending-cohorts -- --apply --confirm --include-all-pending

# Same, plus the #3110 status months (what PARTNER_REREAD_BY_STATUS_ENABLED=1 runs nightly):
MONGO_URI='<uri>' npm --workspace=apps/api run reconcile:involve-pending-cohorts -- --apply --confirm --include-all-pending --by-status

# Custom lookback duration (e.g. past 6 months, fixed window only, at most 24):
MONGO_URI='<uri>' npm --workspace=apps/api run reconcile:involve-pending-cohorts -- --apply --confirm --months=6
```

In a month older than the 4-month window, apply re-reads only rows that are still open in GoGoCash (Pending or held) or that GoGoCash has never stored; Confirmed and Rejected rows there are left alone. In every month, a partner row that would move a Confirmed or Rejected row back to Pending is not applied. If the output lists `deferredCohorts`, the per-run limits left those months for later; re-run with `--from/--to` for them.

**Never-stored floor (#4157):** in every month, a partner row GoGoCash has never stored is applied only from 2026-01 on. The partner's history before then belongs to the legacy programmes, and none of it names a member. The apply result counts these rows as `skippedNeverStoredBeforeFloor`. The dry run audits GoGoCash's own rows only, so it cannot show how many partner rows the floor will skip. To import one specific older row, use `PATCH /admin/update-conversion/:id`, where `:id` is the Involve `conversion_id` (it answers 403 while `INVOLVE_RECONCILIATION_ENABLED=false` on `gogocash-api`, #5211). It needs an approver or higher, or a custom role that holds `conversion:manage`. It looks the row up at Involve by that id with no date window, so the month does not matter, and the row still goes through every ingest guard.

**Count of legacy rows held as `activation_receipt_unresolved` (#4157):** `apps/api/scripts/census-legacy-quarantine.ts` is the runner. It is read only and prints counts, never rows. Run it away from the 03:30 ICT re-read, with a read-only `MONGO_URI` and `--confirm-target=<hosts>/<database>` (the usage is in the script header). This line ends when #4157 closes: the script is then retired, or ported to Postgres with the other read-only scripts if #4157 is still open at the switch.

---

### 3.3. Automated Daily Cron (`TasksService.handleHistoricalReconciliation`)

- **Schedule:** Runs every day at 03:30 AM Asia/Bangkok (`0 30 3 * * *`).
- **Scope (#3098):** Always re-pulls the last 4 calendar months. Also re-pulls older months that still have at least one **Pending** Involve conversion: Pending is re-read until final, however old. In those older months only rows still open in GoGoCash (or never stored) are re-read; Confirmed/Rejected rows older than 4 months are not.
- **Never-stored floor (#4157):** a row GoGoCash has never stored is imported only from 2026-01 on, in every month, including the open-claim months below. A skipped row that carries a member tag (`aff_sub1` `user_id:<id>`) logs `involve_reconciliation_floor_skipped_member_tag` and also emails ops (`ops.conversion.floor_skipped_member_tag`, at most once per month per Bangkok day, listing up to 20 Involve conversion IDs); that is not expected, so investigate any occurrence and import the row with `PATCH /admin/update-conversion/:id` (the Involve `conversion_id`; see above, including the 403 while the switch is off). A send that does not go out logs `involve_reconciliation_floor_alert_failed` (status `failed`, `skipped_not_configured` or `not_wired`). A `failed` send that reached the claim keeps that day's claim, so the next try is the next Bangkok day the month is read; `skipped_not_configured` and `not_wired` are decided before the claim, so the next run tries again.
- **Statuses only move forward:** a partner row that would move a Confirmed or Rejected row back to Pending is not applied (`involve_reconciliation_backwards_ignored` log line).
- **Same rule for every partner notice (#3107):** the conversion lifecycle refuses any postback, pull or replay that would move an approved, paid or rejected row back to an open status (pending, processing or a hold). Nothing on the conversion changes. Each refusal logs `status_regression_ignored` (source, provider conversion id, from, to, adapter) and is recorded once in `quest_conversion_quarantine` with `reason: status_regression_ignored` and `status: dismissed`. Admin and break-glass writes are not partner notices and are not judged by this rule.
- **Per-run limits:** at most 6 older Pending months per run (rotating by day, so every month is reached within a few nights), at most 500 pages of 100 rows per month, and a 30-minute budget for the older months, checked before each page. Months left over are logged as `involve_reconciliation_deferred`. A failed month or row is logged and retried the next night; it never ends the run.
- **Status rule (#3110, off until `PARTNER_REREAD_BY_STATUS_ENABLED=1` on the worker):** older months also join when they hold a Confirmed (`approved`/`paid`) row changed in the last **30 days**, a Rejected row changed in the last **90 days**, or the purchase of an open missing-order claim (`pending` / `under_review`). They share the older-month limits and rotation above. In those months a Confirmed or Rejected row is re-read while its own window is open (its last write is the clock); statuses still only move forward. The 4-month window is unchanged and still re-reads every row in it.
- **Optimise and AccessTrade (#3110, off until `PARTNER_REREAD_OTHER_NETWORKS_ENABLED=1`, plus each network's `ENABLE_*_CONVERSION_INGESTION=true`, on the worker):** the last 4 months, month by month, oldest first; at most 50 pages (Optimise) / 250 pages (AccessTrade) a month and a 20-minute budget per network, checked before each month. Every row goes through the same ingest path and lifecycle as a partner notice. A month that hits the page cap or fails is a failed month and writes nothing. Their Pending rows older than 4 months are not re-read yet. As with Involve, the partner's API is authoritative: a row it confirms releases a postback-trust hold (`predates_mint`) on that row, so review held Optimise / AccessTrade orders before turning this on.
- **Failed month = failed run (#3110):** a failed month, or a failed month lookup, still does not stop the other months, but the run is reported as failed: the `purchase_pull` flow health shows the error, and the partner's health counters in `partner_reread_health` count it.
- **Health alert (#3110):** `ops.conversion.partner_reread_unhealthy` emails super admins and admins after **2 failed runs in a row**, or after **24 hours** in which every run found 0 orders, per partner (Involve Asia, Optimise, AccessTrade), at most once a Bangkok day for each kind. The 12-hourly pull counts as an Involve run. Partner name, counts and months only.
- **12-hourly pull:** still the rolling 30-day `syncConversion` window for recent freshness; older Pending months are the nightly job's work.
- **Monitoring:** Heartbeat and execution duration are recorded under the `'purchase_pull'` scheduled flow health metric in MongoDB; partner health under `partner_reread_health`.
- **Monthly archive (#3110):** see [partner-reread-archive-runbook.md](./partner-reread-archive-runbook.md). Dry run by default; never uploads.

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
3. [ ] For the Jan-May 2026 Shopee backlog (#3098): dry-run `--from=2026-01 --to=2026-05` and confirm about 200 Pending rows.
4. [ ] Perform apply backfill on staging environment first.
5. [ ] Verify that `approved` conversions have generated appropriate ledger point movements without duplicate credits.
6. [ ] Execute apply on production worker (founder-authorized): `--from=2026-01 --to=2026-05`, or `--include-all-pending`.
7. [ ] Re-run audit tool to confirm historical cohorts transition from `FROZEN` to `RESOLVED` / `SETTLING`.
8. [ ] Re-check the 58 old missing-order claims from #3094 after the same months have been re-read.
