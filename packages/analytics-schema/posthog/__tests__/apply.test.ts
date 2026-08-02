import { describe, expect, it, vi } from "vitest";
import { applyManifest } from "../apply.ts";
import { PostHogClient } from "../posthog-client.ts";
import type { PosthogManifest } from "../types.ts";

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

    const result = await applyManifest(manifest, client);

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

    await applyManifest(manifest, client);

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

    await applyManifest(manifest, client);
    calls.length = 0;
    const secondResult = await applyManifest(manifest, client);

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

    await applyManifest(manifest, client);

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

    await applyManifest(manifest, client);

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

    const result = await applyManifest(manifest, client);

    expect(store.alerts).toHaveLength(1);
    expect(store.alerts[0].insight).toBe(store.insights[0].id);
    expect(result.alerts.map((a) => a.key)).toEqual(["conversion_drift"]);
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

    const result = await applyManifest(manifest, client);

    const patchCalls = calls.filter((c) => c.method === "PATCH" && c.url.includes("/actions/"));
    expect(patchCalls).toHaveLength(1);
    expect(result.actions).toEqual([{ key: "activated_shopper", action: "updated", id: 99 }]);
  });
});
