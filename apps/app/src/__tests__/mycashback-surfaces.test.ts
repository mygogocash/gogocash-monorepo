import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LIVE_WALLET_SUMMARY_ACCESSIBILITY_LABEL,
  isMyCashbackLinkFlowAvailable,
  resolveDefaultPostLoginPath,
  resolveLinkedMyCashbackAccounts,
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
  it("given a live backend build > then the wizard is unavailable", () => {
    expect(isMyCashbackLinkFlowAvailable("backend")).toBe(false);
  });

  it("given a live backend build with a stale enabled flag > then the wizard stays unavailable", () => {
    vi.stubEnv("EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED", "true");
    expect(isMyCashbackLinkFlowAvailable("backend")).toBe(false);
  });

  it("given the design-fixtures build > then the demo flow still runs", () => {
    expect(isMyCashbackLinkFlowAvailable("fixtures")).toBe(true);
  });

  it("given any non-fixtures mode with claim dark > then the wizard is unavailable", () => {
    expect(isMyCashbackLinkFlowAvailable("disabled")).toBe(false);
  });
});

describe("resolveDefaultPostLoginPath (#957)", () => {
  it("given a returning user > then lands on home (intro modal + browse)", () => {
    expect(resolveDefaultPostLoginPath("backend", false)).toBe("/");
    expect(resolveDefaultPostLoginPath("fixtures", false)).toBe("/");
  });

  it("given a new user and claim dark on backend > then payment setup", () => {
    expect(resolveDefaultPostLoginPath("backend", true)).toBe("/method/create");
  });

  it("given a new user and a stale enabled flag on backend > then payment setup", () => {
    vi.stubEnv("EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED", "true");
    expect(resolveDefaultPostLoginPath("backend", true)).toBe("/method/create");
  });

  it("given a new user on fixtures > then keeps the link intro funnel", () => {
    expect(resolveDefaultPostLoginPath("fixtures", true)).toBe("/link-mycashback");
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

describe("MyCashback permanent live cutoff", () => {
  it("removes the obsolete public claim flag from customer build configuration", () => {
    for (const relativePath of [
      ".env.example",
      "Dockerfile.web.railway",
      "Dockerfile.web.depot",
      "eas.json",
    ]) {
      expect(readMobileFile(relativePath), relativePath).not.toContain(
        "EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED",
      );
    }
  });

  it("removes the obsolete public claim flag from repository deployment wiring", () => {
    const repoRoot = path.resolve(mobileRoot, "../..");
    for (const relativePath of [
      "docker-bake.hcl",
      "scripts/railway-apply-secrets.sh",
    ]) {
      expect(
        fs.readFileSync(path.join(repoRoot, relativePath), "utf8"),
        relativePath,
      ).not.toContain("EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED");
    }
  });

  it("keeps EAS configuration valid after removing the flag", () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    expect(eas.build.production.env?.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE).toBe("backend");
    expect(eas.build.preview.env?.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE).toBe("backend");
  });
});

describe("disabled MyCashback route fencing", () => {
  for (const route of [
    "app/link-mycashback/index.tsx",
    "app/link-mycashback/my-cashback-sign-in.tsx",
    "app/profile/mycashback.tsx",
  ]) {
    it(`${route} redirects before rendering the dormant linking screen`, () => {
      const source = readMobileFile(route);
      expect(source).toContain("isMyCashbackLinkFlowAvailable");
      expect(source).toContain("<Redirect");
    });
  }
});
