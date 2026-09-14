import { describe, expect, it, vi } from "vitest";
import { runApply } from "../apply-cli.ts";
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

function fakeProjectFetch(): typeof fetch {
  let nextId = 1;
  return vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method === "GET") return { ok: true, status: 200, json: async () => ({ results: [], next: null }) };
    if (method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return { ok: true, status: 200, json: async () => ({ id: nextId++, ...body }) };
    }
    return { ok: true, status: 200, json: async () => ({ id: nextId }) };
  }) as unknown as typeof fetch;
}

/** Mirrors the operator flow: run a plan against the same live state, take its digest. */
async function digestForFixture(fetchImpl: typeof fetch): Promise<string> {
  const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });
  return computePlanDigest(await buildPlan(fixtureManifest(), client, new Map()));
}

describe("runApply", () => {
  it("given CONFIRM_POSTHOG_APPLY is not set to 1 > then throws and never touches the network", async () => {
    const env = { POSTHOG_PERSONAL_API_KEY: "k", POSTHOG_PROJECT_ID: "1" };
    const fetchImpl = vi.fn();

    await expect(
      runApply(env, { manifest: fixtureManifest(), fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toThrow(/CONFIRM_POSTHOG_APPLY/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given CONFIRM_POSTHOG_APPLY=1 and valid credentials > then applies the manifest and reports created entities", async () => {
    const env = {
      POSTHOG_PERSONAL_API_KEY: "super-secret-value",
      POSTHOG_PROJECT_ID: "1",
      CONFIRM_POSTHOG_APPLY: "1",
      CONFIRM_POSTHOG_PROJECT_ID: "1",
      CONFIRM_POSTHOG_PLAN_DIGEST: await digestForFixture(fakeProjectFetch()),
    };
    const fetchImpl = fakeProjectFetch();

    const report = await runApply(env, { manifest: fixtureManifest(), fetchImpl });

    expect(report).toContain("created");
    expect(report).toContain("activated_shopper");
    expect(report).not.toContain("super-secret-value");
  });

  it("given an invalid manifest > then throws a validation error without hitting the network", async () => {
    const env = {
      POSTHOG_PERSONAL_API_KEY: "k",
      POSTHOG_PROJECT_ID: "1",
      CONFIRM_POSTHOG_APPLY: "1",
      CONFIRM_POSTHOG_PROJECT_ID: "1",
    };
    const manifest = fixtureManifest();
    manifest.actions.push({ ...manifest.actions[0] });
    const fetchImpl = vi.fn();

    await expect(
      runApply(env, { manifest, fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toThrow(/used more than once/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("runApply plan-digest gate", () => {
  function confirmedEnv(digest?: string): Record<string, string> {
    return {
      POSTHOG_PERSONAL_API_KEY: "super-secret-value",
      POSTHOG_PROJECT_ID: "1",
      CONFIRM_POSTHOG_APPLY: "1",
      CONFIRM_POSTHOG_PROJECT_ID: "1",
      ...(digest ? { CONFIRM_POSTHOG_PLAN_DIGEST: digest } : {}),
    };
  }

  /** Wraps the project fake so a refusal can be proven to have written nothing. */
  function recordingFetch(): { fetchImpl: typeof fetch; writes: () => number } {
    const inner = fakeProjectFetch();
    let writes = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if ((init?.method ?? "GET") !== "GET") writes += 1;
      return inner(input, init);
    }) as unknown as typeof fetch;
    return { fetchImpl, writes: () => writes };
  }

  it("given a digest from a plan of the current state > then applies the manifest", async () => {
    const { fetchImpl, writes } = recordingFetch();
    const digest = await digestForFixture(fakeProjectFetch());

    const report = await runApply(confirmedEnv(digest), { manifest: fixtureManifest(), fetchImpl });

    expect(report).toContain("activated_shopper");
    // Also proves the counter the refusal tests rely on can reach non-zero at
    // all, so their `writes() === 0` is evidence and not a vacuous assertion.
    expect(writes()).toBeGreaterThan(0);
  });

  it("given a digest from a plan that no longer describes live state > then refuses and writes nothing", async () => {
    const { fetchImpl, writes } = recordingFetch();

    await expect(
      runApply(confirmedEnv("dead0000beef0000"), { manifest: fixtureManifest(), fetchImpl }),
    ).rejects.toThrow(/CONFIRM_POSTHOG_PLAN_DIGEST/);
    expect(writes()).toBe(0);
  });

  it("given no digest at all > then refuses and writes nothing", async () => {
    const { fetchImpl, writes } = recordingFetch();

    await expect(
      runApply(confirmedEnv(), { manifest: fixtureManifest(), fetchImpl }),
    ).rejects.toThrow(/CONFIRM_POSTHOG_PLAN_DIGEST/);
    expect(writes()).toBe(0);
  });
});
