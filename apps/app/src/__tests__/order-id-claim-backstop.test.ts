import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { profileHubMenuItems } from "@mobile/design/webDesignParity";
import { HOME_PRIMARY_CTA_HREF } from "@mobile/features/homePrimaryCta";
import {
  ORDER_ID_CLAIM_MENU_LABEL,
  ORDER_ID_CLAIM_ROUTE,
  ORDER_ID_CLAIM_SHORTCUT_ID,
  isOrderIdClaimHref,
} from "@mobile/features/orderIdClaim";
import { readHomeSources } from "../test-support/homeSource";

const testDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(testDir, "../..");

function readSrc(relativePath: string): string {
  return readFileSync(resolve(mobileRoot, relativePath), "utf8");
}

describe("GGC-282 order-ID claim is a backstop, not a homepage CTA", () => {
  it("keeps the missing-conversion claim on /missing-orders", () => {
    expect(ORDER_ID_CLAIM_ROUTE).toBe("/missing-orders");
    expect(ORDER_ID_CLAIM_SHORTCUT_ID).toBe("missingOrders");
    expect(ORDER_ID_CLAIM_MENU_LABEL).toBe("Missing Orders");
    expect(isOrderIdClaimHref(ORDER_ID_CLAIM_ROUTE)).toBe(true);
    expect(isOrderIdClaimHref(`${ORDER_ID_CLAIM_ROUTE}/`)).toBe(true);
    expect(isOrderIdClaimHref("/shops")).toBe(false);
    expect(isOrderIdClaimHref("/")).toBe(false);
    expect(isOrderIdClaimHref(null)).toBe(false);
    expect(existsSync(resolve(mobileRoot, "app/missing-orders.tsx"))).toBe(true);
    expect(readSrc("app/missing-orders.tsx")).toContain(
      "CustomerMissingOrdersScreen",
    );
  });

  it("does not make claim the homepage primary CTA or a competing home control", () => {
    expect(HOME_PRIMARY_CTA_HREF).toBe("/shops");
    expect(isOrderIdClaimHref(HOME_PRIMARY_CTA_HREF)).toBe(false);
    expect(HOME_PRIMARY_CTA_HREF).not.toBe(ORDER_ID_CLAIM_ROUTE);

    const home = readHomeSources(mobileRoot);
    expect(home).not.toContain(ORDER_ID_CLAIM_ROUTE);
    expect(home).not.toContain(ORDER_ID_CLAIM_SHORTCUT_ID);
    expect(home).toContain("HomePrimaryShopCta");
  });

  it("still reaches claim from wallet, help, withdraw, and the profile rail", () => {
    const wallet = readSrc("src/screens/CustomerWalletScreen.tsx");
    expect(wallet).toContain("ShortcutCardGroup");
    expect(wallet).toMatch(
      new RegExp(`cards=\\{\\[[^\\]]*"${ORDER_ID_CLAIM_SHORTCUT_ID}"`),
    );

    const faqs = readSrc("src/screens/CustomerFaqsScreen.tsx");
    expect(faqs).toContain("ShortcutCardGroup");
    expect(faqs).toMatch(
      new RegExp(`cards=\\{\\[[^\\]]*"${ORDER_ID_CLAIM_SHORTCUT_ID}"`),
    );

    const withdraw = readSrc("src/screens/CustomerMoneyActionScreen.tsx");
    expect(withdraw).toContain("ShortcutCardGroup");
    expect(withdraw).toMatch(
      new RegExp(`cards=\\{\\[[^\\]]*"${ORDER_ID_CLAIM_SHORTCUT_ID}"`),
    );

    const group = readSrc("src/components/ShortcutCardGroup.tsx");
    expect(group).toContain("ORDER_ID_CLAIM_ROUTE");
    expect(group).toMatch(
      new RegExp(`${ORDER_ID_CLAIM_SHORTCUT_ID}:\\s*ORDER_ID_CLAIM_ROUTE`),
    );

    const railItem = profileHubMenuItems.find(
      (item) => item.href === ORDER_ID_CLAIM_ROUTE,
    );
    expect(railItem?.label).toBe(ORDER_ID_CLAIM_MENU_LABEL);
  });
});
