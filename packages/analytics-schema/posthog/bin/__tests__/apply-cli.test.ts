import { describe, expect, it, vi } from "vitest";
import { runApply } from "../apply-cli.ts";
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
