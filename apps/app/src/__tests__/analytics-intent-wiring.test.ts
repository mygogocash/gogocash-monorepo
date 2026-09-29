import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { readCustomerQuestSources } from "../test-support/customerQuestSource";
import { readSourceWithSplitModules } from "../test-support/splitScreenSources";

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
  const source = readCustomerQuestSources(mobileRoot);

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
  // Bans also cover the modules split out of the screen.
  const allSources = readSourceWithSplitModules(
    mobileRoot,
    "src/screens/CustomerMoneyActionScreen.tsx",
  );

  it("imports client withdraw funnel helpers (bus path, no useAnalytics)", () => {
    expect(source).toContain("trackWithdrawStarted");
    expect(source).toContain("trackWithdrawMethodSelected");
    expect(source).toContain("trackWithdrawFormError");
    expect(source).toContain("trackWithdrawBlocked");
    expect(source).toContain("trackWithdrawFailed");
    expect(source).toContain("mapWithdrawFormError");
    expect(source).toContain('from "@mobile/analytics/events"');
    expect(source).toContain('from "@mobile/analytics/withdrawTelemetry"');
    expect(allSources).not.toContain("useAnalytics");
    // Server-owned money events — no client producers on confirm path.
    expect(allSources).not.toContain("trackCashbackWithdrawSuccess");
    expect(allSources).not.toContain("trackWithdrawRequested");
  });

  it("does NOT fire server-owned withdraw success/request events on backend confirm", () => {
    expect(allSources).not.toMatch(/trackCashbackWithdrawSuccess\(\s*null/);
    expect(allSources).not.toMatch(/trackWithdrawRequested\(\s*null/);
    expect(source).toContain("isConfirmedWithdrawSubmission");
  });

  it("does NOT pass any account number into withdraw analytics payloads", () => {
    const callBlocks =
      allSources.match(
        /track(?:WithdrawFailed|WithdrawBlocked|WithdrawFormError|WithdrawStarted|WithdrawMethodSelected)\(\s*null,\s*\{[\s\S]*?\}/g,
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
  // Bans also cover the modules split out of the screen.
  const allSources = readSourceWithSplitModules(mobileRoot, "src/screens/CustomerAuthScreen.tsx");

  it("imports auth funnel helpers (bus path, no client user_login)", () => {
    expect(source).toContain("trackCompleteRegistration");
    expect(source).toContain("trackSignupStarted");
    expect(source).toContain("trackLoginFailed");
    expect(source).toContain('from "@mobile/analytics/events"');
    expect(allSources).not.toContain("useAnalytics");
    // Schema marks user_login server-sourced — no client emit helper/call.
    expect(allSources).not.toMatch(/trackUserLogin|trackClientEvent\(\s*["']user_login["']/);
    expect(allSources).not.toContain('ANALYTICS_EVENTS.userLogin');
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

  it("emits logout with trigger user only after authoritative session teardown", () => {
    expect(source).toContain("trackLogout");
    expect(source).toContain('from "@mobile/analytics/events"');
    expect(source).toMatch(/trackLogout\(\s*null,\s*\{\s*trigger:\s*"user"/);
    const logoutIdx = source.indexOf("trackLogout(null");
    const clearIdx = source.indexOf("await clearMobileAppSession()");
    expect(logoutIdx).toBeGreaterThan(-1);
    expect(clearIdx).toBeGreaterThan(-1);
    expect(logoutIdx).toBeGreaterThan(clearIdx);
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

  it("emits search_submit after results resolve with bounded metadata only", () => {
    expect(source).toMatch(/resultCount:\s*matches\.length/);
    expect(source).toMatch(/queryLength:/);
    expect(source).not.toMatch(/trackSearchSubmit\(null,\s*\{[^}]*query:/);
    expect(source).not.toContain("search_term");
  });
});

describe("search_result_clicked wiring (SearchResultsSections + HomeSearchPopularPopover)", () => {
  const resultsSectionsSource = readSource("src/screens/search/SearchResultsSections.tsx");
  const popoverSource = readSource("src/screens/home/HomeSearchPopularPopover.tsx");
  const rowSource = readSource("src/screens/home/HomeSearchResultRow.tsx");

  it("HomeSearchResultRow composes search intent with the brand-detail boundary", () => {
    expect(rowSource).toMatch(/onPress\?:\s*\(\)\s*=>\s*void/);
    expect(rowSource).toContain("<BrandDetailLink");
    expect(rowSource).toContain("onPress={onPress}");
    expect(rowSource).toContain('sourceSection="search"');
  });

  it("mobile search results (SearchResultsSections) fire search_result_clicked with bounded props", () => {
    expect(resultsSectionsSource).toContain("trackSearchResultClicked");
    expect(resultsSectionsSource).toContain('from "@mobile/analytics/events"');
    expect(resultsSectionsSource).toMatch(/trackSearchResultClicked\(\s*null/);
    expect(resultsSectionsSource).toMatch(/position:\s*index/);
    expect(resultsSectionsSource).not.toMatch(/resultId:\s*query/);
  });

  it("desktop popover search results (HomeSearchPopularPopover) fire search_result_clicked too", () => {
    expect(popoverSource).toContain("trackSearchResultClicked");
    expect(popoverSource).toMatch(/trackSearchResultClicked\(\s*null/);
    // Only real search matches, never the "popular terms" fallback rows.
    expect(popoverSource).toMatch(
      /searchMatches\.map\(\(item, index\) => \([\s\S]*?trackSearchResultClicked/,
    );
  });
});

describe("wallet_viewed wiring (CustomerWalletScreen)", () => {
  const source = readSource("src/screens/CustomerWalletScreen.tsx");

  it("imports trackWalletViewed (bus path, no useAnalytics)", () => {
    expect(source).toContain("trackWalletViewed");
    expect(source).toContain('from "@mobile/analytics/events"');
    expect(source).not.toContain("useAnalytics");
  });

  it("fires wallet_viewed once metrics resolve, gated by a tracked-ref (not on every render)", () => {
    expect(source).toMatch(/trackWalletViewed\(\s*null/);
    expect(source).toMatch(/useRef\(false\)/);
  });

  it("does not fire wallet_viewed while the wallet resource is still loading/blocking", () => {
    const effectBlock = source.match(
      /useEffect\(\(\) => \{[\s\S]*?trackWalletViewed[\s\S]*?\}, \[[\s\S]*?\]\);/,
    )?.[0];
    expect(effectBlock).toBeTruthy();
    expect(effectBlock).toMatch(
      /walletSummaryBlocking|walletShellWhileLoading|isWalletResourceBlocking/,
    );
  });
});

describe("typed app lifecycle wiring (AppLifecycleTracker)", () => {
  const source = readSource("src/analytics/AppLifecycleTracker.tsx");
  const appProviders = readSource("src/providers/AppProviders.tsx");
  const nativeClient = readSource("src/analytics/createPostHogClient.native.ts");

  it("imports all four typed lifecycle helpers", () => {
    expect(source).toContain("trackAppInstalled");
    expect(source).toContain("trackAppOpened");
    expect(source).toContain("trackAppBackgrounded");
    expect(source).toContain("trackAppForegrounded");
    expect(source).toContain('from "@mobile/analytics/events"');
  });

  it("is native-only (skips web — PostHog never mounts there)", () => {
    expect(source).toMatch(/Platform\.OS === "web"/);
  });

  it("uses AppState to detect background/foreground transitions", () => {
    expect(source).toContain("AppState");
    expect(source).toContain("classifyAppStateTransition");
  });

  it("is mounted from AppProviders", () => {
    expect(appProviders).toContain("AppLifecycleTracker");
    expect(appProviders).toContain('from "@mobile/analytics/AppLifecycleTracker"');
  });

  it("native PostHog client disables automatic Application * capture", () => {
    expect(nativeClient).toContain("captureAppLifecycleEvents: false");
    expect(nativeClient).toContain("preloadFeatureFlags: true");
    expect(nativeClient).toContain("flushAt: 20");
    expect(nativeClient).toContain("flushInterval: 30_000");
  });
});
