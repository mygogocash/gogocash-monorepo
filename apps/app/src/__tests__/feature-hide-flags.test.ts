import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { STORE_GOTOTRACK_FLAG } from "../test-support/gototrackStorePosture";

import {
  filterHiddenBottomNavItems,
  filterHiddenProfileMenuItems,
  isGoGoTrackEnabled,
  resolveGoGoTrackEnabled,
  resolveGoGoTrackMode,
  isGoLinkEnabled,
  resolveGoLinkMode,
} from "@mobile/config/featureFlags";
import {
  profileHubMenuItems,
  webMobileBottomNavItems,
} from "@mobile/design/webDesignParity";

// GoGoTrack + GoLink hide flags (2026-07): same "only the literal '0' disables"
// contract as GoGoPass, so an unset env can never regress existing builds. The
// beta build hides all three customer features across every surface.

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (p: string) =>
  fs.readFileSync(path.join(mobileRoot, p), "utf8");

describe("isGoGoTrackEnabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("default-on when unset; hidden only by the literal '0'", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOTOTRACK;
    expect(isGoGoTrackEnabled()).toBe(true);

    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOTOTRACK", "0");
    expect(isGoGoTrackEnabled()).toBe(false);

    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOTOTRACK", "false");
    expect(isGoGoTrackEnabled()).toBe(true); // only "0" hides
  });

  it.each([
    "production",
    "production-closed",
    "production-gogopass",
    "production-push-internal",
  ])(
    "exposes catalog-only GoGoTrack on Android %s without enabling detection",
    (channel) => {
      expect(resolveGoGoTrackMode("0", channel, "android", "1")).toBe(
        "catalog",
      );
      expect(resolveGoGoTrackEnabled("0", channel, "android", "1")).toBe(true);
      expect(resolveGoGoTrackMode("1", channel, "android", "0")).toBe("hidden");
    },
  );

  it.each([
    "production",
    "production-closed",
    "production-gogopass",
    "production-push-internal",
  ])(
    "keeps the production GoGoTrack surface hidden on web for %s",
    (channel) => {
      expect(resolveGoGoTrackMode("1", channel, "web", "1")).toBe("hidden");
      expect(resolveGoGoTrackEnabled("1", channel, "web", "1")).toBe(false);
    },
  );

  it("keeps automatic detection limited to non-production builds", () => {
    expect(resolveGoGoTrackMode("1", "preview", "android", "1")).toBe(
      "automatic",
    );
    expect(resolveGoGoTrackMode("0", "preview", "android", "1")).toBe("hidden");
  });

  // Hidden on iOS until Apple approves DeviceActivity + Family Controls. Until
  // then iOS has no detection and no activation entry point, so the surface can
  // only collect permissions for cashback it can never detect.
  it("forces GoGoTrack off on iOS regardless of channel or build-time flag", () => {
    for (const channel of ["development", "preview", "staging", undefined]) {
      expect(resolveGoGoTrackEnabled(undefined, channel, "ios")).toBe(false);
      expect(resolveGoGoTrackEnabled("1", channel, "ios")).toBe(false);
    }
  });

  it("keeps GoGoTrack available on android and web off the production channel", () => {
    for (const platformOS of ["android", "web"]) {
      expect(resolveGoGoTrackEnabled(undefined, "preview", platformOS)).toBe(
        true,
      );
      expect(resolveGoGoTrackEnabled("1", "preview", platformOS)).toBe(true);
      // The "only the literal 0 hides it" contract still applies per platform.
      expect(resolveGoGoTrackEnabled("0", "preview", platformOS)).toBe(false);
    }
  });
});

describe("isGoLinkEnabled (3-state coming-soon rollout)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("defaults to comingSoon (NOT enabled) so beta flips with no env change", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    delete process.env.EXPO_PUBLIC_GOLINK_COMING_SOON;
    expect(resolveGoLinkMode()).toBe("comingSoon");
    // isGoLinkEnabled() now means the mode is FULLY clickable — false while coming-soon.
    expect(isGoLinkEnabled()).toBe(false);
  });

  it('EXPO_PUBLIC_GOLINK_COMING_SOON="0" fully launches GoLink (enabled)', () => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    vi.stubEnv("EXPO_PUBLIC_GOLINK_COMING_SOON", "0");
    expect(resolveGoLinkMode()).toBe("enabled");
    expect(isGoLinkEnabled()).toBe(true);
  });

  it('EXPO_PUBLIC_ENABLE_GOLINK="0" hides GoLink entirely (wins over coming-soon)', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOLINK", "0");
    expect(resolveGoLinkMode()).toBe("hidden");
    expect(isGoLinkEnabled()).toBe(false);
  });
});

describe("filterHiddenProfileMenuItems", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("drops the GoGoTrack (/gototrack) row when GOTOTRACK='0', keeps neighbours", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOTOTRACK", "0");
    const labels = filterHiddenProfileMenuItems(profileHubMenuItems).map(
      (i) => i.label,
    );
    expect(labels).not.toContain("GoGoTrack");
    expect(labels).toContain("My Wallet");
  });

  it("drops the GoGoPass (/membership) row when GOGOPASS='0'", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    const labels = filterHiddenProfileMenuItems(profileHubMenuItems).map(
      (i) => i.label,
    );
    expect(labels).not.toContain("GoGoPass");
  });

  it("drops BOTH rows when both flags are '0'", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOTOTRACK", "0");
    const hrefs = filterHiddenProfileMenuItems(profileHubMenuItems).map(
      (i) => i.href,
    );
    expect(hrefs).not.toContain("/membership");
    expect(hrefs).not.toContain("/gototrack");
  });

  it("returns everything unchanged when every flag is on", () => {
    // GoGoPass fails closed (only "1" shows it); the rest are default-on.
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
    delete process.env.EXPO_PUBLIC_ENABLE_GOTOTRACK;
    delete process.env.EXPO_PUBLIC_ENABLE_SPEND;
    vi.stubEnv("EXPO_PUBLIC_ENABLE_COMPARE", "1");
    expect(
      filterHiddenProfileMenuItems(
        profileHubMenuItems,
        {
          gogopass: "live",
          gototrack: "live",
          credit_score: "live",
          missing_order: "live",
          spend: "live",
          compare: "live",
        },
        { spend: true, compare: true },
      ).length,
    ).toBe(profileHubMenuItems.length);
  });

  it("chrome hidden drops GoGoPass even when the env flag is on", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
    const hrefs = filterHiddenProfileMenuItems(profileHubMenuItems, {
      gogopass: "hidden",
      gototrack: "live",
      credit_score: "live",
      missing_order: "live",
      spend: "hidden",
      compare: "hidden",
    }).map((item) => item.href);
    expect(hrefs).not.toContain("/membership");
    expect(hrefs).not.toContain("/spend");
    expect(hrefs).toContain("/gototrack");
  });

  it('drops the GoGoSpend (/spend) row when SPEND="0"', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_SPEND", "0");
    const hrefs = filterHiddenProfileMenuItems(profileHubMenuItems).map(
      (i) => i.href,
    );
    expect(hrefs).not.toContain("/spend");
    expect(hrefs).toContain("/wallet");
  });

  it("never surfaces a GoGoCompare (/compare) profile menu row", () => {
    // Page retired (Option A): no /compare hub entry remains in the menu source.
    const hrefs = profileHubMenuItems.map((i) => i.href as string);
    const labels = profileHubMenuItems.map((i) => i.label as string);
    expect(hrefs).not.toContain("/compare");
    expect(labels).not.toContain("GoGoCompare");

    delete process.env.EXPO_PUBLIC_ENABLE_COMPARE;
    expect(
      filterHiddenProfileMenuItems(profileHubMenuItems).map(
        (i) => i.href as string,
      ),
    ).not.toContain("/compare");

    vi.stubEnv("EXPO_PUBLIC_ENABLE_COMPARE", "0");
    const off = filterHiddenProfileMenuItems(profileHubMenuItems).map(
      (i) => i.href as string,
    );
    expect(off).not.toContain("/compare");
    expect(off).toContain("/wallet");
  });
});

describe("filterHiddenBottomNavItems (GoLink)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("drops the GoGoLink (/golink) tab ONLY in hidden mode (GOLINK='0')", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOLINK", "0");
    const hrefs = filterHiddenBottomNavItems(webMobileBottomNavItems).map(
      (i) => i.href,
    );
    expect(hrefs).not.toContain("/golink");
  });

  it("KEEPS the tab in coming-soon mode (default) — it is disabled, not removed", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    delete process.env.EXPO_PUBLIC_GOLINK_COMING_SOON;
    const hrefs = filterHiddenBottomNavItems(webMobileBottomNavItems).map(
      (i) => i.href,
    );
    expect(hrefs).toContain("/golink");
  });

  it("keeps the tab when fully enabled", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    vi.stubEnv("EXPO_PUBLIC_GOLINK_COMING_SOON", "0");
    const hrefs = filterHiddenBottomNavItems(webMobileBottomNavItems).map(
      (i) => i.href,
    );
    expect(hrefs).toContain("/golink");
  });
});

describe("hide wiring across surfaces (source-pinned)", () => {
  it("all three profile menu consumers route through filterHiddenProfileMenuItems", () => {
    for (const f of [
      "src/components/AccountPageShell.tsx",
      "src/components/CustomerProfileMenu.tsx",
      "src/screens/CustomerProfileScreen.tsx",
    ]) {
      expect(readMobileFile(f)).toContain("filterHiddenProfileMenuItems");
      expect(readMobileFile(f)).toContain("useProductAccessMe");
    }
  });

  it("the GoGoTrack screen redirects when the flag is off", () => {
    const s = readMobileFile("src/screens/CustomerGoGoTrackScreen.tsx");
    expect(s).toContain("getGoGoTrackMode");
    expect(s).toContain('capability === "hidden"');
    expect(s).toContain("Redirect");
  });

  it("the GoLink route redirects unless FULLY enabled (hidden AND coming-soon bounce home)", () => {
    const s = readMobileFile("app/golink.tsx");
    expect(s).toContain("useMarketGoLinkMode");
    expect(s).toContain("Redirect");
  });

  it("the home GoLink hero is gated on per-market chrome", () => {
    expect(readMobileFile("src/screens/CustomerHomeScreen.tsx")).toContain(
      "useMarketGoLinkMode",
    );
  });

  it("shared bottom-nav routes GoLink through market chrome", () => {
    const shared = readMobileFile("src/components/CustomerMobileBottomNav.tsx");
    expect(shared).toContain("applyGoLinkChrome");
    expect(shared).toContain("resolveMarketGoLinkMode");
    expect(
      readMobileFile("src/screens/home/CustomerMobileBottomNav.tsx"),
    ).toContain('from "@mobile/components/CustomerMobileBottomNav"');
  });

  it("the mobile/tablet home header renders the GoLink box unless hidden, flagged coming-soon", () => {
    const s = readMobileFile("src/screens/home/MobileTabletHomeHeader.tsx");
    expect(s).toContain("useMarketGoLinkMode");
    expect(s).toContain("comingSoon");
  });

  it("the web Dockerfile bakes all feature build args incl. the coming-soon flag", () => {
    const df = readMobileFile("Dockerfile.web.railway");
    for (const arg of [
      "EXPO_PUBLIC_ENABLE_GOGOPASS",
      "EXPO_PUBLIC_ENABLE_GOTOTRACK",
      "EXPO_PUBLIC_ENABLE_GOLINK",
      "EXPO_PUBLIC_GOLINK_COMING_SOON",
    ]) {
      expect(df).toContain(`ARG ${arg}`);
    }
  });

  it("eas.json beta/production launch GoLink via GOLINK_COMING_SOON=0 (not ENABLE=0)", () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    expect(eas.build.beta.env?.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    expect(eas.build.beta.env?.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe(
      STORE_GOTOTRACK_FLAG,
    );
    expect(eas.build.beta.env?.EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG).toBe("1");
    // Removing ENABLE_GOLINK alone would leave beta in comingSoon — launch
    // requires the explicit COMING_SOON=0 opt-out on each live profile.
    expect(eas.build.beta.env?.EXPO_PUBLIC_ENABLE_GOLINK).toBeUndefined();
    expect(eas.build.beta.env?.EXPO_PUBLIC_GOLINK_COMING_SOON).toBe("0");
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_GOLINK).toBeUndefined();
    expect(eas.build.production.env?.EXPO_PUBLIC_GOLINK_COMING_SOON).toBe("0");
  });
});
