import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isInvolveXtraShopsEnabled,
  resolveInvolveXtraShopsEnabled,
} from "@mobile/config/featureFlags";

// #586 — Involve Commission Xtra shops rollout flag. Same "only the literal '0'
// hides it" contract as the other EXPO_PUBLIC_ENABLE_* flags, but pinned OFF on
// beta (eas.json) and defaulted OFF in the web Dockerfile ARG so the surface
// stays dark until the Involve Publisher API key (Shopee TH) is approved.

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (p: string) =>
  fs.readFileSync(path.join(mobileRoot, p), "utf8");

describe("resolveInvolveXtraShopsEnabled", () => {
  it('unset -> enabled; "0" -> hidden; other strings -> enabled', () => {
    expect(resolveInvolveXtraShopsEnabled(undefined)).toBe(true);
    expect(resolveInvolveXtraShopsEnabled("0")).toBe(false);
    expect(resolveInvolveXtraShopsEnabled("1")).toBe(true);
    expect(resolveInvolveXtraShopsEnabled("")).toBe(true);
  });
});

describe("isInvolveXtraShopsEnabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("unset -> true", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS;
    expect(isInvolveXtraShopsEnabled()).toBe(true);
  });

  it('"0" -> false', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS", "0");
    expect(isInvolveXtraShopsEnabled()).toBe(false);
  });
});

describe("involve-xtra flag wiring (source-pinned; stays dark until creds)", () => {
  it("the web Dockerfile declares the build arg defaulted to 0", () => {
    expect(readMobileFile("Dockerfile.web.railway")).toContain(
      "ARG EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS=0",
    );
  });

  it('eas.json beta profile pins the flag to "0"', () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    expect(eas.build.beta.env?.EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS).toBe("0");
  });

  // #712 — the native production EAS profile must PIN the flag to "0". The
  // contract is "only the literal '0' hides it", so an omitted flag resolves
  // ENABLED on a native prod build — surfacing an unvalidated, data-less feature.
  it('eas.json production profile pins the flag to "0"', () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    expect(
      eas.build.production.env?.EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS,
    ).toBe("0");
  });

  it("the shop directory screen gates the Xtra source behind the flag", () => {
    const s = readMobileFile(
      "src/screens/discovery/CustomerShopDirectoryScreen.tsx",
    );
    expect(s).toContain("isInvolveXtraShopsEnabled");
    expect(s).toContain("mapExploreShopsToDirectoryStores");
  });

  // #1874 leftover — Explore is dark, but GoLink paste and `?xtra=1` still
  // called registerXtraClick. Both must read the same flag.
  it("the shop detail route gates ?xtra=1 behind the flag", () => {
    const s = readMobileFile("app/shop/[id].tsx");
    expect(s).toContain("isInvolveXtraShopsEnabled");
    expect(s).toContain('normalizeRouteParam(xtra) === "1"');
  });

  it("Shop Detail Shop Now also gates registerXtraClick behind the flag", () => {
    const s = readMobileFile("src/screens/CustomerShopDetailScreen.tsx");
    expect(s).toContain("isInvolveXtraShopsEnabled");
    expect(s).toContain("liveXtra");
    expect(s).toContain("registerXtraClick");
  });

  it("GoLink resolution and click-out gate Xtra lookup and registerXtraClick behind the flag", () => {
    const s = readMobileFile("src/features/useGoLinkResolution.ts");
    expect(s).toContain("isInvolveXtraShopsEnabled");
    expect(s).toContain("isLiveXtraOffer");
    expect(s).toContain("registerXtraClick");
  });
});
