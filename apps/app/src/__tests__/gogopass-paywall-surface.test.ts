import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

const membership = read("screens/CustomerMembershipScreen.tsx");
const settings = read("screens/CustomerAccountSettingsScreen.tsx");
const appPackage = JSON.parse(read("../package.json"));

/**
 * GoGoPass paywall + Customer Center surfaces (#1665).
 *
 * The RevenueCat paywall is display-only: purchases must keep flowing through
 * the server-coordinated controller (permits, identity/price assertions,
 * reconciliation). These source signals pin that wiring so a refactor cannot
 * quietly hand purchasing back to the SDK.
 */
describe("GoGoPass paywall surface (#1665)", () => {
  it("membership screen never imports the native UI package or native paywall file", () => {
    expect(membership).not.toContain("GoGoPassPaywall.native");
    expect(membership).not.toContain("react-native-purchases-ui");
  });

  it("paywall purchases and restores run the app's own billing flow", () => {
    expect(membership).toContain("billing.purchase(");
    expect(membership).toContain("billing.restore");
  });

  it("still prepares the native SDK for display without swapping the checkout", () => {
    expect(membership).toContain("preparePaywall");
    expect(membership).toContain("isGoGoPassPaywallSupported");
    expect(membership).toContain("GoGoPassBrandedCheckout");
    expect(membership).not.toContain("showEmbeddedPaywall");
  });

  it("the branded checkout is the purchase surface on membership and the native paywall", () => {
    expect(membership).toContain("GoGoPassBrandedCheckout");
    // One checkout object feeds today's page and the design-guide page alike.
    expect(membership).toContain(
      "showPurchaseAction: billing.canPurchase || purchaseBusy",
    );
    expect(membership).toContain("<GoGoPassBrandedCheckout {...checkout} />");
    expect(read("billing/GoGoPassPaywall.native.tsx")).toContain(
      "GoGoPassBrandedCheckout",
    );
    expect(read("billing/GoGoPassPaywall.native.tsx")).not.toContain(
      "react-native-purchases-ui",
    );
  });

  it("the paywall UI package stays version-locked to the purchases SDK", () => {
    expect(appPackage.dependencies["react-native-purchases-ui"]).toBe(
      appPackage.dependencies["react-native-purchases"],
    );
  });
});

describe("Customer Center settings surface (#1665)", () => {
  it("account settings reach the Customer Center only on supporting platforms", () => {
    expect(settings).toContain("ManageSubscriptionRow");
    expect(settings).toContain("supportsCustomerCenter");
    expect(settings).toContain("manageSubscription");
  });

  it("the settings screen never imports the native UI package directly", () => {
    expect(settings).not.toContain("react-native-purchases-ui");
  });
});
