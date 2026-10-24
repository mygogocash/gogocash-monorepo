import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isRewardedAdsEnabled,
  resolveRewardedAdsEnabled,
} from "@mobile/config/featureFlags";

/**
 * #2311 — fail-open rewarded-ads flag.
 *
 * Same contract as GoGoPass: ENABLED unless the literal `"0"`. An omitted
 * Docker ARG or EAS env is `undefined` → enabled, which would render an AdMob
 * surface on public web (no SDK). So every profile pins the flag explicitly:
 * `"1"` on the three store profiles since ads went live on 24 Oct 2026 (the
 * Play and App Store ads declarations are updated), `"0"` on the internal
 * profiles, and ARG=0 in both web Dockerfiles.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const FLAG = "EXPO_PUBLIC_ENABLE_REWARDED_ADS";
const readMobileFile = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

describe("resolveRewardedAdsEnabled", () => {
  it("given unset > then rewarded ads are enabled (fail-open)", () => {
    expect(resolveRewardedAdsEnabled(undefined)).toBe(true);
  });

  it('given the literal "0" > then rewarded ads are hidden', () => {
    expect(resolveRewardedAdsEnabled("0")).toBe(false);
  });

  it('given any non-"0" string > then they stay enabled', () => {
    for (const value of ["1", "", "false", "off"]) {
      expect(resolveRewardedAdsEnabled(value), value).toBe(true);
    }
  });
});

describe("isRewardedAdsEnabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it(`given ${FLAG} unset > then returns true`, () => {
    delete process.env[FLAG];
    expect(isRewardedAdsEnabled()).toBe(true);
  });

  it(`given ${FLAG}="0" > then returns false`, () => {
    vi.stubEnv(FLAG, "0");
    expect(isRewardedAdsEnabled()).toBe(false);
  });

  it(`given any non-"0" env string > then returns true`, () => {
    for (const value of ["1", "", "false", "off"]) {
      vi.stubEnv(FLAG, value);
      expect(isRewardedAdsEnabled(), value).toBe(true);
    }
  });
});

describe("the flag is declared everywhere a build can read it (#2311)", () => {
  it("is documented in the example env file", () => {
    expect(readMobileFile(".env.example")).toContain(FLAG);
  });

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s declares ARG=0 and ENV so Metro sees the pin (two hits)",
    (dockerfile) => {
      const src = readMobileFile(dockerfile);
      const hits = src.match(new RegExp(FLAG, "g")) ?? [];
      expect(hits.length).toBeGreaterThanOrEqual(2);
      expect(src).toMatch(new RegExp(`^ARG ${FLAG}=0$`, "m"));
      expect(src).toContain(`${FLAG}=$${FLAG}`);
    },
  );

  it('eas.json pins "1" on the store profiles and "0" on the internal ones', () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<
        string,
        { extends?: string; env?: Record<string, string> }
      >;
    };
    for (const profile of ["development", "preview", "gototrack"]) {
      expect(eas.build[profile].env?.[FLAG], profile).toBe("0");
    }
    for (const profile of ["closedtest", "beta", "production"]) {
      expect(eas.build[profile].env?.[FLAG], profile).toBe("1");
    }
    expect(eas.build["production-closed"].extends).toBe("production");
    expect(eas.build["production-push-internal"].extends).toBe("production");
    expect(eas.build["production-gogopass"].extends).toBe("production");
    expect(eas.build["staging-gogopass"].extends).toBe("closedtest");
  });
});
