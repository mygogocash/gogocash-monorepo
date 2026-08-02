import { describe, expect, it, vi } from "vitest";
import { buildPlan, formatPlanReport } from "../plan.ts";
import { PostHogClient } from "../posthog-client.ts";
import type { PosthogManifest } from "../types.ts";

function emptyManifest(): PosthogManifest {
  return { version: 1, actions: [], cohorts: [], insights: [], dashboards: [], alerts: [] };
}

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

/** Routes GET-by-path to canned list responses; everything else 404s (unused in plan). */
function fetchFixture(listsByPath: Record<string, { results: unknown[] }>): typeof fetch {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    for (const [path, body] of Object.entries(listsByPath)) {
      if (url.includes(path)) return jsonResponse({ ...body, next: null });
    }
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

    const plan = await buildPlan(emptyManifest(), client);

    expect(plan).toEqual({ actions: [], cohorts: [], insights: [], dashboards: [], alerts: [] });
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

    const plan = await buildPlan(manifest, client);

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

    const plan = await buildPlan(manifest, client);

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

    const plan = await buildPlan(manifest, client);

    expect(plan.actions[0].action).toBe("create");
    expect(plan.insights[0].action).toBe("create");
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

    const plan = await buildPlan(manifest, client);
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

    const plan = await buildPlan(manifest, client);
    expect(JSON.stringify(plan)).not.toContain("super-secret-do-not-leak");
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
    });

    expect(report).toContain("some_secret_looking_field");
    expect(report).not.toMatch(/value|payload/i);
  });
});
