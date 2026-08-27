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
 * GoGoSpend is unlaunched. EXPO_PUBLIC_ENABLE_* is fail-open (unset = on),
 * so every hosted/store pin must be the literal "0" or the surface leaks.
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

describe("GoGoSpend hidden pins", () => {
  it('eas.json > given unlaunched store/preview profiles > then they pin the flag to "0"', () => {
    const easJson = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { extends?: string; env?: Record<string, string> }>;
    };
    for (const profile of ["preview", "closedtest", "beta", "production"]) {
      expect(easJson.build[profile].env?.EXPO_PUBLIC_ENABLE_SPEND).toBe("0");
    }
    expect(easJson.build["production-closed"].extends).toBe("production");
  });

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s > hosted web builds keep Spend dark unless explicitly launched",
    (dockerfile) => {
      expect(readMobileFile(dockerfile)).toMatch(
        /^ARG EXPO_PUBLIC_ENABLE_SPEND=0$/m,
      );
      expect(readMobileFile(dockerfile)).toContain(
        "EXPO_PUBLIC_ENABLE_SPEND=$EXPO_PUBLIC_ENABLE_SPEND",
      );
    },
  );

  it("env example > given the new env var > then .env.example declares it", () => {
    expect(readMobileFile(".env.example")).toContain("EXPO_PUBLIC_ENABLE_SPEND");
  });
});

describe("GoGoSpend surfaces (wiring)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("profile menu includes a GoGoSpend row gated by the spend flag and chrome", () => {
    const item = profileHubMenuItems.find((entry) => entry.label === "GoGoSpend");
    expect(item?.href).toBe("/spend");
    delete process.env.EXPO_PUBLIC_ENABLE_SPEND;
    expect(
      filterHiddenProfileMenuItems(profileHubMenuItems).some(
        (entry) => entry.href === "/spend",
      ),
    ).toBe(true);
    expect(
      filterHiddenProfileMenuItems(profileHubMenuItems, {
        gogopass: "live",
        gototrack: "live",
        credit_score: "live",
        missing_order: "live",
        spend: "hidden",
      }).some((entry) => entry.href === "/spend"),
    ).toBe(false);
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
    expect(screen).toContain('<Redirect href="/profile" />');
    expect(screen).toContain("MeowJot");
    expect(screen).toContain("Spendee");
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
