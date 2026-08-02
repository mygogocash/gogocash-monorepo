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
