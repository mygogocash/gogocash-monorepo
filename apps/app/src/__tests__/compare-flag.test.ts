import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isCompareEnabled } from "@mobile/config/featureFlags";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const repoRoot = path.resolve(mobileRoot, "../..");

describe("isCompareEnabled", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("given unset > then Compare JS is on (fail-open)", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_COMPARE;
    expect(isCompareEnabled()).toBe(true);
  });

  it('given the literal "0" > then Compare JS is hidden', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_COMPARE", "0");
    expect(isCompareEnabled()).toBe(false);
  });

  it('given "1" > then Compare JS is on', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_COMPARE", "1");
    expect(isCompareEnabled()).toBe(true);
  });
});

describe("Compare fail-open pins", () => {
  it("declares ARG without =0 in both web Dockerfiles", () => {
    for (const file of ["Dockerfile.web.railway", "Dockerfile.web.depot"]) {
      const src = fs.readFileSync(path.join(mobileRoot, file), "utf8");
      expect(src).toMatch(/^ARG EXPO_PUBLIC_ENABLE_COMPARE$/m);
      expect(src).not.toMatch(/^ARG EXPO_PUBLIC_ENABLE_COMPARE=0$/m);
    }
  });

  it("does not pin 0 on launched EAS profiles", () => {
    const eas = JSON.parse(
      fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
    ) as { build: Record<string, { env?: Record<string, string> }> };
    for (const name of [
      "development",
      "preview",
      "closedtest",
      "beta",
      "gototrack",
      "production",
    ]) {
      expect(eas.build[name].env?.EXPO_PUBLIC_ENABLE_COMPARE).not.toBe("0");
    }
  });

  it("documents COMPARE_ENABLED in the kill-switch runbook", () => {
    const runbook = fs.readFileSync(
      path.join(repoRoot, "knowledge/delivery/kill-switches.md"),
      "utf8",
    );
    expect(runbook).toContain("`COMPARE_ENABLED`");
  });

  it("hides the shop chip and /compare behind isCompareEnabled and chrome", () => {
    const shop = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerShopDetailScreen.tsx"),
      "utf8",
    );
    const screen = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCompareScreen.tsx"),
      "utf8",
    );
    const kit = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCompareKitScreen.tsx"),
      "utf8",
    );
    expect(shop).toContain("isCompareEnabled()");
    expect(shop).toContain("useMarketCompareEnabled");
    expect(shop).toContain("/compare?shop=");
    expect(screen).toContain("isCompareEnabled()");
    expect(screen).toContain("useMarketCompareEnabled");
    expect(screen).toContain('Redirect href="/"');
    expect(kit).toContain("isCompareEnabled()");
    expect(kit).toContain('Redirect href="/"');
  });

  it("pins Shop Now to the ranked payload URL and the member region", () => {
    const screen = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCompareScreen.tsx"),
      "utf8",
    );
    expect(screen).toContain("compareMintUrl(shopNowItem, rankedPayload)");
    expect(screen).not.toMatch(/handleWinner[\s\S]*slots\[/);
    expect(screen).toContain("useCatalogCountry()");
    expect(screen).toContain("becameGuest");
    expect(screen).not.toContain("ProfileSubPageFrame");
    expect(screen).toContain("CustomerMobileBottomNav");
    expect(screen).toContain("showTripKits");
    expect(screen).toContain("rankGeneration");
    expect(screen).toContain("silentEmpty: true");
    expect(screen).toContain("region,");
  });
});
