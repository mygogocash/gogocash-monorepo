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
    name: "Analytics Suppressed by Consent Gate (Daily)",
    description:
      "Daily count of analytics_consent_suppressed, broken down by deny_reason — how much telemetry the enforce-mode gate is dropping. A zero here means the gate is passing everything, NOT that nothing happened.",
    kind: "trends",
    series: [{ kind: "event", ref: "analytics_consent_suppressed", math: "total" }],
    interval: "day",
    breakdown: "deny_reason",
    properties: [ENV_PRODUCTION],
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
    description: "Weekly total referral_signup_attributed volume.",
    kind: "trends",
    series: [{ kind: "event", ref: "referral_signup_attributed", math: "total" }],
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
      "data_export_requested",
      "data_deletion_requested",
    ],
    freshness: "daily",
    insightKeys: ["consent_grant_rate_daily", "data_deletion_requests_weekly"],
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
    insightKeys: ["exception_weekly_by_release", "api_request_failed_daily"],
  },
  {
    key: "quest_referral_retention",
    name: "Quest, Referral & Retention",
    owner: "gamification",
    description: "Quest completion funnel and referral attribution volume.",
    sourceEvents: ["quest_started", "quest_completed", "referral_signup_attributed"],
    freshness: "weekly",
    insightKeys: ["quest_completion_weekly", "quest_started_vs_completed", "referral_attributed_weekly"],
  },
];

// -----------------------------------------------------------------------------
// PH-3.3 — Alerts (7 required)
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
      "The enforce-mode consent gate is dropping events. Money-path analytics denied at volume means a zero in conversion_recorded is a BLACKOUT, not a quiet week — check deny_reason before reading any funnel.",
    syncTarget: "posthog",
    insightKey: "consent_suppressed_daily",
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
      "affiliate_link_opened minus affiliate_deeplink_generated exceeds 50 in a day — opens are outrunning server-side deeplink generation.",
    syncTarget: "posthog",
    insightKey: "activation_without_deeplink_daily",
    condition: { type: "absolute_threshold", threshold: 50 },
    calculationInterval: "daily",
    runbookAnchor: "activation-without-deeplink",
  },
  {
    key: "conversion_drift",
    name: "Conversion Drift",
    owner: "finance",
    description: "conversion_recorded weekly volume dropped 30% or more vs the prior period.",
    syncTarget: "posthog",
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
    insightKey: "withdraw_failed_weekly",
    condition: { type: "relative_increase", threshold: 100 },
    calculationInterval: "weekly",
    runbookAnchor: "withdraw-failure-spike",
  },
  {
    key: "error_regression_by_release",
    name: "Error Regression by Release",
    owner: "core",
    description: "$exception weekly volume (any app_version breakdown) increased 50% or more vs the prior period.",
    syncTarget: "posthog",
    insightKey: "exception_weekly_by_release",
    condition: { type: "relative_increase", threshold: 50 },
    calculationInterval: "weekly",
    runbookAnchor: "error-regression-by-release",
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

export const MANIFEST: PosthogManifest = {
  version: 1,
  actions,
  cohorts,
  insights,
  dashboards,
  alerts,
};
