import { describe, expect, it, vi } from "vitest";
import { PostHogClient, resolvePostHogApiHost } from "../posthog-client.ts";

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
  } as Response;
}

describe("resolvePostHogApiHost", () => {
  it("given the Cloud ingestion host > then rewrites to the app/API host", () => {
    expect(resolvePostHogApiHost("https://us.i.posthog.com")).toBe("https://us.posthog.com");
    expect(resolvePostHogApiHost("https://eu.i.posthog.com")).toBe("https://eu.posthog.com");
  });

  it("rejects arbitrary HTTPS origins before a personal key can be sent", () => {
    expect(() =>
      resolvePostHogApiHost("https://posthog.internal.example.com"),
    ).toThrow(/approved PostHog Cloud/);
    expect(() =>
      resolvePostHogApiHost("https://attacker.example"),
    ).toThrow(/approved PostHog Cloud/);
  });

  it("given no host > then defaults to the US cloud app host", () => {
    expect(resolvePostHogApiHost(undefined)).toBe("https://us.posthog.com");
  });
});

describe("PostHogClient", () => {
  it("given a listing call > then sends a Bearer auth header and GET to the resource path", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ results: [], next: null }));
    const client = new PostHogClient({
      apiKey: "secret-key-value",
      projectId: "214303",
      host: "https://us.posthog.com",
      fetchImpl,
    });

    await client.listActions();

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://us.posthog.com/api/projects/214303/actions/",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer secret-key-value" }),
      }),
    );
  });

  it("given a paginated response > then follows `next` until exhausted and concatenates results", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ results: [{ id: 1, name: "A" }], next: "https://us.posthog.com/api/projects/214303/cohorts/?page=2" }),
      )
      .mockResolvedValueOnce(jsonResponse({ results: [{ id: 2, name: "B" }], next: null }));

    const client = new PostHogClient({
      apiKey: "k",
      projectId: "214303",
      host: "https://us.posthog.com",
      fetchImpl,
    });

    const cohorts = await client.listCohorts();

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(cohorts).toEqual([
      { id: 1, name: "A" },
      { id: 2, name: "B" },
    ]);
  });

  it("rejects attacker-controlled pagination before sending the personal key", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          results: [{ id: 1, name: "A" }],
          next: "https://attacker.example/steal",
        }),
      );
    const client = new PostHogClient({
      apiKey: "personal-secret",
      projectId: "214303",
      fetchImpl,
    });

    await expect(client.listCohorts()).rejects.toThrow(
      /pagination left the approved project collection/,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects pagination into another PostHog project", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          results: [],
          next: "https://us.posthog.com/api/projects/999/cohorts/?page=2",
        }),
      );
    const client = new PostHogClient({
      apiKey: "personal-secret",
      projectId: "214303",
      fetchImpl,
    });

    await expect(client.listCohorts()).rejects.toThrow(
      /pagination left the approved project collection/,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("given createAction > then POSTs the payload as JSON to the actions collection", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ id: 9, name: "Activated Shopper" }));
    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

    const created = await client.createAction({ name: "Activated Shopper" });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://us.posthog.com/api/projects/1/actions/",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ name: "Activated Shopper" }),
      }),
    );
    expect(created).toEqual({ id: 9, name: "Activated Shopper" });
  });

  it("given updateCohort > then PATCHes the specific resource id", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ id: 3, name: "Updated" }));
    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

    await client.updateCohort(3, { name: "Updated" });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://us.posthog.com/api/projects/1/cohorts/3/",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ name: "Updated" }) }),
    );
  });

  it("given a non-ok response > then throws an error that never contains the api key", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, false, 403));
    const client = new PostHogClient({ apiKey: "super-secret-value", projectId: "1", fetchImpl });

    let caught: unknown;
    try {
      await client.listInsights();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/HTTP 403/);
    expect((caught as Error).message).not.toContain("super-secret-value");
  });

  it("given setInsightDashboards > then PATCHes every dashboard membership once", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ id: 1 }));
    const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

    await client.setInsightDashboards(42, [1, 2]);

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://us.posthog.com/api/projects/1/insights/42/",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ dashboards: [1, 2] }),
      }),
    );
  });

  for (const [kind, method, path] of [
    ["action", "listActions", "actions"],
    ["cohort", "listCohorts", "cohorts"],
    ["insight", "listInsights", "insights"],
    ["dashboard", "listDashboards", "dashboards"],
    ["alert", "listAlerts", "alerts"],
  ] as const) {
    it(`given list${kind} > then hits the ${path} collection endpoint`, async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ results: [], next: null }));
      const client = new PostHogClient({ apiKey: "k", projectId: "1", fetchImpl });

      await (client[method] as () => Promise<unknown>)();

      expect(fetchImpl).toHaveBeenCalledWith(
        `https://us.posthog.com/api/projects/1/${path}/`,
        expect.anything(),
      );
    });
  }
});
