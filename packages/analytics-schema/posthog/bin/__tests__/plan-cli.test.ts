import { describe, expect, it, vi } from "vitest";
import { runPlan } from "../plan-cli.ts";
import { buildPlan, computePlanDigest } from "../../plan.ts";
import { PostHogClient } from "../../posthog-client.ts";
import type { PosthogManifest } from "../../types.ts";

function fixtureManifest(): PosthogManifest {
  return {
    version: 1,
    actions: [
      {
        key: "activated_shopper",
        name: "Activated Shopper",
        owner: "growth",
        description: "d",
        steps: [{ event: "affiliate_link_opened" }],
      },
    ],
    cohorts: [],
    insights: [],
    dashboards: [],
    alerts: [],
  };
}

function emptyListFetch(): typeof fetch {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ results: [], next: null }),
  })) as unknown as typeof fetch;
}

describe("runPlan", () => {
  it("given valid credentials and an empty remote project > then reports every manifest entity as CREATE", async () => {
    const env = { POSTHOG_PERSONAL_API_KEY: "super-secret-value", POSTHOG_PROJECT_ID: "1" };
    const fetchImpl = emptyListFetch();

    const report = await runPlan(env, { manifest: fixtureManifest(), fetchImpl });

    expect(report).toContain("CREATE");
    expect(report).toContain("Activated Shopper");
  });

  it("given valid credentials > then the report never contains the raw api key value", async () => {
    const env = { POSTHOG_PERSONAL_API_KEY: "super-secret-value", POSTHOG_PROJECT_ID: "1" };
    const fetchImpl = emptyListFetch();

    const report = await runPlan(env, { manifest: fixtureManifest(), fetchImpl });

    expect(report).not.toContain("super-secret-value");
  });

  it("given missing POSTHOG_PROJECT_ID > then throws naming the missing variable without hitting the network", async () => {
    const env = { POSTHOG_PERSONAL_API_KEY: "super-secret-value" };
    const fetchImpl = vi.fn();

    await expect(runPlan(env, { manifest: fixtureManifest(), fetchImpl: fetchImpl as unknown as typeof fetch })).rejects.toThrow(
      /POSTHOG_PROJECT_ID/,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given an invalid manifest (dangling reference) > then throws a validation error without hitting the network", async () => {
    const env = { POSTHOG_PERSONAL_API_KEY: "k", POSTHOG_PROJECT_ID: "1" };
    const manifest = fixtureManifest();
    manifest.dashboards.push({
      key: "dash",
      name: "Dash",
      owner: "growth",
      description: "d",
      sourceEvents: [],
      freshness: "daily",
      insightKeys: ["missing_insight"],
    });
    const fetchImpl = vi.fn();

    await expect(runPlan(env, { manifest, fetchImpl: fetchImpl as unknown as typeof fetch })).rejects.toThrow(
      /missing_insight/,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("runPlan digest handoff", () => {
  it("given a plan > then the report ends with the digest apply will demand back", async () => {
    const env = { POSTHOG_PERSONAL_API_KEY: "super-secret-value", POSTHOG_PROJECT_ID: "1" };

    const report = await runPlan(env, { manifest: fixtureManifest(), fetchImpl: emptyListFetch() });

    expect(report).toMatch(/CONFIRM_POSTHOG_PLAN_DIGEST: [0-9a-f]{16}\n$/);
  });

  it("given the same live state > then plan hands back the digest apply computes", async () => {
    const env = { POSTHOG_PERSONAL_API_KEY: "k", POSTHOG_PROJECT_ID: "1" };

    const report = await runPlan(env, { manifest: fixtureManifest(), fetchImpl: emptyListFetch() });
    const handedBack = /CONFIRM_POSTHOG_PLAN_DIGEST: ([0-9a-f]{16})/.exec(report)?.[1];

    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl: emptyListFetch() });
    const expected = computePlanDigest(await buildPlan(fixtureManifest(), client, new Map()));

    expect(handedBack).toBe(expected);
  });
});
