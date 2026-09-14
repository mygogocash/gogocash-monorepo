import { describe, expect, it } from "vitest";
import { validateManifest } from "../validate.ts";
import type { PosthogManifest } from "../types.ts";

function emptyManifest(): PosthogManifest {
  return { version: 1, actions: [], cohorts: [], insights: [], dashboards: [], alerts: [] };
}

describe("validateManifest", () => {
  it("given an empty manifest > then it is valid", () => {
    expect(validateManifest(emptyManifest())).toEqual([]);
  });

  it("given an insight action-series referencing a missing action > then reports it", () => {
    const manifest = emptyManifest();
    manifest.insights.push({
      key: "i1",
      name: "I1",
      description: "d",
      kind: "trends",
      series: [{ kind: "action", ref: "missing_action" }],
      interval: "week",
    });

    expect(validateManifest(manifest)).toEqual([
      'insight "i1" references unknown action "missing_action"',
    ]);
  });

  it("given a retention insight with no retention config > then reports it", () => {
    const manifest = emptyManifest();
    manifest.insights.push({
      key: "retention_engaged",
      name: "Engaged Retention",
      description: "d",
      kind: "retention",
      series: [{ kind: "event", ref: "app_opened" }],
      interval: "week",
    });

    expect(validateManifest(manifest)).toEqual([
      'insight "retention_engaged" has kind "retention" but no retention config',
    ]);
  });

  // PostHog answers a `sum` with no property by counting the events instead, so
  // the tile renders, the number looks plausible, and it is the wrong question.
  it("given a sum series with no property to sum > then reports it", () => {
    const manifest = emptyManifest();
    manifest.insights.push({
      key: "referral_spend_weekly",
      name: "Referral Spend",
      description: "d",
      kind: "trends",
      series: [{ kind: "event", ref: "referral_signup_attributed", math: "sum" }],
      interval: "week",
    });

    expect(validateManifest(manifest)).toEqual([
      'insight "referral_spend_weekly" sums with math "sum" but names no mathProperty',
    ]);
  });

  it("given a property to sum on a counting series > then reports it", () => {
    const manifest = emptyManifest();
    manifest.insights.push({
      key: "referral_spend_weekly",
      name: "Referral Spend",
      description: "d",
      kind: "trends",
      series: [
        {
          kind: "event",
          ref: "referral_signup_attributed",
          math: "total",
          mathProperty: "bonus_amount",
        },
      ],
      interval: "week",
    });

    expect(validateManifest(manifest)).toEqual([
      'insight "referral_spend_weekly" names mathProperty "bonus_amount" but its math is "total", which ignores it',
    ]);
  });

  it("given a cohort property filter referencing a missing cohort > then reports it", () => {
    const manifest = emptyManifest();
    manifest.insights.push({
      key: "power_users_weekly",
      name: "Power Users",
      description: "d",
      kind: "trends",
      series: [{ kind: "event", ref: "app_opened" }],
      interval: "week",
      properties: [{ key: "id", value: "missing_cohort", type: "cohort" }],
    });

    expect(validateManifest(manifest)).toEqual([
      'insight "power_users_weekly" filters on unknown cohort "missing_cohort"',
    ]);
  });

  it("given an event property filter > then the cohort check does not fire", () => {
    const manifest = emptyManifest();
    manifest.insights.push({
      key: "i2",
      name: "I2",
      description: "d",
      kind: "trends",
      series: [{ kind: "event", ref: "app_opened" }],
      interval: "week",
      properties: [{ key: "env", value: "production" }],
    });

    expect(validateManifest(manifest)).toEqual([]);
  });

  it("given a dashboard referencing a missing insight key > then reports it", () => {
    const manifest = emptyManifest();
    manifest.dashboards.push({
      key: "dash1",
      name: "Dash1",
      owner: "cto",
      description: "d",
      sourceEvents: ["affiliate_link_opened"],
      freshness: "weekly",
      insightKeys: ["missing_insight"],
    });

    expect(validateManifest(manifest)).toEqual([
      'dashboard "dash1" references unknown insight "missing_insight"',
    ]);
  });

  it("given a posthog-synced alert with no insightKey > then reports it", () => {
    const manifest = emptyManifest();
    manifest.alerts.push({
      key: "a1",
      name: "A1",
      owner: "finance",
      description: "d",
      syncTarget: "posthog",
      subscribers: ["founder"],
      condition: { type: "absolute_threshold", threshold: 1 },
      calculationInterval: "daily",
      runbookAnchor: "a1",
    });

    expect(validateManifest(manifest)).toEqual([
      'alert "a1" has syncTarget "posthog" but no insightKey',
    ]);
  });

  it("given a posthog-synced alert referencing a missing insight key > then reports it", () => {
    const manifest = emptyManifest();
    manifest.alerts.push({
      key: "a1",
      name: "A1",
      owner: "finance",
      description: "d",
      syncTarget: "posthog",
      subscribers: ["founder"],
      insightKey: "missing_insight",
      condition: { type: "absolute_threshold", threshold: 1 },
      calculationInterval: "daily",
      runbookAnchor: "a1",
    });

    expect(validateManifest(manifest)).toEqual([
      'alert "a1" references unknown insight "missing_insight"',
    ]);
  });

  it("given duplicate keys within a kind > then reports the collision", () => {
    const manifest = emptyManifest();
    const action = { key: "dup", name: "A", owner: "x", description: "d", steps: [] };
    manifest.actions.push(action, { ...action });

    expect(validateManifest(manifest)).toEqual(['action key "dup" is used more than once']);
  });

  it("given multiple independent problems > then reports all of them", () => {
    const manifest = emptyManifest();
    manifest.insights.push({
      key: "i1",
      name: "I1",
      description: "d",
      kind: "trends",
      series: [{ kind: "action", ref: "missing_action" }],
      interval: "week",
    });
    manifest.dashboards.push({
      key: "dash1",
      name: "Dash1",
      owner: "cto",
      description: "d",
      sourceEvents: ["affiliate_link_opened"],
      freshness: "weekly",
      insightKeys: ["also_missing"],
    });

    expect(validateManifest(manifest)).toHaveLength(2);
  });
});

describe("validateManifest > project config", () => {
  function emptyManifest2() {
    return { version: 1, actions: [], cohorts: [], insights: [], dashboards: [], alerts: [] } as const;
  }

  it("given a project config action ref with no matching action > then reports it", () => {
    const manifest = { ...emptyManifest2(), actions: [], projectConfig: {
      customerAnalytics: { activityEvent: { kind: "action" as const, ref: "missing_action" } },
    } };

    expect(validateManifest(manifest as never)).toEqual([
      'project config "activityEvent" references unknown action "missing_action"',
    ]);
  });

  it("given an event-backed slot > then the action check does not fire", () => {
    const manifest = { ...emptyManifest2(), projectConfig: {
      customerAnalytics: { signupEvent: { kind: "event" as const, ref: "signup_started" } },
    } };

    expect(validateManifest(manifest as never)).toEqual([]);
  });
});
