import { describe, expect, it, vi } from "vitest";
import { applyManifest } from "../apply.ts";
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

interface FetchCall {
  url: string;
  method: string;
  body?: string;
}

/**
 * Minimal fake PostHog project: GET list returns whatever has been created
 * so far (so re-running apply against its own output is a real idempotency
 * test, not just a mock-call-count check); POST creates; PATCH updates.
 */
function fakeProject() {
  const store: Record<string, Array<Record<string, unknown>>> = {
    actions: [],
    cohorts: [],
    insights: [],
    dashboards: [],
    alerts: [],
  };
  let nextId = 1;
  const calls: FetchCall[] = [];

  const fetchImpl = vi.fn(async (input: string | URL | Request, requestInit?: RequestInit) => {
    const url = String(input);
    const init = requestInit as { method: string; body?: string };
    calls.push({ url, method: init.method, body: init.body });
    const resource = Object.keys(store).find((r) => url.includes(`/${r}/`));
    if (!resource) throw new Error(`unexpected fetch: ${url}`);
    const list = store[resource];

    if (init.method === "GET") {
      return jsonResponse({ results: list, next: null });
    }
    if (init.method === "POST") {
      const body = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
      const created = { id: nextId++, ...body };
      list.push(created);
      return jsonResponse(created);
    }
    if (init.method === "PATCH") {
      const idMatch = url.match(/\/(\d+)\/$/);
      const id = idMatch ? Number(idMatch[1]) : undefined;
      const existing = list.find((e) => e.id === id);
      const body = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
      Object.assign(existing ?? {}, body);
      return jsonResponse(existing ?? { id, ...body });
    }
    throw new Error(`unexpected method: ${init.method}`);
  });

  return { store, calls, fetchImpl };
}

describe("applyManifest", () => {
  it("given a manifest with one action > then creates it via POST", async () => {
    const manifest = emptyManifest();
    manifest.actions.push({
      key: "activated_shopper",
      name: "Activated Shopper",
      owner: "growth",
      description: "d",
      steps: [{ event: "affiliate_link_opened" }],
    });
    const { fetchImpl, store } = fakeProject();
    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

    const result = await applyManifest(manifest, client, SUBSCRIBER_IDS);

    expect(store.actions).toHaveLength(1);
    expect(store.actions[0].name).toBe("Activated Shopper");
    expect(result.actions).toEqual([{ key: "activated_shopper", action: "created", id: 1 }]);
  });

  it("given an action + a dependent insight > then creates the action first and resolves its real id in the insight series", async () => {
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
    const { fetchImpl, store } = fakeProject();
    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

    await applyManifest(manifest, client, SUBSCRIBER_IDS);

    expect(store.insights).toHaveLength(1);
    const source = (store.insights[0].query as { source: { series: Array<{ id: number }> } }).source;
    expect(source.series[0].id).toBe(store.actions[0].id as number);
  });

  it("given the same manifest applied twice > then the second run is fully idempotent (no create/update calls, only reads)", async () => {
    const manifest = emptyManifest();
    manifest.actions.push({
      key: "activated_shopper",
      name: "Activated Shopper",
      owner: "growth",
      description: "d",
      steps: [{ event: "affiliate_link_opened" }],
    });
    const { fetchImpl, calls } = fakeProject();
    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

    await applyManifest(manifest, client, SUBSCRIBER_IDS);
    calls.length = 0;
    const secondResult = await applyManifest(manifest, client, SUBSCRIBER_IDS);

    const mutations = calls.filter((c) => c.method === "POST" || c.method === "PATCH");
    expect(mutations).toEqual([]);
    expect(secondResult.actions).toEqual([{ key: "activated_shopper", action: "noop", id: expect.any(Number) }]);
  });

  it("given a dashboard with insightKeys > then attaches each resolved insight id to the dashboard after both are created", async () => {
    const manifest = emptyManifest();
    manifest.insights.push({
      key: "weekly_activated_shoppers",
      name: "Weekly Activated Shoppers",
      description: "d",
      kind: "trends",
      series: [{ kind: "event", ref: "affiliate_link_opened" }],
      interval: "week",
    });
    manifest.dashboards.push({
      key: "founder_north_star",
      name: "Founder North Star",
      owner: "cto",
      description: "d",
      sourceEvents: ["affiliate_link_opened"],
      freshness: "weekly",
      insightKeys: ["weekly_activated_shoppers"],
    });
    const { fetchImpl, store, calls } = fakeProject();
    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

    await applyManifest(manifest, client, SUBSCRIBER_IDS);

    expect(store.dashboards).toHaveLength(1);
    const dashboardId = store.dashboards[0].id;
    const tileAttachCall = calls.find(
      (c) => c.method === "PATCH" && c.url.includes(`/insights/${store.insights[0].id}/`),
    );
    expect(tileAttachCall).toBeDefined();
    expect(JSON.parse(tileAttachCall!.body!)).toEqual({ dashboards: [dashboardId] });
  });

  it("given one insight shared by two dashboards > then preserves both memberships in one PATCH", async () => {
    const manifest = emptyManifest();
    manifest.insights.push({
      key: "weekly_activated_shoppers",
      name: "Weekly Activated Shoppers",
      description: "d",
      kind: "trends",
      series: [{ kind: "event", ref: "affiliate_link_opened" }],
      interval: "week",
    });
    for (const [key, name] of [
      ["founder_north_star", "Founder North Star"],
      ["acquisition_authentication", "Acquisition & Authentication"],
    ]) {
      manifest.dashboards.push({
        key,
        name,
        owner: "cto",
        description: "d",
        sourceEvents: ["affiliate_link_opened"],
        freshness: "weekly",
        insightKeys: ["weekly_activated_shoppers"],
      });
    }
    const { fetchImpl, store, calls } = fakeProject();
    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

    await applyManifest(manifest, client, SUBSCRIBER_IDS);

    const insightId = store.insights[0].id;
    const dashboardIds = store.dashboards.map((dashboard) => dashboard.id);
    const membershipCalls = calls.filter(
      (call) => call.method === "PATCH" && call.url.includes(`/insights/${insightId}/`),
    );
    expect(membershipCalls).toHaveLength(1);
    expect(JSON.parse(membershipCalls[0].body!)).toEqual({ dashboards: dashboardIds });
    expect(store.insights[0].dashboards).toEqual(dashboardIds);
  });

  it("only applies alerts with syncTarget=posthog, and resolves the underlying insight id", async () => {
    const manifest = emptyManifest();
    manifest.insights.push({
      key: "conversion_volume_weekly",
      name: "Conversion Volume (Weekly)",
      description: "d",
      kind: "trends",
      series: [{ kind: "event", ref: "conversion_recorded" }],
      interval: "week",
    });
    manifest.alerts.push(
      {
        key: "conversion_drift",
        name: "Conversion Drift",
        owner: "finance",
        description: "d",
        syncTarget: "posthog",
        insightKey: "conversion_volume_weekly",
        subscribers: ["founder"],
        condition: { type: "relative_decrease", threshold: 30 },
        calculationInterval: "weekly",
        runbookAnchor: "conversion-drift",
      },
      {
        key: "d14_queue_sla",
        name: "D14 Deletion Queue SLA",
        owner: "pdpa",
        description: "d",
        syncTarget: "operational",
        condition: { type: "absolute_threshold", threshold: 1 },
        calculationInterval: "daily",
        runbookAnchor: "d14-queue-sla",
      },
    );
    const { fetchImpl, store } = fakeProject();
    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

    const result = await applyManifest(manifest, client, SUBSCRIBER_IDS);

    expect(store.alerts).toHaveLength(1);
    expect(store.alerts[0].insight).toBe(store.insights[0].id);
    expect(result.alerts.map((a) => a.key)).toEqual(["conversion_drift"]);
    // #1501: the whole point — an applied alert carries recipients.
    expect(store.alerts[0].subscribed_users).toEqual([7]);
  });

  it("given a remote alert in PostHog's read representation > then reports no drift and issues no write", async () => {
    // PostHog's Alerts API is asymmetric: it accepts `subscribed_users` and
    // `insight` as ids and returns them as expanded objects, and decorates
    // `threshold` with server ids. Without normalization every apply would see
    // permanent drift and PATCH all six alerts — and because `subscribed_users`
    // is a many-to-many that PATCH REPLACES, each run would silently wipe any
    // recipient added in the PostHog UI.
    //
    // fakeProject's POST handler echoes the request body verbatim, so it never
    // models `to_representation`; no existing test can catch this.
    const manifest = emptyManifest();
    manifest.insights.push({
      key: "conversion_volume_weekly",
      name: "Conversion Volume (weekly)",
      description: "d",
      kind: "trends",
      series: [{ kind: "event", ref: "conversion_recorded" }],
      interval: "week",
    });
    manifest.alerts.push({
      key: "conversion_drift",
      name: "Conversion Drift",
      owner: "finance",
      description: "d",
      syncTarget: "posthog",
      insightKey: "conversion_volume_weekly",
      subscribers: ["founder"],
      condition: { type: "relative_decrease", threshold: 30 },
      calculationInterval: "weekly",
      runbookAnchor: "conversion-drift",
    });

    const { fetchImpl, store, calls } = fakeProject();
    // Matched by name, like every other entity kind here. Its query need not
    // match — this test asserts only that no ALERT write is issued.
    store.insights.push({ id: 1, name: "Conversion Volume (weekly)" });
    store.alerts.push({
      id: 5,
      name: "Conversion Drift",
      calculation_interval: "weekly",
      condition: { type: "relative_decrease" },
      config: { type: "TrendsAlertConfig", series_index: 0 },
      // read shape, as PostHog actually returns it
      insight: { id: 1, name: "Conversion Volume (weekly)", short_id: "abc" },
      subscribed_users: [{ id: 7, uuid: "u-7", email: "founder@example.com" }],
      threshold: {
        id: "srv-1",
        created_at: "2026-08-08T00:00:00Z",
        configuration: { type: "percentage", bounds: { lower: -30 } },
      },
    });
    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

    const result = await applyManifest(manifest, client, SUBSCRIBER_IDS);

    expect(result.alerts).toEqual([{ key: "conversion_drift", action: "noop", id: 5 }]);
    expect(
      calls.filter((call) => call.url.includes("/alerts") && call.method !== "GET"),
    ).toEqual([]);
  });

  it("given a drifted remote action > then PATCHes only that action (update), leaving unrelated entities untouched", async () => {
    const manifest = emptyManifest();
    manifest.actions.push({
      key: "activated_shopper",
      name: "Activated Shopper",
      owner: "growth",
      description: "new description",
      steps: [{ event: "affiliate_link_opened" }],
    });
    const { fetchImpl, store, calls } = fakeProject();
    store.actions.push({
      id: 99,
      name: "Activated Shopper",
      description: "old description",
      steps: [{ event: "affiliate_link_opened", properties: [] }],
    });
    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

    const result = await applyManifest(manifest, client, SUBSCRIBER_IDS);

    const patchCalls = calls.filter((c) => c.method === "PATCH" && c.url.includes("/actions/"));
    expect(patchCalls).toHaveLength(1);
    expect(result.actions).toEqual([{ key: "activated_shopper", action: "updated", id: 99 }]);
  });
});

/**
 * #1581's cap warning, made safe. The manifest syncs 8 alerts (#1397 added the
 * two blast-radius ones); PostHog's free tier caps at 5, so every create past
 * the 5th 400s. applyEntityKind used to let that
 * throw mid-loop, aborting the ENTIRE apply — anything sequenced after the
 * failing entity (later alerts, the project config) was silently never
 * attempted, and the operator got a stack trace instead of a result.
 *
 * The cap itself is a founder decision (drop an alert to a github target, or
 * pay). Until then, apply must finish everything it CAN and fail loudly at the
 * end with the exact casualties named.
 */
describe("applyManifest — a per-entity failure does not abort the run", () => {
  function manifestWithTwoAlerts(): PosthogManifest {
    return {
      version: 1,
      actions: [],
      cohorts: [],
      insights: [
        {
          key: "insight_a",
          name: "Insight A",
          description: "d",
          kind: "trends",
          series: [{ kind: "event", ref: "user_login", math: "total" }],
          interval: "day",
        },
        {
          key: "insight_b",
          name: "Insight B",
          description: "d",
          kind: "trends",
          series: [{ kind: "event", ref: "user_login", math: "total" }],
          interval: "day",
        },
      ],
      dashboards: [],
      alerts: [
        {
          key: "alert_capped",
          name: "Alert Capped",
          owner: "finance",
          description: "d",
          syncTarget: "posthog",
          subscribers: ["founder"],
          insightKey: "insight_a",
          condition: { type: "absolute_threshold", threshold: 1 },
          calculationInterval: "daily",
          runbookAnchor: "a",
        },
        {
          key: "alert_survivor",
          name: "Alert Survivor",
          owner: "finance",
          description: "d",
          syncTarget: "posthog",
          subscribers: ["founder"],
          insightKey: "insight_b",
          condition: { type: "absolute_threshold", threshold: 1 },
          calculationInterval: "daily",
          runbookAnchor: "b",
        },
      ],
    } as unknown as PosthogManifest;
  }

  function projectWhereFirstAlertCreate400s() {
    const project = fakeProject();
    const inner = project.fetchImpl.getMockImplementation()!;
    let alertPosts = 0;
    project.fetchImpl.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/alerts/") && (init as { method: string }).method === "POST") {
        alertPosts += 1;
        if (alertPosts === 1) {
          return {
            ok: false,
            status: 400,
            json: async () => ({ detail: "Alert limit reached for your plan" }),
          } as Response;
        }
      }
      return inner(input, init);
    });
    return project;
  }

  it("applies every survivable entity, then rejects naming the casualty", async () => {
    const project = projectWhereFirstAlertCreate400s();
    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: project.fetchImpl as unknown as typeof fetch,
    });

    await expect(
      applyManifest(manifestWithTwoAlerts(), client, SUBSCRIBER_IDS),
    ).rejects.toThrow(/alert_capped/);

    // The failure did not stop the second alert from applying.
    expect(project.store.alerts).toHaveLength(1);
    expect(project.store.insights).toHaveLength(2);
  });

  it("a clean manifest still resolves exactly as before", async () => {
    const project = fakeProject();
    const client = new PostHogClient({
      apiKey: "k",
      projectId: "1",
      fetchImpl: project.fetchImpl as unknown as typeof fetch,
    });

    const result = await applyManifest(manifestWithTwoAlerts(), client, SUBSCRIBER_IDS);
    expect(result.alerts.map((a) => a.action)).toEqual(["created", "created"]);
  });
});
