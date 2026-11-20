import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveAppChrome } from "@gogocash/contracts";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

/*
 * #6834 step 1: the GoGoSpend tracker left the member app (Fronk, 20 Nov 2026).
 * No Home strip, Profile row, services tile, in-app link or route-table row
 * reaches a Spend screen any more, and the three old routes send a member to
 * Profile, where a member with Spend access Off was already sent.
 */
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  Redirect: ({ href }: { href: string }) =>
    createElement("div", { "data-href": href, "data-testid": "redirect" }),
}));

import SpendRedirect from "../../app/spend";
import SpendAllRedirect from "../../app/spend/all";
import SpendImportRedirect from "../../app/spend/import";
import { filterHiddenProfileMenuItems } from "@mobile/config/featureFlags";
import {
  profileHubGoGoTrackSubNavItems,
  profileHubMenuItems,
  profileHubSubNavItems,
} from "@mobile/design/webDesignParity";
import { profileHrefFeatureKey } from "@mobile/navigation/appChrome";
import {
  gatedCustomerServices,
  resolveCustomerServices,
  resolveHomeCustomerServices,
} from "@mobile/navigation/customerServiceRegistry";
import { expoConversionRouteOwnership } from "@mobile/navigation/expoConversionMatrix";
import { isProfileSectionPath } from "@mobile/navigation/profileSectionNav";
import { mobileParityRoutes } from "@mobile/navigation/routes";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const isSpendHref = (href: string) => /^\/spend(?:[/?#]|$)/.test(href);

const REDIRECT_FILES = ["app/spend.tsx", "app/spend/all.tsx", "app/spend/import.tsx"];

/** Every gate open, Spend's own market switch included. */
const base = resolveAppChrome([], "TH");
const everyGateOpen = {
  ...base,
  features: {
    ...base.features,
    compare: "live",
    credit_score: "live",
    gogopass: "live",
    gototrack: "live",
    missing_order: "live",
    quest: "live",
    referral: "live",
    spend: "live",
  },
} as const;
/** What `GET /product-access/me` answered a member who had Spend access. */
const formerSpendMember = { compare: true, spend: true };

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(mobileRoot, dir), { withFileTypes: true })) {
    const relative = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "test-support") continue;
      out.push(...sourceFiles(relative));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(relative);
    }
  }
  return out;
}

describe("GoGoSpend left the member app (#6834)", () => {
  it("no Profile menu row opens Spend, even with every gate open", () => {
    const menus: ReadonlyArray<readonly { readonly href: string }[]> = [
      profileHubMenuItems,
      profileHubSubNavItems,
      profileHubGoGoTrackSubNavItems,
    ];
    const rows = menus.flatMap((items) =>
      filterHiddenProfileMenuItems(items, everyGateOpen.features, formerSpendMember),
    );
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.filter((row) => isSpendHref(row.href))).toEqual([]);
    expect(profileHubMenuItems.map((row) => row.label as string)).not.toContain("GoGoSpend");
    // No Beta pill and no desktop rail for an old /spend address either.
    expect(profileHrefFeatureKey("/spend")).toBeNull();
    expect(isProfileSectionPath("/spend")).toBe(false);
  });

  it("no services tile opens Spend, and a Home pin saved before drops quietly", () => {
    const services = resolveCustomerServices({
      chrome: everyGateOpen,
      goLinkMode: "enabled",
      // Every gated href, plus Spend's own, as if a stale filter still let it through.
      allowedProfileHrefs: [...gatedCustomerServices.map((service) => service.href), "/spend"],
    });
    expect(services.length).toBeGreaterThan(5);
    expect(
      services.filter((service) => service.id === "spend" || isSpendHref(service.href)),
    ).toEqual([]);
    expect(
      resolveHomeCustomerServices(services, ["spend", "shop"]).map((service) => service.id),
    ).toEqual(["shop", "more"]);
  });

  it("no screen links to Spend: the Home strip and every in-app link are gone", () => {
    const files = [...sourceFiles("src"), ...sourceFiles("app")].filter(
      (file) => !REDIRECT_FILES.includes(file),
    );
    expect(files.length).toBeGreaterThan(500);
    const linking = files.filter((file) => /["'`]\/spend(?:[/?#"'`])/.test(read(file)));
    expect(linking).toEqual([]);
    expect(read("src/screens/home/MobileTabletHomeHeader.tsx")).not.toContain("GoGoSpendHomeStrip");
  });

  it("the route tables hold no Spend route", () => {
    expect(
      mobileParityRoutes.filter((route) => isSpendHref(route.webPath) || isSpendHref(route.nativePath)),
    ).toEqual([]);
    expect(expoConversionRouteOwnership.filter((route) => isSpendHref(route.webPath))).toEqual([]);
  });

  it("the Spend screens, components and folder are gone", () => {
    for (const gone of [
      "src/spend",
      "src/screens/CustomerSpendScreen.tsx",
      "src/screens/CustomerSpendAllScreen.tsx",
      "src/screens/CustomerSpendImportScreen.tsx",
      "src/screens/home/GoGoSpendHomeStrip.tsx",
      "src/components/SpendDatePicker.tsx",
      "src/components/SpendMediaPermissionPrimer.tsx",
      "src/components/SpendNewCategorySheet.tsx",
    ]) {
      expect(fs.existsSync(path.join(mobileRoot, gone)), gone).toBe(false);
    }
  });

  it.each([
    ["app/spend.tsx", SpendRedirect],
    ["app/spend/all.tsx", SpendAllRedirect],
    ["app/spend/import.tsx", SpendImportRedirect],
  ] as const)("%s > sends an old link to Profile, and loads no Spend code", (file, Route) => {
    const { getByTestId } = render(createElement(Route));
    expect(getByTestId("redirect").getAttribute("data-href")).toBe("/profile");
    expect(read(file)).not.toMatch(/@mobile\//);
  });

  it("signed out, the redirect still runs and Profile asks the member to sign in", () => {
    // Outside the signed-in list, so a signed-out visit is not dropped at /login
    // first; the Profile tab then signs the member in and returns to Profile.
    const protectedNames =
      read("app/_layout.tsx").match(/PROTECTED_SCREEN_NAMES = \[([\s\S]*?)\] as const;/)?.[1] ?? "";
    expect(protectedNames).not.toBe("");
    expect(protectedNames).not.toContain('"spend');
    expect(read("app/(tabs)/profile.tsx")).toContain('buildProtectedLoginRedirect("/profile")');
  });
});
