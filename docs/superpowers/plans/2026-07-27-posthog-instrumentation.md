# PostHog: fix, harden, and complete the instrumentation

> **Status:** Implementation largely landed on `feat/posthog-instrumentation` (2026-07-27).
> Reviewed findings applied. Merged with latest `main`. **Not pushed.**
>
> Still open: D14 PostHog person purge (needs personal API key); flip
> `SERVER_ANALYTICS_CONSENT_GATE` from `shadow` → `enforce` after staging shadow logs look
> clean; optional `search_submit` metric-meaning change (product confirm); strip server
> GA/Ads routing if marketing_analytics stays unoffered.

**Goal:** Fix privacy defects, make `packages/analytics-schema` the single enforced path,
then implement the catalog in priority order — money funnels first.

**Architecture:** Typed client bus + typed server `capture`, purpose-code unification at
read time, consent identity linking, shadow→enforce server gate, dual SDK
(`posthog-js` web / `posthog-react-native` native), first-party `/ingest` proxy, sampled
masked web replay. Skip `apps/admin` / `apps/cms`.

---

## Context

A production review (2026-07-27) found the analytics stack architecturally sound but only
partly wired, with privacy defects and several structurally dead events.

**Known residual PDPA exposure (D14):** PDPA purge anonymizes Mongo but never deletes the
PostHog person. A purged user's profile and event history survive at a US-hosted vendor
until Workstream F's dedicated ticket lands. Call this out in any DPA review — it is live
exposure, not theoretical.

The key discovery: **the event catalog already exists and is good.**
`packages/analytics-schema` declares **112 events across 11 domains** with payload types,
destination routing (`EVENT_ROUTING_POLICY`), per-destination consent mapping
(`DESTINATION_CONSENT_PURPOSE`), owner/PII metadata (`EVENT_METADATA`), RFM/LTV/churn
`PersonProperties`, and a `GroupType` taxonomy — the shape a large consumer product
designs. What is missing is execution:

- **19 of 112 declared events have a producer** (10 client, 9 server). Consent & Privacy
  0/7, Retention & Lifecycle 0/13, Friction & Errors 0/13.
- The typed client bus that enforces all of it — `apps/app/src/analytics/bus.ts`
  `trackClientEvent` — has **zero production callers**. Live events go through a separate
  untyped ~10-name legacy vocabulary (`apps/app/src/analytics/events.ts`) that never
  imports the schema. So no client event carries super properties, and the GA adapter can
  never receive anything.
- `PersonProperties` and `GroupType` are exported and never imported. No group analytics,
  no reverse proxy, and no document in the repo states what any of it is meant to measure.

So this plan is: **fix what is wrong, make the schema the single enforced path, then
implement the catalog in priority order — money funnels first.**

### Confirmed defects (re-verified against repo; local export may be stale)

| # | Defect | Evidence | Review note |
|---|---|---|---|
| D1 | Server capture ignores product-analytics consent | `apps/api/src/analytics/analytics.service.ts` PH block ~114–133 | Confirmed |
| D2 | Real name / email local-part written to person profiles (`$set.username`), under a comment claiming PII is dropped | `apps/api/src/auth/auth.controller.ts` ~183, ~240; username sourced in `auth.service.ts` | Confirmed — scrub `username`, not only email |
| D3 | Entry `page_view` + `identify()` lost when consent is accepted (refs latch against the no-op client) | `RouteAnalyticsTracker.tsx`, `AnalyticsIdentityBridge.tsx` | Confirmed |
| D4 | Privacy Center toggles are local state; `writeGranularConsent` never POSTs, and the banner's **deny** path never POSTs either — so the server record only ever says "granted" | `CustomerPrivacyCenterScreen.tsx`, `cookieConsentStorage.ts`, `CustomerCookieConsentBanner.tsx` | Confirmed — **minimal POST lands early (PR 4b)** |
| D5 | `points_granted` sits below an early return; every caller passes an idempotency key | `apps/api/src/point/point.service.ts` ~334 | Confirmed — hole is the common path |
| D6 | First `page_view` of every session reports `login_state: "guest"` | `useMobileSessionSnapshot.ts` + tracker dedup | Confirmed |
| D7 | Affiliate click-out — the core cashback funnel — emits nothing from detail / GoLink | `CustomerShopDetailScreen.tsx`, `CustomerGoLinkScreen.tsx` | Confirmed* — directory already emits `shop_click`; hole is detail + GoLink + activation chain |
| D8 | `teardownLiveClient` residual: `shutdown` may return a Promise that is never awaited/caught | `createPostHogClient.ts` ~44–54 | **Stale narrative rewritten** — current code already `optOut` + `reset` and **deliberately does not flush**. Do **not** reintroduce flush on withdraw |
| D9 | Two produced events are undeclared → silently PH-only | `auth.controller.ts` `user_registered`; `gototrack-agent.service.ts` `gototrack_agent_activation_completed` | Confirmed — schema already has near-miss `gototrack_activation_completed` |
| D10 | `expo-application` absent → no `$app_version`; `PostHogProvider` on web fires lifecycle events on every browser tab switch | `apps/app/package.json`, `AppProviders.tsx` | Confirmed |
| D11 | Purpose-code drift across three vocabularies; nothing ever writes `MARKETING_ANALYTICS`, so the GA gate is permanently false | `analytics.service.ts` vs banner vs `analytics-schema` | Confirmed |
| D12 | Two analytics tests can never observe a capture | `vitest.render.config.ts` stub | Confirmed |
| D13 | `await client.capture()` is meaningless in posthog-node v5 (returns `void`) | `analytics.service.ts` | Confirmed |
| D14 | PDPA purge anonymizes Mongo but never deletes the PostHog person | `apps/api/src/user/user.service.ts` | Confirmed — **residual exposure** until F ticket |
| D15 | The bus's consent exemption is dead code: exempts consent events from the purpose gate, then `consentedDestinations` drops them because `PH → product_analytics` | `bus.ts` | Confirmed |
| D16 | `@gogocash/analytics-schema` is a **devDependency** of `apps/app` while `bus.ts` imports its runtime values | `apps/app/package.json` | Confirmed |
| D17 | `cashback_withdraw_success` fires from the **fixtures** branch (and also the backend path); fixtures route to `["PH","GA","Ads"]` | `CustomerMoneyActionScreen.tsx` ~807 | Confirmed* — delete fixtures emit; keep honest backend emit |

### Decisions taken with the owner

- **`posthog-js` for web**, `posthog-react-native` for native, one shared event layer.
- **Session replay: web only, fully masked, sampled**, gated on the existing `session_replay`
  purpose, money/KYC routes blocklisted.
- **Server consent: gate all PostHog capture on `product_analytics`**, with a
  legitimate-interest allowlist for security/integrity events.
- **Full `PersonProperties` pipeline** (RFM/LTV/churn) on a schedule — own phase.
- **Reverse proxy on the web edge** — `app-web` already serves through
  `apps/app/nginx.conf.template` (greenfield proxy blocks; not scaffolded today).
- **Skip `apps/admin` / `apps/cms`.**
- **Phased PR sequence**, each independently mergeable.

### Must decide before B3 freezes routing (was Open Q6)

**`marketing_analytics` — offer in consent UI, or delete the GA4/Ads destination and strip
routing.** Leaving ~35 dictionary events routed to GA/Ads while nobody can grant the purpose
recreates today's lie. Decide before B3 lands `EVENT_ROUTING_POLICY` reconciliation. Default
CTO lean if undecided at freeze: **delete client GA4 adapter (D6) and stop expanding GA/Ads
routing**; keep server GA destination deleteable behind the same decision.

---

## Workstream A — Phase 0 hotfixes

| PR | Change | Files |
|---|---|---|
| A1 | Drop `username` **and** `pathname` from both `$set` blocks (D2); update the two specs that currently *require* `username`; assert no name/email-derived key. | `auth.controller.ts`, `auth.controller.spec.ts` |
| A2 | Fix the latch (D3) **by consent transition**, not by return value: a returned boolean is not enough, because granting consent while the user sits still produces no new pathname to retry. Both components watch `consent.product_analytics` false→true and clear `lastTrackedRef` / `lastIdentifiedUserIdRef`. | `RouteAnalyticsTracker.tsx`, `AnalyticsIdentityBridge.tsx` |
| A3 | Correct `login_state` (D6): swap the tracker to `useAuthGuardSession()` (synchronous-correct, exposes `ready`, validates via `hasUsableMobileSessionToken`). Keep `useMobileSessionSnapshot` in the identity bridge — it needs `_id`/`region`/`auth_flow`. | `RouteAnalyticsTracker.tsx` |
| A4 | Make `points_granted` reachable (D5): emit after a successful ledger write in **both** branches, only when the upsert actually inserted (`rawResult.upsertedId`), with the real `action`. | `point.service.ts` |
| A5 | Delete the fixtures-branch `cashback_withdraw_success` (D17). Keep the backend-confirmed path. | `CustomerMoneyActionScreen.tsx` |
| A6 | **Narrow residual teardown fix (D8)** — current code already `optOut` + `reset` and skips flush. Scope: (1) correct order if `reset()` wipes `OptedOut` → `optOut()` **after** `reset()`; (2) unregister adapter before teardown; (3) null the persisted Queue; (4) `await shutdown(30_000).catch()` so rejections are not unhandled; (5) consent-withdraw wiring order so events the user just withdrew are not sent. **Never call flush on withdraw.** | `createPostHogClient.ts` |
| A7 | De-blind the two placebo tests (D12): give the stub a spy-able `PostHog` class **for the native-client tests only**, keep `usePostHog()` returning `undefined`; give the tracker test a controllable `usePathname`. | `posthogReactNativeStub.tsx`, `route-analytics-tracker.render.test.tsx` |

**Exit:** no person property derives from a name or email; accepting the banner emits the
landing `page_view` and an `identify`; `points_granted` observable; no fake withdrawal
reaches Ads.

---

## Workstream B — One vocabulary, one enforced boundary

**B1 · Unify purpose codes (D11).** Adopt the schema's `ConsentPurpose`. Add
`CONSENT_PURPOSES`, `LEGACY_PURPOSE_CODE_MAP`, `normalizeConsentPurpose()`,
`LEGITIMATE_INTEREST_EVENTS` to `packages/analytics-schema`. The mapping is not a pure
rename: **`CASHBACK_TRACKING → essential`** (contract necessity — we track the click in
order to pay you), `ANALYTICS_TRACKING → product_analytics`. Normalize **at read time,
permanently**; never rewrite `purposeCode` in the append-only collection — that row is the
evidence of what the user was shown. Optional additive backfill may set a derived
`purposeCanonical`. Tighten `record-consent.dto.ts` to
`@IsIn([...canonical, ...legacy])`.

> Consequence: under the correct mapping **nobody has ever granted `marketing_analytics`**,
> so the six GA/Ads-routed events stay dark until the consent UI offers that purpose — or
> until routing is deleted. **Resolve the must-decide above before B3.**

**B2 · Consent identity — hard prerequisite (greenfield).** `POST /pdpa/consent` is public
and no row carries a `userId`, so every background emitter would resolve to *deny* the
moment the gate lands. **Create** `OptionalFirebaseAuthGuard` (it does not exist today —
`pdpa.controller.ts` already documents the gap) and a `linkConsentToUser(consentId, userId)`
that **appends** an `ACCOUNT_LINK` row, called from login/register.
(`X-PDPA-Consent-ID` *is* sent — verified at `apps/app/src/api/client.ts`.)

**B3 · Type both boundaries.** (Blocked on must-decide for GA/Ads routing.)
- Server: `capture<TName extends EventName>(event, ctx, props: EventPayloadMap[TName] & AnalyticsExtras)`
  — deliberately **not** intersected with `Record<string, unknown>`; excess-property
  checking on object literals is what turns `payout_band` into a compile error.
- Client: `ANALYTICS_EVENTS ... as const satisfies Record<string, EventName>` — one line,
  compiles today, permanent gate.
- Fix D16 (move the schema to `dependencies`) and D15 (make the consent exemption
  respected by **both** the purpose gate and `consentedDestinations`).
- Reconcile the divergent payloads. Emitter side: `withdraw_requested`
  `method`→`withdraw_method`; `points_granted` `source_flow`→`source`, drop
  `conversion_id`; gototrack `method`/`confidence_score`→`detection_method`/`confidence`;
  `user_login` `method`+`provider`→`auth_provider`. Schema side: relax `brand_id` to
  optional and add `offer_id?`/`has_user?` on `conversion_recorded`; rewrite
  `InvolveXtraSyncProps` to the emitter's real shape; add `is_xtra?` to `ShopClickProps`,
  `succeeded?` to `RetryAttemptedProps`.
- Rename the undeclared events (D9) onto declared ones:
  `user_registered → complete_registration`,
  `gototrack_agent_activation_completed → gototrack_activation_completed` + `source`.
- Move `amountBand()` to `packages/analytics-schema/src/bands.ts` so client and server
  bucket money **identically** — otherwise the funnel is unjoinable. Amend the package's
  "erasable types only" header comment in the same commit.

**B4 · Make drift fail the build.** (a) `tsc`, free and primary once `capture` is generic;
(b) new `apps/api/src/analytics/event-emitter-inventory.spec.ts` scanning `capture('…')`
call sites against `EVENT_ROUTING_POLICY` — must **fail loudly on a non-literal first
argument**, not skip it; (c) extend `schema-contract.test.ts`: routing keys ≡ metadata
keys, `LEGITIMATE_INTEREST_EVENTS` ⊆ PH-only ∧ `pii: 'none'`, and a reviewed
`SERVER_EMITTER_COVERAGE` map; (d) `apps/app/src/analytics/__typetests__/payloads.ts` —
one literal per client event typed as `EventPayloadMap[K]`, so `tsc` catches the
`site_name` / missing-`result_count` class of bug.

**B5 · Un-pin a booby trap first.** `workspace-runtime-imports.spec.ts` asserts the *exact
whitespace* of the schema import block. Regex-ify it before any other phase touches that
import.

**B6 · Write `docs/analytics-plan.md`** — north-star metric, the four funnels, event→step
map, person-property contract, consent matrix. Its absence is why the catalog drifted.
(This file is the *execution* plan; B6 is the product measurement north-star.)

---

## Workstream C — Server: consent gate and coverage

**C1 · One purpose resolution per capture.** Routed destinations ∩ granted purposes, via a
single `PdpaConsentService.getGrantedPurposes()` shared by the PH and GA branches (today GA
does its own lookup). **Fail closed** on both a missing row and a lookup error — the lawful
basis *is* the grant, GA already fails closed, and a split policy inside one method is
indefensible in a DPA review. Distinguish the two in logs (`deny_reason`).

**C2 · Cache the decision.** New `apps/api/src/pdpa/consent-decision-cache.service.ts`
(lives in `pdpa/` because `recordConsent` owns invalidation): 60 s TTL, **negative
caching**, single-flight, hard size cap with insertion-order pruning. Not
`@nestjs/cache-manager` — it is registered independently in six modules, so there is no
shared instance or invalidation handle. Multi-replica invalidation is best-effort; **the
TTL is the actual guarantee**, hence 60 s. (API remains 1-replica until cron extraction —
do not treat this cache as a multi-replica design.)

**C3 · Ship the gate behind a switch.** `SERVER_ANALYTICS_CONSENT_GATE ∈ off | shadow | enforce`,
default `shadow`: log what *would* be dropped, with a reason, for several days. That is how
you learn what share of live traffic really carries a consent id — before blinding yourself,
not after. **Requires PR 4b (deny/granular POST) so shadow logs can distinguish decline from
missing id.**

**C4 · Legitimate-interest allowlist** (shared package, replacing the client's ad-hoc
exemption): `login_failed`, the four consent events, `data_export_requested`,
`data_deletion_requested`, `conversion_orphaned`, `involve_xtra_sync`. **Not** `user_login`,
`complete_registration`, `withdraw_requested`, `points_granted` — the audit obligation for
money is discharged by the immutable Mongo collections; PostHog is not the system of record.

**C5 · Coverage.** Emit **after commit, never inside `session.withTransaction`** — Mongo
retries the callback, so an in-transaction emit double-fires and fires for aborted attempts.

| Priority | Work |
|---|---|
| P0 withdraw | **Relocate** `withdraw_requested` from the controller helper into the three service create paths — this closes the uncovered `POST /withdraw/request-manual` and avoids the double-emit trap (`createBankTransfer` is *already* wrapped at the controller). Then `cashback_withdraw_success` on pending→paid, `withdraw_failed` on rejected (**enum reason, never the admin's free text**), `withdraw_blocked` on gate/min-amount/balance rejections. Skip `approveWithdrawRequest` — `approved` is an internal state. |
| P0 conversion | `conversion_recorded` on the authoritative-pull path; `conversion_status_changed` / `conversion_rejected` from the lifecycle classifier; `conversion_orphaned` under a **system** distinct id when `aff_sub` is unresolvable — today those vanish silently. Do **not** mint a synthetic per-conversion person: it inflates user counts forever. |
| P1 points | Centralise `points_granted` in `addPointsToUser` (covers legacy-purchase, referral, quest and MyCashback callers for free); add `points_clawed_back`. **Must not emit on idempotent replay.** |
| P1 quests | `quest_task_completed` / `quest_completed` from the quest outbox consumer — it already iterates realized awards after commit. Never from `applyEffect` (inside the retryable transaction). |
| P1 referral | `referral_signup_attributed` on paid bonuses only; distinct id = the **referrer**; referrer cohort banded, no cross-subject ids. Inject a callback rather than importing `AnalyticsService` into that dependency-free module. |
| P2 | `missing_conversion_reported`; consent events from `recordConsent`; `data_export_requested`; `data_deletion_requested`. |

**Excluded:** `subscription_started` / `subscription_cancelled` / `membership_tier_changed`.
`createCheckoutSession` returns a redirect URL — that is *intent* — and **there is no Stripe
webhook anywhere in the API**, so it never learns the subscription started. Emitting there
would feed an inflated conversion count to **GA and Ads**. Needs a webhook first.

**C6 · Transport hygiene.** Drop the meaningless `await` (D13) and wire the SDK error
handler to the logger — the only place a delivery failure is observable. `shutdown(3_000)`
in a try/catch (default 30 s can eat Railway's whole SIGTERM window;
`enableShutdownHooks()` **is** installed). Boot log: `warn` on a missing key, plus one line
stating the consent-gate mode. Extract `createPostHogClient(overrides)` so the request path
and the batch job get different tuning.

**C7 · Groups: plumb, don't enable.** Map `$groups` onto posthog-node's first-class
`groups` field (three lines) so the decision is reversible; set it nowhere. There is no
canonical brand key yet (`offer_id`, `merchant_id`, `network_merchant_id`, `brand_slug` all
in play) and the `brand_id` property already gives most of the value.

**C8 · Feature flags: decide, don't drift.** The service has zero callers and returns
`false` on error — routing `WITHDRAWALS_ENABLED` through it would mean a PostHog outage
pauses payouts. Default: delete the dead surface, keep env kill-switches. Revisit only if
server-side experimentation on money logic is on the roadmap (then: local evaluation +
per-call defaults).

---

## Workstream D — Client: one layer, web SDK, replay, funnels

**D1 · Bus becomes module-callable; `useAnalytics()` is deleted.** Three of the
highest-value emitters are not React modules — `api/client.ts` (`api_request_failed`),
`observability/client.ts` (`$exception`), `CustomerReferralScreen.tsx` (module-scope
handler). A hook cannot serve them. Add module-level ambient context to `bus.ts`
(`setAnalyticsLoginState`, `setAnalyticsLocale`) written by `LocaleProvider` and the
tracker — which also fixes the hardcoded `locale: "en"` and the `env` derivation that
reports the live beta build as `staging` (use `isProductionMobileEnv`).

**Important:** consent/routing fixes on the bus alone miss production until legacy helpers
delegate. Stage-1 must redirect legacy helpers in the **same PR** that claims the bus is
live.

**D2 · Migrate in three stages so no merge boundary is half-migrated.** (1) helper bodies
delegate to `trackClientEvent` and ignore their `client` argument; (2) each screen drops
`useAnalytics()` as it is touched for new events; (3) delete `events.ts`,
`useAnalytics.ts`, `MobileAnalyticsClient`.

Payload fixes during migration: `page_view` drops `site_name`/`login_state`, gains
`referrer_page_type` (the tracker already holds the previous path); `quest_started` needs
`quest_id`; `cashback_withdraw_success` sends `amount_band`; **`search_submit` moves**
from key-press to results-resolved in `CustomerSearchScreen` (the schema requires
`result_count`/`has_results`, which no current call site can supply — this changes the
metric's meaning, so confirm with the search owner).

**D3 · Dual SDK via `.web.ts` / `.native.ts` module pair**, following the repo's existing
`useFirebasePhoneRecaptcha` precedent — `Platform.select` would ship both SDKs, and
keeping `posthog-react-native`'s constructor out of the web bundle is not cosmetic: that
module blanked `beta.gogocash.co` on 2026-07-19. New `posthogContract.ts` defines
`start/stop/setConsent/setRoute/capture/identify/reset`, so **`bus.ts` imports no vendor
SDK** — which its own doc comment already claims. posthog-js init: `autocapture: false`
(rnw renders every Pressable as a class-less div), `capture_pageview: false`,
`rageclick: true`, `opt_out_capturing_by_default: true`,
`person_profiles: "identified_only"`.

**D4 · Drop `PostHogProvider` on web.** Its defaults (`captureScreens`,
`captureAppLifecycleEvents`) are what emit lifecycle events on every browser tab switch
and try to hook a `NavigationContainer` expo-router never exposes (D10). Native keeps it
with `autocapture={false}`. Add `expo-application` for `$app_version`.

**D5 · Page views: `page_view` only, no `$pageview`** (assumption — flag if the PostHog
Web Analytics tab is wanted). posthog-js still attaches `$current_url`, `$referrer` and
`$initial_utm_*` to every event, so campaign attribution works regardless; mirroring both
would double volume on the busiest event for one dashboard tab.

**D6 · Delete the GA4 client adapter.** No measurement id, no gtag loader, never sent an
event, gated behind a purpose nobody grants — and dictionary events route to it. Dead code
that looks live is a liability in a PDPA review. Align with the must-decide on server GA.

**D7 · Consent surfaces (full UX).** Policy-version re-prompt (`CONSENT_POLICY_VERSION` is
written and never read); extract `recordConsentDecision()` used by **both** the banner
accept **and** the deny path **and** the Privacy Center; rewrite the Privacy Center to
`useConsentStore` with purpose codes carried in the copy table, adding a `session_replay`
toggle. **Flag for legal:** the `ai` and `b2b` toggles persist nothing — shipping
functional-looking switches that record no decision is worse than not offering them.
Consent events: `consent_granted` and `consent_revoked` client-side (revoked must fire
**before** teardown, via an injected sink to avoid an import cycle); `consent_banner_shown`
and `consent_denied` **server-side** — emitting them client-side would require keeping a
tracker alive for people who declined.

> **PR 4b (minimal D4) lands earlier** — see Sequencing. Banner deny +
> `writeGranularConsent` → POST, so the server record is not accept-only before the shadow
> gate. Full Privacy Center UX + re-prompt + consent events stay in this D7 slot.

**D8 · Session replay** (web only): `disable_session_recording: true` at init, started by a
gate; `maskAllInputs`, `maskTextSelector: "*"`, `blockSelector: '[data-ph-block="true"]'`,
no fonts/headers/bodies. Blocklist via a pure `sessionReplayPolicy.ts` (`/withdraw`,
`/method`, `/profile/info`, `/link-mycashback`, prefix-matched) driven by expo-router's
`usePathname()` — **not** `location.pathname`, which lags navigation on web and would leak
a frame. Deterministic 10% sampling off the bus session id.
`dataSet={{ phBlock: "true" }}` on the amount and bank-account fields as a DOM backstop.
Native must **never** pass `enableSessionReplay`. Pin the posthog-js version and re-verify
the config keys against that major — they have moved repeatedly.

**D9 · Instrumentation backlog** (declared schema names; each with an identified handler):

| Funnel | Sites |
|---|---|
| Affiliate click-out (P0) | `CustomerShopDetailScreen.tsx` `handleShopNow` → `cashback_activation_started`; login detour → `cashback_activation_abandoned`; mint resolve → `affiliate_deeplink_generated { generation_ms }`; existing `onFallback(reason)` → `affiliate_link_failed`; `openDestination` → `affiliate_link_opened` / failure. Instrument `useGoLinkResolution.ts` **once** (shared by GoLink screen and home). Directory `shop_click` already exists — extend with `{ is_xtra }` where missing. |
| Withdraw (P0) | `CustomerMoneyActionScreen.tsx`: mount → `withdraw_started`; method select → `withdraw_method_selected`; form errors → `withdraw_form_error` (+ `withdraw_blocked` for min/insufficient); request → `withdraw_requested`; catch → `withdraw_failed`. Error-kind mapping in a pure `withdrawTelemetry.ts`. |
| Auth (P0) | `CustomerAuthScreen.tsx`: signup_started / login_failed / complete_registration reshape. `user_login` client-side needs API-owner sign-off (`EVENT_METADATA.user_login.source === "server"`). Plus `logout` in `useMobileLogout.ts`. |
| Discovery (P1) | Non-Xtra shop cards currently pass `onPress: undefined` — most directory taps are invisible beyond Xtra; emit `shop_click { is_xtra }`. **Hand-edit only:** the prettier-ignore line pinned by a source test. |
| Favorites / referral / coupons (P1) | `FavoriteBrandsProvider.tsx` (race-free point; thread `sourceSection` from the card); `CustomerReferralScreen.tsx`; `ShopCouponDeals.tsx` (keep existing backend telemetry — merchant reporting, orthogonal). |
| Friction (P1) | `$exception` at `observability/client.ts`; `api_request_failed` / `api_slow_response` in `api/client.ts` with a **low-cardinality `endpoint_group`** helper; `empty_state_shown` / `error_screen_shown` from `CustomerRouteState` — excluding the `loading` variant. |

**D10 · Testing that can actually observe captures.** Once the bus is the entry point,
events flow through registered adapters, so a test registers a fake adapter and asserts
real captures with no SDK and no React context — the bus render test already proves the
pattern. Replace each `*-wiring.test.ts` source-string `describe` with a behavioural
render test **in the same PR** that lands its replacement, and convert the PII negative
from a regex over source into a runtime assertion over captured props.

---

## Workstream E — Person profiles and the RFM/LTV/churn job

- Per-login `$set`: `locale`, `region`, `platform`, `login_state`, `auth_flow`,
  `signup_source`; `signup_date` via **`$set_once`** (`$set` would overwrite first-seen on
  every login).
- Nightly `apps/api/src/analytics/person-profile-sync.service.ts` at **05:00** (03:00 and
  04:00 taken), double-gated by `isLegacyCronEnabled()` and a new
  `PERSON_PROFILE_SYNC_ENABLED`, using the existing `src/common/scheduler-ownership.ts` so
  it does not run once per Railway replica.
- Scope: users active in the last 90 days, one `$group` aggregation with `allowDiskUse`,
  its own PostHog client with `flushAt: 100`. A naive full recompute is a
  multi-million-document aggregation.
- **Consent applies to person properties too** — filter the user set by granted
  `product_analytics`. This is exactly what gets forgotten in a batch job.
- Bands: reuse the shared `amountBand()`; add `pointsBand()` and `ltvBand()` with mirrored
  tests.
- Never write `email`, `phone_e164`, `full_name` or their hashes; comment them as
  intentionally unpopulated or delete them from `PersonProperties`.

---

## Workstream F — Ingestion and configuration

- **Reverse proxy** in `apps/app/nginx.conf.template`: `location ^~ /ingest/static/` →
  `us-assets.i.posthog.com`, `location ^~ /ingest/` → `us.i.posthog.com`,
  `proxy_ssl_server_name on` plus a Host rewrite; set `api_host: "/ingest"` on the web
  client. **Not on the NestJS API** — that would turn an authenticated business API into an
  open relay and make every PostHog outage look like an API outage. (Template today is a
  static SPA server — proxy blocks are greenfield.)
- Env/docs: document `POSTHOG_DEBUG` and the `GA4_*` block in `docs/railway-env-matrix.md`;
  fix `docs/posthog-native-verification.md`, which claims a GitHub Actions step that does
  not exist. Treat CI workflow files as present but possibly billing-constrained —
  **pre-push hooks remain the load-bearing gate** for schema edits.
- **D14 — PDPA purge must delete the PostHog person.** Needs a personal API key and an
  outbound admin-API call, so it is its own ticket, but it is a **live residual exposure**:
  a purged user's profile and event history survive intact at a US-hosted vendor.

---

## Sequencing

Two tracks that can run in parallel after the shared prerequisites.

| # | PR | Track | Depends on |
|---|---|---|---|
| 0 | B5 spec un-pin + schema-contract rules true today | shared | — |
| 1 | A1, A5 (privacy/ads hotfixes — two tiny PRs) | shared | 0 |
| 2 | A2, A3, A4 (correctness hotfixes) | shared | 0 |
| 3 | B1 purpose vocabulary (read-side tolerant of both) + `amountBand` move | shared | 0 |
| 4 | B2 consent identity (**create** `OptionalFirebaseAuthGuard` + `linkConsentToUser`) | server | 3 |
| **4b** | **Minimal D4: banner deny + `writeGranularConsent` POST** (accept-biased server record closed before shadow) | client | 4 |
| 5 | C2 cache + C6 transport hygiene | server | 4 |
| 6 | B3/B4 typed boundary, payload reconciliation, drift specs | shared | 3 + **must-decide on marketing_analytics** |
| 7 | C1/C3/C4 the gate, shipped in `shadow` | server | 4, **4b**, 5, 6 |
| 8 | C5 P0 coverage (withdraw, conversion) | server | 6, 7 |
| 9 | D1/D2 bus adoption stage 1–2 + super-property fixes (**helpers delegate in same PR**) | client | 6 |
| 10 | A6/A7 teardown residual + stub, then D3/D4/D6 platform split, `posthog-js`, GA4 client removal | client | 9 |
| 11 | D7 remaining consent UX (re-prompt, Privacy Center rewrite, consent events, `session_replay` toggle) | client | 10 |
| 12 | F reverse proxy | infra | 10 |
| 13 | D8 session replay | client | 11, 12 |
| 14 | D9 instrumentation — affiliate, then withdraw/auth, then friction, then favorites/referral/coupons (parallelisable) | client | 9 |
| 15 | C5 P1/P2 coverage | server | 8 |
| 16 | E person properties + nightly job | server | 4, 6, 15 |
| 17 | D2 stage 3 (delete `events.ts`/`useAnalytics.ts`) + `__typetests__` | client | 14 |
| 18 | C8 flag decision; B6 plan doc; D14 purge deletion | shared | any |

Flip the gate to `enforce` between 8 and 15, once the shadow logs are clean.

---

## Verification

**Every PR:** CI (`.github/workflows/ci.yml` — `api · typecheck + lint:ci + tests`,
`app · typecheck + tests`, `repo-wide · knip + hygiene + links`, secret scan) **and** the
pre-push hook (`.githooks/pre-push`), which fans any `packages/**` change out to api + app
+ admin — budget for a slow local run on schema edits. Run **both** app vitest projects;
the source-string tests live in the unit project. Never run prettier over `apps/app`
screens. Prefer hooks as the real gate if Actions are billing-constrained.

**Behavioural:**
- *Consent gate*: on staging with `SERVER_ANALYTICS_CONSENT_GATE=shadow`, drive an accept
  and a decline and confirm the shadow log drops the decline while integrity events pass
  (`deny_reason` distinguishes missing vs denied). Then `enforce` and repeat.
- *Client layer*: with a dev key, load the web export, accept the banner, confirm in
  PostHog Activity that the **landing** `page_view` arrives with correct `login_state`,
  super properties attached, and a following `$identify` for a signed-in session.
- *Funnels*: offer → Shop Now → merchant handoff produces activation + deeplink + opened
  with the right `brand_id`; a withdraw produces started → requested → success/failed; a
  validation error produces `withdraw_form_error` with **no amount and no account number**
  in the payload.
- *Replay*: a normal browse session records; navigating to `/withdraw` stops recording and
  masks every input; revoking `session_replay` stops it without a reload.
- *Proxy*: `curl -i https://app.gogocash.co/ingest/decide/` reaches PostHog, and events
  still land with uBlock enabled.
- *Person job*: one staging run; verify the property set on a known user and that a
  non-consenting user is absent.

**Rollback:** every phase reverts alone. The gate has an env kill-switch, the web SDK and
replay are additive behind consent, and the nightly job is behind two flags.

---

## Open questions to resolve during execution

| # | Priority | Question |
|---|---|---|
| **6** | **Decide before B3** | Whether `marketing_analytics` will ever be offered — if not, delete the GA4 server destination (and keep D6 client delete) rather than maintaining dark routing. |
| 2 | Legal | `ai` / `b2b` Privacy Center toggles — remove or make read-only until a backend field exists. |
| 5 | Product | `search_submit` relocation changes the metric from "pressed enter" to "results resolved". Confirm with the search owner. |
| 3 | API owner | Client-side `user_login` — schema marks it server-sourced; sign-off required to avoid double counting. |
| 4 | Quick check | `quest_started.quest_id` — confirm the task row carries a stable id; without it that event cannot be migrated honestly. |
| 1 | Defer | `$pageview` mirroring — assumed off (D5). Turn on only if the PostHog Web Analytics tab is a requirement, accepting ~2× volume on the busiest event. |
| 7 | Defer | Server-side experimentation on money logic — the only thing that would reverse the delete-the-flag-surface recommendation (C8). |

---

## Review changelog (2026-07-27)

1. D8 / A6 rewritten: residual unawaited `shutdown` only; **no flush on withdraw**.
2. Event count corrected to **112**.
3. D7 scoped: directory `shop_click` exists; hole is detail / GoLink / activation.
4. B2 clarified: **create** `OptionalFirebaseAuthGuard` (greenfield).
5. **PR 4b** added: minimal deny + granular consent POST before shadow gate.
6. Q6 promoted to **must-decide before B3**.
7. D14 surfaced as known residual PDPA exposure in the header.
8. Dual-path warning: bus fixes miss production until D2 stage-1 helpers delegate.
9. nginx F and CI noted as greenfield / possibly billing-constrained.
