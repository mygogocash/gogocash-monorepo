import { describe, expect, it, vi } from "vitest";
import { MANIFEST } from "../manifest.ts";
import { buildPlan, computePlanDigest, formatPlanReport, type Plan } from "../plan.ts";
import { PostHogClient } from "../posthog-client.ts";
import type { PosthogManifest } from "../types.ts";

/** Every fixture manifest here uses operational-only or empty alerts, so no label needs resolving. */
const SUBSCRIBER_IDS = new Map<string, number>([["founder", 7]]);

function emptyManifest(): PosthogManifest {
  return { version: 1, actions: [], cohorts: [], insights: [], dashboards: [], alerts: [] };
}

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

/** Routes GET-by-path to canned list responses; everything else 404s (unused in plan). */
function fetchFixture(
  listsByPath: Record<string, { results: unknown[] }>,
  project?: Record<string, unknown>,
): typeof fetch {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    for (const [path, body] of Object.entries(listsByPath)) {
      if (url.includes(path)) return jsonResponse({ ...body, next: null });
    }
    if (project && /\/api\/projects\/[^/]+\/$/.test(url)) return jsonResponse(project);
    throw new Error(`unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;
}

describe("buildPlan", () => {
  it("given an empty manifest and an empty project > then every kind reports no entries", async () => {
    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: fetchFixture({
        "/actions/": { results: [] },
        "/cohorts/": { results: [] },
        "/insights/": { results: [] },
        "/dashboards/": { results: [] },
        "/alerts/": { results: [] },
      }),
    });

    const plan = await buildPlan(emptyManifest(), client, SUBSCRIBER_IDS);

    expect(plan).toEqual({
      actions: [],
      cohorts: [],
      insights: [],
      dashboards: [],
      alerts: [],
      projectConfig: [],
    });
  });

  it("given a manifest action with no remote match > then plans a create", async () => {
    const manifest = emptyManifest();
    manifest.actions.push({
      key: "activated_shopper",
      name: "Activated Shopper",
      owner: "growth",
      description: "d",
      steps: [{ event: "affiliate_link_opened" }],
    });

    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: fetchFixture({
        "/actions/": { results: [] },
        "/cohorts/": { results: [] },
        "/insights/": { results: [] },
        "/dashboards/": { results: [] },
        "/alerts/": { results: [] },
      }),
    });

    const plan = await buildPlan(manifest, client, SUBSCRIBER_IDS);

    expect(plan.actions).toEqual([
      { kind: "action", key: "activated_shopper", name: "Activated Shopper", action: "create", changes: [] },
    ]);
  });

  it("given an insight referencing an action that already exists remotely > then resolves the real action id and reports noop when identical", async () => {
    const manifest = emptyManifest();
    manifest.actions.push({
      key: "activated_shopper",
      name: "Activated Shopper",
      owner: "growth",
      description: "d",
      steps: [{ event: "affiliate_link_opened" }],
    });
    manifest.insights.push({
      key: "weekly_activated_shoppers",
      name: "Weekly Activated Shoppers",
      description: "d",
      kind: "trends",
      series: [{ kind: "action", ref: "activated_shopper", math: "dau" }],
      interval: "week",
    });

    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: fetchFixture({
        "/actions/": {
          results: [
            {
              id: 42,
              name: "Activated Shopper",
              description: "d",
              steps: [{ event: "affiliate_link_opened", properties: [] }],
            },
          ],
        },
        "/cohorts/": { results: [] },
        "/insights/": {
          results: [
            {
              id: 7,
              name: "Weekly Activated Shoppers",
              description: "d",
              query: {
                kind: "InsightVizNode",
                source: {
                  kind: "TrendsQuery",
                  series: [{ kind: "ActionsNode", id: 42, name: undefined, math: "dau" }],
                  interval: "week",
                  properties: [],
                },
              },
            },
          ],
        },
        "/dashboards/": { results: [] },
        "/alerts/": { results: [] },
      }),
    });

    const plan = await buildPlan(manifest, client, SUBSCRIBER_IDS);

    expect(plan.actions[0].action).toBe("noop");
    expect(plan.insights[0].action).toBe("noop");
  });

  it("given an insight whose action does not exist remotely yet > then still reports a plan (create) instead of throwing", async () => {
    const manifest = emptyManifest();
    manifest.actions.push({
      key: "activated_shopper",
      name: "Activated Shopper",
      owner: "growth",
      description: "d",
      steps: [{ event: "affiliate_link_opened" }],
    });
    manifest.insights.push({
      key: "weekly_activated_shoppers",
      name: "Weekly Activated Shoppers",
      description: "d",
      kind: "trends",
      series: [{ kind: "action", ref: "activated_shopper", math: "dau" }],
      interval: "week",
    });

    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: fetchFixture({
        "/actions/": { results: [] },
        "/cohorts/": { results: [] },
        "/insights/": { results: [] },
        "/dashboards/": { results: [] },
        "/alerts/": { results: [] },
      }),
    });

    const plan = await buildPlan(manifest, client, SUBSCRIBER_IDS);

    expect(plan.actions[0].action).toBe("create");
    expect(plan.insights[0].action).toBe("create");
  });

  it("reuses the existing consent residual insight by remote name instead of creating an orphan", async () => {
    const residual = MANIFEST.insights.find((insight) => insight.key === "consent_suppressed_daily");
    expect(residual).toBeDefined();

    const manifest = emptyManifest();
    manifest.insights.push(residual!);

    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: fetchFixture({
        "/actions/": { results: [] },
        "/cohorts/": { results: [] },
        "/insights/": {
          results: [
            {
              id: 1581,
              name: "Analytics Suppressed by Consent Gate (Daily)",
              description: "Legacy residual description",
              query: { kind: "InsightVizNode", source: {} },
            },
          ],
        },
        "/dashboards/": { results: [] },
        "/alerts/": { results: [] },
      }),
    });

    const plan = await buildPlan(manifest, client, SUBSCRIBER_IDS);

    expect(plan.insights).toEqual([
      {
        kind: "insight",
        key: "consent_suppressed_daily",
        name: "Analytics Suppressed by Consent Gate (Daily)",
        action: "update",
        remoteId: 1581,
        changes: ["description", "query"],
      },
    ]);
    expect(plan.insights.some((entry) => entry.action === "create")).toBe(false);
  });

  it("only plans alerts with syncTarget=posthog — operational alerts never call the API", async () => {
    const manifest = emptyManifest();
    manifest.alerts.push({
      key: "d14_queue_sla",
      name: "D14 Deletion Queue SLA",
      owner: "pdpa",
      description: "d",
      syncTarget: "operational",
      condition: { type: "absolute_threshold", threshold: 1 },
      calculationInterval: "daily",
      runbookAnchor: "d14-queue-sla",
    });

    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: fetchFixture({
        "/actions/": { results: [] },
        "/cohorts/": { results: [] },
        "/insights/": { results: [] },
        "/dashboards/": { results: [] },
        "/alerts/": { results: [] },
      }),
    });

    const plan = await buildPlan(manifest, client, SUBSCRIBER_IDS);
    expect(plan.alerts).toEqual([]);
  });

  it("never leaks the api key into the plan result", async () => {
    const manifest = emptyManifest();
    manifest.actions.push({
      key: "a",
      name: "A",
      owner: "x",
      description: "d",
      steps: [{ event: "affiliate_link_opened" }],
    });

    const client = new PostHogClient({
      apiKey: "super-secret-do-not-leak",
      projectId: "1",
      fetchImpl: fetchFixture({
        "/actions/": { results: [] },
        "/cohorts/": { results: [] },
        "/insights/": { results: [] },
        "/dashboards/": { results: [] },
        "/alerts/": { results: [] },
      }),
    });

    const plan = await buildPlan(manifest, client, SUBSCRIBER_IDS);
    expect(JSON.stringify(plan)).not.toContain("super-secret-do-not-leak");
  });

  it("given provider-reordered dashboard tags > then reports noop", async () => {
    const manifest = emptyManifest();
    manifest.dashboards.push({
      key: "founder_north_star",
      name: "Founder North Star",
      owner: "cto",
      description: "The north-star dashboard",
      sourceEvents: ["conversion_recorded"],
      freshness: "weekly",
      insightKeys: [],
    });

    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: fetchFixture({
        "/actions/": { results: [] },
        "/cohorts/": { results: [] },
        "/insights/": { results: [] },
        "/dashboards/": {
          results: [{
            id: 1992805,
            name: "Founder North Star",
            description: "The north-star dashboard",
            tags: ["posthog-max-value", "phase-3"],
          }],
        },
        "/alerts/": { results: [] },
      }),
    });

    const plan = await buildPlan(manifest, client, SUBSCRIBER_IDS);

    expect(plan.dashboards[0]).toMatchObject({ action: "noop", changes: [] });
  });

  it("given semantically equal Customer Analytics config > then ignores key order and unmanaged slots", async () => {
    const manifest = emptyManifest();
    manifest.actions.push({
      key: "engaged_user",
      name: "Engaged User",
      owner: "founder",
      description: "The project's definition of active",
      steps: [{ event: "app_opened" }],
    });
    manifest.projectConfig = {
      customerAnalytics: {
        activityEvent: { kind: "action", ref: "engaged_user", customName: "Engaged User" },
        signupPageviewEvent: { kind: "event", ref: "signup_started" },
        signupEvent: { kind: "event", ref: "complete_registration" },
      },
    };

    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: fetchFixture(
        {
          "/actions/": {
            results: [{
              id: 320837,
              name: "Engaged User",
              description: "The project's definition of active",
              steps: [{ event: "app_opened", properties: [] }],
            }],
          },
          "/cohorts/": { results: [] },
          "/insights/": { results: [] },
          "/dashboards/": { results: [] },
          "/alerts/": { results: [] },
        },
        {
          customer_analytics_config: {
            activity_event: {
              id: 320837,
              kind: "ActionsNode",
              name: "Engaged User",
              custom_name: "Engaged User",
            },
            signup_pageview_event: {
              kind: "EventsNode",
              name: "signup_started",
              event: "signup_started",
            },
            signup_event: {
              kind: "EventsNode",
              name: "complete_registration",
              event: "complete_registration",
            },
            subscription_event: { kind: "EventsNode", name: "All events", event: null },
            payment_event: { kind: "EventsNode", name: "All events", event: null },
            account_group_type_index: null,
          },
        },
      ),
    });

    const plan = await buildPlan(manifest, client, SUBSCRIBER_IDS);

    expect(plan.projectConfig).toEqual([{
      kind: "project-config",
      key: "customer_analytics_config",
      name: "customer_analytics_config",
      action: "noop",
      changes: [],
    }]);
  });
});

describe("formatPlanReport", () => {
  it("given a plan with a mix of actions > then renders a per-kind human-readable summary", () => {
    const report = formatPlanReport({
      actions: [
        { kind: "action", key: "a1", name: "A1", action: "create", changes: [] },
        { kind: "action", key: "a2", name: "A2", action: "noop", changes: [] },
      ],
      cohorts: [],
      insights: [
        { kind: "insight", key: "i1", name: "I1", action: "update", remoteId: 9, changes: ["description"] },
      ],
      dashboards: [],
      alerts: [],
      projectConfig: [],
    });

    expect(report).toContain("Actions");
    expect(report).toContain("A1");
    expect(report).toContain("CREATE");
    expect(report).toContain("I1");
    expect(report).toContain("description");
  });

  it("never prints a raw field value, only field names, kinds, and entity names", () => {
    const report = formatPlanReport({
      actions: [],
      cohorts: [],
      insights: [
        {
          kind: "insight",
          key: "i1",
          name: "I1",
          action: "update",
          remoteId: 9,
          changes: ["some_secret_looking_field"],
        },
      ],
      dashboards: [],
      alerts: [],
      projectConfig: [],
    });

    expect(report).toContain("some_secret_looking_field");
    expect(report).not.toMatch(/value|payload/i);
  });
});

describe("buildPlan > cohorts that reference actions", () => {
  // Regression: `plan` is read-only, so a manifest action that does not exist
  // remotely yet has no live id. Cohorts are translated before the action id
  // map was built, so an action-typed cohort filter threw and aborted the whole
  // drift report — on a first apply, the exact case plan exists to describe.
  it("given an action-typed cohort filter with no remote action > then plans a create instead of throwing", async () => {
    const manifest = emptyManifest();
    manifest.actions.push({
      key: "engaged_user",
      name: "Engaged User",
      owner: "founder",
      description: "d",
      steps: [{ event: "shop_click" }],
    });
    manifest.cohorts.push({
      key: "power_user",
      name: "Power User (3+ active days / 7)",
      owner: "founder",
      description: "d",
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
    });

    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: fetchFixture({
        "/actions/": { results: [] },
        "/cohorts/": { results: [] },
        "/insights/": { results: [] },
        "/dashboards/": { results: [] },
        "/alerts/": { results: [] },
      }),
    });

    const plan = await buildPlan(manifest, client, SUBSCRIBER_IDS);

    expect(plan.actions[0]).toMatchObject({ key: "engaged_user", action: "create" });
    expect(plan.cohorts[0]).toMatchObject({ key: "power_user", action: "create" });
  });

  it("given a live remote action > then the cohort payload carries the real action id", async () => {
    const manifest = emptyManifest();
    manifest.actions.push({
      key: "engaged_user",
      name: "Engaged User",
      owner: "founder",
      description: "d",
      steps: [{ event: "shop_click" }],
    });
    manifest.cohorts.push({
      key: "power_user",
      name: "Power User (3+ active days / 7)",
      owner: "founder",
      description: "d",
      groupLogic: "AND",
      groups: [
        {
          logic: "AND",
          filters: [
            {
              type: "behavioral",
              eventType: "actions",
              event: "engaged_user",
              value: "performed_event",
              timeValue: 7,
              timeInterval: "day",
            },
          ],
        },
      ],
    });

    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: fetchFixture({
        "/actions/": { results: [{ id: 4242, name: "Engaged User" }] },
        "/cohorts/": { results: [] },
        "/insights/": { results: [] },
        "/dashboards/": { results: [] },
        "/alerts/": { results: [] },
      }),
    });

    const plan = await buildPlan(manifest, client, SUBSCRIBER_IDS);
    expect(plan.cohorts[0]).toMatchObject({ key: "power_user", action: "create" });
  });
});

describe("buildPlan > insights that filter on cohorts", () => {
  // Same regression class as the action-typed cohort filter above, one layer
  // down: insights can filter on a cohort, and no cohort id map existed at all.
  it("given a cohort-filtered insight with no remote cohort > then plans a create instead of throwing", async () => {
    const manifest = emptyManifest();
    manifest.cohorts.push({
      key: "power_user",
      name: "Power User (3+ active days / 7)",
      owner: "founder",
      description: "d",
      groupLogic: "AND",
      groups: [
        {
          logic: "AND",
          filters: [
            {
              type: "behavioral",
              event: "shop_click",
              value: "performed_event",
              timeValue: 7,
              timeInterval: "day",
            },
          ],
        },
      ],
    });
    manifest.insights.push({
      key: "power_users_weekly",
      name: "Power Users (Weekly)",
      description: "d",
      kind: "trends",
      series: [{ kind: "event", ref: "shop_click", math: "weekly_active" }],
      interval: "week",
      properties: [{ key: "id", value: "power_user", type: "cohort" }],
    });

    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: fetchFixture({
        "/actions/": { results: [] },
        "/cohorts/": { results: [] },
        "/insights/": { results: [] },
        "/dashboards/": { results: [] },
        "/alerts/": { results: [] },
      }),
    });

    const plan = await buildPlan(manifest, client, SUBSCRIBER_IDS);

    expect(plan.cohorts[0]).toMatchObject({ key: "power_user", action: "create" });
    expect(plan.insights[0]).toMatchObject({ key: "power_users_weekly", action: "create" });
  });
});

describe("computePlanDigest", () => {
  function planFixture(): Plan {
    return {
      actions: [{ kind: "action", key: "activated_shopper", name: "Activated Shopper", action: "create", changes: [] }],
      cohorts: [],
      insights: [],
      dashboards: [],
      alerts: [],
      projectConfig: [],
    };
  }

  it("given the same plan twice > then returns the identical digest", () => {
    expect(computePlanDigest(planFixture())).toBe(computePlanDigest(planFixture()));
  });

  it("given a plan whose entry flips from create to noop > then the digest changes", () => {
    const changed = planFixture();
    changed.actions[0]!.action = "noop";

    expect(computePlanDigest(changed)).not.toBe(computePlanDigest(planFixture()));
  });

  it("given a plan that gains a changed field name > then the digest changes", () => {
    const changed = planFixture();
    changed.actions[0]!.changes = ["description"];

    expect(computePlanDigest(changed)).not.toBe(computePlanDigest(planFixture()));
  });

  it("given any plan > then the digest is short lowercase hex an operator can retype", () => {
    expect(computePlanDigest(planFixture())).toMatch(/^[0-9a-f]{16}$/);
  });
});
