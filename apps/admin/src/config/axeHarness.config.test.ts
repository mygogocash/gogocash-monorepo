import { afterEach, describe, expect, it, vi } from "vitest";

import {
  axeHitsFromRaw,
  formatAxeSummary,
  splitAxeHits,
} from "../../e2e/width-harness/axe";
import { AXE_ALLOWLIST } from "../../e2e/width-harness/axe-allowlist";
import { AXE_CONFIG_PROJECTS } from "../../playwright.axe.config";

/**
 * The Playwright axe sweep's config (#5708 S19). It reuses the width
 * harness server, so both API URLs stay blank and the design mix stays on.
 * The four projects are 390 and 1280 in light and dark.
 */

async function loadConfig() {
  vi.resetModules();
  return (await import("../../playwright.axe.config")).default;
}

describe("axe sweep config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts the mock admin with both API URLs blanked", async () => {
    vi.stubEnv("WIDTH_HARNESS_URL", "");
    vi.stubEnv("API_URL", "http://localhost:8080");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8080");
    const config = await loadConfig();
    const server = config.webServer as { env?: Record<string, string> };
    expect(server.env?.NEXT_PUBLIC_API_URL).toBe("");
    expect(server.env?.API_URL).toBe("");
    expect(server.env?.NEXT_PUBLIC_ADMIN_DESIGN_MIX).toBe("all,edit-quest");
  });

  it("runs 390 and 1280 in light and dark", async () => {
    vi.stubEnv("WIDTH_HARNESS_URL", "");
    const config = await loadConfig();
    expect(config.projects?.map((project) => project.name)).toEqual([
      ...AXE_CONFIG_PROJECTS,
    ]);
    expect(AXE_CONFIG_PROJECTS).toEqual([
      "390-light",
      "390-dark",
      "1280-light",
      "1280-dark",
    ]);
  });
});

describe("axe sweep results", () => {
  const where = { url: "/fee", width: 390, theme: "light" as const };

  it("keeps serious and critical hits and drops the rest", () => {
    const hits = axeHitsFromRaw([
      {
        id: "button-name",
        impact: "critical",
        nodes: [{ target: ["#axe-planted-unnamed"] }],
      },
      {
        id: "color-contrast",
        impact: "serious",
        nodes: [{ target: [".fee-label"] }],
      },
      {
        id: "landmark-unique",
        impact: "moderate",
        nodes: [{ target: ["nav"] }],
      },
      {
        id: "empty",
        impact: "minor",
        nodes: [{ target: [] }],
      },
    ]);
    expect(hits.map((hit) => hit.rule)).toEqual([
      "button-name",
      "color-contrast",
    ]);
  });

  it("allowlists one selector and leaves the planted button unexplained", () => {
    const hits = axeHitsFromRaw([
      {
        id: "button-name",
        impact: "critical",
        nodes: [
          { target: ["#axe-planted-unnamed"] },
          { target: ["#known-unnamed"] },
        ],
      },
    ]);
    const split = splitAxeHits(
      hits,
      [
        {
          rule: "button-name",
          selectorIncludes: "known-unnamed",
          reason: "fixture",
          issue: 5708,
        },
      ],
      where,
    );
    expect(split.allowedNodes).toBe(1);
    expect(split.unexplained).toEqual([
      {
        rule: "button-name",
        impact: "critical",
        selectors: ["#axe-planted-unnamed"],
      },
    ]);
  });

  it("prints the rule, the count and the first selector, and no element HTML", () => {
    const line = formatAxeSummary(
      where,
      [
        {
          rule: "color-contrast",
          impact: "serious",
          selectors: [".fee-label", ".fee-value"],
        },
      ],
      0,
    );
    expect(line).toBe("[axe] 390 light /fee FAIL color-contrast ×2 .fee-label");
    expect(line).not.toContain("<");
  });

  it("does not excuse the planted button against the shipped allowlist", () => {
    const hits = axeHitsFromRaw([
      {
        id: "button-name",
        impact: "critical",
        nodes: [{ target: ["#axe-planted-unnamed"] }],
      },
    ]);
    const split = splitAxeHits(hits, AXE_ALLOWLIST, where);
    expect(split.unexplained[0]?.selectors).toEqual(["#axe-planted-unnamed"]);
    for (const entry of AXE_ALLOWLIST) {
      expect(entry.reason.trim().length).toBeGreaterThan(0);
      expect(entry.selectorIncludes.trim().length).toBeGreaterThan(0);
      expect(Number.isInteger(entry.issue)).toBe(true);
      expect(entry.issue).toBeGreaterThan(0);
      expect(entry.selectorIncludes).not.toContain("axe-planted-unnamed");
    }
  });
});
