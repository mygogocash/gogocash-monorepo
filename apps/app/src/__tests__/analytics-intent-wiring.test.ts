import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Phase D — wire the previously-dead client intent helpers onto their user-action
// call sites, plus mobile search parity. Source-scan wiring tests (same style as
// analytics-promotion-wiring.test.ts): the helper BEHAVIOR is proven in
// analytics-events.test.ts; here we prove each call site imports the helper and
// invokes it on the bus path (null client — D2 stage 3).

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("category_select wiring (CategoryDirectoryCard)", () => {
  const source = readSource("src/screens/discovery/CategoryDirectoryCard.tsx");

  it("imports the category helper (bus path, no useAnalytics)", () => {
    expect(source).toContain("trackCategorySelect");
    expect(source).toContain('from "@mobile/analytics/events"');
    expect(source).not.toContain("useAnalytics");
  });

  it("fires trackCategorySelect on the category Link press with web-parity props", () => {
    expect(source).toMatch(/onPress=\{\(\)\s*=>\s*trackCategorySelect\(/);
    expect(source).toMatch(/trackCategorySelect\(\s*null/);
    expect(source).toContain("categoryName: category.title");
    expect(source).toContain("source:");
  });
});

describe("quest task telemetry wiring (CustomerQuestScreen)", () => {
  const source = readSource("src/screens/CustomerQuestScreen.tsx");

  it("routes quest events through questTaskTelemetry (bus), not useAnalytics", () => {
    expect(source).toContain("fireQuestTaskClicked");
    expect(source).toContain("useQuestTaskImpressions");
    expect(source).toContain("useQuestStartedOnce");
    expect(source).toContain("useLeaderboardViewedOnce");
    expect(source).toContain('from "@mobile/quest/questTaskTelemetry"');
    expect(source).not.toContain("trackQuestStarted");
    expect(source).not.toContain('from "@mobile/analytics/useAnalytics"');
  });

  it("fires fireQuestTaskClicked on Link press without awaiting", () => {
    expect(source).toMatch(/void fireQuestTaskClicked\(/);
  });
});

describe("cashback_withdraw_success wiring (CustomerMoneyActionScreen)", () => {
  const source = readSource("src/screens/CustomerMoneyActionScreen.tsx");

  it("imports withdraw funnel helpers (bus path, no useAnalytics)", () => {
    expect(source).toContain("trackCashbackWithdrawSuccess");
    expect(source).toContain("trackWithdrawStarted");
    expect(source).toContain("trackWithdrawMethodSelected");
    expect(source).toContain("trackWithdrawFormError");
    expect(source).toContain("trackWithdrawRequested");
    expect(source).toContain("trackWithdrawBlocked");
    expect(source).toContain("trackWithdrawFailed");
    expect(source).toContain("mapWithdrawFormError");
    expect(source).toContain('from "@mobile/analytics/events"');
    expect(source).toContain('from "@mobile/analytics/withdrawTelemetry"');
    expect(source).not.toContain("useAnalytics");
  });

  it("fires trackCashbackWithdrawSuccess + trackWithdrawRequested on backend confirm", () => {
    expect(source).toMatch(/trackCashbackWithdrawSuccess\(\s*null/);
    expect(source).toMatch(/trackWithdrawRequested\(\s*null/);
    expect(source).toContain("amount: decision.amount");
    expect(source).toContain('currency: "THB"');
    expect(source).toContain("method: withdrawMethod");
    // Backend-confirmed path only — fixtures fallthrough must not poison Ads.
    expect(source).toMatch(
      /isConfirmedWithdrawSubmission[\s\S]*?trackWithdrawRequested\(\s*null/,
    );
    expect(source).toMatch(
      /isConfirmedWithdrawSubmission[\s\S]*?trackCashbackWithdrawSuccess\(\s*null/,
    );
    expect(source).not.toMatch(
      /setFixturesWithdrawn\(\(current\)[\s\S]*?trackCashbackWithdrawSuccess\(/,
    );
    expect(source).not.toMatch(
      /setFixturesWithdrawn\(\(current\)[\s\S]*?trackWithdrawRequested\(/,
    );
  });

  it("does NOT pass any account number into withdraw analytics payloads", () => {
    const callBlocks =
      source.match(
        /track(?:CashbackWithdrawSuccess|WithdrawRequested|WithdrawFailed|WithdrawBlocked|WithdrawFormError|WithdrawStarted)\(\s*null,\s*\{[\s\S]*?\}/g,
      ) ?? [];
    expect(callBlocks.length).toBeGreaterThanOrEqual(2);
    for (const block of callBlocks) {
      expect(block).not.toMatch(/accountNo|accountNumber|account_number/i);
    }
  });

  it("wires form errors through mapWithdrawFormError (+ blocked for min/insufficient)", () => {
    expect(source).toMatch(/mapWithdrawFormError\(decision\.error\)/);
    expect(source).toMatch(/trackWithdrawFormError\(\s*null/);
    expect(source).toMatch(/trackWithdrawBlocked\(\s*null/);
    expect(source).toMatch(/trackWithdrawFailed\(\s*null/);
    expect(source).toMatch(/mapWithdrawClientFailure\(error\)/);
  });
});

describe("complete_registration wiring (CustomerAuthScreen)", () => {
  const source = readSource("src/screens/CustomerAuthScreen.tsx");

  it("imports auth funnel helpers (bus path, no client user_login)", () => {
    expect(source).toContain("trackCompleteRegistration");
    expect(source).toContain("trackSignupStarted");
    expect(source).toContain("trackLoginFailed");
    expect(source).toContain('from "@mobile/analytics/events"');
    expect(source).not.toContain("useAnalytics");
    // Schema marks user_login server-sourced — no client emit helper/call.
    expect(source).not.toMatch(/trackUserLogin|trackClientEvent\(\s*["']user_login["']/);
    expect(source).not.toContain('ANALYTICS_EVENTS.userLogin');
  });

  it("fires trackCompleteRegistration only for a newly-created account (is_new_user)", () => {
    expect(source).toMatch(/trackCompleteRegistration\(\s*null/);
    // The registration event must be gated on the backend's is_new_user flag so it
    // fires on account creation, not on every sign-in.
    expect(source).toContain("is_new_user");
    expect(source).toContain("timeToSignupS");
  });

  it("fires signup_started / login_failed at start and failure points", () => {
    expect(source).toMatch(/trackSignupStarted\(\s*null/);
    expect(source).toMatch(/trackLoginFailed\(\s*null/);
    expect(source).toContain('emitSignupStarted("phone", "register")');
  });
});

describe("logout wiring (useMobileLogout)", () => {
  const source = readSource("src/auth/useMobileLogout.ts");

  it("emits logout with trigger user before session teardown", () => {
    expect(source).toContain("trackLogout");
    expect(source).toContain('from "@mobile/analytics/events"');
    expect(source).toMatch(/trackLogout\(\s*null,\s*\{\s*trigger:\s*"user"/);
    const logoutIdx = source.indexOf("trackLogout");
    const clearIdx = source.indexOf("clearMobileAppSession");
    expect(logoutIdx).toBeGreaterThan(-1);
    expect(clearIdx).toBeGreaterThan(logoutIdx);
  });
});

describe("mobile search_open/search_submit wiring (CustomerSearchScreen)", () => {
  const source = readSource("src/screens/CustomerSearchScreen.tsx");

  it("imports both search helpers (bus path, no useAnalytics)", () => {
    expect(source).toContain("trackSearchOpen");
    expect(source).toContain("trackSearchSubmit");
    expect(source).toContain('from "@mobile/analytics/events"');
    expect(source).not.toContain("useAnalytics");
  });

  it("fires search_open and search_submit from the mobile search surface", () => {
    expect(source).toMatch(/trackSearchOpen\(\s*null/);
    expect(source).toMatch(/trackSearchSubmit\(\s*null/);
  });

  it("keeps search_submit sending the user's query term (existing property policy)", () => {
    expect(source).toMatch(/trackSearchSubmit\(null,\s*\{[^}]*query:/);
  });
});
