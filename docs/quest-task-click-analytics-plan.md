# GoGoQuest: per-task click analytics + one-month feature plan

> **Status:** CTO-approved with conditions (2026-07-27).  
> **Supersedes:** the draft reviewed in chat — corrections from the claim audit are baked in.  
> **Branch policy:** cut a dedicated feature branch. Do not land on `feat/ai-context-stack` or any promote-chain branch.

---

## Context

**Why now.** The product owner wants to know how many people engage each quest task. Today that number does not exist anywhere:

- Exactly **one** analytics event fires in the entire quest feature — `trackQuestStarted(analytics, { source: "quest_tasks" })` at [CustomerQuestScreen.tsx:376](../apps/app/src/screens/CustomerQuestScreen.tsx). It carries only `source_section`: no `quest_id`, no `task_id`. It calls raw PostHog via `useAnalytics()`, bypassing the routing bus.
- `packages/analytics-schema` already **defines** `quest_task_viewed`, `quest_task_completed`, `quest_task_failed`, `quest_completed`, `quest_abandoned`, `leaderboard_viewed`, `streak_*` ([index.ts](../packages/analytics-schema/src/index.ts)). All unused. `QuestStartedProps.quest_id` is required, so the single live call site does not even satisfy its own contract.
- Against the **real API**, the admin quest dashboard is marked unavailable ([dashboard.service.ts](../apps/api/src/admin/dashboard/dashboard.service.ts)) and the UI shows "Quest analytics unavailable". In **admin mock mode** (no `NEXT_PUBLIC_API_URL`), [DashboardQuestAnalyticsSection.tsx](../apps/admin/src/components/ecommerce/DashboardQuestAnalyticsSection.tsx) renders a funnel built by [dashboardInsightsBuilder.ts](../apps/admin/src/lib/dashboardInsightsBuilder.ts) over `mockQuests.ts`, with numbers derived from `simpleHash(id)`. Pitch is **restore truth** — not "operators are trusting live fake numbers today." Still kill the mock funnels in PR 6 so mock mode cannot look plausible next to real metrics later.
- Only `brand_purchase` rows are tappable. Live list is catalog-driven: [CustomerQuestScreen](../apps/app/src/screens/CustomerQuestScreen.tsx) merges `useQuestTaskCatalog()` + `useQuestTaskRows()`, and `href` comes from the catalog mapper via `safeShopHref(task.offer)` ([questTaskCatalogMapper.ts](../apps/app/src/quest/questTaskCatalogMapper.ts)). Tasks without an offer (`friend_referral`, `spend_target`, `points_threshold_bonus`) render an inert `<View>`. Three of four task types are structurally unclickable.

**Intended outcome (honest wording).**

| Metric | What we actually ship |
| --- | --- |
| **People** | Distinct HMAC `actor_key` per task (authed and anonymous reported separately) |
| **Clicks (per person/day)** | `$sum` of `occurrences` on day-bucketed upsert rows — **not** raw taps |
| **Raw taps (directional)** | PostHog `quest_task_clicked` (consent-gated) — use for event-level exploration, not operator KPI |

Do not promise the PO "raw clicks" for the admin strip. Label it "Clicks (per person/day)" from day one.

Every actionable task row becomes tappable; the dictionary's quest events actually fire; and a four-week roadmap also defuses two production landmines found during investigation.

### Two verified production landmines

These were confirmed by reading the code. Both gate the roadmap.

**L1 — `task_v2` awards are invisible on the leaderboard.** The engine writes ledger rows with `conversion_id: 0, action: 'quest_task_v2'` ([quest-task-progress.service.ts](../apps/api/src/quest-task-engine/quest-task-progress.service.ts)). The leaderboard matches `{ type: 'add', conversion_id: { $ne: null } }` — which `0` passes — then `$lookup`s `conversions` on `conversion_id` and `$unwind`s with `preserveNullAndEmptyArrays` **commented out** ([point.service.ts](../apps/api/src/point/point.service.ts)). An empty join array drops the document. Referral (`action: 'referral'`) and social (`^reward_quest_social`) sidecars do **not** pick up `quest_task_v2`.

Consequence: if `QUEST_TASK_V2_ENABLED` is switched on in production today, the engine pays points that never appear on the leaderboard, in My Rank, or in the rank-reward manifests that pay real THB. Referral points would still show via `extraPointReference` — worse than a clean failure.

**L2 — no task row shows progress without `task_v2`.** `getCustomerProgress` filters `reward_model: 'task_v2'`. Rollout docs say the flag is on in dev/staging only ([quest-task-v2-rollout.md](./quest-task-v2-rollout.md)). When progress returns `[]`, `mergeQuestTaskCatalogProgress` leaves empty `progressLabel`/`stateLabel`. **Live prod quest inventory was not queried** — confirm with a dry backfill (open Q4) before treating "all production quests are legacy_v1" as settled.

L2 does **not** block click tracking — task identity comes from the public catalog (`catalog_source: "legacy_compatibility"`). It does mean `task_state` on click events will be `"not_started"` for every production row until L2 is fixed.

### Decisions taken (confirmed with the user)

1. **Actor identity:** pseudonymous HMAC. `actor_key = HMAC(user_id)` when a bearer is present, else `HMAC(X-PDPA-Consent-ID)`. No raw identifier stored. Yields distinct-people *and* per-person/day click volume, covers signed-out browsing, and reports authed vs anonymous separately.
2. **Dead rows:** give them real destinations. All targets already exist as routes.
3. **Roadmap:** cover foundation, customer-facing, and operator tracks in parallel, sequenced by dependency. **Protect weeks 1–2. Week 4 is optional / slip buffer.**

### Settled facts (post-review)

| Item | Answer |
| --- | --- |
| Production database | **Real prod = GCP + Atlas.** Railway `production` env = beta Railway Mongo. See [production-cutover-status](../knowledge/delivery/production-cutover-status.md). |
| Rate-limit when `CF_EDGE_SECRET` unset | Returns **client IP / `unknown`**, not `edge-unverified`. `edge-unverified` only when secret **is set** and the edge header is missing/wrong ([rate-limit.guard.ts](../apps/api/src/auth/rate-limit.guard.ts)). |
| Social → money path | Social inflates the leaderboard total. Real THB is via **rank manifests** (`legacy-reward-evidence-generator`), not `getSpacialPointNextRound` (that path pays **points**). |

---

# Part A — Per-task click analytics

Six PRs. This repo ships small sequenced PRs, and the owner merges every one, so do not open throwaways.

### Definition of done — applies to every PR below

1. `npm run typecheck && npm run test && npm run lint && npm run knip` green at the repo root.
2. No pre-existing red test newly broken. (Note: `main` already carries one known-red test — record its identity before starting.)
3. No `any`, no `@ts-expect-error`, no disabled lint rule added.
4. Telemetry code paths cannot throw into a user flow — every new call site is `void`-ed or wrapped, and there is a test proving a rejecting dependency does not surface an error.
5. The PR description names the observable behaviour change, if any, in one sentence.

### Sequencing (corrected)

```
PR 1  →  PR 2  →  PR 3     (app series — CustomerQuestScreen coupling)
         PR 4               (API parallel, after Q2 + Q3)
PR 3 + PR 4  →  PR 5
PR 4 + traffic  →  PR 6     (week 3; needs real rows)

L1 money-path PR  ∥  Part A   (must deploy before any flag flip)
```

---

## PR 1 — Dictionary: add `quest_task_clicked`

**File:** [packages/analytics-schema/src/index.ts](../packages/analytics-schema/src/index.ts)

Add a **new** event rather than overloading `quest_started`. Reasons: `EVENT_METADATA.quest_started.description` is `"Quest joined"`, and `quest_started` routes `["PH", "GA"]` where GA sits behind `marketing_analytics` consent — routing click volume there would make the number drift with marketing opt-in rate. `QuestStartedProps` also has no `task_id`/`task_index`.

```ts
export interface QuestTaskClickedProps {
  quest_id: string;
  task_id: string;
  task_index: number;
  task_type?: string;
  task_state?: "not_started" | "in_progress" | "completed" | "compensated";
  has_destination?: boolean;
  source_section?: string;
  config_revision?: number;
}
```

Four edit sites:

- Interface beside `QuestTaskViewedProps`
- `EventPayloadMap` quest block: `quest_task_clicked: QuestTaskClickedProps;`
- `EVENT_ROUTING_POLICY`: `quest_task_clicked: ["PH"]` — **PostHog only**
- `EVENT_METADATA`: `{ source: "client", destinations: ["PH"], pii: "none", owner: "gamification", description: "Quest task row tapped" }`

**Risk:** low. Source-consumed package, no build step.

**Acceptance criteria**

- [ ] `quest_task_clicked` appears in all three registries; routing exactly `["PH"]`.
- [ ] `npm test -w @gogocash/analytics-schema` green with **no new exemptions** in `schema-contract.test.ts`.
- [ ] Guard proven once locally (do not commit): deleting the `EVENT_METADATA` entry fails typecheck or the contract test.
- [ ] `git diff` on `index.ts` shows **additions only**.
- [ ] No `["GA"]` or `["Ads"]` destination on the new event.

---

## PR 2 — Actionable task rows

**Files:** [questTaskCatalogMapper.ts](../apps/app/src/quest/questTaskCatalogMapper.ts) (primary — live `href` source), [questTaskMapper.ts](../apps/app/src/quest/questTaskMapper.ts) (progress mapper; keep brand_purchase guard consistent), [CustomerQuestScreen.tsx](../apps/app/src/screens/CustomerQuestScreen.tsx)

Extend `safeShopHref` into a per-type destination resolver. Every target already exists:

| Task type | Destination | Notes |
|---|---|---|
| `brand_purchase` | `/shop/{offerId}` | Keep existing regex guard |
| `friend_referral` | `/referral` | [CustomerReferralScreen](../apps/app/src/screens/CustomerReferralScreen.tsx) |
| `spend_target` | shops directory | `app/(tabs)/shops.tsx` or `HOME_TOP_BRANDS_HREF` |
| `points_threshold_bonus` | **none** | Progress meter only — not a link |

`points_threshold_bonus` stays non-tappable deliberately. It is a synthetic system rule describing a state the user does not directly act on. A `Pressable` that navigates nowhere is a false affordance.

Keep the destination whitelist pattern — validate against a fixed allowlist of internal paths, never interpolate a server string into `href` unguarded.

**Acceptance criteria**

- [ ] `friend_referral` → `/referral`; `spend_target` → shops directory. Verified on **web, iOS and Android**.
- [ ] `points_threshold_bonus` has no `accessibilityRole` of `link`/`button`, does not navigate, renders a progress meter.
- [ ] Hostile-payload unit test: `//evil.com`, `https://evil.com`, `javascript:alert(1)`, `/shop/../admin` → no hostile `href`.
- [ ] `brand_purchase` behaviour unchanged; existing `^/shop(/[A-Za-z0-9._~-]+)?$` guard untouched.
- [ ] `quest-desktop-layout-parity.test.ts` and `customer-quest-dark-mode.test.ts` green; update `webDesignParity.ts` fixtures if role counts moved.
- [ ] Screenshot: all four row types, mobile and desktop, light and dark.

---

## PR 3 — Client instrumentation

**New:** `apps/app/src/quest/questTaskTelemetry.ts`, `apps/app/src/analytics/useLoginState.ts`  
**Modified:** [CustomerQuestScreen.tsx](../apps/app/src/screens/CustomerQuestScreen.tsx), [events.ts](../apps/app/src/analytics/events.ts)

All events go through **`trackClientEvent`** ([bus.ts](../apps/app/src/analytics/bus.ts)) — never `useAnalytics()`/raw PostHog again.

```ts
questTaskEventIdentity(task): { questId, taskId } | null
buildQuestTaskClickedPayload(task, index, surface): QuestTaskClickedProps | null
buildQuestTaskViewedPayload(task, index): QuestTaskViewedProps | null
rankBandOf(rankValue): string
useQuestTaskImpressions(rows, enabled): void
useQuestStartedOnce(questId, source): void
resetQuestTelemetryDedupeForTests(): void
```

Builders return `null` when `questId` or `taskKey` is missing. `task_index` comes from the `rows.map((task, index) => …)` callback — not from the row.

Dedupe: module-level `Map<dedupeKey, sessionId>` vs `getOrCreateSessionId()`. `resetAnalyticsSessionId()` on logout re-arms impressions.

| Event | Fires | Where |
|---|---|---|
| `quest_task_clicked` | every tap on a row with a destination | existing `<Link onPress>`, replacing `trackQuestStarted` |
| `quest_task_viewed` | once per `(quest_id, task_id)` per session | `useQuestTaskImpressions` in `QuestTaskPanel` |
| `quest_started` | once per `quest_id` per session | `useQuestStartedOnce` in `QuestTaskPanel` |
| `leaderboard_viewed` | once per period per session, on mount | `QuestLeaderboardPanel`, after `useMyQuestRank` |

`rankBandOf` bands — never pass through `"12th"`. Proposed bands (product sign-off required before merge): `1 / 2-3 / 4-10 / 11-50 / 51-200 / 200+ / unranked`.

**Migrating off `trackQuestStarted`:** delete from `events.ts` and drop `questStarted` from `ANALYTICS_EVENTS`.

**Flag in the PR description:** `quest_started` volume and meaning both change — from N-per-session (one per brand tap) to one-per-quest-per-session, and it gains required `quest_id`. Name any existing PostHog insight that will step-change. Do not ship silently.

Fixture caveat: `fixtureQuestTaskRows` hard-codes `questId: "fixture"` when not backend — segment on the `env` super-property, not the id.

**Acceptance criteria**

- [ ] All four events land in PostHog with full payloads ([posthog-native-verification.md](./posthog-native-verification.md)).
- [ ] Every `quest_task_clicked` has non-empty `quest_id`, `task_id`, numeric `task_index`. Builder returns `null` when identity missing — unit-tested.
- [ ] Impression cardinality: exactly **6** `quest_task_viewed` per session on a 6-row quest; tab switch emits 0 more; after `resetAnalyticsSessionId()`, 6 again.
- [ ] `quest_started` exactly once per `quest_id` per session.
- [ ] `leaderboard_viewed` carries banded `user_rank_band` — never `"12th"`.
- [ ] `product_analytics` denied → adapter `track` never called.
- [ ] `trackQuestStarted` / `ANALYTICS_EVENTS.questStarted` deleted; knip clean.
- [ ] No `useAnalytics` / raw PostHog in quest screen or `questTaskTelemetry.ts`.
- [ ] PR description states `quest_started` semantics change + named insights.
- [ ] `rankBandOf` cut points signed off — not left at defaults by omission.

---

## PR 4 — First-party ingestion

**Merge blockers before coding:** open Q2 (`CF_EDGE_SECRET` in prod) and open Q3 (PDPA sign-off + deletion path).

### Collection

**New:** `apps/api/src/point/schemas/quest-task-activity.schema.ts`

Placed in `point/`, not `quest-task-engine/` — telemetry must not be flag-gated with the money path.

```
collection: 'quest_task_activities'
timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }

quest_id          ObjectId  required, ref Quest
task_key          String    required
event_type        String    required, enum ['view','click']
actor_key         String    required          // HMAC, 32 chars
actor_kind        String    required, enum ['user','anonymous']
day_bucket        String    required          // 'YYYY-MM-DD', Asia/Bangkok
dedupe_key        String    required, unique
occurrences       Number    required, default 1, min 1
last_occurred_at  Date      required
task_type         String    optional, enum QUEST_TASK_TYPES
surface           String    optional, enum ['quest_tasks','quest_tasks_desktop']
config_revision   Number    optional, min 0
occurred_at       Date      required, default Date.now

indexes:
  { dedupe_key: 1 } unique
  { quest_id: 1, event_type: 1, task_key: 1, occurred_at: -1 }
  { quest_id: 1, event_type: 1, occurred_at: -1, actor_key: 1 }
```

**Upsert shape** (deliberate deviation from strict append-only): `$setOnInsert` identity + `$inc: { occurrences: 1 }` + `$max: { last_occurred_at }`. Bounds growth at `actors × tasks × days`. **Clicks** = `$sum: occurrences` (actor-days). **People** = distinct `actor_key`.

`day_bucket` uses **Asia/Bangkok** to match `BANGKOK_TIMEZONE` in the dashboard service.

### Endpoint

**New:** controller + DTO + service under `apps/api/src/point/`, mirroring [CouponInsightsController](../apps/api/src/offer/coupon-insights.controller.ts).

```ts
@Controller('point/quest-tasks')

@Post('events')
@UseGuards(RateLimitGuard, OptionalFirebaseAuthGuard)
@RateLimit({ windowMs: 60_000, max: /* set after Q2 */, key: 'quest-task-telemetry' })

@Get(':questId/insights')
@UseGuards(AuthAdminGuard)
```

**Rate-limit budget (corrected premise):**

| `CF_EDGE_SECRET` | Client key behaviour | Budget guidance |
| --- | --- | --- |
| Unset | Per spoofable IP / `unknown` | Do **not** rely on a tight global bucket. Prefer higher `max` + day upsert as primary inflation control. Confirm unset is temporary infra debt. |
| Set, header ok | Trusted CF IP | Per-IP budget is meaningful; `max: 600` with batch-of-25 is fine. |
| Set, header missing/wrong | Single `edge-unverified` bucket | Bypass traffic shares one bucket — intentional. |

**Batched, up to 25 items per POST** — one request per screen view.

DTO: `questId` `@IsMongoId`; per item `eventType` `@IsIn(['view','click'])`, `taskKey` `@IsString @Length(1,64) @Matches(/^[A-Za-z0-9._:-]+$/)`, optional typed fields; `events` `@ArrayMaxSize(25)`. No client-supplied event id.

Service:

- `requireObjectId(questId, 'quest id')`
- Validate every `task_key` against the quest's effective catalog; drop unknown keys; memoize `questId → Set<task_key>` 60s
- Reject writes for a quest whose window is not open
- `dedupe_key = ${questId}:${taskKey}:${eventType}:${actorKey}:${dayBucket}`
- Upsert; catch `11000` locally
- Return `{ recorded, skipped }` only

### Optional auth + actor key

**New:** `apps/api/src/auth/optional-firebase-auth.guard.ts`

Compose, do not subclass, `FirebaseAuthGuard`. Never rejects.

**Hardening (post-review):** on this telemetry route, prefer **backend-JWT-only** for `actor_kind: 'user'`. Do not call Firebase JWKS verification for garbage/foreign bearers on a public high-frequency path — parse/verify with `jwtService` first; if that fails, treat as anonymous (consent-id path) rather than forcing Firebase work. Document residual risk if Firebase path is kept: rate limit is the only mitigator, and with unset `CF_EDGE_SECRET` keys are spoofable.

**New:** `apps/api/src/analytics/actor-key.ts`

```ts
resolveAnalyticsActor(req): { actorKey, actorKind } | null
```

- `request.user.sub` → `{ actorKey: 'u:' + hmac(userId).slice(0,32), actorKind: 'user' }`
- else `x-pdpa-consent-id` → `{ actorKey: 'c:' + hmac(consentId).slice(0,32), actorKind: 'anonymous' }`
- else `null` → **skip the write** (still 2xx). Never fall back to IP.

Key: `ANALYTICS_ACTOR_HMAC_SECRET`, else domain-separated derivation from `JWT_SECRET` with a production warn. Add to `.env.railway.production.example` **and** Cloud Run / Atlas-backed prod env. Rotating orphans historical `actor_key`s.

### PDPA position

**Recommendation:** first-party count is essential product measurement, not gated on `product_analytics`. PostHog stays fully consent-gated.

Conditions (**merge blockers**):

1. Add to PDPA record-of-processing and privacy notice.
2. **Deletion path answered before merge.** Because `actor_key` is HMAC, purge by recomputing HMAC from user id and deleting by `actor_key`. `pdpa-gather.service.ts` is export-only today — wire purge or document signed-in-only fallback (`drop the 'c:' branch` is a one-line change).
3. If PDPA says no: write only when bearer present; label metric "signed-in clicks".

**Acceptance criteria**

*Idempotency and counting*

- [ ] Same actor/task/day, 5 POSTs → 1 document, `occurrences: 5`.
- [ ] Next Bangkok day → second document. Boundary: `16:59Z` vs `17:01Z`.
- [ ] Two actors → 2 docs; people = 2; clicks = sum of occurrences.

*Validation*

- [ ] Unknown `task_key` → `skipped`, no write.
- [ ] Closed window → rejected, no write.
- [ ] 26 items → `400`; 25 → accepted.
- [ ] Bad `taskKey` pattern → `400`.
- [ ] Response exactly `{ recorded, skipped }`.

*Identity and privacy*

- [ ] Bearer → `u:`; consent only → `c:`; neither → no write, 2xx.
- [ ] Sample doc has no raw user id, consent id, email, IP, UA.
- [ ] Stable across restarts; `u:` ≠ `c:` for same input string.
- [ ] Missing secret → derived fallback + one production warn, no crash.
- [ ] **PDPA sign-off + deletion path recorded in the PR. Merge blocker.**

*Auth guard*

- [ ] No `Authorization` → `true`, user unset, inner never invoked.
- [ ] Valid backend JWT → `sub` set.
- [ ] Garbage bearer → `true`, no user, **no Firebase JWKS call** (if backend-JWT-only hardening lands).
- [ ] Non-`UnauthorizedException` from inner (if Firebase path kept) → `true` + warn.

*Infrastructure*

- [ ] Three indexes present; insights aggregation uses the read index (no COLLSCAN).
- [ ] Rate limit → `429`, never `5xx`.
- [ ] `ANALYTICS_ACTOR_HMAC_SECRET` in example envs and set in the **prod stack that will take traffic** (Atlas-backed API) before go-live.
- [ ] Q2 answer pasted in the PR: is `CF_EDGE_SECRET` set on that stack? Budget chosen accordingly.

---

## PR 5 — Client posting + per-quest admin insights

**New:** `apps/app/src/api/questTaskAnalytics.ts` — structural copy of [couponAnalytics.ts](../apps/app/src/api/couponAnalytics.ts): injectable `{ getClient }`, errors swallowed, no retry queue.

Call sites sit **next to** PostHog calls, never inside them — independence both ways.

**Admin read:** `GET /point/quest-tasks/:questId/insights?from=&to=`

Do **not** extend `GET /point/admin-quest/:id/effective-tasks` (write-authorization contract; preflight on every metrics refetch is wrong).

Response: per task `{ taskKey, taskType, clicks, clickPeople, clickPeopleAuthed, views, viewPeople, clickThroughRatePct }` plus totals.

Aggregation: two-stage `$group`, no `$addToSet`.

Admin wiring: query key + fetch in `questQueries.ts`; types in `types/quest.ts`; metrics strip in `QuestTable.tsx` beside deeplink-health. Error state local — never touch `canEditTaskEconomics`.

**Labels:** "Clicks (per person/day)" and "People". No bare "Clicks".

**Acceptance criteria**

*Client*

- [ ] One screen view with 6 impressions → **1** POST.
- [ ] Path exactly `/point/quest-tasks/events` (unit test).
- [ ] Consent denied → first-party still writes; endpoint 500 → PostHog still fires.
- [ ] Endpoint 500 → no toast; tap still navigates.
- [ ] Endpoint hanging → tap navigates immediately (no await on Link path).

*Admin endpoint*

- [ ] No admin JWT → `401`; non-admin → `403`/`401` per existing guard.
- [ ] Per-task counts reconcile to manual `countDocuments` / distinct for the range.
- [ ] `clickPeopleAuthed` ≤ `clickPeople`; both reported.
- [ ] `clickThroughRatePct` is `null` when `views === 0`.
- [ ] Invalid `questId` → `400`.
- [ ] Zero activity → empty `tasks`, zeroed `totals`, not 404.

*Admin UI*

- [ ] Metrics strip for every task including zeros.
- [ ] Failed insights query → "Click metrics unavailable" **and** economics edits remain enabled.
- [ ] Honest labels / tooltip.
- [ ] Query disabled on list view and while creating a new quest.

---

## PR 6 — Dashboard funnel + availability (week 3)

**Files:** dashboard service/module, admin types, `dashboardInsightsBuilder`, `DashboardQuestAnalyticsSection`.

Add exported pure helpers: `buildQuestTaskEngagementPipeline` / `questTaskEngagementFromFacet`.

| Field | After this PR |
|---|---|
| `funnelTotals.viewed` | **real** — distinct actors with a `view` row |
| `funnelTotals.tasksStarted` | **real** — distinct actors with a `click` row (**PO number**) |
| `taskMix`, `channels`, `timeline` | **real** from quest docs |
| `funnelTotals.joined` | stays unmeasured — no join action |
| `funnelTotals.fullyCompleted`, `engagement.*` | stays unmeasured until L2 / `quest_task_progress` |
| `attribution.*` | stays unmeasured until Q5 proven |
| `leaderboardPreview` | stays null |

Flip `DASHBOARD_AVAILABILITY.quests.available = true` with a `reason` that names exactly what is measured. Unmeasured bars render `—` + "not measured yet", **not `0`**. Drop `mockQuests.ts` from `buildQuestMetrics()` so mock mode cannot serve `simpleHash` funnels beside real ones.

Expect test breakage: `dashboard.service.spec.ts` (7th model), `api.dashboard.test.ts` availability keys, `DashboardAvailability.test.tsx`.

**Acceptance criteria**

- [ ] `available === true`; `reason` names what is and is not measured.
- [ ] `viewed` / `tasksStarted` reconcile to per-quest insights totals for the same range.
- [ ] Unmeasured fields render `—`, not `0`.
- [ ] `grep -r mockQuests` hits only test files.
- [ ] Specs green; new helpers exported and unit-tested (empty facet + missing bucket).
- [ ] Side-by-side screenshot: before (unavailable / mock) vs after (real + dashes).

### Index provisioning

Unique `dedupe_key` on schema (new collection). Non-unique read indexes in `DASHBOARD_INDEX_DEFINITIONS` ([dashboard-index.migration.ts](../apps/api/src/admin/dashboard/dashboard-index.migration.ts)) — `isUsableReadIndex` rejects unique/TTL/partial. No TTL in this scope (PDPA conversation).

---

# Part B — Four-week roadmap

**Capacity rule:** Part A + L1 + history + social hardening is already a full month for a solo owner. Weeks 1–2 are protected. Week 4 is optional slip buffer — do not start `purchase_count` unless week 2 landed on time.

## Week 1 — unblock the foundation, stop showing users fake data

**API — Fix L1** (money-path PR, parallel to Part A). Branch on `effectiveQuestRewardModel` in `getQuestRankListOfPoint`, `getPublicQuestLeaderboard`, `getMyQuestRankListOfPoint`, `getQuestAdminLeaderboard`. For `task_v2`, sum Point ledger by **anchored prefix** on `idempotency_key` (`quest:<questId>:task:`), netting `add` against `remove`. Treat `legacy_v1` as **append-only** — that aggregation feeds frozen payout manifests; any behavioural drift invalidates checksums.

**API — Rate-limit** `GET /point/check-points/:start/:end` (currently unauthenticated, uncached, unbounded).

**API — Server-side quest telemetry** at `notifyQuestAwards` post-commit seam ([quest-outbox-consumer.service.ts](../apps/api/src/quest-task-engine/quest-outbox-consumer.service.ts)). Today that seam dispatches **email** (`quest.points_earned`), not analytics — wiring `quest_task_completed` is additive. Prefer **required** `@Inject(AnalyticsService)` (module is `@Global()` already) — do **not** use `@Optional()`; silent no-op on award telemetry is worse than a boot failure. Keep PostHog-only (no GA4 consent lookup from cron).

**App —** Part A PRs 1–3.

**Decisions needed this week:** Q2, Q3, Q4; social-reward option (below).

**Week 1 acceptance criteria**

*L1*

- [ ] Staging + flag on: `task_v2` award moves rank within one snapshot interval (e2e regression in `quest-task-progress.e2e-spec.ts`).
- [ ] Compensating `remove` reduces the rank total.
- [ ] **Legacy output byte-identical** for all four leaderboard entry points on a fixed `legacy_v1` range.
- [ ] `legacy_payout_config_checksum` unchanged for reconciled quests.
- [ ] Anchored prefix; `.explain()` uses `uniq_point_idempotency_key`.
- [ ] Stale/missing snapshot → live-computed data, not empty/error.
- [ ] New indexes registered in `QUEST_TASK_V2_REQUIRED_INDEXES` if any.

*Public leaderboard hardening*

- [ ] `check-points` → `429` past budget.
- [ ] p95 latency + payload size before/after in the PR.

*Server-side quest telemetry*

- [ ] `quest_task_completed` count equals `type: 'add'` quest-action ledger rows over the same window.
- [ ] Zero events for `remove`; outbox replay emits no duplicate (ledger_key idempotency).
- [ ] Failed transaction → no event.
- [ ] `AnalyticsService` **required** injection; module-spec proves it resolves.
- [ ] Routing `["PH"]` only.

---

## Week 2 — production activation (gated), real history, close abuse holes

**API + ops —** Execute `QUEST_TASK_V2_ENABLED` production gates per [quest-task-v2-rollout.md](./quest-task-v2-rollout.md) **only if**:

1. Week 1 L1 is **deployed to the stack that will flip** (Atlas-backed real prod and/or Railway beta — name which).
2. Q4 dry backfill reviewed (zero-quest result drops flip urgency).
3. Backup, change window, rollback owner named.
4. Readiness alert rehearsed on staging (conflicting same-name index → alert fires).

Rollback is clean (`false` → consumer no-ops) **except** `conversions.conversion_id_1` must stay non-unique forever afterwards.

**App — Real history screen.** Delete fabricated monthly bars, rewards list, insight card, **and hero period/score** ([CustomerQuestScreen](../apps/app/src/screens/CustomerQuestScreen.tsx)). Wire `GET /point/get-my-point-sum-all-month`. Add rewards endpoint for closed quests (rank + matching `quest.rewards[]`). Empty state for new accounts. Update `quest-history-parity.test.ts` in the same PR.

**Independent of the flag** — history + social rate limits are the safe fillers if the flip slips.

**API + Admin —** Rate-limit `PATCH /point/quest-social/:type/:action` and `PATCH /point/update-quest-social/:id`. Admin audit view of social claims per user per quest.

**Social-reward decision (money-adjacent).** Self-reported 50-point claims inflate the leaderboard total that **rank THB manifests** read. Recommended: **exclude social points from the ordering used for cash rewards** (preserve instant non-withdrawable reward, cut the money link). Record the choice in writing. Test: user with only social points does not displace a purchase-point user in the cash-ordering path.

**Week 2 acceptance criteria**

*Production activation (each item is a gate)*

- [ ] L1 deployed before flip. Non-negotiable.
- [ ] Backup + change window + rollback owner named.
- [ ] Gate order executed with evidence per gate (command output, not summary).
- [ ] `backfill:quest-tasks:dry` reviewed before any apply.
- [ ] Re-run apply = zero-write no-op.
- [ ] Indexes verified via `getIndexes()`, not `createIndex` return.
- [ ] Readiness alert rehearsed on staging.
- [ ] 7/7 exact-once suite against production data.
- [ ] Post-flip: zero `quest_outbox` rows older than one lease over the first hour.
- [ ] `GET /point/quest-progress` non-empty for a real user (L2 confirmed).
- [ ] Production `task_v2` award appears on leaderboard (L1 confirmed in prod).
- [ ] Rollback rehearsed; `conversion_id_1` non-unique permanence documented.

*History screen*

- [ ] `grep -c "QUEST_HISTORY_" CustomerQuestScreen.tsx` → **0**.
- [ ] New account → explicit empty state.
- [ ] Monthly bars match `get-my-point-sum-all-month` value for value.
- [ ] Insight card deleted or fed by real data — no mock percentage.
- [ ] Hero period/daysLeft/score not fabricated.
- [ ] Rewards list: final rank + matching reward; outside ranks → no row.
- [ ] `quest-history-parity.test.ts` updated same PR.

*Social-reward hardening*

- [ ] Both PATCH routes → `429` past budget.
- [ ] Admin audit view; anomalous claim counts visually identifiable.
- [ ] Decision recorded. If exclude-from-cash-ordering: test proves social-only user does not displace purchase-point user on the THB ordering path.

---

## Week 3 — motivation and operator truth

Depends on L2 for near-miss copy. PR 6 + performance table need PR 4 traffic.

**App —** Near-miss copy + incomplete-first task ordering from `current`/`target`. Localised via `tc()`.

**App + small API —** Leaderboard depth: numbered badge for 6+, reward THB on rewarded rows, neighbourhood view against week-1 snapshot. Preserve PII strip on public projection.

**Admin + API —** Part A PR 6; per-task performance table joining deeplink summary to click + completion counts. Completions show `—` on `legacy_v1` with no progress rows.

**Week 3 acceptance criteria** — as in the original draft (near-miss ordering/copy, leaderboard depth, PR 6 ACs, performance table honesty). Unchanged in substance; still gated on L2 for near-miss.

---

## Week 4 — optional / slip buffer

**Do not start unless week 2 landed on time.**

**Lifecycle notifications** on existing email transport only. No push project this month (EAS rebuild + APNs/FCM + free-tier quota = 1.5–2 weeks). Investigate LINE Messaging API separately — login ≠ Messaging channel.

**`purchase_count` task type** only if week 2 landed. Register in all five validation sites including `hasQuestTaskEconomicChange`. Extend the 7 exact-once properties. Cap + reversal paths mandatory.

**Week 4 acceptance criteria** — as original draft, with explicit "skip entire week if W2 slipped."

### Sequencing rules

L1 fix before the flag flip. Flag flip before near-miss copy, before PR 6 completion metrics, and before server-side telemetry has production signal. History screen, leaderboard presentation, and social/leaderboard rate limits are independent of the flag.

### Explicitly deferred

- **Streaks** — no substrate; both plausible designs harmful (purchase streak breaks; app-open streak farms THB-adjacent points). Mark `streak_*` dictionary entries reserved-unimplemented.
- **Economic A/B / tier leaderboards** — blocked by global overlap uniqueness + single active quest. Presentation-only variants behind PostHog flag are the cheap substitute.
- **Friend leaderboards** — referral graph only → empty for almost everyone.
- **GoGoTrack-sourced tasks** — new event source; not same month as flag flip.
- **Legacy progress projection** — week-3 fallback only if activation cannot land; delete on activation day.
- **Push notifications** — deferred until EAS quota + native module work is budgeted.

---

## Verification

### Part A tests to add

| File | Asserts |
|---|---|
| `apps/app/src/__tests__/quest-task-telemetry.test.ts` | null on missing identity; impression dedupe; `rankBandOf` |
| `apps/app/src/__tests__/quest-task-analytics.test.ts` | path/body; rejecting client → false |
| `apps/api/src/point/quest-task-insights.service.spec.ts` | dedupe key; Bangkok boundary; unknown key; closed window; 11000; two-stage group |
| `apps/api/src/analytics/actor-key.spec.ts` | stable; `u:`/`c:` differ; no input substring; fallback + warn; null without identity |
| `apps/api/src/auth/optional-firebase-auth.guard.spec.ts` | no header; valid JWT; garbage (no JWKS); non-UnauthorizedException if applicable |
| `apps/admin/src/components/quest/QuestTaskInsights.test.tsx` | strip renders; failed query leaves edits enabled |

### Tests to update

- `customer-quest.render.test.tsx` — `vi.mock("expo-constants")` + consent granted for event assertions.
- `quest-task-catalog-resource.render.test.tsx` — same if it renders the panel.
- Parity / dark-mode tests at risk from PR 2 role-count changes.
- `quest-history-parity.test.ts` — expected breakage in week 2.
- `dashboard.service.spec.ts` + availability tests for PR 6.

### Commands

```bash
npm test -w @gogocash/analytics-schema
npm run test -w apps/app && npm run test:render -w apps/app && npm run typecheck -w apps/app
npm run test -w gogocash-api -- --testPathPatterns='quest-task-insights|actor-key|optional-firebase|dashboard' --runInBand
npm run typecheck && npm run test && npm run lint && npm run knip
npm run migrate:dashboard-indexes -w gogocash-api   # inspect dry-run first
```

### End-to-end checks

1. PostHog verification doc for the four client events (needs `product_analytics` consent).
2. Same task twice in one day → one `quest_task_activities` doc, `occurrences` → 2.
3. Signed out then signed in → `anonymous` then `user` rows.
4. Quest editor People / Clicks (per person/day) match manual counts.
5. Insights endpoint 500 → economics edits still enabled.
6. Before any flag flip: staging `task_v2` award changes rank (L1 regression).

---

## Open questions

| # | Question | Status | Action |
|---|---|---|---|
| 1 | Which DB is production? | **ANSWERED** | Real prod = Atlas (GCP). Railway Mongo = beta only. |
| 2 | Is `CF_EDGE_SECRET` set on the stack that will take telemetry traffic? | **OPEN** | Railway MCP unauthorized (2026-07-27). Telemetry + public leaderboard use conservative budgets (spoofable IP). Re-check Cloud Run prod + Railway beta before raising caps. |
| 3 | PDPA sign-off + deletion path for `quest_task_activities`? | **PARTIAL** | Deletion path shipped: HMAC recompute + `deleteMany` on account purge. Formal PDPA RoP / privacy-notice sign-off still needed from founder. |
| 4 | How many quests in production? | **OPEN** | `npm run backfill:quest-tasks:dry` before committing to W2 flip. |
| 5 | Do conversions/deeplinks carry a quest id? | **OPEN** | Keep `attribution.*` dashed until proven. |
| 6 | Prod value of `QUEST_REVISION_WORKFLOW_ENABLED`? | **OPEN** | Gates week-4 authoring assumptions. |

---

## Executive summary

1. **Ship Part A PRs 1–5** — that is the PO's number (people + clicks per person/day in the quest editor).
2. **Ship L1 in parallel** — money-path gate; deploy before any flag work.
3. **Hold W2 flag flip** until L1 is live, Q3/Q4 answered, readiness alert rehearsed.
4. **Week 4 is optional** — lifecycle email only if capacity; no push; `purchase_count` only if W2 landed.
5. **Promise the PO actor-day clicks + distinct people**, not raw taps. PostHog covers directional raw volume under consent.
