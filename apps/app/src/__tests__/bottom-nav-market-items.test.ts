import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { webMobileBottomNavItems } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";
import {
  COMPILED_DEFAULT_APP_CHROME,
  type ResolvedAppChrome,
} from "@gogocash/contracts";
import {
  filterChromeProfileMenuItems,
  isFavoritesBottomNav,
  resolveBottomNavMarket,
  resolveMobileBottomNavItems,
} from "@mobile/navigation/bottomNavMarketItems";
import { profileHubMenuItems } from "@mobile/design/webDesignParity";

const FAVORITES_CHROME: ResolvedAppChrome = {
  bottom_nav_4: "favorites",
  features: { golink: "live", quest: "live" },
  desktop: { quest_pill: true },
  profile_quest_history: true,
  mobile: { density: 5 },
};

const HIDDEN_CHROME: ResolvedAppChrome = {
  bottom_nav_4: "hidden",
  features: { golink: "live", quest: "hidden" },
  desktop: { quest_pill: false },
  profile_quest_history: false,
  mobile: { density: 5 },
};

const COMPACT_CHROME: ResolvedAppChrome = {
  ...FAVORITES_CHROME,
  mobile: { density: 3 },
};

describe("isFavoritesBottomNav", () => {
  it("is true only when Favorites owns a visible 5-tab slot", () => {
    expect(isFavoritesBottomNav(FAVORITES_CHROME)).toBe(true);
    expect(isFavoritesBottomNav(COMPILED_DEFAULT_APP_CHROME)).toBe(false);
    expect(isFavoritesBottomNav(HIDDEN_CHROME)).toBe(false);
    expect(isFavoritesBottomNav(COMPACT_CHROME)).toBe(false);
    expect(isFavoritesBottomNav(FAVORITES_CHROME, 3)).toBe(false);
    expect(isFavoritesBottomNav(COMPACT_CHROME, 5)).toBe(true);
  });
});

describe("resolveBottomNavMarket", () => {
  it("prefers the signed-in launch market over the region picker", () => {
    expect(resolveBottomNavMarket("VN", "TH")).toBe("VN");
  });

  it("falls back to the region picker when no launch market is stored", () => {
    expect(resolveBottomNavMarket(undefined, "PH")).toBe("PH");
    expect(resolveBottomNavMarket(null, "TH")).toBe("TH");
  });
});

describe("resolveMobileBottomNavItems", () => {
  it("keeps the Quest tab for the compiled default", () => {
    const hrefs = resolveMobileBottomNavItems(
      webMobileBottomNavItems,
      COMPILED_DEFAULT_APP_CHROME,
    ).map((item) => item.href);

    expect(hrefs).toEqual(["/", "/golink", "/wallet", "/quest", "/profile"]);
    expect(
      resolveMobileBottomNavItems(
        webMobileBottomNavItems,
        COMPILED_DEFAULT_APP_CHROME,
      ).map((item) => item.label),
    ).toContain("Quest");
  });

  it("swaps the Quest slot for Favorites when chrome says so", () => {
    const items = resolveMobileBottomNavItems(
      webMobileBottomNavItems,
      FAVORITES_CHROME,
    );

    expect(items.map((item) => item.href)).toEqual([
      "/",
      "/golink",
      "/wallet",
      "/favorite",
      "/profile",
    ]);
    expect(items.map((item) => item.label)).toEqual([
      "Home",
      "GoGoLink",
      "Wallet",
      "Favorites",
      "Profile",
    ]);
    expect(items.find((item) => item.href === "/favorite")).toMatchObject({
      icon: "favorite",
    });
    expect(items.some((item) => item.href === "/quest")).toBe(false);
  });

  it("hides the 4th tab without touching Home / Wallet / Profile", () => {
    const hrefs = resolveMobileBottomNavItems(
      webMobileBottomNavItems,
      HIDDEN_CHROME,
    ).map((item) => item.href);

    expect(hrefs).toEqual(["/", "/golink", "/wallet", "/profile"]);
  });

  it("compacts to Home · Wallet · Profile and keeps Wallet mint-centre", () => {
    const items = resolveMobileBottomNavItems(
      webMobileBottomNavItems,
      COMPACT_CHROME,
    );

    expect(items.map((item) => item.href)).toEqual(["/", "/wallet", "/profile"]);
    expect(items.find((item) => item.href === "/wallet")).toMatchObject({
      emphasized: true,
    });
  });

  it("does not copy Wallet emphasis onto the Favorites tab", () => {
    const items = resolveMobileBottomNavItems(
      webMobileBottomNavItems,
      FAVORITES_CHROME,
    );
    expect(items.find((item) => item.href === "/wallet")).toMatchObject({
      emphasized: true,
    });
    expect(items.find((item) => item.href === "/favorite")?.emphasized).toBe(
      undefined,
    );
  });
});

describe("filterChromeProfileMenuItems", () => {
  it("hides GoGoQuest History when GoGoQuest is off, even if the tab is Favorites", () => {
    expect(
      filterChromeProfileMenuItems(
        profileHubMenuItems,
        FAVORITES_CHROME,
      ).some((item) => item.href === "/quest/history"),
    ).toBe(true);
    expect(
      filterChromeProfileMenuItems(profileHubMenuItems, HIDDEN_CHROME).some(
        (item) => item.href === "/quest/history",
      ),
    ).toBe(false);
  });
});

describe("Favorites tab copy", () => {
  it("keeps the existing reviewed Thai and Vietnamese for Favorites", () => {
    expect(translateCopy("Favorites", "th")).toBe("ร้านค้าที่ชื่นชอบ");
    expect(translateCopy("Favorites", "vi")).toBe("Yêu thích");
  });
});

describe("app chrome wiring", () => {
  const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const read = (rel: string) =>
    fs.readFileSync(path.join(mobileRoot, rel), "utf8");

  it("bottom nav > given chrome > then the 4th tab swaps through the helper, not a market set", () => {
    const nav = read("src/components/CustomerMobileBottomNav.tsx");
    expect(nav).toContain("resolveMobileBottomNavItems");
    expect(nav).toContain("useAppChrome");
    expect(nav).toContain("useNavDensityPreference");
    expect(nav).toContain("resolveEffectiveMobileNavDensity");
    expect(nav).toContain("Heart as HeartIcon");
    expect(nav).toContain("favorite: HeartIcon");
    expect(nav).not.toContain("QUEST_REPLACED_BY_FAVORITES_MARKETS");
  });

  it("favorites screen > given the 4th tab is Favorites > then it lights Favorites instead of Profile", () => {
    const screen = read("src/screens/CustomerFavoriteBrandsScreen.tsx");
    expect(screen).toContain('activeRouteId={favoritesOwnsBottomNavTab ? "favorite" : "profile"}');
    expect(screen).toContain("isFavoritesBottomNav");
  });

  it("profile menu > given chrome hides Quest > then GoGoQuest History is filtered at the shared hook", () => {
    const nav = read("src/legal/legalNavigation.ts");
    expect(nav).toContain("filterChromeProfileMenuItems");
    expect(nav).toContain("useAppChrome");
  });
});
