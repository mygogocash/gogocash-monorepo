import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LIVE_WALLET_SUMMARY_ACCESSIBILITY_LABEL,
  isMyCashbackLinkFlowAvailable,
  resolveDefaultPostLoginPath,
  resolveLinkedMyCashbackAccounts,
  resolveMyCashbackClaimClientEnabled,
  resolveWalletSummaryAccessibilityLabel,
  shouldRenderMyCashbackFixtureSummary,
  shouldShowMyCashbackSetupNudge,
} from "@mobile/account/myCashbackSurfaces";
import { webWalletAccessibleSummary } from "@mobile/design/webDesignParity";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

afterEach(() => {
  vi.unstubAllEnvs();
});

// #810 — the app must not assert a MyCashback link, or MyCashback money, that no
// backend response supports. Since #831 the API settles MyCashback only against an
// explicit `User.mycashback_linked_ids` link and reports zero for anyone unlinked,
// so a live build showing "Linked ***5678" or a 3,180.24 THB payout balance is
// contradicting the money path, not merely showing stale demo data.

const FIXTURE_ACCOUNTS: ReadonlyArray<{ id: string; masked: string }> = [
  { id: "mc-5678", masked: "***5678" },
];

describe("resolveLinkedMyCashbackAccounts (#810 / #957)", () => {
  it("given a live backend build with no API rows > then asserts NO linked account", () => {
    expect(resolveLinkedMyCashbackAccounts("backend", FIXTURE_ACCOUNTS)).toEqual([]);
  });

  it("given a live backend build with API-linked rows > then shows those rows (not fixtures)", () => {
    const live = [{ id: "665f0a1b2c3d4e5f67890123", masked: "***5678" }] as const;
    expect(
      resolveLinkedMyCashbackAccounts("backend", FIXTURE_ACCOUNTS, live),
    ).toEqual(live);
  });

  it("given the design-fixtures build > then keeps the parity row (ignores live)", () => {
    const live = [{ id: "live-1", masked: "***0000" }] as const;
    expect(
      resolveLinkedMyCashbackAccounts("fixtures", FIXTURE_ACCOUNTS, live),
    ).toEqual(FIXTURE_ACCOUNTS);
  });

  // Fails closed: only the explicit "fixtures" mode may show a fabricated link.
  it("given any non-fixtures mode with no live rows > then asserts NO linked account", () => {
    expect(resolveLinkedMyCashbackAccounts("disabled", FIXTURE_ACCOUNTS)).toEqual([]);
  });
});

describe("shouldRenderMyCashbackFixtureSummary (#810)", () => {
  it("given a live backend build > then hides the 3,504.60 / 633.60 / 3,180.24 card", () => {
    expect(shouldRenderMyCashbackFixtureSummary("backend")).toBe(false);
  });

  it("given the design-fixtures build > then keeps design parity", () => {
    expect(shouldRenderMyCashbackFixtureSummary("fixtures")).toBe(true);
  });

  it("given any non-fixtures mode > then hides the card", () => {
    expect(shouldRenderMyCashbackFixtureSummary("disabled")).toBe(false);
  });
});

describe("isMyCashbackLinkFlowAvailable (#810 / #957)", () => {
  // Claim stays dark unless EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED=true — a live
  // build must not run the mock OTP path or present a fillable dead-end form.
  it("given a live backend build with claim dark > then the wizard is unavailable", () => {
    expect(isMyCashbackLinkFlowAvailable("backend", false)).toBe(false);
  });

  it("given a live backend build with claim enabled > then the real claim wizard is available", () => {
    expect(isMyCashbackLinkFlowAvailable("backend", true)).toBe(true);
  });

  it("given the design-fixtures build > then the demo flow still runs", () => {
    expect(isMyCashbackLinkFlowAvailable("fixtures", false)).toBe(true);
  });

  it("given any non-fixtures mode with claim dark > then the wizard is unavailable", () => {
    expect(isMyCashbackLinkFlowAvailable("disabled", true)).toBe(false);
  });
});

describe("resolveMyCashbackClaimClientEnabled (#957)", () => {
  it("given true > then enabled", () => {
    expect(resolveMyCashbackClaimClientEnabled("true")).toBe(true);
    expect(resolveMyCashbackClaimClientEnabled("TRUE")).toBe(true);
  });

  it("given unset or other values > then fail-closed", () => {
    expect(resolveMyCashbackClaimClientEnabled(undefined)).toBe(false);
    expect(resolveMyCashbackClaimClientEnabled("1")).toBe(false);
    expect(resolveMyCashbackClaimClientEnabled("false")).toBe(false);
  });
});

describe("resolveDefaultPostLoginPath (#957)", () => {
  it("given a returning user > then lands on home (intro modal + browse)", () => {
    expect(resolveDefaultPostLoginPath("backend", false, false)).toBe("/");
    expect(resolveDefaultPostLoginPath("backend", true, false)).toBe("/");
    expect(resolveDefaultPostLoginPath("fixtures", false, false)).toBe("/");
  });

  it("given a new user and claim dark on backend > then payment setup", () => {
    expect(resolveDefaultPostLoginPath("backend", false, true)).toBe("/method/create");
  });

  it("given a new user and claim enabled on backend > then keeps the link intro funnel", () => {
    expect(resolveDefaultPostLoginPath("backend", true, true)).toBe("/link-mycashback");
  });

  it("given a new user on fixtures > then keeps the link intro funnel", () => {
    expect(resolveDefaultPostLoginPath("fixtures", false, true)).toBe("/link-mycashback");
  });
});

describe("shouldShowMyCashbackSetupNudge (#1119)", () => {
  const base = {
    signedIn: true,
    linkFlowAvailable: true,
    linkedAccountCount: 0,
    dismissed: false,
  };

  it("given signed-in unlinked user with claim live > then shows nudge", () => {
    expect(shouldShowMyCashbackSetupNudge(base)).toBe(true);
  });

  it("given guest > then hides nudge", () => {
    expect(shouldShowMyCashbackSetupNudge({ ...base, signedIn: false })).toBe(false);
  });

  it("given claim dark > then hides nudge", () => {
    expect(shouldShowMyCashbackSetupNudge({ ...base, linkFlowAvailable: false })).toBe(
      false,
    );
  });

  it("given already linked > then hides nudge", () => {
    expect(shouldShowMyCashbackSetupNudge({ ...base, linkedAccountCount: 1 })).toBe(
      false,
    );
  });

  it("given dismissed > then hides nudge", () => {
    expect(shouldShowMyCashbackSetupNudge({ ...base, dismissed: true })).toBe(false);
  });
});

describe("resolveWalletSummaryAccessibilityLabel (#810)", () => {
  it("given a live backend build > then the label carries no fixture amount", () => {
    const label = resolveWalletSummaryAccessibilityLabel(
      "backend",
      webWalletAccessibleSummary,
    );
    expect(label).toBe(LIVE_WALLET_SUMMARY_ACCESSIBILITY_LABEL);
    expect(label).not.toContain("3,180.24");
  });

  it("given the design-fixtures build > then keeps the web-parity label", () => {
    expect(
      resolveWalletSummaryAccessibilityLabel("fixtures", webWalletAccessibleSummary),
    ).toBe(webWalletAccessibleSummary);
  });

  // Guards the reason this resolver exists: the parity string states a balance.
  it("the design-parity label really does read a fixture balance aloud", () => {
    expect(webWalletAccessibleSummary).toContain("3,180.24");
  });
});

// Railway only injects service variables as Docker build-args when the
// Dockerfile declares a matching ARG. Missing ARG → Metro inlines undefined →
// claim stays dark even when EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED=true on the
// Railway service (exactly how the first #957 production web deploy shipped).
describe("MyCashback claim flag wiring (#957)", () => {
  it("the web Dockerfile declares the build arg (default false / fail-closed)", () => {
    const dockerfile = readMobileFile("Dockerfile.web.railway");
    expect(dockerfile).toMatch(
      /^ARG EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED=false$/m,
    );
    expect(dockerfile).toContain(
      "EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED=$EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED",
    );
  });

  it('eas.json production profile pins the claim flag to "true"', () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    expect(eas.build.production.env?.EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED).toBe(
      "true",
    );
  });

  // Staging API has MYCASHBACK_CLAIM_ENABLED=true (#957). Preview/closedtest
  // binaries must mirror that or native internal builds stay fail-closed while
  // web/staging already link.
  it('eas.json preview and closedtest profiles pin the claim flag to "true"', () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    expect(eas.build.preview.env?.EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED).toBe(
      "true",
    );
    expect(eas.build.closedtest.env?.EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED).toBe(
      "true",
    );
  });
});
