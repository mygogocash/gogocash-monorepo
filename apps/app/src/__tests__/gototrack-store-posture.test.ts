import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  GOTOTRACK_ON_INTERNAL_PROFILES,
  STORE_GOTOTRACK_FLAG,
  STORE_GOTOTRACK_PROFILES,
} from "../test-support/gototrackStorePosture";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

type EasJson = {
  build: Record<
    string,
    {
      env?: Record<string, string>;
      extends?: string;
      distribution?: string;
    }
  >;
  submit: Record<string, unknown>;
};

const eas = JSON.parse(
  fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
) as EasJson;

/** Resolve the flag the way EAS does, following `extends`. */
const resolveGototrackFlag = (
  profile: string,
  seen = new Set<string>(),
): string | undefined => {
  const entry = eas.build[profile];
  if (!entry || seen.has(profile)) return undefined;
  seen.add(profile);
  const own = entry.env?.EXPO_PUBLIC_ENABLE_GOTOTRACK;
  if (own !== undefined) return own;
  return entry.extends ? resolveGototrackFlag(entry.extends, seen) : undefined;
};

describe("GoGoTrack store posture (#2215)", () => {
  it("store profiles > given a profile whose artifact can reach a store track > then it carries the posture flag", () => {
    for (const profile of STORE_GOTOTRACK_PROFILES) {
      expect(
        eas.build[profile],
        `eas.json is missing build profile ${profile}`,
      ).toBeTruthy();
      expect(
        resolveGototrackFlag(profile),
        `${profile} must resolve EXPO_PUBLIC_ENABLE_GOTOTRACK to the store posture`,
      ).toBe(STORE_GOTOTRACK_FLAG);
    }
  });

  it("submit coverage > given every submittable build profile > then the posture module classifies it", () => {
    // A new store profile must not be able to land in eas.json carrying an
    // unreviewed GoGoTrack flag. Anything with both a build profile and a
    // submit entry is either pinned to the store posture or explicitly
    // acknowledged as internal-distribution-only.
    const classified = new Set<string>([
      ...STORE_GOTOTRACK_PROFILES,
      ...GOTOTRACK_ON_INTERNAL_PROFILES,
    ]);
    const submittable = Object.keys(eas.submit).filter(
      (profile) => eas.build[profile],
    );

    expect(submittable.length).toBeGreaterThan(0);
    expect(
      submittable.filter((profile) => !classified.has(profile)),
      "eas.json submit names a build profile the GoGoTrack posture module does not classify",
    ).toEqual([]);
  });

  it("gototrack-on profiles > given they arm PACKAGE_USAGE_STATS > then they stay internal distribution", () => {
    // Play rejects APK uploads and internal distribution is what makes EAS emit
    // an APK, so that distribution type is the ONLY barrier between a
    // usage-stats build and a store track. Assert it rather than assume it:
    // `preview` leaves EXPO_PUBLIC_ENABLE_GOTOTRACK unset and app.config.js
    // defaults an unset flag to "1" for any non-production build profile, so
    // `preview` arms the permission while still holding a submit entry.
    for (const profile of GOTOTRACK_ON_INTERNAL_PROFILES) {
      expect(
        eas.build[profile],
        `eas.json is missing build profile ${profile}`,
      ).toBeTruthy();
      expect(
        eas.build[profile].distribution,
        `${profile} runs GoGoTrack ON — it must never be store-distributed`,
      ).toBe("internal");

      const flag = resolveGototrackFlag(profile);
      expect(
        flag === undefined || flag === "1",
        `${profile} is expected to run GoGoTrack ON (resolved ${String(flag)})`,
      ).toBe(true);
    }
  });
});
