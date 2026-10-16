import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MANIFEST } from "../manifest.ts";
import { validateManifest } from "../validate.ts";

describe("MANIFEST — PH-3.1 structural shape", () => {
  it("given the manifest > then it is internally consistent (no dangling references)", () => {
    expect(validateManifest(MANIFEST)).toEqual([]);
  });

  it("given the manifest > then every key is unique within its own kind", () => {
    for (const list of [
      MANIFEST.actions,
      MANIFEST.cohorts,
      MANIFEST.insights,
      MANIFEST.dashboards,
      MANIFEST.alerts,
    ]) {
      const keys = list.map((entry) => entry.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe("PH-3.3 — actions", () => {
  it("defines exactly the 4 required money-path actions", () => {
    const keys = MANIFEST.actions.map((a) => a.key).sort();
    expect(keys).toEqual(
      [
        "activated_shopper",
        "approved_cashback_earner",
        "successful_withdrawer",
        "verified_cashback_earner",
        // PH-6 engagement
        "engaged_user",
        "app_reach",
        "page_viewed_any",
      ].sort(),
    );
  });

  it("page_viewed_any spans the web $pageview and the native page_view", () => {
    const action = MANIFEST.actions.find((a) => a.key === "page_viewed_any");
    const events = action!.steps.map((s) => s.event);
    expect(events).toEqual(["$pageview", "page_view"]);
  });

  it("engaged_user excludes bare app-opens so launch-and-bounce is not counted as engagement", () => {
    const action = MANIFEST.actions.find((a) => a.key === "engaged_user");
    expect(action).toBeDefined();
    const events = action!.steps.map((s) => s.event);
    expect(events).toContain("brand_detail_opened");
    expect(events).not.toContain("shop_click");
    expect(events).not.toContain("app_opened");
  });

  it("app_reach spans both lifecycle taxonomies so DAU survives the SDK rollout gap", () => {
    const action = MANIFEST.actions.find((a) => a.key === "app_reach");
    const events = action!.steps.map((s) => s.event);
    // Builds on posthog-react-native 4.55-4.60 only emit the SDK's own names.
    expect(events).toContain("app_opened");
    expect(events).toContain("Application Opened");
  });

  it("activated_shopper is keyed off affiliate_link_opened, never points_granted", () => {
    const action = MANIFEST.actions.find((a) => a.key === "activated_shopper");
    expect(action).toBeDefined();
    const events = action!.steps.map((s) => s.event);
    expect(events).toContain("affiliate_link_opened");
    expect(events).not.toContain("points_granted");
  });

  it("no action anywhere uses points_granted as an activation-funnel endpoint", () => {
    for (const action of MANIFEST.actions) {
      if (action.key === "activated_shopper" || action.key === "verified_cashback_earner") {
        expect(action.steps.map((s) => s.event)).not.toContain("points_granted");
      }
    }
  });
});

describe("PH-3.3 — cohorts", () => {
  it("covers the 5 requested segments (first-time vs repeat modeled as 2 cohorts)", () => {
    const keys = MANIFEST.cohorts.map((c) => c.key).sort();
    expect(keys).toEqual(
      [
        "activated_no_conversion_14d",
        "consented_beta",
        "first_time_earner",
        "gogotrack_enabled",
        "quest_engaged_never_activated",
        "repeat_earner",
        // PH-6 engagement
        "power_user",
      ].sort(),
    );
  });

  it("power_user is day-count based on the engaged_user action, not event-count on one event", () => {
    const cohort = MANIFEST.cohorts.find((c) => c.key === "power_user");
    expect(cohort?.groups[0].filters[0]).toMatchObject({
      type: "behavioral",
      eventType: "actions",
      event: "engaged_user",
      value: "performed_event_regularly",
      minPeriods: 3,
      totalPeriods: 7,
      timeInterval: "day",
    });
  });

  it("gogotrack_enabled cohort is a person-property filter on gototrack_enabled", () => {
    const cohort = MANIFEST.cohorts.find((c) => c.key === "gogotrack_enabled");
    expect(cohort?.groups[0].filters[0]).toMatchObject({
      type: "person",
      key: "gototrack_enabled",
      value: true,
    });
  });
});

describe("PH-3.2 — dashboards", () => {
  it("defines the 7 required decision dashboards plus the PH-6 engagement dashboard and activation detail", () => {
    const keys = MANIFEST.dashboards.map((d) => d.key).sort();
    expect(keys).toEqual(
      [
        "acquisition_authentication",
        "activation_detail",
        "cashback_gogotrack",
        "conversion_wallet_withdrawal",
        "data_quality_compliance",
        "error_release_quality",
        "founder_north_star",
        "quest_referral_retention",
        "engagement_retention",
      ].sort(),
    );
  });

  it("every dashboard declares an owner and at least one source event", () => {
    for (const dashboard of MANIFEST.dashboards) {
      expect(dashboard.owner.length).toBeGreaterThan(0);
      expect(dashboard.sourceEvents.length).toBeGreaterThan(0);
    }
  });

  it("founder_north_star leads with weekly activated shoppers, verified earners, approved earners", () => {
    const dashboard = MANIFEST.dashboards.find((d) => d.key === "founder_north_star");
    expect(dashboard?.insightKeys).toEqual([
      "weekly_activated_shoppers",
      "weekly_verified_cashback_earners",
      "weekly_approved_cashback_earners",
    ]);
  });

  it("activation_detail answers day, hour, brand, shop, and product from the tap event", () => {
    const dashboard = MANIFEST.dashboards.find((d) => d.key === "activation_detail");
    expect(dashboard?.owner).toBe("founder");
    expect(dashboard?.sourceEvents).toEqual(
      expect.arrayContaining([
        "cashback_activation_started",
        "affiliate_link_opened",
      ]),
    );
    expect(dashboard?.insightKeys).toEqual([
      "activations_by_bangkok_hour",
      "activations_by_bangkok_dow",
      "activations_by_brand",
      "activations_by_xtra_shop",
      "activations_by_product_title",
      "activations_by_surface",
      "activation_to_open_funnel",
      "opens_by_brand",
    ]);
    const hour = MANIFEST.insights.find((i) => i.key === "activations_by_bangkok_hour");
    expect(hour?.breakdown).toBe("occurred_local_hour");
    const xtra = MANIFEST.insights.find((i) => i.key === "activations_by_xtra_shop");
    expect(xtra?.series[0]?.ref).toBe("affiliate_deeplink_generated");
    expect(xtra?.properties).toEqual(
      expect.arrayContaining([
        { key: "inventory_kind", value: "xtra_shop" },
        { key: "source_flow", value: "xtra_click" },
      ]),
    );
  });

  it("puts both consent paging signals and the full residual breakdown on Data Quality", () => {
    const dashboard = MANIFEST.dashboards.find((d) => d.key === "data_quality_compliance");

    expect(dashboard?.sourceEvents).toContain("analytics_consent_suppressed");
    expect(dashboard?.insightKeys).toEqual(
      expect.arrayContaining(["consent_paging_signal_daily", "consent_suppressed_daily"]),
    );
  });
});

describe("PH-3.2 — production filtering and money-path insight definitions", () => {
  it("the 3 headline weekly insights filter to env=production and use weekly DAU math", () => {
    for (const key of [
      "weekly_activated_shoppers",
      "weekly_verified_cashback_earners",
      "weekly_approved_cashback_earners",
    ]) {
      const insight = MANIFEST.insights.find((i) => i.key === key);
      expect(insight, key).toBeDefined();
      expect(insight!.interval).toBe("week");
      expect(insight!.properties).toContainEqual({ key: "env", value: "production", operator: "exact" });
    }
  });

  // The only chart that answers what the referral programme COSTS. The volume
  // tile beside it counts the same events, so a `sum` quietly reverted to a
  // `total` would leave two tiles showing one number under two labels — one of
  // them money.
  it("referral_spend_weekly sums the bonus, and never adds two currencies together", () => {
    const insight = MANIFEST.insights.find((i) => i.key === "referral_spend_weekly");
    expect(insight?.series).toEqual([
      { kind: "event", ref: "referral_signup_attributed", math: "sum", mathProperty: "bonus_amount" },
    ]);
    // A bonus is paid in the friend's own currency and the event records which.
    // Without this split the tile sums baht and dollars into one number.
    expect(insight?.breakdown).toBe("currency");
  });

  it("the referral dashboard carries the spend tile beside the volume one", () => {
    const dashboard = MANIFEST.dashboards.find((d) => d.key === "quest_referral_retention");
    expect(dashboard?.insightKeys).toEqual(
      expect.arrayContaining(["referral_attributed_weekly", "referral_spend_weekly"]),
    );
  });

  it("weekly_verified_cashback_earners resolves to the verified_cashback_earner action, not a raw points event", () => {
    const insight = MANIFEST.insights.find((i) => i.key === "weekly_verified_cashback_earners");
    expect(insight?.series).toEqual([{ kind: "action", ref: "verified_cashback_earner", math: "dau" }]);
  });
});

describe("PH-3.3 — alerts", () => {
  it("defines exactly the 10 requested alerts", () => {
    const keys = MANIFEST.alerts.map((a) => a.key).sort();
    expect(keys).toEqual(
      [
        "activation_without_deeplink",
        // #1465 — the enforce-mode consent gate drops money-path events and,
        // before this, counted nothing. A zero in conversion_recorded was
        // indistinguishable from a quiet week. Alerting on the suppression
        // volume is what makes the difference readable.
        "consent_gate_suppressing_analytics",
        "conversion_drift",
        "d14_queue_sla",
        // #1397 — the founder-decided blast-radius floor for filing error
        // tickets, encoded as insight alerts because no error-tracking trigger
        // can evaluate it.
        "error_blast_radius_occurrences",
        "error_blast_radius_users",
        "error_regression_by_release",
        "ingestion_schema_warning",
        "volume_over_3x_baseline",
        "withdraw_failure_spike",
      ].sort(),
    );
  });

  it("every posthog-synced alert references a real insight key", () => {
    const insightKeys = new Set(MANIFEST.insights.map((i) => i.key));
    for (const alert of MANIFEST.alerts) {
      if (alert.syncTarget === "posthog") {
        expect(insightKeys.has(alert.insightKey ?? "")).toBe(true);
      }
    }
  });

  it("pages only on consent linkage defects or lookup failures while retaining the full residual", () => {
    const alert = MANIFEST.alerts.find((a) => a.key === "consent_gate_suppressing_analytics");
    const pagingInsight = MANIFEST.insights.find((i) => i.key === "consent_paging_signal_daily");
    const residualInsight = MANIFEST.insights.find((i) => i.key === "consent_suppressed_daily");

    expect(alert).toMatchObject({
      syncTarget: "posthog",
      insightKey: "consent_paging_signal_daily",
      condition: { type: "absolute_threshold", threshold: 100 },
    });
    expect(pagingInsight).toMatchObject({
      series: [{ kind: "event", ref: "analytics_consent_suppressed", math: "total" }],
      breakdown: "deny_reason",
    });
    expect(pagingInsight?.properties).toContainEqual({
      key: "deny_reason",
      value: ["missing_link_row", "lookup_error"],
      operator: "exact",
    });
    expect(residualInsight).toMatchObject({
      series: [{ kind: "event", ref: "analytics_consent_suppressed", math: "total" }],
      breakdown: "deny_reason",
    });
    expect(residualInsight?.properties?.some((property) => property.key === "deny_reason")).toBe(false);

    expect(
      MANIFEST.alerts.filter((candidate) => candidate.key === "consent_gate_suppressing_analytics"),
    ).toHaveLength(1);
    expect(
      MANIFEST.alerts.filter(
        (candidate) => candidate.syncTarget === "posthog" && candidate.insightKey === "consent_suppressed_daily",
      ),
    ).toHaveLength(0);
  });

  it("every posthog-synced alert declares at least one subscriber", () => {
    // #1501: a PostHog alert with an empty subscriber set still evaluates and
    // still records an AlertCheck — it just notifies nobody. That failure is
    // invisible in the product, so it has to be caught here.
    for (const alert of MANIFEST.alerts) {
      if (alert.syncTarget !== "posthog") continue;
      expect(
        alert.subscribers ?? [],
        `alert "${alert.key}" would fire and notify nobody`,
      ).not.toHaveLength(0);
    }
  });

  it("reserves exactly five free-tier slots for the founder-prioritized PostHog alerts", () => {
    const syncedKeys = MANIFEST.alerts
      .filter((alert) => alert.syncTarget === "posthog")
      .map((alert) => alert.key)
      .sort();

    expect(syncedKeys).toEqual(
      [
        "consent_gate_suppressing_analytics",
        "error_blast_radius_occurrences",
        "error_blast_radius_users",
        "volume_over_3x_baseline",
        "withdraw_failure_spike",
      ].sort(),
    );
  });

  it("keeps provider-incompatible and free-tier-demoted checks operational", () => {
    const operationalKeys = MANIFEST.alerts
      .filter((alert) => alert.syncTarget === "operational")
      .map((alert) => alert.key)
      .sort();

    expect(operationalKeys).toEqual(
      [
        "activation_without_deeplink",
        "conversion_drift",
        "d14_queue_sla",
        "error_regression_by_release",
        "ingestion_schema_warning",
      ].sort(),
    );
  });

  it("every alert has a non-empty runbookAnchor", () => {
    for (const alert of MANIFEST.alerts) {
      expect(alert.runbookAnchor.length).toBeGreaterThan(0);
    }
  });
});

describe("#1397 — error blast-radius floor (founder decision 2026-08-12)", () => {
  it("encodes both branches: >=3 affected users OR >=10 occurrences, daily", () => {
    const users = MANIFEST.alerts.find((a) => a.key === "error_blast_radius_users");
    const occurrences = MANIFEST.alerts.find((a) => a.key === "error_blast_radius_occurrences");

    // absolute_threshold N maps to a PostHog upper bound that breaches only
    // STRICTLY above N (the runbook documents the same convention as
    // ">100/day" on the consent alert). The founder floor is inclusive
    // (>=3 / >=10), so the encoded values must stay one below: 2 and 9.
    expect(users).toMatchObject({
      syncTarget: "posthog",
      insightKey: "error_issue_affected_users_daily",
      condition: { type: "absolute_threshold", threshold: 2 },
      calculationInterval: "daily",
    });
    expect(occurrences).toMatchObject({
      syncTarget: "posthog",
      insightKey: "error_issue_occurrences_daily",
      condition: { type: "absolute_threshold", threshold: 9 },
      calculationInterval: "daily",
    });
  });

  it("evaluates per issue: both insights break down $exception by $exception_issue_id", () => {
    const usersInsight = MANIFEST.insights.find((i) => i.key === "error_issue_affected_users_daily");
    const occInsight = MANIFEST.insights.find((i) => i.key === "error_issue_occurrences_daily");

    expect(usersInsight).toMatchObject({
      series: [{ kind: "event", ref: "$exception", math: "dau" }],
      breakdown: "$exception_issue_id",
      interval: "day",
    });
    expect(occInsight).toMatchObject({
      series: [{ kind: "event", ref: "$exception", math: "total" }],
      breakdown: "$exception_issue_id",
      interval: "day",
    });
  });

  it("excludes stamped non-production builds without dropping pre-fix events that carry no env at all", () => {
    // An exact env=production filter would zero both insights until pre-fix
    // builds age out (the exception_weekly_by_release failure). `is_not`
    // passes events with NO env property while dropping post-fix
    // staging/development builds, whose retry loops must not page the founder.
    for (const key of ["error_issue_affected_users_daily", "error_issue_occurrences_daily"]) {
      const insight = MANIFEST.insights.find((i) => i.key === key);
      expect(insight?.properties, key).toEqual([
        { key: "env", value: ["staging", "development"], operator: "is_not" },
      ]);
    }
  });

  it("surfaces both insights on the Error and Release Quality dashboard", () => {
    const dashboard = MANIFEST.dashboards.find((d) => d.key === "error_release_quality");
    expect(dashboard?.insightKeys).toEqual(
      expect.arrayContaining(["error_issue_affected_users_daily", "error_issue_occurrences_daily"]),
    );
  });

  it("documents the runbook response and the disabled issue_created auto-file", () => {
    const runbook = readFileSync(
      new URL("../../../../docs/posthog-operating-system.md", import.meta.url),
      "utf8",
    );
    expect(runbook).toContain("### Error blast radius");
    expect(runbook).toContain("$error_tracking_issue_created");
    expect(runbook).toMatch(/>=3 affected users|≥3 affected users/);
    expect(runbook).toMatch(/>=10 occurrences|≥10 occurrences/);
  });
});

describe("#1581 — consent alert runbook contract", () => {
  const runbook = readFileSync(
    new URL("../../../../docs/posthog-operating-system.md", import.meta.url),
    "utf8",
  );

  it("documents the filtered paging insight and the separately unpaged residual", () => {
    expect(runbook).toContain("`consent_paging_signal_daily`");
    expect(runbook).toContain("`consent_suppressed_daily`");
    expect(runbook).toMatch(/^\| `missing_link_row`[^\n]*\*\*Page\. Bug\.\*\*/m);
    expect(runbook).toMatch(/^\| `lookup_error`[^\n]*\*\*Page\.\*\*/m);
  });

  it("documents purpose_denied as expected and warns that one event can suppress three destinations", () => {
    expect(runbook).toMatch(/^\| `purpose_denied`[^\n]*\*\*Expected\.\*\*/m);
    expect(runbook).toMatch(/one event.*three destination suppressions/is);
  });

  it("keeps threshold tuning gated on stable post-#1496 production evidence", () => {
    expect(runbook).toMatch(/>100\/day/);
    expect(runbook).toMatch(/threshold.*#1496.*production evidence/is);
  });
});

describe("PH-6 — engagement measurement guards", () => {
  // Measured 2026-08-05 over 30 days: `Application Became Active` (2,626) and
  // `Application Opened` (734) carry NO `env` property at all — they come from
  // the posthog-react-native SDK's own lifecycle capture on builds 4.55-4.60,
  // which bypasses the bus in apps/app/src/analytics/bus.ts that merges `env`
  // into every payload. Filtering Reach on env=production therefore drops 3,360
  // events and collapses the tier to the ~9 people on 4.61+ — the exact failure
  // `app_reach` exists to prevent.
  it("Reach insights do not filter on env, because legacy lifecycle events never carry it", () => {
    const reachKeys = ["dau_reach", "wau_reach", "mau_reach"];
    for (const key of reachKeys) {
      const insight = MANIFEST.insights.find((i) => i.key === key);
      expect(insight, `${key} should exist`).toBeDefined();
      const envFilters = (insight!.properties ?? []).filter((p) => p.key === "env");
      expect(envFilters, `${key} must not filter on env`).toEqual([]);
    }
  });

  it("every non-Reach insight still carries exactly one env filter", () => {
    // Reach is the only carve-out: it spans legacy SDK lifecycle events that
    // never carry `env`. The #1397 blast-radius insights DO filter on env, but
    // via `is_not` staging/development rather than exact production (see the
    // dedicated #1397 test) — this test only guards that no insight silently
    // loses env filtering altogether.
    const reachKeys = new Set(["dau_reach", "wau_reach", "mau_reach"]);
    for (const insight of MANIFEST.insights) {
      if (reachKeys.has(insight.key)) continue;
      const envFilters = (insight.properties ?? []).filter((p) => p.key === "env");
      expect(envFilters.length, `${insight.key} lost its env filter`).toBe(1);
    }
  });

  // A Customer Analytics slot bound to an event with no producer renders an
  // authoritative `0` instead of PostHog's honest "not configured" state.
  // Re-add each of these only once the underlying event is observed in production.
  it("does not bind Customer Analytics slots to events with no production data", () => {
    const slots = MANIFEST.projectConfig?.customerAnalytics ?? {};
    expect(slots.paymentEvent, "paymentEvent: conversion_recorded is still suppressed (#1465)").toBeUndefined();
    expect(slots.subscriptionEvent, "subscriptionEvent: subscription_started has never fired").toBeUndefined();
  });

  it("still binds the slots that do have production data", () => {
    const slots = MANIFEST.projectConfig?.customerAnalytics ?? {};
    expect(slots.activityEvent).toMatchObject({ kind: "action", ref: "engaged_user" });
    expect(slots.signupEvent).toMatchObject({ kind: "event", ref: "complete_registration" });
    expect(slots.signupPageviewEvent).toMatchObject({ kind: "event", ref: "signup_started" });
  });
});

describe("#2350 — referral funnel single-person integrity", () => {
  it("referral_invite_funnel chains events from the referrer only (share → attached signup)", () => {
    const funnel = MANIFEST.insights.find((i) => i.key === "referral_invite_funnel");
    expect(funnel).toBeDefined();
    expect(funnel?.kind).toBe("funnel");
    expect(funnel?.series.map((s) => s.ref)).toEqual([
      "referral_link_shared",
      "referral_signup_attached",
    ]);
    expect(funnel?.series.map((s) => s.ref)).not.toContain("referral_invite_landed");
  });

  it("referral_land_to_signup_funnel chains events from the referee only (land → complete_registration)", () => {
    const funnel = MANIFEST.insights.find((i) => i.key === "referral_land_to_signup_funnel");
    expect(funnel).toBeDefined();
    expect(funnel?.kind).toBe("funnel");
    expect(funnel?.series.map((s) => s.ref)).toEqual([
      "referral_invite_landed",
      "complete_registration",
    ]);
  });

  it("quest_referral_retention dashboard displays both referrer and referee funnels", () => {
    const dashboard = MANIFEST.dashboards.find((d) => d.key === "quest_referral_retention");
    expect(dashboard).toBeDefined();
    expect(dashboard?.insightKeys).toContain("referral_invite_funnel");
    expect(dashboard?.insightKeys).toContain("referral_land_to_signup_funnel");
  });
});

