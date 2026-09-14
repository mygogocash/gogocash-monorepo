import { describe, expect, it } from "vitest";
import {
  actionToPayload,
  alertToPayload,
  cohortToPayload,
  dashboardToPayload,
  insightToPayload,
  normalizeRemoteAlert,
  normalizeRemoteDashboard,
  projectConfigToPayload,
  resolveInsightSeries,
} from "../translate.ts";
import type {
  ActionDef,
  AlertDef,
  CohortDef,
  DashboardDef,
  InsightDef,
} from "../types.ts";

describe("actionToPayload", () => {
  it("given a single-step action > then maps to a PostHog action body with typed properties", () => {
    const action: ActionDef = {
      key: "activated_shopper",
      name: "Activated Shopper",
      owner: "growth",
      description: "Reached affiliate hand-off",
      steps: [{ event: "affiliate_link_opened" }],
    };

    expect(actionToPayload(action)).toEqual({
      name: "Activated Shopper",
      description: "Reached affiliate hand-off",
      steps: [{ event: "affiliate_link_opened", properties: [] }],
    });
  });

  it("given step properties > then defaults operator to exact and tags type as event", () => {
    const action: ActionDef = {
      key: "verified_cashback_earner",
      name: "Verified Cashback Earner",
      owner: "finance",
      description: "Attributed conversion",
      steps: [
        {
          event: "conversion_recorded",
          properties: [{ key: "has_user", value: true }],
        },
      ],
    };

    expect(actionToPayload(action)).toEqual({
      name: "Verified Cashback Earner",
      description: "Attributed conversion",
      steps: [
        {
          event: "conversion_recorded",
          properties: [
            { key: "has_user", value: true, operator: "exact", type: "event" },
          ],
        },
      ],
    });
  });

  it("given an OR of steps > then every step is preserved (PostHog ORs across steps)", () => {
    const action: ActionDef = {
      key: "approved_cashback_earner",
      name: "Approved Cashback Earner",
      owner: "finance",
      description: "Approved conversion",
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
    };

    expect(actionToPayload(action).steps).toHaveLength(2);
  });
});

describe("cohortToPayload", () => {
  it("given a behavioral+negation group > then maps to nested AND/OR property groups", () => {
    const cohort: CohortDef = {
      key: "activated_no_conversion_14d",
      name: "Activated, No Conversion (14d)",
      owner: "growth",
      description: "Activated but never converted within 14 days",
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
    };

    const payload = cohortToPayload(cohort);

    expect(payload.name).toBe("Activated, No Conversion (14d)");
    expect(payload.is_static).toBe(false);
    expect(payload.filters).toEqual({
      properties: {
        type: "AND",
        values: [
          {
            type: "AND",
            values: [
              {
                type: "behavioral",
                key: "affiliate_link_opened",
                event_type: "events",
                value: "performed_event",
                time_value: 14,
                time_interval: "day",
                negation: false,
              },
              {
                type: "behavioral",
                key: "conversion_recorded",
                event_type: "events",
                value: "performed_event",
                time_value: 14,
                time_interval: "day",
                negation: true,
              },
            ],
          },
        ],
      },
    });
  });

  it("given a person filter > then maps key/operator/value straight through", () => {
    const cohort: CohortDef = {
      key: "gogotrack_enabled",
      name: "GoGoTrack Enabled",
      owner: "gototrack",
      description: "Has GoGoTrack enabled",
      groupLogic: "OR",
      groups: [
        {
          logic: "OR",
          filters: [{ type: "person", key: "gototrack_enabled", operator: "exact", value: true }],
        },
      ],
    };

    const payload = cohortToPayload(cohort);
    expect(payload.filters.properties.values[0].values[0]).toEqual({
      type: "person",
      key: "gototrack_enabled",
      operator: "exact",
      value: true,
    });
  });
});

describe("resolveInsightSeries", () => {
  it("given an event series > then maps to an EventsNode", () => {
    const series = resolveInsightSeries(
      { kind: "event", ref: "affiliate_link_opened", math: "dau" },
      new Map(),
    );
    expect(series).toEqual({
      kind: "EventsNode",
      event: "affiliate_link_opened",
      name: "affiliate_link_opened",
      math: "dau",
    });
  });

  it("given an action series > then resolves the action id from the provided map", () => {
    const series = resolveInsightSeries(
      { kind: "action", ref: "activated_shopper", name: "Activated Shopper" },
      new Map([["activated_shopper", 42]]),
    );
    expect(series).toEqual({
      kind: "ActionsNode",
      id: 42,
      name: "Activated Shopper",
    });
  });

  // Summing is a different question from counting, and PostHog answers it only
  // when told WHICH number: a `sum` with no `math_property` silently returns the
  // event count, so a referral spend tile would read as a bonus count and the
  // chart would give no sign of it.
  it("given a sum series > then carries the property being summed", () => {
    const series = resolveInsightSeries(
      {
        kind: "event",
        ref: "referral_signup_attributed",
        math: "sum",
        mathProperty: "bonus_amount",
      },
      new Map(),
    );
    expect(series).toEqual({
      kind: "EventsNode",
      event: "referral_signup_attributed",
      name: "referral_signup_attributed",
      math: "sum",
      math_property: "bonus_amount",
    });
  });

  // Omitted, not sent as undefined, for the reason `name` already is: an absent
  // key and a null one are different payloads to the drift check (#1728).
  it("given a counting series > then sends no math_property at all", () => {
    const series = resolveInsightSeries(
      { kind: "event", ref: "affiliate_link_opened", math: "total" },
      new Map(),
    );
    expect(series).not.toHaveProperty("math_property");
  });

  it("given a sum on an action series > then carries the property too", () => {
    const series = resolveInsightSeries(
      {
        kind: "action",
        ref: "approved_cashback_earner",
        math: "sum",
        mathProperty: "payout_amount",
      },
      new Map([["approved_cashback_earner", 7]]),
    );
    expect(series).toMatchObject({
      kind: "ActionsNode",
      id: 7,
      math: "sum",
      math_property: "payout_amount",
    });
  });

  it("given an action series with no resolved id > then throws rather than silently dropping the series", () => {
    expect(() =>
      resolveInsightSeries({ kind: "action", ref: "missing_action" }, new Map()),
    ).toThrow(/missing_action/);
  });
});

describe("insightToPayload", () => {
  const trendsInsight: InsightDef = {
    key: "weekly_activated_shoppers",
    name: "Weekly Activated Shoppers",
    description: "Weekly unique users reaching affiliate_link_opened",
    kind: "trends",
    series: [{ kind: "action", ref: "activated_shopper", math: "dau" }],
    interval: "week",
    properties: [{ key: "env", value: "production", operator: "exact" }],
  };

  it("given a trends insight with an action series > then builds an InsightVizNode/TrendsQuery", () => {
    const payload = insightToPayload(trendsInsight, new Map([["activated_shopper", 7]]));

    expect(payload.name).toBe("Weekly Activated Shoppers");
    expect(payload.query.kind).toBe("InsightVizNode");
    expect(payload.query.source.kind).toBe("TrendsQuery");
    expect(payload.query.source.interval).toBe("week");
    expect(payload.query.source.series).toEqual([
      { kind: "ActionsNode", id: 7, name: undefined, math: "dau" },
    ]);
    expect(payload.query.source.properties).toEqual([
      { key: "env", value: "production", operator: "exact", type: "event" },
    ]);
  });

  it("given an exact-array event filter > then preserves the OR-valued filter for PostHog", () => {
    const insight: InsightDef = {
      key: "consent_paging_signal_daily",
      name: "Consent Gate Paging Signals (Daily)",
      description: "Only defect and infrastructure denial reasons",
      kind: "trends",
      series: [{ kind: "event", ref: "analytics_consent_suppressed", math: "total" }],
      interval: "day",
      properties: [
        { key: "env", value: "production", operator: "exact" },
        {
          key: "deny_reason",
          value: ["missing_link_row", "lookup_error"],
          operator: "exact",
        },
      ],
    };

    const payload = insightToPayload(insight, new Map());

    expect(payload.query.source.properties).toEqual([
      { key: "env", value: "production", operator: "exact", type: "event" },
      {
        key: "deny_reason",
        value: ["missing_link_row", "lookup_error"],
        operator: "exact",
        type: "event",
      },
    ]);
  });

  it("given a funnel insight > then builds a FunnelsQuery", () => {
    const funnelInsight: InsightDef = {
      key: "withdraw_funnel",
      name: "Withdraw Funnel",
      description: "started -> requested -> success",
      kind: "funnel",
      series: [
        { kind: "event", ref: "withdraw_started" },
        { kind: "event", ref: "withdraw_requested" },
        { kind: "event", ref: "cashback_withdraw_success" },
      ],
      interval: "day",
    };

    const payload = insightToPayload(funnelInsight, new Map());
    expect(payload.query.source.kind).toBe("FunnelsQuery");
    expect(payload.query.source.series).toHaveLength(3);
  });

  it("given a formula > then it is passed through on trendsFilter", () => {
    const insight: InsightDef = {
      ...trendsInsight,
      key: "activation_without_deeplink_daily",
      formula: "A-B",
      series: [
        { kind: "event", ref: "affiliate_link_opened" },
        { kind: "event", ref: "affiliate_deeplink_generated" },
      ],
    };
    const payload = insightToPayload(insight, new Map());
    expect(payload.query.source.trendsFilter).toEqual({ formula: "A-B" });
  });
});

describe("dashboardToPayload", () => {
  it("given a dashboard def > then maps name/description/tags, no insight ids required", () => {
    const dashboard: DashboardDef = {
      key: "founder_north_star",
      name: "Founder North Star",
      owner: "cto",
      description: "The 3 money-path activation/earning metrics",
      sourceEvents: ["affiliate_link_opened", "conversion_recorded"],
      freshness: "weekly",
      insightKeys: ["weekly_activated_shoppers"],
    };

    expect(dashboardToPayload(dashboard)).toEqual({
      name: "Founder North Star",
      description: "The 3 money-path activation/earning metrics",
      tags: ["phase-3", "posthog-max-value"],
    });
  });

  it("given provider-reordered tags > then normalizes them without mutating the response", () => {
    const remote = {
      id: 1992805,
      name: "Founder North Star",
      tags: ["posthog-max-value", "phase-3"],
    };

    expect(normalizeRemoteDashboard(remote)).toEqual({
      id: 1992805,
      name: "Founder North Star",
      tags: ["phase-3", "posthog-max-value"],
    });
    expect(remote.tags).toEqual(["posthog-max-value", "phase-3"]);
  });
});

describe("alertToPayload", () => {
  const SUBSCRIBER_IDS = new Map<string, number>([
    ["founder", 42],
    ["oncall", 7],
  ]);

  function relativeAlert(): AlertDef {
    return {
      key: "conversion_drift",
      name: "Conversion Drift",
      owner: "finance",
      description: "Weekly conversion volume dropped sharply",
      syncTarget: "posthog",
      insightKey: "conversion_volume_weekly",
      subscribers: ["founder"],
      condition: { type: "relative_decrease", threshold: 30 },
      calculationInterval: "weekly",
      runbookAnchor: "conversion-drift",
    };
  }

  it("given a relative-decrease alert > then maps onto condition.type with percentage bounds", () => {
    const payload = alertToPayload(relativeAlert(), 99, SUBSCRIBER_IDS);

    expect(payload).toEqual({
      name: "Conversion Drift",
      insight: 99,
      calculation_interval: "weekly",
      // The manifest condition maps onto condition.type itself, NOT into
      // threshold.configuration — the old shape was rejected outright.
      condition: { type: "relative_decrease" },
      config: { type: "TrendsAlertConfig", series_index: 0 },
      threshold: { configuration: { type: "percentage", bounds: { lower: -30 } } },
      subscribed_users: [42],
    });
  });

  it("given an absolute-threshold alert > then maps to an absolute upper bound", () => {
    const alert: AlertDef = {
      ...relativeAlert(),
      key: "consent_gate_suppressing_analytics",
      condition: { type: "absolute_threshold", threshold: 100 },
      calculationInterval: "daily",
    };

    const payload = alertToPayload(alert, 12, SUBSCRIBER_IDS) as Record<string, unknown>;

    expect(payload.condition).toEqual({ type: "absolute_value" });
    expect(payload.threshold).toEqual({
      configuration: { type: "absolute", bounds: { upper: 100 } },
    });
  });

  it("given several subscriber labels > then resolves to sorted numeric user ids", () => {
    const alert: AlertDef = { ...relativeAlert(), subscribers: ["founder", "oncall"] };

    const payload = alertToPayload(alert, 99, SUBSCRIBER_IDS) as Record<string, unknown>;

    // Sorted, because diff.ts sorts object keys but not array members.
    expect(payload.subscribed_users).toEqual([7, 42]);
  });

  it("given a subscriber label with no configured id > then throws rather than notifying nobody", () => {
    const alert: AlertDef = { ...relativeAlert(), subscribers: ["ghost"] };

    expect(() => alertToPayload(alert, 99, SUBSCRIBER_IDS)).toThrow(
      /subscriber label "ghost" has no id/,
    );
  });
});

describe("normalizeRemoteAlert", () => {
  it("given PostHog's read representation > then collapses it to the write shape", () => {
    const remote = {
      id: 5,
      name: "Conversion Drift",
      subscribed_users: [
        { id: 42, uuid: "u-42", email: "a@example.com" },
        { id: 7, uuid: "u-7", email: "b@example.com" },
      ],
      insight: { id: 99, name: "Conversion volume", short_id: "abc" },
      threshold: {
        id: "srv-1",
        created_at: "2026-08-08T00:00:00Z",
        name: null,
        configuration: { type: "percentage", bounds: { lower: -30 } },
      },
    };

    expect(normalizeRemoteAlert(remote)).toEqual({
      id: 5,
      name: "Conversion Drift",
      subscribed_users: [7, 42],
      insight: 99,
      threshold: { configuration: { type: "percentage", bounds: { lower: -30 } } },
    });
  });

  it("given an already-normalized alert > then leaves it unchanged", () => {
    const remote = {
      id: 5,
      name: "Conversion Drift",
      subscribed_users: [7, 42],
      insight: 99,
      threshold: { configuration: { type: "absolute", bounds: { upper: 100 } } },
    };

    expect(normalizeRemoteAlert(remote)).toEqual(remote);
  });
});

// ---------------------------------------------------------------------------
// PH-6 — engagement measurement (DAU/WAU/MAU, stickiness, lifecycle, retention)
// ---------------------------------------------------------------------------

describe("insightToPayload > engagement kinds", () => {
  const engagedSeries = [
    { kind: "action" as const, ref: "engaged_user", name: "Engaged user" },
  ];

  it("given a stickiness insight > then builds a StickinessQuery", () => {
    const insight: InsightDef = {
      key: "stickiness_engaged",
      name: "Engaged Stickiness",
      description: "Users by number of active days per week",
      kind: "stickiness",
      series: engagedSeries,
      interval: "week",
    };

    const payload = insightToPayload(insight, new Map([["engaged_user", 42]]));

    expect(payload.query.kind).toBe("InsightVizNode");
    expect(payload.query.source.kind).toBe("StickinessQuery");
    expect(payload.query.source.series).toEqual([
      { kind: "ActionsNode", id: 42, name: "Engaged user" },
    ]);
  });

  it("given a lifecycle insight > then builds a LifecycleQuery", () => {
    const insight: InsightDef = {
      key: "lifecycle_engaged",
      name: "Engaged Lifecycle",
      description: "New / returning / resurrecting / dormant",
      kind: "lifecycle",
      series: engagedSeries,
      interval: "week",
    };

    const payload = insightToPayload(insight, new Map([["engaged_user", 42]]));
    expect(payload.query.source.kind).toBe("LifecycleQuery");
  });

  it("given a retention insight > then builds a RetentionQuery carrying retentionFilter", () => {
    const insight: InsightDef = {
      key: "retention_engaged",
      name: "Engaged Retention",
      description: "Weekly retention of engaged users",
      kind: "retention",
      series: engagedSeries,
      interval: "week",
      retention: {
        period: "Week",
        totalIntervals: 8,
        retentionType: "retention_first_time",
      },
    };

    const payload = insightToPayload(insight, new Map([["engaged_user", 42]]));

    expect(payload.query.source.kind).toBe("RetentionQuery");
    expect(payload.query.source.retentionFilter).toEqual({
      period: "Week",
      totalIntervals: 8,
      retentionType: "retention_first_time",
      targetEntity: { id: 42, type: "actions" },
      returningEntity: { id: 42, type: "actions" },
    });
  });

  // PostHog's RetentionQuery schema rejects unknown keys outright: sending
  // `series` or `interval` fails the whole POST with a pydantic
  // `extra_forbidden` 400, which blocks every asset queued behind it. The
  // entities live in retentionFilter, and the period in retentionFilter.period.
  it("given a retention insight > then the source omits series and interval (RetentionQuery forbids them)", () => {
    const insight: InsightDef = {
      key: "retention_engaged",
      name: "Engaged Retention",
      description: "Weekly retention of engaged users",
      kind: "retention",
      series: engagedSeries,
      interval: "week",
      retention: {
        period: "Week",
        totalIntervals: 8,
        retentionType: "retention_first_time",
      },
    };

    const payload = insightToPayload(insight, new Map([["engaged_user", 42]]));

    expect(payload.query.source).not.toHaveProperty("series");
    expect(payload.query.source).not.toHaveProperty("interval");
    // the parts RetentionQuery does accept survive
    expect(payload.query.source.kind).toBe("RetentionQuery");
    expect(payload.query.source).toHaveProperty("retentionFilter");
    expect(payload.query.source).toHaveProperty("properties");
  });

  it("given a non-retention insight > then series and interval are still sent", () => {
    const insight: InsightDef = {
      key: "dau_engaged",
      name: "DAU — Engaged",
      description: "Daily engaged users",
      kind: "trends",
      series: engagedSeries,
      interval: "day",
    };

    const payload = insightToPayload(insight, new Map([["engaged_user", 42]]));

    expect(payload.query.source).toHaveProperty("series");
    expect(payload.query.source.interval).toBe("day");
  });

  it("given a retention insight on a raw event > then the retention entities are event-typed", () => {
    const insight: InsightDef = {
      key: "retention_reach",
      name: "Reach Retention",
      description: "Weekly retention of app openers",
      kind: "retention",
      series: [{ kind: "event", ref: "app_opened" }],
      interval: "week",
      retention: { period: "Week", totalIntervals: 8, retentionType: "retention_recurring" },
    };

    const payload = insightToPayload(insight, new Map());
    expect(payload.query.source.retentionFilter).toMatchObject({
      targetEntity: { id: "app_opened", type: "events" },
      returningEntity: { id: "app_opened", type: "events" },
    });
  });

  it("given a cohort property filter > then it is tagged type cohort, not event", () => {
    const insight: InsightDef = {
      key: "power_users_weekly",
      name: "Power Users (Weekly)",
      description: "Engaged users active 3+ days in the last 7",
      kind: "trends",
      series: engagedSeries,
      interval: "week",
      properties: [{ key: "id", value: "power_user", type: "cohort" }],
    };

    const payload = insightToPayload(insight, new Map([["engaged_user", 42]]), new Map([["power_user", 7]]));

    expect(payload.query.source.properties).toEqual([
      { key: "id", value: 7, operator: "exact", type: "cohort" },
    ]);
  });

  it("given a cohort property filter with no resolved id > then throws rather than shipping an unfiltered tile", () => {
    const insight: InsightDef = {
      key: "power_users_weekly",
      name: "Power Users (Weekly)",
      description: "Engaged users active 3+ days in the last 7",
      kind: "trends",
      series: engagedSeries,
      interval: "week",
      properties: [{ key: "id", value: "power_user", type: "cohort" }],
    };

    expect(() => insightToPayload(insight, new Map([["engaged_user", 42]]), new Map())).toThrow(
      /power_user/,
    );
  });
});

describe("actionToPayload > legacy SDK events", () => {
  it("given a legacy SDK event step > then it is emitted verbatim alongside schema events", () => {
    const action: ActionDef = {
      key: "app_reach",
      name: "App Reach",
      owner: "founder",
      description: "Any app open across old and new lifecycle taxonomies",
      steps: [{ event: "app_opened" }, { event: "Application Opened" }],
    };

    expect(actionToPayload(action).steps).toEqual([
      { event: "app_opened", properties: [] },
      { event: "Application Opened", properties: [] },
    ]);
  });
});

describe("cohortToPayload > action-typed behavioral filters", () => {
  const cohortOnAction = (): CohortDef => ({
    key: "power_user",
    name: "Power User",
    owner: "founder",
    description: "Engaged on 3+ of the last 7 days",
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
            timeValue: 1,
            timeInterval: "day",
            operator: "gte",
            operatorValue: 1,
            minPeriods: 3,
            totalPeriods: 7,
          },
        ],
      },
    ],
  });

  it("given an action-typed filter > then the key is the resolved action id", () => {
    const payload = cohortToPayload(cohortOnAction(), new Map([["engaged_user", 42]]));

    expect(payload.filters.properties.values[0].values[0]).toMatchObject({
      type: "behavioral",
      key: 42,
      event_type: "actions",
      value: "performed_event_regularly",
    });
  });

  it("given an action-typed filter with no resolved id > then throws rather than building a cohort matching nobody", () => {
    expect(() => cohortToPayload(cohortOnAction(), new Map())).toThrow(/engaged_user/);
  });
});

describe("cohortToPayload > performed_event_regularly", () => {
  it("given an N-of-M active-days filter > then maps min_periods/total_periods", () => {
    const cohort: CohortDef = {
      key: "power_user",
      name: "Power User",
      owner: "founder",
      description: "Engaged on 3+ of the last 7 days",
      groupLogic: "AND",
      groups: [
        {
          logic: "AND",
          filters: [
            {
              type: "behavioral",
              event: "shop_click",
              value: "performed_event_regularly",
              timeValue: 1,
              timeInterval: "day",
              operator: "gte",
              operatorValue: 1,
              minPeriods: 3,
              totalPeriods: 7,
            },
          ],
        },
      ],
    };

    expect(cohortToPayload(cohort).filters.properties.values[0].values[0]).toEqual({
      type: "behavioral",
      key: "shop_click",
      event_type: "events",
      value: "performed_event_regularly",
      time_value: 1,
      time_interval: "day",
      negation: false,
      operator: "gte",
      operator_value: 1,
      min_periods: 3,
      total_periods: 7,
    });
  });
});

// ---------------------------------------------------------------------------
// PH-6.1 — declarative project config (Customer Analytics slots)
// ---------------------------------------------------------------------------

describe("projectConfigToPayload", () => {
  const actionIds = new Map([["engaged_user", 42]]);

  it("given an action-backed activity event > then emits an ActionsNode with the resolved id", () => {
    const payload = projectConfigToPayload(
      {
        customerAnalytics: {
          activityEvent: { kind: "action", ref: "engaged_user", customName: "Engaged" },
        },
      },
      actionIds,
    );

    expect(payload.customer_analytics_config).toEqual({
      activity_event: {
        kind: "ActionsNode",
        id: 42,
        name: "Engaged",
        custom_name: "Engaged",
      },
    });
  });

  it("given event-backed slots > then emits EventsNodes carrying the event name", () => {
    const payload = projectConfigToPayload(
      {
        customerAnalytics: {
          signupEvent: { kind: "event", ref: "complete_registration" },
          paymentEvent: { kind: "event", ref: "conversion_recorded" },
        },
      },
      new Map(),
    );

    expect(payload.customer_analytics_config).toEqual({
      signup_event: {
        kind: "EventsNode",
        event: "complete_registration",
        name: "complete_registration",
      },
      payment_event: {
        kind: "EventsNode",
        event: "conversion_recorded",
        name: "conversion_recorded",
      },
    });
  });

  it("given an unset slot > then it is omitted rather than sent as null", () => {
    // PostHog treats `event: null` as "All events", so writing an unset slot
    // explicitly would bind it to everything instead of leaving it alone.
    const payload = projectConfigToPayload(
      { customerAnalytics: { signupEvent: { kind: "event", ref: "signup_started" } } },
      new Map(),
    );

    expect(Object.keys(payload.customer_analytics_config as object)).toEqual(["signup_event"]);
  });

  it("given an action ref with no resolved id > then throws rather than binding the wrong slot", () => {
    expect(() =>
      projectConfigToPayload(
        { customerAnalytics: { activityEvent: { kind: "action", ref: "missing_action" } } },
        new Map(),
      ),
    ).toThrow(/missing_action/);
  });

  it("given no customerAnalytics block > then produces no payload keys", () => {
    expect(projectConfigToPayload({}, new Map())).toEqual({});
  });
});
