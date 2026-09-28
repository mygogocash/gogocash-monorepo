import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  STORE_GOTOTRACK_FLAG,
  storeDocExpectations,
} from "../test-support/gototrackStorePosture";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

/**
 * Play Console Data safety / declarations must match the shipped store binary.
 * These tests pin the paste-ready store kit to eas.json store-profile flags so
 * a founder cannot paste answers that contradict GoGoTrack/GoGoPass/Sentry
 * posture (#1124).
 */
describe("Play Data safety declarations kit (#1124)", () => {
  const eas = JSON.parse(
    fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
  ) as {
    build: Record<string, { env?: Record<string, string>; extends?: string }>;
  };
  const dataSafety = fs.readFileSync(
    path.join(mobileRoot, "store/play/DATA_SAFETY.md"),
    "utf8",
  );
  const declarations = fs.readFileSync(
    path.join(mobileRoot, "store/play/DECLARATIONS.md"),
    "utf8",
  );
  const listing = fs.readFileSync(
    path.join(mobileRoot, "store/play/LISTING.md"),
    "utf8",
  );
  const appConfig = fs.readFileSync(
    path.join(mobileRoot, "app.config.js"),
    "utf8",
  );
  // Autolinking links native packages from every dependency block, so a
  // crash SDK listed only in devDependencies would still ship in the binary.
  const mobilePackage = JSON.parse(
    fs.readFileSync(path.join(mobileRoot, "package.json"), "utf8"),
  ) as Record<
    "dependencies" | "devDependencies" | "optionalDependencies",
    Record<string, string> | undefined
  >;
  const linkedPackages = Object.keys({
    ...mobilePackage.dependencies,
    ...mobilePackage.devDependencies,
    ...mobilePackage.optionalDependencies,
  });

  it("store kit > given production store profiles > then Data safety answers deny GoGoTrack and Sentry", () => {
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe(
      STORE_GOTOTRACK_FLAG,
    );
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_REWARDED_ADS).toBe("0");
    // Data safety denies Sentry, so the binary must not ship its SDK or plugin.
    expect(
      linkedPackages.filter((name) => name.startsWith("@sentry/")),
    ).toEqual([]);
    expect(appConfig).not.toContain("@sentry/");

    // Derived from STORE_GOTOTRACK_FLAG, so flipping the flag inverts what this
    // kit is required to say instead of leaving a stale denial in place (#2215).
    const gototrack = storeDocExpectations();
    for (const pattern of gototrack.required) {
      expect(dataSafety).toMatch(pattern);
    }
    for (const pattern of gototrack.forbidden) {
      expect(dataSafety).not.toMatch(pattern);
    }

    expect(dataSafety).toMatch(/Sentry.*(?:not|disabled|no)/i);
    expect(dataSafety).toMatch(/PostHog/);
    expect(dataSafety).toContain("https://app.gogocash.co/account-deletion");
    expect(dataSafety).not.toMatch(/REPLACE_WITH|CHANGE_ME|TODO_FILL/i);
  });

  it("store kit > given financial + reviewer docs > then they name payout methods and deletion URL", () => {
    expect(declarations).toMatch(/PromptPay|bank/i);
    expect(declarations).toContain("https://app.gogocash.co/account-deletion");
    expect(declarations).toMatch(/Financial features/i);
    expect(declarations).toMatch(/App access|reviewer/i);
    expect(declarations).toMatch(/GoGoPass.*(?:off|disabled|not)/i);
    expect(declarations).toMatch(/18 and over/i);
    expect(declarations).toMatch(/Restrict Minor Access/);
    expect(declarations).toMatch(/Neutral Age Screen/i);
    expect(declarations).not.toMatch(/REPLACE_WITH|CHANGE_ME|TODO_FILL/i);
  });

  it("store kit > given production-closed inherits production > then declarations stay valid for alpha closed testing", () => {
    expect(eas.build["production-closed"]?.extends).toBe("production");
    expect(dataSafety).toMatch(/production-closed|closed test|alpha/i);
  });

  it("store kit > given AdMob in the Android binary > then the kit says Contains ads Yes and shares the advertising ID with Google", () => {
    expect(declarations).toMatch(/Contains ads:\s*\*\*Yes\*\*/);
    expect(declarations).not.toMatch(/Contains ads:\s*\*\*No\*\*/);
    expect(listing).not.toMatch(/Contains no ads/);
    expect(listing).toMatch(/Contains ads/);
    expect(dataSafety).toMatch(/AdMob/);
    expect(dataSafety).toMatch(/Shared = Yes/i);
  });

  it("store kit > given listing identity > then the title is GoGoCash: Cashback Shopping and the short description is the Cashback tagline", () => {
    expect(listing).toMatch(
      /\*\*App name \/ title \(≤30\):\*\* GoGoCash: Cashback Shopping\n/,
    );
    expect(listing).toContain("Cashback on Shop & Travel");
    expect(listing).toContain("https://gogocash.co/privacy-notice");
  });
});
