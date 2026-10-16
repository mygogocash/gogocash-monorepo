/**
 * PH-3.1/3.2/3.3 — the single source of truth for PostHog Actions, Cohorts,
 * Insights, Dashboards, and Alerts. `npm run analytics:posthog:plan` /
 * `:apply` are the only things that read this file to talk to PostHog;
 * everything else in `posthog/` is pure translation/diff logic that this
 * manifest feeds.
 *
 * Editing rule: change behavior here, not in `translate.ts`/`diff.ts`. A
 * typo'd `EventName` is a compile error (see `types.ts`); a dangling
 * `insightKey`/`ref` is caught by `validate.ts` (see `manifest.test.ts`).
 *
 * ---------------------------------------------------------------------------
 * PH-3.2 metric decisions (per the plan):
 *   - Leading:   weekly tracked shoppers reaching `affiliate_link_opened`.
 *   - North star: weekly *verified* cashback earners — an attributed
 *     `conversion_recorded` (has_user=true), NOT `points_granted`.
 *   - Financial: weekly *approved* cashback earners — conversion status
 *     reaches "approved" (see `normalizeConversionStatus` in
 *     apps/api/src/involve/involve-postback.mapper.ts, which folds the
 *     network's "paid" into our canonical "approved").
 *   - `points_granted` is deliberately never used as an activation-funnel
 *     endpoint (points come from quests/promos too, not just cashback) —
 *     enforced by `manifest.test.ts`.
 *   - Every insight below is filtered to `env=production` (GlobalSuperProperties.env
 *     from packages/analytics-schema/src/index.ts) so staging/dev traffic
 *     never pollutes a decision dashboard.
 *   - Backfill vs. live: `conversion_recorded.source` is the only property
 *     that distinguishes historical Involve-Xtra backfill rows from live
 *     postback ingestion (see InvolveXtraSyncProps / ConversionRecordedProps).
 *     Money-path insights below break down on `source` so backfill volume is
 *     visible but never silently combined into a "live" trend line.
 * ---------------------------------------------------------------------------
 */

import type { PosthogManifest } from "./types.ts";

const ENV_PRODUCTION = { key: "env", value: "production", operator: "exact" } as const;

// -----------------------------------------------------------------------------
// PH-3.3 — Actions
// -----------------------------------------------------------------------------

const actions: PosthogManifest["actions"] = [
  {
    key: "activated_shopper",
    name: "Activated Shopper",
    owner: "growth",
    description:
      "Reached the affiliate hand-off (the leading indicator) — a tracked shopper who opened an affiliate link, regardless of outcome.",
    steps: [{ event: "affiliate_link_opened" }],
  },
  {
    key: "verified_cashback_earner",
    name: "Verified Cashback Earner",
    owner: "finance",
    description:
      "North-star: an attributed conversion was recorded for this user (has_user=true) — deliberately NOT points_granted, which also fires for non-cashback quest/promo points.",
    steps: [
      {
        event: "conversion_recorded",
        properties: [{ key: "has_user", value: true }],
      },
    ],
  },
  {
    key: "approved_cashback_earner",
    name: "Approved Cashback Earner",
    owner: "finance",
    description:
      "Financial: the conversion reached the canonical \"approved\" status (network \"paid\" is normalized to \"approved\" server-side) — either observed at record time or via a later status transition.",
    steps: [
      {
        event: "conversion_status_changed",
        properties: [{ key: "to_status", value: "approved" }],
      },
      {
        event: "conversion_recorded",
        properties: [{ key: "status", value: "approved" }],
      },
    ],
  },
  {
    key: "successful_withdrawer",
    name: "Successful Withdrawer",
    owner: "finance",
    description: "Completed a payout end-to-end (cashback_withdraw_success).",
    steps: [{ event: "cashback_withdraw_success" }],
  },

  // --- PH-6 engagement (see the "Engagement tiers" note below) ---
  {
    key: "engaged_user",
    name: "Engaged User",
    owner: "founder",
    description:
      "Did something deliberate in the product. This is the project's activity event — the definition of an active user for DAU/WAU/MAU, stickiness, lifecycle, and retention. Bare app-opens are excluded on purpose: a launch-and-bounce is reach, not engagement.",
    steps: [
      // #1500 — emitted once when a known product surface crosses the internal
      // /shop/:offerId boundary. This replaces Xtra-only shop_click coverage.
      { event: "brand_detail_opened" },
      { event: "quest_task_clicked" },
      { event: "coupon_viewed" },
      { event: "wallet_viewed" },
      { event: "leaderboard_viewed" },
      { event: "search_result_clicked" },
      { event: "search_submit" },
      { event: "favorite_added" },
    ],
  },
  {
    key: "app_reach",
    name: "App Reach (any open)",
    owner: "founder",
    description:
      "Any app open, across BOTH lifecycle taxonomies. Builds on posthog-react-native 4.55-4.60 still emit the SDK's automatic `Application *` events; only 4.61+ (app_version 0.3.1+) emits our typed app_opened. Measured on app_opened alone this counts ~6 people instead of ~116, which reads as a collapse rather than as a rollout gap. Drop the legacy steps once those builds are out of the field.",
    steps: [
      { event: "app_opened" },
      { event: "Application Opened" },
      { event: "Application Became Active" },
    ],
  },
  {
    key: "page_viewed_any",
    name: "Page Viewed (web + app)",
    owner: "growth",
    description:
      "A page view on any platform. Web sends the typed page_view to PostHog as `$pageview` so Web Analytics and scroll depth work; native still sends `page_view`. Use this action for funnels that span web and app.",
    steps: [{ event: "$pageview" }, { event: "page_view" }],
  },
];

// -----------------------------------------------------------------------------
// PH-3.3 — Cohorts
// -----------------------------------------------------------------------------

const cohorts: PosthogManifest["cohorts"] = [
  {
    key: "activated_no_conversion_14d",
    name: "Activated, No Conversion (14d)",
    owner: "growth",
    description:
      "Opened an affiliate link in the last 14 days but has no conversion_recorded in the same window — the core re-engagement/lifecycle-nudge audience.",
    groupLogic: "AND",
    groups: [
      {
        logic: "AND",
        filters: [
          {
            type: "behavioral",
            event: "affiliate_link_opened",
            value: "performed_event",
            timeValue: 14,
            timeInterval: "day",
          },
          {
            type: "behavioral",
            event: "conversion_recorded",
            value: "performed_event",
            timeValue: 14,
            timeInterval: "day",
            negation: true,
          },
        ],
      },
    ],
  },
  {
    key: "first_time_earner",
    name: "First-Time Earner",
    owner: "finance",
    description:
      "Recorded their first-ever conversion within the last 365 days — modeled as its own cohort (rather than one cohort with a \"vs\" toggle) so it can be targeted/reported on independently of repeat_earner.",
    groupLogic: "AND",
    groups: [
      {
        logic: "AND",
        filters: [
          {
            type: "behavioral",
            event: "conversion_recorded",
            value: "performed_event_first_time",
            timeValue: 365,
            timeInterval: "day",
          },
        ],
      },
    ],
  },
  {
    key: "repeat_earner",
    name: "Repeat Earner",
    owner: "finance",
    description:
      "Recorded 2+ conversions within the last 365 days — the counterpart to first_time_earner (see that cohort's description for why this is 2 cohorts, not 1).",
    groupLogic: "AND",
    groups: [
      {
        logic: "AND",
        filters: [
          {
            type: "behavioral",
            event: "conversion_recorded",
            value: "performed_event_multiple",
            timeValue: 365,
            timeInterval: "day",
            operator: "gte",
            operatorValue: 2,
          },
        ],
      },
    ],
  },
  {
    key: "quest_engaged_never_activated",
    name: "Quest-Engaged, Never Activated",
    owner: "gamification",
    description:
      "Started a quest in the last 90 days but has never opened an affiliate link in that window — quest engagement is not converting into cashback activation.",
    groupLogic: "AND",
    groups: [
      {
        logic: "AND",
        filters: [
          {
            type: "behavioral",
            event: "quest_started",
            value: "performed_event",
            timeValue: 90,
            timeInterval: "day",
          },
          {
            type: "behavioral",
            event: "affiliate_link_opened",
            value: "performed_event",
            timeValue: 90,
            timeInterval: "day",
            negation: true,
          },
        ],
      },
    ],
  },
  {
    key: "gogotrack_enabled",
    name: "GoGoTrack Enabled",
    owner: "gototrack",
    description:
      "Person property gototrack_enabled=true (PersonProperties in packages/analytics-schema/src/index.ts).",
    groupLogic: "OR",
    groups: [
      {
        logic: "OR",
        filters: [{ type: "person", key: "gototrack_enabled", operator: "exact", value: true }],
      },
    ],
  },
  {
    key: "consented_beta",
    name: "Consented (Beta)",
    owner: "pdpa",
    description:
      'ASSUMPTION (flag if wrong): "beta" here has no dedicated person property or feature-flag ' +
      "membership in the schema today — beta.gogocash.co is a hostname, not a cohort attribute " +
      "(see apps/app/src/config/env.ts). Modeled as a proxy: granted any PDPA consent purpose " +
      "(consent_granted) at least once in the last 365 days. Confirm with the founder whether " +
      '"beta" should instead gate on an Early Access Feature enrollment once one exists.',
    groupLogic: "AND",
    groups: [
      {
        logic: "AND",
        filters: [
          {
            type: "behavioral",
            event: "consent_granted",
            value: "performed_event",
            timeValue: 365,
            timeInterval: "day",
          },
        ],
      },
    ],
  },
  {
    key: "power_user",
    name: "Power User (3+ active days / 7)",
    owner: "founder",
    description:
      "Engaged on at least 3 of the last 7 days. Defined on the `engaged_user` ACTION, not on one representative event, so the cohort and the DAU/stickiness insights always mean the same thing. Deliberately day-count based rather than event-count based: 5 events in one session is a burst, 3 separate days is a habit, and only the latter predicts retention.",
    groupLogic: "AND",
    groups: [
      {
        logic: "AND",
        filters: [
          {
            type: "behavioral",
            eventType: "actions",
            event: "engaged_user",
            value: "performed_event_regularly",
            // "at least once (gte 1) per day, in at least 3 of the last 7 days"
            operator: "gte",
            operatorValue: 1,
            timeValue: 1,
            timeInterval: "day",
            minPeriods: 3,
            totalPeriods: 7,
          },
        ],
      },
    ],
  },
];

// -----------------------------------------------------------------------------
// PH-3.2 — Insights (feed the 7 dashboards + the PostHog-synced alerts)
// -----------------------------------------------------------------------------

const insights: PosthogManifest["insights"] = [
  // --- Founder North Star (weekly, DAU math, env=production) ---
  {
    key: "weekly_activated_shoppers",
    name: "Weekly Activated Shoppers",
    description: "Leading indicator — weekly unique tracked shoppers reaching affiliate_link_opened.",
    kind: "trends",
    series: [{ kind: "action", ref: "activated_shopper", math: "dau" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "weekly_verified_cashback_earners",
    name: "Weekly Verified Cashback Earners",
    description: "North star — weekly unique users with an attributed conversion (has_user=true).",
    kind: "trends",
    series: [{ kind: "action", ref: "verified_cashback_earner", math: "dau" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "weekly_approved_cashback_earners",
    name: "Weekly Approved Cashback Earners",
    description: "Financial — weekly unique users whose conversion reached \"approved\".",
    kind: "trends",
    series: [{ kind: "action", ref: "approved_cashback_earner", math: "dau" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },

  // --- Acquisition & Authentication ---
  {
    key: "signup_to_activation_funnel",
    name: "Signup → Activation Funnel",
    description: "complete_registration → affiliate_link_opened, daily cohort.",
    kind: "funnel",
    series: [{ kind: "event", ref: "complete_registration" }, { kind: "event", ref: "affiliate_link_opened" }],
    interval: "day",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "consent_suppressed_daily",
    // Name is the remote identity used by diff/apply. Keep it stable so this
    // remains an update to the existing insight rather than a duplicate create.
    name: "Analytics Suppressed by Consent Gate (Daily)",
    description:
      "Full, unpaged daily count of analytics_consent_suppressed, broken down by deny_reason. Includes expected enforcement such as purpose_denied and missing_decision_row; use this for diagnosis, not paging.",
    kind: "trends",
    series: [{ kind: "event", ref: "analytics_consent_suppressed", math: "total" }],
    interval: "day",
    breakdown: "deny_reason",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "consent_paging_signal_daily",
    name: "Consent Gate Paging Signals (Daily)",
    description:
      "Daily defect/infrastructure signal only: missing account-link rows or consent lookup errors. Expected consent enforcement is excluded from paging.",
    kind: "trends",
    series: [{ kind: "event", ref: "analytics_consent_suppressed", math: "total" }],
    interval: "day",
    breakdown: "deny_reason",
    properties: [
      ENV_PRODUCTION,
      {
        key: "deny_reason",
        value: ["missing_link_row", "lookup_error"],
        operator: "exact",
      },
    ],
  },
  {
    key: "login_failure_rate_daily",
    name: "Login Failures (Daily)",
    description: "Daily count of login_failed — auth funnel health.",
    kind: "trends",
    series: [{ kind: "event", ref: "login_failed", math: "total" }],
    interval: "day",
    properties: [ENV_PRODUCTION],
  },

  // --- Cashback & GoGoTrack ---
  {
    key: "activation_without_deeplink_daily",
    name: "Activation Without Deeplink (Daily)",
    description:
      "Formula A-B: affiliate_link_opened minus affiliate_deeplink_generated — opens that should have had a server-generated deeplink but didn't (data-quality / GoGoTrack activation-path signal).",
    kind: "trends",
    series: [
      { kind: "event", ref: "affiliate_link_opened", name: "A" },
      { kind: "event", ref: "affiliate_deeplink_generated", name: "B" },
    ],
    interval: "day",
    formula: "A-B",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "gogotrack_activation_weekly",
    name: "GoGoTrack Activations (Weekly)",
    description: "Weekly unique users completing background GoGoTrack activation.",
    kind: "trends",
    series: [{ kind: "event", ref: "gototrack_activation_completed", math: "dau" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },

  // --- Conversion, Wallet & Withdrawal ---
  {
    key: "conversion_volume_weekly",
    name: "Conversion Volume (Weekly)",
    description:
      "Weekly total conversion_recorded volume, broken down by source so Involve-Xtra backfill rows are visible but never combined into the live trend line. Backing insight for the volume-anomaly and conversion-drift alerts.",
    kind: "trends",
    series: [{ kind: "event", ref: "conversion_recorded", math: "total" }],
    interval: "week",
    breakdown: "source",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "withdraw_funnel",
    name: "Withdraw Funnel",
    description: "withdraw_started → withdraw_requested → cashback_withdraw_success, daily.",
    kind: "funnel",
    series: [
      { kind: "event", ref: "withdraw_started" },
      { kind: "event", ref: "withdraw_requested" },
      { kind: "event", ref: "cashback_withdraw_success" },
    ],
    interval: "day",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "weekly_successful_withdrawers",
    name: "Weekly Successful Withdrawers",
    description: "Weekly unique users completing a payout end-to-end.",
    kind: "trends",
    series: [{ kind: "action", ref: "successful_withdrawer", math: "dau" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "withdraw_failed_weekly",
    name: "Withdraw Failures (Weekly)",
    description: "Weekly total withdraw_failed volume. Backing insight for the withdraw-failure-spike alert.",
    kind: "trends",
    series: [{ kind: "event", ref: "withdraw_failed", math: "total" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },

  // --- Error and Release Quality ---
  {
    key: "exception_weekly_by_release",
    name: "Exceptions by Release (Weekly)",
    description:
      "Weekly $exception volume broken down by app_version — catches a regression shipped in a specific release. Backing insight for the error-regression-by-release alert.",
    kind: "trends",
    series: [{ kind: "event", ref: "$exception", math: "total" }],
    interval: "week",
    breakdown: "app_version",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "api_request_failed_daily",
    name: "API Request Failures (Daily)",
    description: "Daily total api_request_failed volume.",
    kind: "trends",
    series: [{ kind: "event", ref: "api_request_failed", math: "total" }],
    interval: "day",
    properties: [ENV_PRODUCTION],
  },

  // --- #1397 — error blast radius ---
  //
  // The PostHog error-tracking alert that auto-files GitHub issues fires on
  // $error_tracking_issue_created — the moment a new fingerprint first appears,
  // when an issue has definitionally 1 occurrence and 1 user. No blast-radius
  // threshold can be expressed on that trigger (the only others are
  // issue_reopened and issue_spiking), so the founder-decided floor
  // (2026-08-12: file a ticket only at >=3 affected users or >=10 occurrences,
  // whichever comes first) is evaluated on these two per-issue insights
  // instead, and the issue_created auto-file alert is disabled by hand — see
  // docs/posthog-operating-system.md#error-blast-radius.
  //
  // NOT filtered to env=production, deliberately: $exception carried no `env`
  // property before the #1397 capture fix (apps/app/src/observability/
  // client.ts), and pre-fix builds stay in the field for a while — an exact
  // production filter would zero both insights the way it zeroed
  // exception_weekly_by_release. Instead each excludes env IS NOT
  // staging/development: post-fix non-production builds are dropped (their
  // retry loops must not page the founder), while pre-fix events (no env at
  // all) and production events both pass. Tighten to exact env=production once
  // pre-fix builds have aged out of the field.
  {
    key: "error_issue_affected_users_daily",
    name: "Error Issue Affected Users (Daily)",
    description:
      "Daily unique users per error-tracking issue — $exception broken down by $exception_issue_id. Backing insight for the breadth branch of the error-blast-radius alert pair (>=3 affected users). PostHog is consent-gated, so every count here is a floor, not a measurement.",
    kind: "trends",
    series: [{ kind: "event", ref: "$exception", math: "dau" }],
    interval: "day",
    breakdown: "$exception_issue_id",
    properties: [{ key: "env", value: ["staging", "development"], operator: "is_not" }],
  },
  {
    key: "error_issue_occurrences_daily",
    name: "Error Issue Occurrences (Daily)",
    description:
      "Daily total $exception volume per error-tracking issue — broken down by $exception_issue_id. Backing insight for the intensity branch of the error-blast-radius alert pair (>=10 occurrences), which catches single-session retry loops that user-count misses.",
    kind: "trends",
    series: [{ kind: "event", ref: "$exception", math: "total" }],
    interval: "day",
    breakdown: "$exception_issue_id",
    properties: [{ key: "env", value: ["staging", "development"], operator: "is_not" }],
  },

  // --- Quest, Referral & Retention ---
  {
    key: "quest_completion_weekly",
    name: "Quest Completions (Weekly)",
    description: "Weekly unique users completing a quest.",
    kind: "trends",
    series: [{ kind: "event", ref: "quest_completed", math: "dau" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "quest_started_vs_completed",
    name: "Quest Started → Completed",
    description: "quest_started → quest_completed funnel, weekly cohort.",
    kind: "funnel",
    series: [{ kind: "event", ref: "quest_started" }, { kind: "event", ref: "quest_completed" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "referral_attributed_weekly",
    name: "Referrals Attributed (Weekly)",
    description:
      "Weekly total referral_signup_attributed volume (percentage bonus paid — not signup).",
    kind: "trends",
    series: [{ kind: "event", ref: "referral_signup_attributed", math: "total" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "referral_spend_weekly",
    name: "Referral Spend (Weekly, by currency)",
    description:
      "Weekly SUM of referral_signup_attributed.bonus_amount — what the programme cost, not how many bonuses were paid. Split by currency: a bonus is paid in the friend's own, so one combined total would add baht to dollars. Empty until the payout engine is switched on.",
    kind: "trends",
    series: [
      {
        kind: "event",
        ref: "referral_signup_attributed",
        math: "sum",
        mathProperty: "bonus_amount",
      },
    ],
    interval: "week",
    // A breakdown, not a `currency = THB` filter. A filter would hide spend in
    // any other market behind a tile that looks complete, and payouts written
    // before the currency was recorded (#2610) would vanish rather than show up
    // as their own bar — which is the signal that the field is missing, not
    // that the money is.
    breakdown: "currency",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "referral_invite_landed_weekly",
    name: "Invite landings (Weekly)",
    description: "Weekly total referral_invite_landed volume.",
    kind: "trends",
    series: [{ kind: "event", ref: "referral_invite_landed", math: "total" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "referral_signup_attached_weekly",
    name: "Invited signups attached (Weekly)",
    description: "Weekly total referral_signup_attached volume.",
    kind: "trends",
    series: [{ kind: "event", ref: "referral_signup_attached", math: "total" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "referral_invite_funnel",
    name: "Invite share → attached signup",
    description:
      "referral_link_shared → referral_signup_attached (referrer conversion).",
    kind: "funnel",
    series: [
      { kind: "event", ref: "referral_link_shared" },
      { kind: "event", ref: "referral_signup_attached" },
    ],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "referral_land_to_signup_funnel",
    name: "Invite land → signup",
    description:
      "referral_invite_landed → complete_registration (invite landing conversion).",
    kind: "funnel",
    series: [
      { kind: "event", ref: "referral_invite_landed" },
      { kind: "event", ref: "complete_registration" },
    ],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },

  // --- Data Quality & Compliance ---
  {
    key: "consent_grant_rate_daily",
    name: "Consent Grants (Daily)",
    description: "Daily total consent_granted volume.",
    kind: "trends",
    series: [{ kind: "event", ref: "consent_granted", math: "total" }],
    interval: "day",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "data_deletion_requests_weekly",
    name: "PDPA Deletion Requests (Weekly)",
    description: "Weekly total data_deletion_requested volume — DSAR queue inflow.",
    kind: "trends",
    series: [{ kind: "event", ref: "data_deletion_requested", math: "total" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },

  // ---------------------------------------------------------------------------
  // PH-6 — Engagement & Retention
  //
  // Engagement tiers. Every other insight in this manifest measures money; none
  // of them answer "is the product being used?", which is why PostHog's
  // Customer Analytics page had nothing to compute. Three tiers are tracked
  // separately because they fail differently and collapsing them hides which
  // one broke:
  //   Reach   — opened the app at all (includes launch-and-bounce)
  //   Engaged — did something deliberate; THIS is the project activity event
  //   Intent  — started a cashback activation (narrowest, highest signal)
  // A healthy product grows all three; Reach growing while Engaged is flat is
  // an onboarding problem, not a growth win.
  // ---------------------------------------------------------------------------

  // --- Reach (app_reach action spans both lifecycle taxonomies) ---
  {
    key: "dau_reach",
    name: "DAU — Reach (any app open)",
    description: "Daily unique users who opened the app, across old and new lifecycle event names.",
    kind: "trends",
    series: [{ kind: "action", ref: "app_reach", math: "dau" }],
    interval: "day",
    // NO env filter, deliberately. Measured 2026-08-05 over 30 days:
    // `Application Became Active` (2,626 events) and `Application Opened` (734)
    // carry no `env` property at all — they are emitted by the
    // posthog-react-native SDK's own lifecycle capture on builds 4.55-4.60,
    // which never passes through the bus in apps/app/src/analytics/bus.ts that
    // merges `env` into every payload. Filtering on env=production drops all
    // 3,360 of them and collapses Reach to the ~9 people on 4.61+ — exactly the
    // undercount `app_reach` exists to prevent. Restore the filter once the
    // legacy steps are dropped from the action.
  },
  {
    key: "wau_reach",
    name: "WAU — Reach (any app open)",
    description: "Weekly unique users who opened the app.",
    kind: "trends",
    series: [{ kind: "action", ref: "app_reach", math: "weekly_active" }],
    interval: "week",
    // NO env filter, deliberately. Measured 2026-08-05 over 30 days:
    // `Application Became Active` (2,626 events) and `Application Opened` (734)
    // carry no `env` property at all — they are emitted by the
    // posthog-react-native SDK's own lifecycle capture on builds 4.55-4.60,
    // which never passes through the bus in apps/app/src/analytics/bus.ts that
    // merges `env` into every payload. Filtering on env=production drops all
    // 3,360 of them and collapses Reach to the ~9 people on 4.61+ — exactly the
    // undercount `app_reach` exists to prevent. Restore the filter once the
    // legacy steps are dropped from the action.
  },
  {
    key: "mau_reach",
    name: "MAU — Reach (any app open)",
    description: "Monthly unique users who opened the app.",
    kind: "trends",
    series: [{ kind: "action", ref: "app_reach", math: "monthly_active" }],
    interval: "month",
    // NO env filter, deliberately. Measured 2026-08-05 over 30 days:
    // `Application Became Active` (2,626 events) and `Application Opened` (734)
    // carry no `env` property at all — they are emitted by the
    // posthog-react-native SDK's own lifecycle capture on builds 4.55-4.60,
    // which never passes through the bus in apps/app/src/analytics/bus.ts that
    // merges `env` into every payload. Filtering on env=production drops all
    // 3,360 of them and collapses Reach to the ~9 people on 4.61+ — exactly the
    // undercount `app_reach` exists to prevent. Restore the filter once the
    // legacy steps are dropped from the action.
  },

  // --- Engaged (the activity event) ---
  {
    key: "dau_engaged",
    name: "DAU — Engaged",
    description: "Daily unique users who took a deliberate product action. The headline DAU number.",
    kind: "trends",
    series: [{ kind: "action", ref: "engaged_user", math: "dau" }],
    interval: "day",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "wau_engaged",
    name: "WAU — Engaged",
    description: "Weekly unique users who took a deliberate product action.",
    kind: "trends",
    series: [{ kind: "action", ref: "engaged_user", math: "weekly_active" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "mau_engaged",
    name: "MAU — Engaged",
    description: "Monthly unique users who took a deliberate product action.",
    kind: "trends",
    series: [{ kind: "action", ref: "engaged_user", math: "monthly_active" }],
    interval: "month",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "stickiness_ratio_engaged",
    name: "Stickiness Ratio — DAU ÷ MAU",
    description:
      "How much of the monthly base shows up on a given day. Rule of thumb: <10% is a leaky product, 20%+ is a habit. Read alongside lifecycle_engaged — the ratio says how sticky, lifecycle says why.",
    kind: "trends",
    series: [
      { kind: "action", ref: "engaged_user", name: "A", math: "dau" },
      { kind: "action", ref: "engaged_user", name: "B", math: "monthly_active" },
    ],
    interval: "day",
    formula: "A/B",
    properties: [ENV_PRODUCTION],
  },

  // --- Intent ---
  {
    key: "dau_cashback_intent",
    name: "DAU — Cashback Intent",
    description:
      "Daily unique users who started a cashback activation. Narrowest tier: every point is real shopping intent, so expect small and spiky numbers in a closed beta.",
    kind: "trends",
    series: [{ kind: "event", ref: "cashback_activation_started", math: "dau" }],
    interval: "day",
    properties: [ENV_PRODUCTION],
  },

  // --- Power users / habit ---
  {
    key: "stickiness_engaged",
    name: "Stickiness — Active Days per Week",
    description:
      "Distribution of users by number of active days in a week. The 3+ buckets are the power-user population that the `power_user` cohort targets.",
    kind: "stickiness",
    series: [{ kind: "action", ref: "engaged_user" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "power_users_weekly",
    name: "Power Users (Weekly)",
    description:
      "Weekly unique members of the power_user cohort — engaged on 3+ of the last 7 days. The single number to watch for habit formation.",
    kind: "trends",
    series: [{ kind: "action", ref: "engaged_user", math: "weekly_active" }],
    interval: "week",
    properties: [ENV_PRODUCTION, { key: "id", value: "power_user", type: "cohort" }],
  },

  // --- Trend shape ---
  {
    key: "lifecycle_engaged",
    name: "Lifecycle — New / Returning / Resurrecting / Dormant",
    description:
      "Weekly split of engaged users. Growth is only durable when returning outpaces new; a dormant bar taller than new is churn outrunning acquisition.",
    kind: "lifecycle",
    series: [{ kind: "action", ref: "engaged_user" }],
    interval: "week",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "retention_engaged",
    name: "Retention — Engaged (8 weeks)",
    description:
      "Weekly first-time retention of engaged users over 8 weeks. Anchored on first engagement, so each row is a true acquisition cohort.",
    kind: "retention",
    series: [{ kind: "action", ref: "engaged_user" }],
    interval: "week",
    retention: { period: "Week", totalIntervals: 8, retentionType: "retention_first_time" },
    properties: [ENV_PRODUCTION],
  },

  // --- Activation detail (Bangkok clock + catalog identity) ---
  {
    key: "activations_by_bangkok_hour",
    name: "Activations by Bangkok Hour",
    description:
      "cashback_activation_started counted by occurred_local_hour (0–23, Asia/Bangkok). Answers when members tap Shop Now / Activate.",
    kind: "trends",
    series: [{ kind: "event", ref: "cashback_activation_started", math: "total" }],
    interval: "day",
    breakdown: "occurred_local_hour",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "activations_by_bangkok_dow",
    name: "Activations by Bangkok Weekday",
    description:
      "cashback_activation_started by occurred_local_dow (0=Sunday … 6=Saturday, Asia/Bangkok).",
    kind: "trends",
    series: [{ kind: "event", ref: "cashback_activation_started", math: "total" }],
    interval: "day",
    breakdown: "occurred_local_dow",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "activations_by_brand",
    name: "Activations by Brand",
    description: "cashback_activation_started broken down by public catalog brand_name.",
    kind: "trends",
    series: [{ kind: "event", ref: "cashback_activation_started", math: "total" }],
    interval: "day",
    breakdown: "brand_name",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "activations_by_xtra_shop",
    name: "Activations by Xtra Shop",
    description:
      "Xtra click-outs broken down by shop_name. Uses the server xtra_click hop because shop detail only has shop_id at tap time; the Involve shop row is resolved at registerXtraClick.",
    kind: "trends",
    series: [{ kind: "event", ref: "affiliate_deeplink_generated", math: "total" }],
    interval: "day",
    breakdown: "shop_name",
    properties: [
      ENV_PRODUCTION,
      { key: "inventory_kind", value: "xtra_shop" },
      { key: "source_flow", value: "xtra_click" },
    ],
  },
  {
    key: "activations_by_product_title",
    name: "GoGoLink Activations by Product Title",
    description:
      "GoGoLink tap-throughs broken down by OG product_title. High-cardinality; review after 14 days of ingest.",
    kind: "trends",
    series: [{ kind: "event", ref: "cashback_activation_started", math: "total" }],
    interval: "day",
    breakdown: "product_title",
    properties: [ENV_PRODUCTION, { key: "inventory_kind", value: "golink" }],
  },
  {
    key: "activations_by_surface",
    name: "Activations by Surface",
    description:
      "cashback_activation_started by inventory_kind (offer / xtra_shop / golink / gototrack).",
    kind: "trends",
    series: [{ kind: "event", ref: "cashback_activation_started", math: "total" }],
    interval: "day",
    breakdown: "inventory_kind",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "activation_to_open_funnel",
    name: "Activation → Open Funnel",
    description: "cashback_activation_started → affiliate_link_opened, daily cohort.",
    kind: "funnel",
    series: [
      { kind: "event", ref: "cashback_activation_started" },
      { kind: "event", ref: "affiliate_link_opened" },
    ],
    interval: "day",
    properties: [ENV_PRODUCTION],
  },
  {
    key: "opens_by_brand",
    name: "Affiliate Opens by Brand",
    description: "affiliate_link_opened broken down by brand_name — the leading indicator, readable.",
    kind: "trends",
    series: [{ kind: "event", ref: "affiliate_link_opened", math: "total" }],
    interval: "day",
    breakdown: "brand_name",
    properties: [ENV_PRODUCTION],
  },
];

// -----------------------------------------------------------------------------
// PH-3.2 — Dashboards (7 required)
// -----------------------------------------------------------------------------

const dashboards: PosthogManifest["dashboards"] = [
  {
    key: "data_quality_compliance",
    name: "Data Quality & Compliance",
    owner: "pdpa",
    description: "PDPA consent flow health and DSAR (export/deletion) queue inflow.",
    sourceEvents: [
      "consent_banner_shown",
      "consent_granted",
      "consent_denied",
      "consent_revoked",
      "analytics_consent_suppressed",
      "data_export_requested",
      "data_deletion_requested",
    ],
    freshness: "daily",
    insightKeys: [
      "consent_paging_signal_daily",
      "consent_suppressed_daily",
      "consent_grant_rate_daily",
      "data_deletion_requests_weekly",
    ],
  },
  {
    key: "founder_north_star",
    name: "Founder North Star",
    owner: "cto",
    description:
      "The 3 money-path activation/earning metrics: weekly activated shoppers (leading), verified cashback earners (north star), approved cashback earners (financial).",
    sourceEvents: ["affiliate_link_opened", "conversion_recorded", "conversion_status_changed"],
    freshness: "weekly",
    insightKeys: [
      "weekly_activated_shoppers",
      "weekly_verified_cashback_earners",
      "weekly_approved_cashback_earners",
    ],
  },
  {
    key: "acquisition_authentication",
    name: "Acquisition & Authentication",
    owner: "growth",
    description: "Signup-to-activation funnel and login failure health.",
    sourceEvents: ["complete_registration", "user_login", "login_failed", "affiliate_link_opened"],
    freshness: "daily",
    insightKeys: ["signup_to_activation_funnel", "login_failure_rate_daily", "weekly_activated_shoppers"],
  },
  {
    key: "cashback_gogotrack",
    name: "Cashback & GoGoTrack",
    owner: "gototrack",
    description: "Affiliate deeplink data-quality gap and GoGoTrack background-activation volume.",
    sourceEvents: ["affiliate_link_opened", "affiliate_deeplink_generated", "gototrack_activation_completed"],
    freshness: "daily",
    insightKeys: ["activation_without_deeplink_daily", "gogotrack_activation_weekly"],
  },
  {
    key: "conversion_wallet_withdrawal",
    name: "Conversion, Wallet & Withdrawal",
    owner: "finance",
    description: "Conversion volume (incl. backfill breakdown), approved earners, and the withdrawal funnel.",
    sourceEvents: [
      "conversion_recorded",
      "withdraw_started",
      "withdraw_requested",
      "cashback_withdraw_success",
      "withdraw_failed",
    ],
    freshness: "weekly",
    insightKeys: [
      "conversion_volume_weekly",
      "weekly_approved_cashback_earners",
      "withdraw_funnel",
      "weekly_successful_withdrawers",
      "withdraw_failed_weekly",
    ],
  },
  {
    key: "error_release_quality",
    name: "Error and Release Quality",
    owner: "core",
    description: "Exception volume by release and client API failure rate.",
    sourceEvents: ["$exception", "api_request_failed"],
    freshness: "daily",
    insightKeys: [
      "exception_weekly_by_release",
      "api_request_failed_daily",
      "error_issue_affected_users_daily",
      "error_issue_occurrences_daily",
    ],
  },
  {
    key: "quest_referral_retention",
    name: "Quest, Referral & Retention",
    owner: "gamification",
    description:
      "Quest completion funnel, referral attribution volume, and what the referral programme costs.",
    sourceEvents: [
      "quest_started",
      "quest_completed",
      "referral_link_shared",
      "referral_invite_landed",
      "referral_signup_attached",
      "referral_signup_attributed",
      "complete_registration",
    ],
    freshness: "weekly",
    insightKeys: [
      "quest_completion_weekly",
      "quest_started_vs_completed",
      "referral_attributed_weekly",
      "referral_spend_weekly",
      "referral_invite_landed_weekly",
      "referral_signup_attached_weekly",
      "referral_invite_funnel",
      "referral_land_to_signup_funnel",
    ],
  },
  {
    key: "engagement_retention",
    name: "Engagement & Retention",
    owner: "founder",
    description:
      "Is the product being used? Reach / Engaged / Intent DAU-WAU-MAU, the DAU÷MAU stickiness ratio, power users, lifecycle split, and 8-week retention. Read this before the money dashboards: engagement moves first, cashback follows.",
    sourceEvents: [
      "app_opened",
      "brand_detail_opened",
      "quest_task_clicked",
      "coupon_viewed",
      "wallet_viewed",
      "leaderboard_viewed",
      "search_result_clicked",
      "search_submit",
      "favorite_added",
      "cashback_activation_started",
    ],
    freshness: "daily",
    insightKeys: [
      "dau_engaged",
      "wau_engaged",
      "mau_engaged",
      "stickiness_ratio_engaged",
      "power_users_weekly",
      "stickiness_engaged",
      "lifecycle_engaged",
      "retention_engaged",
      "dau_reach",
      "wau_reach",
      "mau_reach",
      "dau_cashback_intent",
    ],
  },
  {
    key: "activation_detail",
    name: "Activation Detail",
    owner: "founder",
    description:
      "When a member taps Activate / Shop Now: Bangkok hour and weekday, brand, Xtra shop, GoGoLink product title, and surface mix. Clock is Asia/Bangkok on the event, not PostHog UTC.",
    sourceEvents: [
      "cashback_activation_started",
      "affiliate_link_opened",
      "affiliate_deeplink_generated",
    ],
    freshness: "daily",
    insightKeys: [
      "activations_by_bangkok_hour",
      "activations_by_bangkok_dow",
      "activations_by_brand",
      "activations_by_xtra_shop",
      "activations_by_product_title",
      "activations_by_surface",
      "activation_to_open_funnel",
      "opens_by_brand",
    ],
  },
];

// -----------------------------------------------------------------------------
// PH-3.3 — Alerts (10: 5 posthog-synced + 5 operational)
//
// Founder decision 2026-08-13 (#1397/#1581): stay on the free tier and reserve
// its five insight-alert slots for the consent paging signal, conversion-volume
// surge, withdrawal failures, and both error blast-radius branches. Activation
// without deeplink, conversion drift, and release regression remain visible as
// insights and runbook checks, but are intentionally operational rather than
// PostHog-synced. Keep the exact allocation guarded by manifest.test.ts.
// -----------------------------------------------------------------------------

const alerts: PosthogManifest["alerts"] = [
  {
    key: "ingestion_schema_warning",
    name: "Ingestion / Schema Warning",
    owner: "core",
    description:
      "PostHog's own Ingestion Warnings (Data Management → Ingestion Warnings) are a ClickHouse-backed list, not an insight metric the Alerts API can watch — kept operational and checked on the daily checklist.",
    syncTarget: "operational",
    condition: { type: "absolute_threshold", threshold: 1 },
    calculationInterval: "daily",
    runbookAnchor: "ingestion-schema-warning",
  },
  {
    key: "consent_gate_suppressing_analytics",
    name: "Consent Gate Is Suppressing Analytics",
    owner: "finance",
    description:
      "Pages only on missing account-link rows or consent lookup errors. Expected consent enforcement remains visible on the unpaged residual insight.",
    syncTarget: "posthog",
    subscribers: ["founder"],
    insightKey: "consent_paging_signal_daily",
    // Keep the current value until #1496 is live and a stable production
    // baseline exists. Changing it now would guess around an auth-wiring defect.
    condition: { type: "absolute_threshold", threshold: 100 },
    calculationInterval: "daily",
    runbookAnchor: "consent-gate-suppressing-analytics",
  },
  {
    key: "volume_over_3x_baseline",
    name: "Conversion Volume > 3x Baseline",
    owner: "finance",
    description:
      "conversion_recorded weekly volume jumped +200% or more vs the prior period (i.e. > 3x baseline) — likely a fraud burst, duplicate postbacks, or a backfill re-run.",
    syncTarget: "posthog",
    subscribers: ["founder"],
    insightKey: "conversion_volume_weekly",
    condition: { type: "relative_increase", threshold: 200 },
    calculationInterval: "weekly",
    runbookAnchor: "volume-over-3x-baseline",
  },
  {
    key: "activation_without_deeplink",
    name: "Activation Without Deeplink",
    owner: "gototrack",
    description:
      "Operational free-tier check: affiliate_link_opened minus affiliate_deeplink_generated exceeds 50 in a day — opens are outrunning server-side deeplink generation.",
    syncTarget: "operational",
    insightKey: "activation_without_deeplink_daily",
    condition: { type: "absolute_threshold", threshold: 50 },
    calculationInterval: "daily",
    runbookAnchor: "activation-without-deeplink",
  },
  {
    key: "conversion_drift",
    name: "Conversion Drift",
    owner: "finance",
    description:
      "Operational free-tier check: conversion_recorded weekly volume dropped 30% or more vs the prior period.",
    syncTarget: "operational",
    insightKey: "conversion_volume_weekly",
    condition: { type: "relative_decrease", threshold: 30 },
    calculationInterval: "weekly",
    runbookAnchor: "conversion-drift",
  },
  {
    key: "withdraw_failure_spike",
    name: "Withdraw Failure Spike",
    owner: "finance",
    description: "withdraw_failed weekly volume doubled (+100%) or more vs the prior period.",
    syncTarget: "posthog",
    subscribers: ["founder"],
    insightKey: "withdraw_failed_weekly",
    condition: { type: "relative_increase", threshold: 100 },
    calculationInterval: "weekly",
    runbookAnchor: "withdraw-failure-spike",
  },
  {
    key: "error_regression_by_release",
    name: "Error Regression by Release",
    owner: "core",
    description:
      "Operational free-tier check: $exception weekly volume (any app_version breakdown) increased 50% or more vs the prior period.",
    syncTarget: "operational",
    insightKey: "exception_weekly_by_release",
    condition: { type: "relative_increase", threshold: 50 },
    calculationInterval: "weekly",
    runbookAnchor: "error-regression-by-release",
  },

  // #1397 — founder decision 2026-08-12: an error-tracking issue deserves a
  // ticket only at >=3 affected users or >=10 occurrences, whichever comes
  // first. PostHog's error-tracking triggers cannot evaluate that (see the
  // "#1397 — error blast radius" insight block above), so the two branches are
  // encoded here as ordinary insight alerts and the issue_created GitHub
  // auto-file alert is disabled.
  //
  // Threshold encoding: `absolute_threshold: N` becomes a PostHog upper bound
  // that breaches only STRICTLY ABOVE N (calculated_value > bounds.upper —
  // same convention the runbook documents as ">100/day" on the consent alert).
  // The founder floor is inclusive (>=3, >=10), so the encoded values are 2
  // and 9. Change these only in lockstep with the runbook and manifest tests.
  //
  // Timing: daily calculation over calendar-day buckets is the closest
  // expressible approximation of "a rolling 24h window"; PostHog evaluates the
  // last COMPLETED day, so worst-case notice lag is ~48h after first
  // occurrence. PostHog triggers a breakdown insight's alert when ANY
  // breakdown value breaches (docs/alerts, "Alerts on breakdowns"), which is
  // what makes these per-issue.
  {
    key: "error_blast_radius_users",
    name: "Error Blast Radius — Affected Users",
    owner: "core",
    description:
      "Breadth branch: any single error-tracking issue ($exception_issue_id breakdown) reached 3+ unique users in a day (encoded as strictly-above-2) — cleared the founder-decided floor for filing a GitHub issue. Consent gating makes this a floor, not a measurement, which is why user count is an OR-branch and never a requirement.",
    syncTarget: "posthog",
    subscribers: ["founder"],
    insightKey: "error_issue_affected_users_daily",
    condition: { type: "absolute_threshold", threshold: 2 },
    calculationInterval: "daily",
    runbookAnchor: "error-blast-radius",
  },
  {
    key: "error_blast_radius_occurrences",
    name: "Error Blast Radius — Occurrences",
    owner: "core",
    description:
      "Intensity branch: any single error-tracking issue ($exception_issue_id breakdown) reached 10+ occurrences in a day (encoded as strictly-above-9) — catches single-session retry loops (e.g. 12 failures in 24 seconds) that user-count misses. The branch most likely to false-positive; tune this one first if volume annoys.",
    syncTarget: "posthog",
    subscribers: ["founder"],
    insightKey: "error_issue_occurrences_daily",
    condition: { type: "absolute_threshold", threshold: 9 },
    calculationInterval: "daily",
    runbookAnchor: "error-blast-radius",
  },
  {
    key: "d14_queue_sla",
    name: "D14 Deletion Queue SLA",
    owner: "pdpa",
    description:
      "PosthogPersonDeletion queue depth/age (apps/api/src/analytics/posthog-person-deletion.service.ts) lives in Mongo, not PostHog — PostHog cannot observe it, so this stays operational and is checked on the daily checklist.",
    syncTarget: "operational",
    condition: { type: "absolute_threshold", threshold: 1 },
    calculationInterval: "daily",
    runbookAnchor: "d14-queue-sla",
  },
];

// -----------------------------------------------------------------------------
// PH-6.1 — Project config (Customer Analytics)
//
// All five slots shipped as `{ kind: "EventsNode", event: null }`, which PostHog
// renders as "All events". That is why the Customer Analytics dashboard showed
// "Configure activity event" and a WAU of 6 against a project ingesting ~42k
// events from 283 people: with no activity event bound it falls back to
// `$pageview`, and this project deliberately emits a typed `page_view` instead
// (see docs/posthog-held-surfaces.md), so it was counting almost nothing.
//
// Binding `activity_event` to an ACTION rather than a single event is PostHog's
// own recommendation — their docs describe tracking activity with "an action
// that encompasses events from each of our products".
// -----------------------------------------------------------------------------

const projectConfig: PosthogManifest["projectConfig"] = {
  customerAnalytics: {
    // The project's definition of "active". Deliberately the engaged tier, not
    // app_reach: a launch-and-bounce is reach, not engagement.
    activityEvent: { kind: "action", ref: "engaged_user", customName: "Engaged User" },
    signupPageviewEvent: { kind: "event", ref: "signup_started" },
    signupEvent: { kind: "event", ref: "complete_registration" },
    // subscriptionEvent and paymentEvent are deliberately UNBOUND.
    //
    // A slot bound to an event with no data renders an authoritative `0` where
    // PostHog would otherwise say "not configured" — trading an obviously broken
    // tile for an invisibly wrong one. Measured 2026-08-05 over 30 days:
    //   subscription_started  — 0 events, absent from the project taxonomy
    //   conversion_recorded   — 0 events; still suppressed on some paths after
    //                           the #1465 fix deployed (see #1495, #1496)
    // `projectConfigToPayload` omits unset slots rather than nulling them, so
    // leaving these out is explicitly supported. Re-add each one only once its
    // event is observed flowing in production.
  },
};

export const MANIFEST: PosthogManifest = {
  version: 1,
  actions,
  cohorts,
  insights,
  dashboards,
  alerts,
  projectConfig,
};
