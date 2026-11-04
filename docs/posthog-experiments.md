# PostHog Phase 4 — UI-Only Flags & First Experiment (PH-4.2)

Design record for UI-only flags and the first GoGoTrack experiment.
**Status update (grant-maximize):** `gototrack-education-v1` is **live** in
PostHog project 214303 and wired through `getUiFlag` on GoGoTrack onboarding.
See [`docs/posthog-grant-maximize.md`](./posthog-grant-maximize.md).
`packages/analytics-schema/posthog/` still has no `experiment` entity in the
declarative apply path — experiment mutations stay human-reviewed. The app
uses a flag-readiness subscription and then calls `getFeatureFlag()`, so first
visits do not get stuck on an unmeasured control fallback.

## `getUiFlag` — the only sanctioned flag entry point

`apps/app/src/analytics/uiFlags.ts` exports:

```ts
function getUiFlag<T extends string | boolean>(key: string, safeDefault: T): T
```

- Wraps `posthogAnalytics.getFeatureFlag` (web → posthog-js, native →
  posthog-react-native) when the SDK is live.
- Returns `safeDefault` whenever: the SDK isn't live/configured, the flag is
  unset, the returned value's type doesn't match `safeDefault`'s type, or the
  underlying call throws. Analytics must never take the app down or return a
  value the caller didn't ask the shape of.
- **Hard rule:** never import `getUiFlag`/`uiFlags` from a money-path module
  (`ledger`, `fee`, `withdraw`, `point`, `involve`, `payout`,
  `reward-calculation` in `apps/api`, or the equivalent money screens in
  `apps/app`). Enforced by
  `apps/app/src/__tests__/analytics-flag-money-path-ban.test.ts`, which greps
  those directories for any PostHog/flag import or call. A flag may change
  copy, ordering, or which onboarding card renders first — it must never
  change what a customer is paid, charged, or owed.

## Initial flag candidates (UI-only, non-money)

| Flag key | Surface | Purpose | Safe default |
| --- | --- | --- | --- |
| `gototrack-education-v1` | GoGoTrack onboarding (`/gototrack/onboarding`) | A/B the activation education copy/flow (see experiment below) | `"control"` |
| `home-search-popular-order-v1` | `HomeSearchPopularPopover` + `/search` | Reorder popular-search suggestions (`test` = reverse) | `"control"` |
| `quest-history-empty-state-v1` | Quest history empty state | Alternate empty-state copy/CTA to nudge quest starts | `false` |
| `discover-brand-rail-density-v1` | Discover / Brand rail | Number of brand tiles shown above the fold | `"control"` |
| `signin-b1-v1` | Design-mix sign-in (`SignInGuide`) | Sign-in B1 (owner, 2026-10-24): LINE first when the shopping region is TH, and Welcome back for a member remembered on this phone. Read once per screen mount (`getUiFlag`). Turned on by a multivariate PostHog flag with the string variants `off`/`on` (a boolean flag is ignored) | `"off"` |

All four are UI-only: they never touch fee calculation, withdrawal limits,
reward amounts, or conversion status. All four exist in PostHog 214303 and are
wired in the app. Activate `quest-history-empty-state-v1` (boolean 50/50) and
`discover-brand-rail-density-v1` (control/test 50/50) in PostHog when ready to
measure exposures.

### Rollout switches (UI-only, non-money)

| Flag key | Surface | Purpose | Safe default |
| --- | --- | --- | --- |
| `signin-shopping-country-chip-v1` | Sign-in page design B (`SignInGuide`) and first-launch onboarding | Shows the "Shopping in <country>" chip and its "Where do you shop?" sheet (`useUiFlag`, boolean) | `false` |
| `rewarded-ad-double-v1` | Quest tab task rows (`QuestGuideTasks`) and the Daily Rewards card boost (`HomeV2DailyRewardsCard`) | Shows "Watch an ad to double it (+N)" on a reward that landed today (`useUiFlag`, boolean). What a double pays, and whether one may be paid at all, is the server's (`REWARDED_ADS_DOUBLE_ENABLED`, `REWARDED_ADS_DOUBLE_MAX_POINTS`) | `false` |

`signin-shopping-country-chip-v1` is not yet created in PostHog: create it as a
boolean flag and roll it out to turn the chip on. It only changes what the
sign-in and onboarding pages show; the region it sets is the one the app
already uses for the catalogue and for the market a new account registers with.

`rewarded-ad-double-v1` is not yet created in PostHog either: create it as a
boolean flag to show the offer. It only shows or hides the offer; the server's
`REWARDED_ADS_DOUBLE_ENABLED` must also be `1` before anything is paid.

## Experiment design record: `gototrack-education-v1`

**Status: running** — https://us.posthog.com/project/214303/experiments/390325

| Field | Value |
| --- | --- |
| Flag key | `gototrack-education-v1` |
| Surface | GoGoTrack onboarding flow (`apps/app/src/gototrack/`, routes `gototrackOnboarding`/`gototrackPermissions`) |
| Hypothesis | A clearer education step before requesting background-tracking permission increases completed activation (`gototrack_activation_completed`) without increasing permission-request abandonment. |
| Variants | `control` (current copy) vs. `test` (expanded "why we need this" education card before the permission prompt) |
| Baseline | Current weekly `gototrack_activation_completed` unique-user count from the `gogotrack_activation_weekly` insight (Phase 3 manifest) — pull the trailing 4-week average as the pre-experiment baseline before launch. |
| Sample size target | Powered to detect a **+5 percentage point** absolute lift in activation-completion rate at 80% power / 95% confidence, computed from the baseline conversion rate once pulled (do not hardcode a user count until the baseline query runs — recompute at launch time). |
| Primary metric | **Server-confirmed activation** — `gototrack_activation_completed` (the server-verified completion event, not a client-only "permission granted" signal) — matches `verified_cashback_earner`-style discipline in the Phase 3 manifest (client intent ≠ server truth). |
| Guardrail metrics | (1) GoGoTrack permission-request abandonment rate must not regress by more than 2pp; (2) `$exception` volume on onboarding screens must not increase; (3) no change to `affiliate_link_opened` weekly volume (activation education must not cannibalize the existing funnel). |
| Exclusions | Users who already completed GoGoTrack onboarding before the experiment start; internal/test accounts (`filterTestAccounts`). |
| Rollback | Flip `gototrack-education-v1` back to `control` for 100% of traffic — no schema, deploy, or migration involved since this is a pure client-side copy/flow branch behind `getUiFlag`. |

### Launch checklist

1. [x] Create the feature flag in PostHog (`gototrack-education-v1`, 2
       variants: `control` / `test`, 50/50 split).
2. [ ] Pull the trailing-4-week baseline from `gogotrack_activation_weekly`
       and compute the real sample-size target (recompute once the
       declarative insight exists after `analytics:posthog:apply`).
3. [x] Wire `getUiFlag("gototrack-education-v1", "control")` into the
       onboarding screen render branch.
4. [ ] Confirm `gototrack_activation_completed` still fires identically for
       both variants (same server-side event, different client path) once
       traffic hits the experiment.
5. [x] Launch in PostHog Experiments; monitor guardrails daily for the first
       week.
6. [ ] Ship the winning variant as the new `control` default and retire the
       flag once decided.

## Test receipt

`apps/app/src/__tests__/analytics-flag-money-path-ban.test.ts` — proves the
money-path ban is live and would actually catch a violation (includes a
synthetic-source sanity check, not just an absence-of-matches assertion).

`apps/app/src/__tests__/ui-flags-exposure.render.test.tsx` proves the
first-visit safe default re-renders through the SDK's exposure-producing
getter when flags become ready. `AnalyticsIdentityBridge` identifies with the
same Mongo user id used by server analytics, allowing the later
server-authoritative completion event to correlate to that exposed person;
metric events do not need a client-supplied variant property.
