import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  filterHiddenProfileMenuItems,
  isSpendEnabled,
  resolveSpendEnabled,
} from "@mobile/config/featureFlags";
import {
  profileHubMenuItems,
  webMobileBottomNavItems,
} from "@mobile/design/webDesignParity";

/**
 * GoGoSpend is launched fail-open (unset = on). Hosted/store pins must not
 * force `"0"`. Chrome `feature.spend` stays the country gate.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("resolveSpendEnabled", () => {
  it("given unset > then Spend is enabled (fail-open contract)", () => {
    expect(resolveSpendEnabled(undefined)).toBe(true);
  });

  it('given the literal "0" > then Spend is hidden', () => {
    expect(resolveSpendEnabled("0")).toBe(false);
  });

  it('given "1" > then Spend is enabled', () => {
    expect(resolveSpendEnabled("1")).toBe(true);
  });
});

describe("isSpendEnabled", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("given EXPO_PUBLIC_ENABLE_SPEND unset > then returns true", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_SPEND;
    expect(isSpendEnabled()).toBe(true);
  });

  it('given EXPO_PUBLIC_ENABLE_SPEND="0" > then returns false', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_SPEND", "0");
    expect(isSpendEnabled()).toBe(false);
  });
});

describe("GoGoSpend launched pins", () => {
  it('eas.json > given launched store/preview profiles > then they do not pin the flag to "0"', () => {
    const easJson = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { extends?: string; env?: Record<string, string> }>;
    };
    for (const profile of ["preview", "closedtest", "beta", "production"]) {
      expect(easJson.build[profile].env?.EXPO_PUBLIC_ENABLE_SPEND).not.toBe(
        "0",
      );
    }
    expect(easJson.build["production-closed"].extends).toBe("production");
  });

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s > hosted web builds do not fail-close Spend with ARG default 0",
    (dockerfile) => {
      expect(readMobileFile(dockerfile)).toMatch(
        /^ARG EXPO_PUBLIC_ENABLE_SPEND$/m,
      );
      expect(readMobileFile(dockerfile)).not.toMatch(
        /^ARG EXPO_PUBLIC_ENABLE_SPEND=0$/m,
      );
      expect(readMobileFile(dockerfile)).toContain(
        "EXPO_PUBLIC_ENABLE_SPEND=$EXPO_PUBLIC_ENABLE_SPEND",
      );
    },
  );

  it("env example > given the new env var > then .env.example declares it", () => {
    expect(readMobileFile(".env.example")).toContain(
      "EXPO_PUBLIC_ENABLE_SPEND",
    );
  });
});

describe("GoGoSpend surfaces (wiring)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("profile menu includes a GoGoSpend row gated by the spend flag and chrome", () => {
    const item = profileHubMenuItems.find(
      (entry) => entry.label === "GoGoSpend",
    );
    expect(item?.href).toBe("/spend");
    delete process.env.EXPO_PUBLIC_ENABLE_SPEND;
    const liveChrome = {
      gogopass: "live",
      gototrack: "live",
      credit_score: "live",
      missing_order: "live",
      spend: "live",
      compare: "hidden",
    } as const;
    expect(
      filterHiddenProfileMenuItems(profileHubMenuItems, liveChrome, {
        spend: true,
        compare: false,
      }).some((entry) => entry.href === "/spend"),
    ).toBe(true);
    expect(
      filterHiddenProfileMenuItems(profileHubMenuItems).some(
        (entry) => entry.href === "/spend",
      ),
    ).toBe(false);
    expect(
      filterHiddenProfileMenuItems(profileHubMenuItems, {
        gogopass: "live",
        gototrack: "live",
        credit_score: "live",
        missing_order: "live",
        spend: "hidden",
        compare: "hidden",
      }).some((entry) => entry.href === "/spend"),
    ).toBe(false);
  });

  it("profile menu drops GoGoSpend when product-access is false even if chrome is live", () => {
    const liveChrome = {
      gogopass: "live",
      gototrack: "live",
      credit_score: "live",
      missing_order: "live",
      spend: "live",
      compare: "hidden",
    } as const;
    expect(
      filterHiddenProfileMenuItems(profileHubMenuItems, liveChrome, {
        spend: false,
        compare: false,
      }).some((entry) => entry.href === "/spend"),
    ).toBe(false);
    expect(
      filterHiddenProfileMenuItems(profileHubMenuItems, liveChrome, {
        spend: true,
        compare: false,
      }).some((entry) => entry.href === "/spend"),
    ).toBe(true);
  });

  it("does not add a 6th tab or move Home/Wallet/Profile", () => {
    expect(webMobileBottomNavItems.map((item) => item.href)).toEqual([
      "/",
      "/golink",
      "/wallet",
      "/quest",
      "/profile",
    ]);
  });

  it("spend screen and home strip exist and honour the flag", () => {
    const screen = readMobileFile("src/screens/CustomerSpendScreen.tsx");
    expect(screen).toContain("isSpendEnabled");
    expect(screen).toContain("useMarketSpendEnabled");
    expect(screen).toContain('<Redirect href="/profile" />');
    // The front page records money; every other way of getting it in moved to
    // `/spend/import` on 2026-08-30, so the migration copy is asserted there.
    expect(screen).toContain("Money out");
    expect(screen).toContain("Money in");
    expect(screen).toContain("/spend/import");
    expect(screen).toContain("/spend/all");

    const importScreen = readMobileFile(
      "src/screens/CustomerSpendImportScreen.tsx",
    );
    expect(importScreen).toContain("isSpendEnabled");
    expect(importScreen).toContain("useMarketSpendEnabled");
    expect(importScreen).toContain('<Redirect href="/profile" />');
    expect(importScreen).toContain("MeowJot");
    expect(importScreen).toContain("Spendee");
    expect(importScreen).toContain("Money Lover");
    expect(importScreen).toContain("pickSpendImportFile");

    const allScreen = readMobileFile("src/screens/CustomerSpendAllScreen.tsx");
    expect(allScreen).toContain("isSpendEnabled");
    expect(allScreen).toContain("useMarketSpendEnabled");
    // Flat list since 2026-09-07 (owner call): the day headers went, so every
    // row carries its own date and the money filter works on the rows.
    expect(allScreen).not.toContain("groupSpendTxsByDay");
    expect(allScreen).toContain("filterSpendRowsByDirection");
    expect(allScreen).toContain("spendDayLabel");
    // The second line is the shop and the copyable cashback id, or the
    // member's own note alone (owner call 2026-09-07).
    expect(allScreen).toContain("spendRowSecondLine");

    expect(readMobileFile("app/spend/import.tsx")).toContain(
      "CustomerSpendImportScreen",
    );
    expect(readMobileFile("app/spend/all.tsx")).toContain(
      "CustomerSpendAllScreen",
    );

    expect(screen).toContain("isSpendPieShareUnlocked");
    expect(screen).toContain("successful_import_count");
    expect(screen).toContain("Share unlocks after 20 successful imports");
    expect(screen).not.toContain(
      "Open in browser to upload a CSV on this phone.",
    );
    expect(readMobileFile("app/spend.tsx")).toContain("CustomerSpendScreen");
    expect(readMobileFile("app/_layout.tsx")).toMatch(/"spend"/);
    expect(
      readMobileFile("src/screens/home/MobileTabletHomeHeader.tsx"),
    ).toContain("GoGoSpendHomeStrip");
    expect(readMobileFile("src/screens/home/GoGoSpendHomeStrip.tsx")).toContain(
      "useMarketSpendEnabled",
    );
  });
});
