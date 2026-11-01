import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const providers = readFileSync(
  resolve(srcRoot, "providers/AppProviders.tsx"),
  "utf8",
);
const promptModule = readFileSync(
  resolve(srcRoot, "ads/trackingPromptOnLaunch.ts"),
  "utf8",
);

describe("AppProviders > tracking prompt on launch wiring", () => {
  it("given the provider tree > then the prompt is mounted exactly once", () => {
    expect(providers.match(/<TrackingPromptOnLaunch \/>/g)).toHaveLength(1);
  });

  it("given the routed content > then the prompt sits inside it, so the first screen is up first", () => {
    const routedStart = providers.indexOf("const routedContent = appReady ? (");
    expect(routedStart).toBeGreaterThan(-1);
    const routedEnd = providers.indexOf(") : (", routedStart);
    expect(routedEnd).toBeGreaterThan(routedStart);
    const mount = providers.indexOf("<TrackingPromptOnLaunch />");
    expect(mount).toBeGreaterThan(routedStart);
    expect(mount).toBeLessThan(routedEnd);
  });
});

describe("trackingPromptOnLaunch > native import", () => {
  it("given the module > then expo-tracking-transparency loads lazily, never at top level", () => {
    expect(promptModule).toContain(
      'await import("expo-tracking-transparency")',
    );
    expect(promptModule).not.toContain('from "expo-tracking-transparency"');
  });

  it("given the module > then the rewarded-ads gate is read from the feature flags module", () => {
    expect(promptModule).toContain("isRewardedAdsEnabled");
    expect(promptModule).toContain('from "@mobile/config/featureFlags"');
  });
});
