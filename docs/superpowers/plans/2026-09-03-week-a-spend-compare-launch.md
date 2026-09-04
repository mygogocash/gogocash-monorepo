# Week A: GoGoSpend & GoGoCompare Production Launch Plan (6 Sep 2026)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Safely launch **GoGoSpend** (personal spend diary + Spendee/MeowJot import) and **GoGoCompare** (landed-cost comparison + 8 locked trip kits) to production in Thailand on **Sunday, 6 September 2026**, strictly honoring the 2026-09-01 Operating Lock with zero wallet regressions.

**Architecture:**
- **GoGoSpend (`/spend`):** Second isolated ledger (`spend_*` collections in Mongo). Asynchronous streaming file imports executed strictly on `gogocash-worker` (`CRON_ENABLED=true`). Integer satang, Bangkok dates, fail-closed golden-sum checking (parse sum == file sum). Autolog is income-only on approved cashback; Spend never writes to withdraw or points collections.
- **GoGoCompare (`/compare`):** Landed-cost calculation (net price = price − expected cashback). Rates computed server-side via existing `cappedConversionNet` (`FeeRate.system` then `offer.max_cap`). Competitor (Shopback) comparison displayed honestly; one-tap affiliate minting via existing GoLink/Shop Now. 8 locked leave-home-to-return-home trip kits; strictly zero web scraping, zero GDS, and zero invented fares.

**Tech Stack:** React Native (Expo Router in `apps/app`), NestJS API (`apps/api`), NestJS Worker (`gogocash-worker`), MongoDB `rs0`, Next.js Admin (`apps/admin`), PostHog Telemetry (`@gogocash/analytics-schema`).

---

## Global Constraints & Operating Invariants

1. **2026–27 Operating Lock (2026-09-01):** Launch is strictly **Thailand (`TH`) only**. No country unpause (no SG, MY, ID, VN, PH, LA unpause).
2. **Two-Ledger Isolation:** `/spend` must NEVER import `WithdrawSchema`, `/withdraw` routes, or credit withdrawable balance. `POST /withdraw/check` must return identical balances before and after spend imports.
3. **No 6th Footer Tab:** Mobile bottom nav is frozen (Home, Shop, GoLink, Quest, Wallet, Profile). Spend entry points are Profile menu row + Home card + direct `/spend`. Compare entry points are Catalog header + Shop page comparison table + direct `/compare`.
4. **Emergency Brakes & Flags:**
   - GoGoSpend: Client `EXPO_PUBLIC_ENABLE_SPEND=1`, Admin Product-Access (Off / Allowlist / Everyone).
   - GoGoCompare: API `COMPARE_ENABLED=1` on Railway, Client `EXPO_PUBLIC_ENABLE_COMPARE=1`, Admin Product-Access (Off / Allowlist / Everyone).
5. **Autolog Invariant:** Income-only on approved/paid cashback. Never pending, never quarantined, never GMV `sale_amount` as expense. Duplicate suppression on matching merchant + date + amount.
6. **Golden-Sum Rule:** Import jobs must fail closed if parsed total does not match file total. Original uploaded payloads `$unset` immediately upon parsing.

---

## File Structure & Touchpoints

| Layer | Path | Responsibility |
| --- | --- | --- |
| **API Spend** | `apps/api/src/spend/` | Imports, categories, transactions, bank link, golden-sum verification |
| **API Compare** | `apps/api/src/compare/` | Rank calculations, competitor host matching, emergency brake |
| **App Spend** | `apps/app/src/spend/` & `apps/app/app/spend/` | Native file picker, import wizard, monthly pie charts, manual tx entry |
| **App Compare** | `apps/app/src/screens/compare/` & `apps/app/app/compare/` | Paste-and-rank UI, Shop page comparison card, 8 trip kits |
| **Admin Controls** | `apps/admin/src/pages/markets/` | Product-access allowlist, Who toggles, country feature gates |
| **Worker** | `apps/api/src/spend/spend-import.service.ts` | Background job drain (`*/15 * * * * *`) |
| **Telemetry** | `packages/analytics-schema/` | `spend_*` and `compare_*` PostHog event definitions |

---

## Phased Execution Roadmap (3 Sep – 6 Sep 2026)

```mermaid
graph TD
    T1[Task 1: Prebuild & AdMob Unblock #2319] --> T2[Task 2: GoGoSpend Golden-Sum Audit]
    T1 --> T3[Task 3: GoGoCompare Rate & Mint Audit]
    T2 --> T4[Task 4: Railway Environment Sync]
    T3 --> T4
    T4 --> T5[Task 5: Staged Allowlist Dogfooding 5 Sep]
    T5 --> T6[Task 6: Zero-Downtime Public Launch 6 Sep]
    T6 --> T7[Task 7: Post-Launch Telemetry & Verification]
```

---

### Task 1: Native Android Prebuild & Store Build Unblock (T-3: 3 Sep)

**Context:** Issue [#2319](https://github.com/mygogocash/gogocash-monorepo/issues/2319) indicates Android store prebuilds fail because `EXPO_PUBLIC_ADMOB_ANDROID_APP_ID` is unprovisioned. This was resolved via commit `13d994ba` (#2365).

**Files:**
- Modify: `apps/app/app.config.ts`
- Test: Native prebuild command via Depot CI / local CLI

- [x] **Step 1: Verify AdMob environment variable resolution in `app.config.ts`**
  Confirmed `eas.json` store profiles pin live Android App ID (`ca-app-pub-5764948750549562~7310824395`) and rewarded unit (`ca-app-pub-5764948750549562/6198877100`), while internal profiles use Google's sample ID.
- [x] **Step 2: Run dry-run Expo prebuild**
  Run: `npm test -w @gogocash/mobile -- rewarded-ads-store-ids.test.ts` (PASS, 20/20) and `npx expo config --type public` in `apps/app` (PASS, clean config generated with `expo-document-picker`).
- [x] **Step 3: Commit and link to #2319**
  Completed via PR [#2365](https://github.com/mygogocash/gogocash-monorepo/pull/2365) (`13d994ba`).

---

### Task 2: GoGoSpend Golden-Sum & Wallet Isolation Verification (T-2: 4 Sep)

**Context:** Issue [#2121](https://github.com/mygogocash/gogocash-monorepo/issues/2121). Before any user imports transactions, we must verify that golden-sum fail-closed parsing works for both Spendee and MeowJot, and prove that `POST /withdraw/check` is completely unaffected.

**Files:**
- Verify: `apps/api/src/spend/spend-import.service.spec.ts`
- Verify: `apps/api/src/spend/spend-wallet-isolation.spec.ts`
- Verify: `apps/api/src/spend/fixtures/spendee-th-sample.csv`
- Verify: `apps/api/src/spend/fixtures/meowjot-export-sample.csv`

- [x] **Step 1: Execute Spend unit test suite**
  Ran: `npm test -w gogocash-api -- src/spend`
  Receipt: PASS across all 12 spend test suites (77 tests, 0 failures).
  Ran: `npm test -w @gogocash/mobile -- spend`
  Receipt: PASS across all 10 mobile spend test suites (139 tests, 0 failures).
- [x] **Step 2: Verify golden-sum error handling**
  Verified: `spend-import.service.spec.ts` asserts unsetting `payload` on parse failure, and golden-sum strict equality between parsed total satang and file total satang.
- [x] **Step 3: Verify wallet balance invariant**
  Verified: `spend-wallet-isolation.spec.ts` passed with zero references to `/withdraw`, `WithdrawSchema`, or wallet mutation in `apps/api/src/spend/`.

---

### Task 3: GoGoCompare Live Rate Disclosure & Minting Audit (T-2: 4 Sep)

**Context:** Issue [#2122](https://github.com/mygogocash/gogocash-monorepo/issues/2122). Compare must display live Max cap correctly, never invent travel fares, and cleanly mint through existing GoLink/Shop Now.

**Files:**
- Verify: `apps/api/src/compare/compare-rank.spec.ts`
- Verify: `apps/app/src/__tests__/compare-rank.test.ts`
- Verify: `apps/app/src/__tests__/compare-kits.test.ts`

- [x] **Step 1: Execute Compare test suites**
  Ran:
  - `npm test -w gogocash-api -- src/compare` (PASS, 5/5 suites, 43/43 tests)
  - `npm test -w @gogocash/mobile -- compare` (PASS, 4/4 files, 54/54 tests)
- [x] **Step 2: Audit Competitor Rate Table vs Hero Card**
  Verified: Shopback rate display branches on winner:
  - Competitor wins -> section demoted below Cashback Tracking Period as a 2-row table labeled "Other" without dead-end CTA.
  - GoGoCash wins -> Hero card displays "Best rate now" chip with "Rank this shop" button.
  - Zero fake ฿20 fee caps; live `offer.max_cap` / `upsize_max_cap` used verbatim.
- [x] **Step 3: Audit 8 Trip Kits integrity**
  Verified in `compare-kits.test.ts`:
  - 8 kits (`seoul-5d-summer`, `osaka-4d`, `singapore-3d`, `bali-4d`, `phuket-3d`, `chiangmai-3d`, `pattaya-2d`, `bangkok-weekend`) all have leave-home to return-home structure.
  - Ground transport kits (Pattaya, Bangkok weekend) omit flight rows.
  - Unmintable rows disable green CTA.

---

### Task 4: Railway Environment Matrix Alignment (T-1: 5 Sep)

**Context:** Both features require precise runtime variables on Railway production before exposure.

**Files:**
- Reference: `docs/railway-env-matrix.md`

- [x] **Step 1: Verify `gogocash-api` Railway environment**
  Verified live via Railway CLI:
  - `COMPARE_ENABLED=1` is ACTIVE on `gogocash-api`.
  - `SALT_EDGE_APP_ID` / `SALT_EDGE_SECRET` are unset (returns honest 503 `BANK_LINK_UNAVAILABLE`).
- [x] **Step 2: Verify `gogocash-worker` Railway environment**
  Verified live via Railway CLI:
  - `CRON_ENABLED=true` is ACTIVE on `gogocash-worker`.
  - `CRON_ENABLED=false` is ACTIVE on `gogocash-api`. Scheduler separation strictly honored.
- [x] **Step 3: Verify `app-web` Railway build arguments**
  Verified: `resolveSpendEnabled` and `isCompareEnabled` are fail-open (enabled by default; unset ≠ "0"), gated on runtime via Admin Product Access and Markets Chrome.

---

### Task 5: Staged Allowlist Dogfooding on Production (T-1: 5 Sep Evening)

**Context:** Staged rollout before public announcement. Keep features restricted to founder + core 10 users via Admin Product Access.

- [ ] **Step 1: Configure Admin Product Access for Thailand**
  In Admin Panel (`https://admin.gogocash.co/product-access` or Markets App Menu):
  - GoGoSpend: Set to `Allowlist` (enter founder user ID + dogfood tester IDs).
  - GoGoCompare: Set to `Allowlist`.
  - Confirm unlisted users and guests see no entry points (`spend: false`, `compare: false`).

- [ ] **Step 2: End-to-End Live Dogfood Test — GoGoSpend**
  On production app as allowlisted user:
  1. Navigate to `/spend` via Profile menu.
  2. Upload real Spendee CSV export.
  3. Verify job transitions `queued` -> `running` -> `succeeded`.
  4. Verify pie chart renders categories with exact satang accuracy.
  5. Check `POST /withdraw/check` — verify withdrawable cashback balance is unchanged.

- [ ] **Step 3: End-to-End Live Dogfood Test — GoGoCompare**
  On production app as allowlisted user:
  1. Open `/compare` and paste a known merchant URL (e.g. Shopee / Agoda).
  2. Verify net calculation: `Gross - Expected Cashback = Net Baht`.
  3. Tap "Shop Now" and verify tracking deeplink mints via GoLink.
  4. Browse Seoul trip kit (`seoul-5d-summer`) and verify timeline rendering.

---

### Task 6: Zero-Downtime Public Cutover & Chrome Enablement (T-0: 6 Sep 09:00 BKK)

**Context:** Public launch for all registered users in Thailand.

- [ ] **Step 1: Promote Admin Product Access to `Everyone`**
  In Admin Panel:
  - GoGoSpend: Flip from `Allowlist` to `Everyone` for `TH`.
  - GoGoCompare: Flip from `Allowlist` to `Everyone` for `TH`.

- [ ] **Step 2: Enable Chrome Navigation Gate**
  In Admin Markets:
  - Toggle `feature.spend` to active for Thailand.
  - Toggle `feature.compare` to active for Thailand.
  - Verify Profile menu row `GoGoSpend` appears and Home strip displays Spend card.
  - Verify Catalog shows GoGoCompare entry points.

- [ ] **Step 3: Sanity Check Guest vs Authenticated User Flows**
  - Guest: `/spend` prompts login; `/compare` shows net percentage without fake baht balance.
  - Authenticated: Full access to spend diary and personalized landed-cost calculation.

---

### Task 7: Post-Launch Telemetry, Funnel Verification & Emergency Runbook (T-0: 6 Sep)

- [ ] **Step 1: Verify PostHog Funnel Events**
  Verify incoming events in PostHog production dashboard:
  - `spend_import_started` -> `spend_import_completed` (Target: >= 70% completion).
  - `spend_tx_added` (manual entry fallback).
  - `compare_rank_view` -> `compare_winner_click` -> `affiliate_link_opened`.

- [ ] **Step 2: Verify Sentry & Log Silence**
  - Check Sentry for any errors containing `SpendImportService` or `CompareService`.
  - Check Railway logs for unhandled 500s or database queue stalls.

- [ ] **Step 3: Emergency Kill Switches (If needed)**
  - **GoGoCompare Instant Cut:** Set `COMPARE_ENABLED=0` on `gogocash-api` on Railway. Instantly disables rank POSTs without redeploy.
  - **GoGoSpend Instant Cut:** Flip Admin Product Access for Spend back to `Off` (takes effect immediately on client token refresh).
  - **Client Shell Hide:** Toggle `feature.spend` / `feature.compare` off in Admin Markets.

---

## Success Criteria & Launch Receipts

| Metric | Target | Verification Method |
| --- | --- | --- |
| **Wallet Regression** | Exactly **0** balance drift | Automated audit + `POST /withdraw/check` parity check |
| **Spend Import Rate** | >= 70% completion | PostHog `spend_import_completed` / `spend_import_started` |
| **Compare Price Accuracy**| Zero fake-price reports | Customer support & PostHog clickout logs |
| **Country Isolation** | 100% TH only | Unauth / non-TH probes return 403 or dark UI |
| **Uptime / API Latency** | Sub-100ms p95 on `/compare/rank` | Railway metrics / Datadog APM |
