import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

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

  it("store kit > given production store profiles > then Data safety answers deny GoGoTrack and Sentry", () => {
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe("0");
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    expect(eas.build.production.env?.SENTRY_DISABLE_AUTO_UPLOAD).toBe("true");

    expect(dataSafety).toMatch(/GoGoTrack.*(?:not|off|disabled|do not)/i);
    expect(dataSafety).toMatch(/PACKAGE_USAGE_STATS.*(?:not|no|absent)/i);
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

  it("store kit > given listing identity > then the title is GoGoCash: Cashback Shopping and the short description is the Cashback tagline", () => {
    expect(listing).toMatch(
      /\*\*App name \/ title \(≤30\):\*\* GoGoCash: Cashback Shopping\n/,
    );
    expect(listing).toContain("Cashback on Shop & Travel");
    expect(listing).toContain("https://gogocash.co/privacy-notice");
  });
});
